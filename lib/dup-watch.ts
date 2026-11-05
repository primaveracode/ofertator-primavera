/**
 * Checker dubli na żywo — CZYSTA logika (Etap 3 audytu, `docs/DUPLICATES_AUDIT.md`).
 *
 * Każdy krok liczy grupy dubli z indeksu 09 (`buildDupAudit`) i porównuje je
 * z zapamiętanym stanem: grupa, której nie było, albo grupa z ofertą, której
 * w niej nie było = zdarzenie „nowy dubel”. Pierwszy krok tylko zapamiętuje
 * stan (obecne duble to punkt startu — decyzja użytkownika 05.11).
 *
 * Tożsamość grupy: konto + rodzaj + klucz, po którym się złączyła (EAN,
 * karta produktu, sygnatura, miniatura) — stabilna, gdy grupa rośnie lub maleje.
 */
import { DUP_WATCH_MAX_EVENTS } from "@/config/dup-watch";
import { auditEanKey, signatureKey, type AuditGroup, type AuditRow, type OfferDetail } from "@/lib/dup-audit";

export interface DupWatchOffer {
  id: string;
  t: string;
  s: string;
  ext: string | null;
  /** Data utworzenia (świeży odczyt nowej oferty); brak = nie odczytano. */
  createdAt?: string | null;
}

export interface DupWatchEvent {
  /** Stabilny identyfikator zdarzenia (klucz grupy + chwila wykrycia). */
  id: string;
  groupKey: string;
  accountId: string;
  accountLabel: string;
  kind: AuditGroup["kind"];
  basis: AuditGroup["basis"];
  ean: string | null;
  /** Kiedy checker zauważył dubel (epoch ms). */
  detectedAt: number;
  offers: DupWatchOffer[];
  /** Oferty, których w grupie wcześniej nie było (zwykle ta nowo wystawiona). */
  newOfferIds: string[];
  /** „ofertator” — nowa oferta jest w dzienniku kopii zakładki 02; inaczej „zewnętrzne”. */
  source: "ofertator" | "external";
  acknowledged: boolean;
  /** Grupa zniknęła (np. posprzątana) — epoch ms. */
  resolvedAt?: number;
}

export interface DupWatchState {
  v: 1;
  /** Konta, dla których zapamiętano punkt startu (ich obecne duble nie są zdarzeniami). */
  baselined: string[];
  /** Klucz grupy → oferty w grupie przy ostatnim kroku. */
  known: Record<string, string[]>;
  events: DupWatchEvent[];
  lastTickAt: number | null;
  /** Odcisk wersji kubełków indeksu z ostatniego przeliczenia (bez zmian = bez przeliczania). */
  indexFingerprint: string | null;
  /** Błędy kont z ostatniego kroku (synchronizacja indeksu). */
  accountErrors: Record<string, string>;
}

export function emptyWatchState(): DupWatchState {
  return { v: 1, baselined: [], known: {}, events: [], lastTickAt: null, indexFingerprint: null, accountErrors: {} };
}

/** Klucz złączenia grupy (z podstawy i ofert). */
export function groupKey(g: AuditGroup): string {
  const first = g.basis[0];
  let key = "";
  if (first === "ean" || first === "set" || first === "variant") key = `ean:${auditEanKey(g.ean) ?? ""}`;
  else if (first === "product") key = `pid:${g.offers.find((o) => o.pid)?.pid ?? ""}`;
  else if (first === "signature") key = `sig:${g.offers.map((o) => signatureKey(o.ext)).find(Boolean) ?? ""}`;
  else key = `th:${g.offers.find((o) => o.th)?.th ?? ""}`;
  return `${g.accountId}|${g.kind}|${key}`;
}

function toWatchOffer(o: AuditRow): DupWatchOffer {
  return { id: o.id, t: o.t, s: o.s, ext: o.ext };
}

export interface DiffResult {
  state: DupWatchState;
  /** Zdarzenia dodane w tym kroku. */
  added: DupWatchEvent[];
}

const accountOf = (key: string) => key.slice(0, key.indexOf("|"));

/**
 * Porównanie bieżących grup ze stanem. `copied` = numery ofert z dziennika kopii (02).
 * `ready` = konta z pełnym i odczytanym indeksem; grupy pozostałych kont są pomijane,
 * a ich stan przenoszony bez zmian (błąd odczytu ani budowa indeksu nie mogą udawać
 * „zniknięcia” ani „nowych” dubli). Konto gotowe po raz pierwszy dostaje punkt startu.
 * Nie mutuje wejścia.
 */
