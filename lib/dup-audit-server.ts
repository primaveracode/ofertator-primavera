/**
 * Duble na wszystkich kontach — WARSTWA SERWEROWA, TYLKO ODCZYT.
 * Raport liczy się z magazynu indeksu 09 (bez Allegro); szczegóły ofert w grupach
 * (data utworzenia, sygnatura, status) czytamy na żywo `GET /sale/product-offers/{id}`.
 * Logika czysta: `lib/dup-audit.ts`. Błąd jednego konta nie przerywa pozostałych.
 */
import { AllegroError, allegroFetchForAccount, getAllegroConfig, readAllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  buildDupAudit,
  parseOfferDetail,
  type AuditGroup,
  type AuditRow,
  type DupAuditReport,
  type OfferDetail,
} from "@/lib/dup-audit";
import { EAN_INDEX_BUCKETS, type EanIndexRow } from "@/lib/ean-index";
import { readBuckets, readIndexStates } from "@/lib/ean-index-store";
import { listAccounts } from "@/lib/token-store";

/** Stan indeksu konta pokazywany przy raporcie (raport jest tak świeży jak indeks). */
export interface AuditCoverage {
  accountId: string;
  accountLabel: string;
  built: boolean;
  lastStepAt: number | null;
  error?: string;
}

export interface DupAuditResponse extends DupAuditReport {
  coverage: AuditCoverage[];
  /** Ile grup jest w raporcie i ile pokazano (odpowiedź ≤ 4,5 MB — nigdy ciche obcięcie). */
  groupsTotal: number;
  groupsShown: number;
  /** To samo dla listy „ryzyko limitu Allegro”. */
  crossTotal: number;
  crossShown: number;
  at: number;
}

/** Budżety pod limit 4,5 MB odpowiedzi funkcji (znaki JSON-a, z zapasem). */
const MAX_GROUPS_CHARS = 3_000_000;
const MAX_CROSS_CHARS = 700_000;

/** Pierwsze elementy listy, które mieszczą się w budżecie znaków JSON-a. */
export function fitList<T>(list: T[], maxChars: number): T[] {
  let used = 2;
  let n = 0;
  for (const item of list) {
    used += JSON.stringify(item).length + 1;
    if (used > maxChars) break;
    n++;
  }
  return n === list.length ? list : list.slice(0, n);
}

