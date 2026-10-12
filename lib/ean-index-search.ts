/**
 * Wyszukiwanie w indeksie „Zmiany zdjęć po EAN" — WARSTWA SERWEROWA.
 * Z Allegro wyłącznie odczyt; logika dopasowań jest czysta (`lib/ean-search.ts`).
 *
 * Indeks jest tylko podpowiedzią: ofertę źródłową zawsze czytamy na żywo
 * (EAN mógł się zmienić), a przycisk „Odśwież z Allegro" czyta na żywo całą
 * listę wyników. Przy okazji poprawiamy indeks — ale tylko, gdy synchronizacja
 * konta akurat nie trwa (inaczej jej zapis stanu nadpisałby nasz).
 */
import { allegroFetchForAccount, getAllegroConfig, readAllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  EAN_INDEX_BUCKETS,
  bucketOf,
  extractIndexRecord,
  isIndexedStatus,
  toRow,
  type EanIndexRecord,
  type EanIndexRow,
} from "@/lib/ean-index";
import {
  applyIndexChanges,
  readBuckets,
  readIndexState,
  readIndexStates,
  writeIndexState,
  type EanIndexState,
} from "@/lib/ean-index-store";
import {
  findRelated,
  imageSets,
  parseOfferRef,
  searchLine,
  type ImageSet,
  type IndexedOffer,
  type LineSearchResult,
  type ProbableReason,
} from "@/lib/ean-search";
import { tryLock } from "@/lib/storage";
import { listAccounts, type AccountInfo } from "@/lib/token-store";

/** Stan indeksu dołączany do wyników — UI ostrzega, gdy nie wszystkie konta są gotowe. */
export interface IndexCoverage {
  accounts: number;
  built: number;
  /** Konta bez zakończonej pierwszej budowy (wyniki z nich mogą być niepełne). */
  notBuilt: string[];
}

// ---- Pamięć wierszy (ciepła funkcja) -----------------------------------------------

interface AccountMemo {
  ver: number[];
  buckets: Map<number, Record<string, EanIndexRow>>;
}
const memo = new Map<string, AccountMemo>();

/**
 * Wszystkie wiersze wszystkich kont. Kubełki czytamy tylko wtedy, gdy zmieniła
 * się ich wersja w stanie konta — w ciepłej funkcji kolejne wyszukiwanie to
 * jeden odczyt stanów zamiast kilkudziesięciu kubełków.
 */
async function loadAll(accounts: AccountInfo[], states: EanIndexState[]): Promise<IndexedOffer[]> {
  const out: IndexedOffer[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const state = states[i];
    let m = memo.get(acc.id);
    if (!m) memo.set(acc.id, (m = { ver: [], buckets: new Map() }));
    const stale: number[] = [];
    for (let k = 0; k < EAN_INDEX_BUCKETS; k++) {
      const v = state.bucketVer[k] ?? 0;
      if (!m.buckets.has(k) || m.ver[k] !== v) stale.push(k);
    }
    if (stale.length > 0) {
      const fresh = await readBuckets(acc.id, stale);
      for (const k of stale) {
        m.buckets.set(k, fresh.get(k) ?? {});
        m.ver[k] = state.bucketVer[k] ?? 0;
      }
    }
    for (const rows of m.buckets.values()) {
      for (const row of Object.values(rows)) out.push({ ...row, accountId: acc.id, accountLabel: acc.label });
    }
  }
  return out;
}

async function context() {
  const accounts = await listAccounts(getAllegroConfig().env);
  const states = await readIndexStates(accounts.map((a) => a.id));
  const built = states.filter((s) => s.fullDoneAt !== null);
  const coverage: IndexCoverage = {
    accounts: accounts.length,
    built: built.length,
    notBuilt: accounts.filter((_, i) => states[i].fullDoneAt === null).map((a) => a.label),
  };
  return { accounts, states, coverage };
}

// ---- Świeży odczyt ofert ------------------------------------------------------------------

type LiveRead =
  | { kind: "ok"; record: EanIndexRecord }
  | { kind: "gone" }
  | { kind: "denied" }
  | { kind: "error"; message: string };

