/**
 * Duplikaty ofert — PODPOWIEDŹ, którą ofertę w grupie zamknąć (21.10, decyzja D-28).
 *
 * Użytkownik 21.10: „niech ofertator od razu zaznacza ofertę mniej atrakcyjną
 * checkboxem, żebym mógł jednym kliknięciem to usunąć”. To zastępuje D-7/D-12
 * (nic nie zaznaczone z góry) — ale tylko tam, gdzie wybór jest jednoznaczny.
 *
 * Reguła (wybrana przez użytkownika): zostaje oferta z najlepszymi wynikami,
 * porównywanymi KOLEJNO — sprzedane → wizyty → obserwujący. Reszta grupy jest
 * podpowiadana do zamknięcia.
 *
 * 🔴 Bez podpowiedzi (nic nie zaznaczamy), gdy:
 *  - grupa jest „DO WERYFIKACJI” (zestaw/gratis, sprzeczny wariant, wiele EAN-ów — D-29),
 *  - którejkolwiek ofercie brakuje danych handlowych — „najlepsza” policzona
 *    z niepełnych danych wskazałaby złą ofertę,
 *  - najlepsze oferty remisują na wszystkich trzech liczbach — wybór byłby losowy.
 * Nigdy nie podpowiadamy zamknięcia CAŁEJ grupy — jedna oferta zawsze zostaje.
 *
 * CZYSTY moduł: bez sieci, bez AI (testy: `tests/dedup-logic.test.js`).
 */
import type { DuplicateGroup, DuplicateOffer } from "@/types";

export type GroupSuggestion =
  | {
      kind: "suggest";
      /** Oferta, która zostaje. */
      keepId: string;
      /** Oferty podpowiedziane do zamknięcia, z uzasadnieniem po polsku. */
      end: Array<{ offerId: string; reason: string }>;
    }
  | { kind: "none"; why: string };

const METRICS = [
  { key: "sold30d", label: "sprzedane" },
  { key: "visitsCount", label: "wizyty" },
  { key: "watchersCount", label: "obserwujący" },
] as const;

type MetricKey = (typeof METRICS)[number]["key"];

const value = (o: DuplicateOffer, k: MetricKey): number | undefined => {
  const v = o[k];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};

/** Ujemne = `a` lepsza (wyżej w rankingu). */
function compareOffers(a: DuplicateOffer, b: DuplicateOffer): number {
  for (const m of METRICS) {
    const d = (value(b, m.key) ?? 0) - (value(a, m.key) ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** „sprzedane: 0 (zostaje: 3)” — pierwsza liczba, na której oferta przegrywa. */
function lossReason(o: DuplicateOffer, keep: DuplicateOffer): string {
  for (const m of METRICS) {
    const mine = value(o, m.key) ?? 0;
    const theirs = value(keep, m.key) ?? 0;
    if (mine !== theirs) return `${m.label}: ${mine} (zostaje oferta z ${theirs})`;
  }
  return "wyniki takie same jak oferty, która zostaje";
}

export function suggestInGroup(group: DuplicateGroup): GroupSuggestion {
  if (group.status !== "DUPLIKAT") {
    return { kind: "none", why: "grupa do weryfikacji — wybierz ofertę ręcznie" };
  }
  if (group.hasSet || group.offers.some((o) => o.kind === "ZESTAW")) {
    return { kind: "none", why: "w grupie jest zestaw — wybierz ofertę ręcznie" };
  }
  if (group.offers.length < 2) return { kind: "none", why: "w grupie jest jedna oferta" };
  const missing = group.offers.filter((o) => METRICS.some((m) => value(o, m.key) === undefined));
  if (missing.length > 0) {
    return {
      kind: "none",
      why: `brak danych sprzedażowych dla ${missing.length === 1 ? "1 oferty" : `${missing.length} ofert`} — wybierz ręcznie`,
    };
  }
  // Sortowanie stabilne: przy tej samej punktacji zostaje kolejność z raportu.
  const ranked = [...group.offers].sort(compareOffers);
  const [keep, second] = ranked;
  if (compareOffers(keep, second) === 0) {
    return {
      kind: "none",
      why: "najlepsze oferty mają takie same wyniki (sprzedane, wizyty, obserwujący) — wybierz ręcznie",
    };
  }
  return {
    kind: "suggest",
    keepId: keep.offerId,
    end: ranked.slice(1).map((o) => ({ offerId: o.offerId, reason: lossReason(o, keep) })),
  };
}

export interface SuggestionSummary {
  /** Grupa → podpowiedź (także „brak podpowiedzi” z powodem). */
  byGroup: Map<string, GroupSuggestion>;
  /** ID ofert podpowiedzianych do zamknięcia, w kolejności grup z raportu. */
  endIds: string[];
  /** Ile grup dostało podpowiedź. */
  suggestedGroups: number;
}

export function suggestOffersToEnd(groups: DuplicateGroup[]): SuggestionSummary {
  const byGroup = new Map<string, GroupSuggestion>();
  const endIds: string[] = [];
  let suggestedGroups = 0;
  for (const g of groups) {
    const s = suggestInGroup(g);
    byGroup.set(g.key, s);
    if (s.kind === "suggest") {
      suggestedGroups += 1;
      for (const e of s.end) endIds.push(e.offerId);
    }
  }
  return { byGroup, endIds, suggestedGroups };
}

/**
 * Dzieli zaznaczone oferty na paczki po najwyżej `max` (limit serwera na jedno
 * żądanie), NIE rozcinając grup. Od D-29 (29.10) UI nie wysyła paczek — pierwsza
 * paczka służy do „zostaw zaznaczone pierwsze 200”, gdy zaznaczenie przekracza limit.
 * Zasada nierozcinania: serwer sprawdza blokadę „cała grupa” w obrębie
 * żądania, więc grupa rozcięta między paczki nie zostałaby rozpoznana jako cała.
 * Grupa, która sama ma więcej niż `max` zaznaczonych ofert, jest dzielona
 * (blokadę całej grupy sprawdza wtedy już tylko okno potwierdzenia).
 * Kolejność: grupy w kolejności raportu, pierwsza pasująca paczka.
 */
export function planEndBatches(selectedIds: string[], groups: DuplicateGroup[], max: number): string[][] {
  if (max < 1) throw new Error("max musi być ≥ 1");
  const wanted = new Set(selectedIds);
  const seen = new Set<string>();
  const units: string[][] = [];
  for (const g of groups) {
    const ids = g.offers.map((o) => o.offerId).filter((id) => wanted.has(id) && !seen.has(id));
    ids.forEach((id) => seen.add(id));
    for (let i = 0; i < ids.length; i += max) units.push(ids.slice(i, i + max));
  }
  // Oferty spoza raportu (nie powinno się zdarzyć) — osobno, żeby nic nie zginęło.
  const rest = selectedIds.filter((id) => !seen.has(id));
  for (let i = 0; i < rest.length; i += max) units.push(rest.slice(i, i + max));

  const batches: string[][] = [];
  for (const u of units) {
    const target = batches.find((b) => b.length + u.length <= max);
    if (target) target.push(...u);
    else batches.push([...u]);
  }
  return batches;
}