export function diffGroups(
  prev: DupWatchState,
  groups: readonly AuditGroup[],
  now: number,
  copied: ReadonlySet<string> = new Set(),
  ready?: ReadonlySet<string>,
): DiffResult {
  const isReady = (accountId: string) => !ready || ready.has(accountId);
  const baselined = new Set(prev.baselined);
  const known: Record<string, string[]> = {};
  for (const [key, members] of Object.entries(prev.known)) {
    if (!isReady(accountOf(key))) known[key] = members;
  }
  const added: DupWatchEvent[] = [];
  const current = new Set<string>();

  for (const g of groups) {
    if (!isReady(g.accountId)) continue;
    const key = groupKey(g);
    const members = g.offers.map((o) => o.id).sort();
    current.add(key);
    known[key] = members;
    if (!baselined.has(g.accountId)) continue;
    const before = new Set(prev.known[key] ?? []);
    const fresh = members.filter((id) => !before.has(id));
    if (fresh.length === 0) continue;
    // Grupa nowa: nie wiemy, która oferta przyszła ostatnia — wszystkie są „nowe”,
    // a o kolejności rozstrzygnie data utworzenia z odczytu (`attachDetails`).
    added.push({
      id: `${key}@${now}`,
      groupKey: key,
      accountId: g.accountId,
      accountLabel: g.accountLabel,
      kind: g.kind,
      basis: g.basis,
      ean: g.ean,
      detectedAt: now,
      offers: g.offers.map(toWatchOffer),
      newOfferIds: fresh,
      source: fresh.some((id) => copied.has(id)) ? "ofertator" : "external",
      acknowledged: false,
    });
  }

  const events = [...added, ...prev.events].map((e) =>
    e.resolvedAt || current.has(e.groupKey) || !isReady(e.accountId) ? e : { ...e, resolvedAt: now },
  );
  const readyNow = ready ? [...ready] : [...new Set(groups.map((g) => g.accountId))];
  return {
    state: {
      ...prev,
      baselined: [...new Set([...prev.baselined, ...readyNow])].sort(),
      known,
      events: trimEvents(events),
      lastTickAt: now,
    },
    added,
  };
}

/** Pułap zdarzeń: najpierw wypadają przejrzane i rozwiązane, potem najstarsze. */
export function trimEvents(events: DupWatchEvent[], max = DUP_WATCH_MAX_EVENTS): DupWatchEvent[] {
  if (events.length <= max) return events;
  const keep = new Set(events.filter((e) => !e.acknowledged && !e.resolvedAt).slice(0, max).map((e) => e.id));
  for (const e of events) {
    if (keep.size >= max) break;
    keep.add(e.id);
  }
  return events.filter((e) => keep.has(e.id));
}

/** Dopisuje daty utworzenia i sygnatury z odczytu; nowe oferty = najpóźniej utworzone, gdy grupa była nowa. */
export function attachDetails(events: DupWatchEvent[], details: ReadonlyMap<string, OfferDetail>): DupWatchEvent[] {
  return events.map((e) => {
    const offers = e.offers.map((o) => {
      const d = details.get(o.id);
      return d ? { ...o, createdAt: d.createdAt, ext: d.ext } : o;
    });
    let newOfferIds = e.newOfferIds;
    if (newOfferIds.length === offers.length && offers.length > 1) {
      const dated = offers.filter((o) => o.createdAt && Number.isFinite(Date.parse(o.createdAt)));
      if (dated.length === offers.length) {
        const oldest = Math.min(...dated.map((o) => Date.parse(o.createdAt as string)));
        newOfferIds = offers.filter((o) => Date.parse(o.createdAt as string) > oldest).map((o) => o.id);
      }
    }
    return { ...e, offers, newOfferIds };
  });
}

/** Oznacza zdarzenia jako przejrzane (`ids` albo wszystkie). */
export function acknowledge(state: DupWatchState, ids: readonly string[] | "all"): DupWatchState {
  const set = ids === "all" ? null : new Set(ids);
  return { ...state, events: state.events.map((e) => (set === null || set.has(e.id) ? { ...e, acknowledged: true } : e)) };
}

/** Licznik w menu: nieprzejrzane i wciąż istniejące. */
export function pendingCount(state: Pick<DupWatchState, "events">): number {
  return state.events.filter((e) => !e.acknowledged && !e.resolvedAt).length;
}