function errorText(err: unknown): string {
  if (err instanceof AllegroError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** Grupy bez powtarzania konta przy każdej ofercie (mniejsza odpowiedź). */
function compactGroups(groups: AuditGroup[]): AuditGroup[] {
  return groups.map((g) => ({
    ...g,
    offers: g.offers.map((o) => ({ ...o, accountId: "", accountLabel: "" })),
  }));
}

// ---- Wiersze indeksu z pamięcią kubełków (ciepła funkcja) ------------------------------
// Jak w `lib/ean-index-search.ts`: kubełek czytamy ponownie tylko, gdy zmieniła się jego
// wersja w stanie konta. Checker (Etap 3) liczy grupy co kilka minut — bez pamięci każdy
// krok czytałby cały indeks (~20 MB z Upstash).
interface AccountMemo {
  ver: number[];
  buckets: Map<number, Record<string, EanIndexRow>>;
}
const memo = new Map<string, AccountMemo>();

export interface IndexRows {
  rows: AuditRow[];
  coverage: AuditCoverage[];
  /** Odcisk wersji kubełków wszystkich kont — bez zmian = te same dane. */
  fingerprint: string;
}

export async function loadIndexRows(): Promise<IndexRows> {
  const accounts = await listAccounts(getAllegroConfig().env);
  const states = await readIndexStates(accounts.map((a) => a.id));
  const coverage: AuditCoverage[] = [];
  const rows: AuditRow[] = [];
  const prints: string[] = [];

  await Promise.all(
    accounts.map(async (acc, i) => {
      const state = states[i];
      const cov: AuditCoverage = {
        accountId: acc.id,
        accountLabel: acc.label,
        built: state.fullDoneAt !== null,
        lastStepAt: state.lastStepAt,
      };
      coverage.push(cov);
      prints.push(`${acc.id}:${state.bucketVer.join(".")}`);
      try {
        let m = memo.get(acc.id);
        if (!m) memo.set(acc.id, (m = { ver: [], buckets: new Map() }));
        const stale: number[] = [];
        for (let k = 0; k < EAN_INDEX_BUCKETS; k++) {
          if (!m.buckets.has(k) || m.ver[k] !== (state.bucketVer[k] ?? 0)) stale.push(k);
        }
        if (stale.length > 0) {
          const fresh = await readBuckets(acc.id, stale);
          for (const k of stale) {
            m.buckets.set(k, fresh.get(k) ?? {});
            m.ver[k] = state.bucketVer[k] ?? 0;
          }
        }
        for (const bucket of m.buckets.values()) {
          for (const r of Object.values(bucket)) {
            rows.push({ id: r.id, t: r.t, s: r.s, ean: r.ean, pid: r.pid, ext: r.ext, th: r.th, accountId: acc.id, accountLabel: acc.label });
          }
        }
      } catch (err) {
        memo.delete(acc.id);
        cov.error = `Nie udało się odczytać indeksu: ${errorText(err)}`;
      }
    }),
  );
  coverage.sort((a, b) => a.accountLabel.localeCompare(b.accountLabel, "pl"));
  return { rows, coverage, fingerprint: prints.sort().join("|") };
}

export async function buildDupAuditFromIndex(): Promise<DupAuditResponse> {
  const started = Date.now();
  const { rows, coverage } = await loadIndexRows();

  const report = buildDupAudit(rows);
  const all = compactGroups(report.groups);
  // Za duża odpowiedź → krótsze listy, ale z jawnym licznikiem (podsumowania kont zostają pełne).
  const shown = fitList(all, MAX_GROUPS_CHARS);
  const cross = fitList(report.cross, MAX_CROSS_CHARS);

  const response: DupAuditResponse = {
    ...report,
    groups: shown,
    cross,
    coverage,
    groupsTotal: all.length,
    groupsShown: shown.length,
    crossTotal: report.cross.length,
    crossShown: cross.length,
    at: Date.now(),
  };
  console.log(
    "[dup-audit] raport",
    JSON.stringify({
      ms: Date.now() - started,
      oferty: rows.length,
      grupy: all.length,
      pokazane: shown.length,
      ryzykoLimitu: report.cross.length,
      konta: report.accounts.map((a) => ({
        konto: a.accountLabel,
        zywe: a.live,
        twardeGrupy: a.hardGroups,
        nadmiarowe: a.hardSurplus,
        prawdopodobne: a.probableGroups,
      })),
      bezIndeksu: coverage.filter((c) => !c.built || c.error).map((c) => c.accountLabel),
    }),
  );
  return response;
}

// ---- Szczegóły ofert ---------------------------------------------------------------------

export const DETAILS_MAX_OFFERS = 60;
const DETAILS_CONCURRENCY = 6;

export interface DetailsResponse {
  details: OfferDetail[];
  /** Oferta zniknęła (404) — usunięty szkic / cudza. */
  gone: string[];
  errors: Array<{ offerId: string; message: string }>;
  /** Nie podjęto próby (budżet czasu albo limit zapytań) — do ponowienia. */
  notAttempted: string[];
  /** Allegro odpowiedziało 429 — ponowienie `notAttempted` za minutę. */
  rateLimited: boolean;
}

/**
 * Świeży odczyt ofert jednego konta. Po pierwszym 429 (już po ponowieniach klienta
 * HTTP) przestajemy pytać — reszta wraca jako `rate_limited`, przeglądarka ponowi
 * po minucie (Allegro blokuje aplikację na minutę, jak w 06).
 */
export async function readOfferDetails(accountId: string, offerIds: string[], budgetMs: number): Promise<DetailsResponse> {
  const deadline = Date.now() + budgetMs;
  const out: DetailsResponse = { details: [], gone: [], errors: [], notAttempted: [], rateLimited: false };
  let limited = false;
  let accountError: string | null = null;

  await runWithConcurrency(offerIds, DETAILS_CONCURRENCY, async (id) => {
    if (limited || accountError || Date.now() > deadline) {
      out.notAttempted.push(id);
      return;
    }
    try {
      const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(id)}`, {
        method: "GET",
        cache: "no-store",
      });
      if (res.status === 429) {
        limited = true;
        out.notAttempted.push(id);
        return;
      }
      if (res.status === 404) {
        out.gone.push(id);
        return;
      }
      if (!res.ok) {
        out.errors.push({ offerId: id, message: await readAllegroError(res) });
        return;
      }
      const detail = parseOfferDetail(await res.json());
      if (detail) out.details.push(detail);
      else out.errors.push({ offerId: id, message: "Allegro zwróciło ofertę bez numeru." });
    } catch (err) {
      // Konto nie działa (token, brak konta) — nie ma sensu pytać o kolejne oferty.
      if (err instanceof AllegroError) accountError = err.message;
      out.errors.push({ offerId: id, message: errorText(err) });
    }
  });
  out.rateLimited = limited;
  console.log(
    "[dup-audit] szczegoly",
    JSON.stringify({
      konto: accountId,
      wskazano: offerIds.length,
      odczytane: out.details.length,
      zniknely: out.gone.length,
      bledy: out.errors.length,
      nieProbowano: out.notAttempted.length,
      limit: limited,
    }),
  );
  return out;
}