async function readLive(accountId: string, offerId: string): Promise<LiveRead> {
  try {
    const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(offerId)}`, {
      method: "GET",
    });
    if (res.status === 404) return { kind: "gone" };
    // Cudza oferta (inne konto sprzedawcy) → 403. To nie błąd — po prostu nie to konto.
    if (res.status === 403) return { kind: "denied" };
    if (!res.ok) return { kind: "error", message: await readAllegroError(res) };
    return { kind: "ok", record: extractIndexRecord(await res.json(), accountId, Date.now()) };
  } catch (err) {
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Wprowadza świeże odczyty do indeksu konta — tylko gdy synchronizacja tego
 * konta nie trwa (ta sama blokada co krok synchronizacji). Zajęte = pomijamy:
 * synchronizacja i tak te oferty dogoni.
 */
export async function patchIndex(accountId: string, upserts: EanIndexRecord[], removals: string[]): Promise<void> {
  if (upserts.length === 0 && removals.length === 0) return;
  const release = await tryLock(`ean-idx.sync.${accountId}`, 30_000);
  if (!release) return;
  try {
    const state = await readIndexState(accountId);
    // Nie wpisujemy do indeksu konta, którego pierwsza budowa jeszcze nie ruszyła —
    // jego liczniki i fazy należą do synchronizacji.
    if (state.phase === "new") return;
    await applyIndexChanges(state, upserts, removals);
    await writeIndexState(state);
  } finally {
    await release();
  }
}

function asIndexed(r: EanIndexRecord, label: string): IndexedOffer {
  return { ...toRow(r), accountId: r.a, accountLabel: label };
}

// ---- Po ofercie / linku -----------------------------------------------------------------------

export interface LookupSource extends IndexedOffer {
  /** Surowy kod, gdy nie przeszedł normalizacji (np. zła cyfra kontrolna). */
  eanRaw: string | null;
  eanCount: number;
  /** Zdjęcia z karty produktu doklejone do galerii. */
  catImgs: number;
}

export type LookupResponse =
  | {
      ok: true;
      source: LookupSource;
      matchBy: "ean" | "none";
      same: IndexedOffer[];
      probable: Array<IndexedOffer & { reason: ProbableReason }>;
      sets: ImageSet[];
      coverage: IndexCoverage;
    }
  | { ok: false; code: string; error: string; coverage?: IndexCoverage };

export async function lookupByOffer(query: string): Promise<LookupResponse> {
  const ref = parseOfferRef(query);
  if (!ref.ok) return { ok: false, code: "bad_ref", error: ref.reason };
  const offerId = ref.offerId;
  const { accounts, states, coverage } = await context();
  if (accounts.length === 0) return { ok: false, code: "no_accounts", error: "Brak zalogowanych kont Allegro." };
  const labelOf = new Map(accounts.map((a) => [a.id, a.label]));

  // 1) Właściciel wg indeksu (jeden kubełek na konto) — wtedy jedno żądanie zamiast N.
  const k = bucketOf(offerId);
  let owner: string | null = null;
  for (const a of accounts) {
    const b = await readBuckets(a.id, [k]);
    if (b.get(k)?.[offerId]) {
      owner = a.id;
      break;
    }
  }

  // 2) Świeży odczyt: u właściciela z indeksu, a gdy go nie znamy (albo oferta
  //    się przeniosła) — na wszystkich kontach.
  let found: { accountId: string; record: EanIndexRecord } | null = null;
  const errors: string[] = [];
  const tryAccounts = owner ? [owner, ...accounts.map((a) => a.id).filter((id) => id !== owner)] : accounts.map((a) => a.id);
  if (owner) {
    const r = await readLive(owner, offerId);
    if (r.kind === "ok") found = { accountId: owner, record: r.record };
    else if (r.kind === "error") errors.push(`${labelOf.get(owner)}: ${r.message}`);
  }
  if (!found) {
    const rest = tryAccounts.filter((id) => id !== owner);
    const reads = await runWithConcurrency(rest, 4, async (id) => ({ id, r: await readLive(id, offerId) }));
    for (const { id, r } of reads) {
      if (r.kind === "ok" && !found) found = { accountId: id, record: r.record };
      if (r.kind === "error") errors.push(`${labelOf.get(id)}: ${r.message}`);
    }
  }
  if (!found) {
    return {
      ok: false,
      code: errors.length > 0 ? "read_failed" : "not_found",
      error:
        errors.length > 0
          ? `Nie udało się odczytać oferty ${offerId}: ${errors.join(" • ")}`
          : `Oferty ${offerId} nie ma na żadnym zalogowanym koncie (inny sprzedawca albo błędny numer).`,
      coverage,
    };
  }

  const rec = found.record;
  const label = labelOf.get(found.accountId) ?? found.accountId;
  // Indeks dogania świeży odczyt (albo usuwa ofertę spoza zakresu, np. zakończoną).
  await patchIndex(found.accountId, isIndexedStatus(rec.s) ? [rec] : [], isIndexedStatus(rec.s) ? [] : [rec.id]);

  const rows = await loadAll(accounts, await readIndexStates(accounts.map((a) => a.id)).catch(() => states));
  const source: LookupSource = { ...asIndexed(rec, label), eanRaw: rec.eanRaw, eanCount: rec.eanCount, catImgs: rec.catImgs };
  const related = findRelated({ accountId: rec.a, id: rec.id, ean: rec.ean, pid: rec.pid, ext: rec.ext }, rows);

  // Źródło zawsze w wynikach i zawsze w wersji świeżej (indeks mógł być starszy
  // albo — dla zakończonej oferty — w ogóle go nie mieć).
  let same = related.same.filter((o) => !(o.accountId === rec.a && o.id === rec.id));
  if (related.matchBy === "ean") same = [source, ...same];
  return {
    ok: true,
    source,
    matchBy: related.matchBy,
    same,
    probable: related.probable,
    sets: imageSets(same),
    coverage,
  };
}

// ---- Po linii ------------------------------------------------------------------------------------

export interface LineResponse extends LineSearchResult {
  coverage: IndexCoverage;
}

export async function searchByLine(phrase: string, brand: string): Promise<LineResponse> {
  const { accounts, states, coverage } = await context();
  const rows = await loadAll(accounts, states);
  return { ...searchLine(rows, { phrase, brand }), coverage };
}

// ---- Odświeżenie wybranych ofert z Allegro -----------------------------------------------------------

export const REFRESH_MAX_OFFERS = 60;

export interface RefreshResponse {
  /** Świeże wiersze (oferty w zakresie indeksu). */
  offers: IndexedOffer[];
  /** Oferty, których już nie ma albo wypadły z zakresu (np. zakończone). */
  gone: Array<{ accountId: string; offerId: string; status: string | null }>;
  failed: Array<{ accountId: string; offerId: string; message: string }>;
}

export async function refreshOffers(refs: Array<{ accountId: string; offerId: string }>): Promise<RefreshResponse> {
  const accounts = await listAccounts(getAllegroConfig().env);
  const labelOf = new Map(accounts.map((a) => [a.id, a.label]));
  const valid = refs.filter((r) => labelOf.has(r.accountId) && /^\d{6,}$/.test(r.offerId));
  const reads = await runWithConcurrency(valid, 6, async (r) => ({ ref: r, res: await readLive(r.accountId, r.offerId) }));

  const out: RefreshResponse = { offers: [], gone: [], failed: [] };
  const perAccount = new Map<string, { up: EanIndexRecord[]; rm: string[] }>();
  const slot = (id: string) => {
    let s = perAccount.get(id);
    if (!s) perAccount.set(id, (s = { up: [], rm: [] }));
    return s;
  };
  for (const { ref, res } of reads) {
    if (res.kind === "ok") {
      if (isIndexedStatus(res.record.s)) {
        out.offers.push(asIndexed(res.record, labelOf.get(ref.accountId) ?? ref.accountId));
        slot(ref.accountId).up.push(res.record);
      } else {
        out.gone.push({ accountId: ref.accountId, offerId: ref.offerId, status: res.record.s });
        slot(ref.accountId).rm.push(ref.offerId);
      }
    } else if (res.kind === "gone") {
      out.gone.push({ accountId: ref.accountId, offerId: ref.offerId, status: null });
      slot(ref.accountId).rm.push(ref.offerId);
    } else {
      out.failed.push({
        accountId: ref.accountId,
        offerId: ref.offerId,
        message: res.kind === "denied" ? "Brak dostępu do oferty z tego konta." : res.message,
      });
    }
  }
  for (const [acc, ch] of perAccount) await patchIndex(acc, ch.up, ch.rm);
  return out;
}
