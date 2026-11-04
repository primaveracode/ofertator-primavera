/**
 * Duplikaty ofert — PODPOWIEDŹ, którą ofertę w grupie zamknąć (D-28 z 21.10, kryteria D-30 z 04.11).
 *
 * Użytkownik 21.10: „niech ofertator od razu zaznacza ofertę mniej atrakcyjną
 * checkboxem, żebym mógł jednym kliknięciem to usunąć”. To zastępuje D-7/D-12
 * (nic nie zaznaczone z góry) — ale tylko tam, gdzie wybór jest jednoznaczny.
 *
 * Reguła (D-30, wybrana przez użytkownika 04.11): zostaje oferta, która wygrywa
 * porównanie kryteriów z `config/dedup-keeper.ts` KOLEJNO — sprzedane →
 * obserwujący → promowanie → wizyty → starsza. Reszta grupy jest podpowiadana
 * do zamknięcia.
 *
 * 🔴 Bez podpowiedzi (nic nie zaznaczamy), gdy:
 *  - grupa jest „DO WERYFIKACJI” (zestaw/gratis, sprzeczny wariant, wiele EAN-ów — D-29),
 *  - porównanie dochodzi do kryterium, którego którejś z porównywanych ofert brakuje
 *    — „najlepsza” policzona z niepełnych danych wskazałaby złą ofertę,
 *  - oferty remisują na wszystkich kryteriach — wybór byłby losowy,
 *  - zwycięzca nie jest na pewno aktywny (ACTIVATING / brak statusu) — zostawić
 *    trzeba ofertę, która na pewno sprzedaje (audyt 30.10).
 * Nigdy nie podpowiadamy zamknięcia CAŁEJ grupy — jedna oferta zawsze zostaje.
 *
 * CZYSTY moduł: bez sieci, bez AI (testy: `tests/dedup-suggest.test.js`).
 */
import { KEEPER_CRITERIA, type KeeperCriterion } from "@/config/dedup-keeper";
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

const LABEL: Record<KeeperCriterion, string> = {
  sold30d: "sprzedane",
  watchersCount: "obserwujący",
  promoted: "promowanie",
  visitsCount: "wizyty",
  createdAt: "utworzona",
};

/** Wartość kryterium: WIĘKSZA = lepsza; `undefined` = brak danych. */
function value(o: DuplicateOffer, c: KeeperCriterion): number | undefined {
  if (c === "promoted") return typeof o.promoted === "boolean" ? (o.promoted ? 1 : 0) : undefined;
  if (c === "createdAt") {
    const t = o.createdAt ? Date.parse(o.createdAt) : NaN;
    return Number.isFinite(t) ? -t : undefined; // starsza = lepsza
  }
  const v = o[c];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function shown(o: DuplicateOffer, c: KeeperCriterion): string {
  if (c === "promoted") return o.promoted ? "tak" : "nie";
  if (c === "createdAt") return (o.createdAt ?? "").slice(0, 10);
  return String(value(o, c) ?? 0);
}

type Comparison =
  | { kind: "decided"; better: DuplicateOffer; worse: DuplicateOffer; by: KeeperCriterion }
  | { kind: "missing"; by: KeeperCriterion }
  | { kind: "tie" };

/** Porównanie dwóch ofert po kolejnych kryteriach (pierwsze rozróżniające rozstrzyga). */
function compare(a: DuplicateOffer, b: DuplicateOffer): Comparison {
  for (const c of KEEPER_CRITERIA) {
    const va = value(a, c);
    const vb = value(b, c);
    if (va === undefined || vb === undefined) return { kind: "missing", by: c };
    if (va !== vb) return va > vb ? { kind: "decided", better: a, worse: b, by: c } : { kind: "decided", better: b, worse: a, by: c };
  }
  return { kind: "tie" };
}

/** „obserwujący: 0 (zostaje oferta z 3)” — kryterium, na którym oferta przegrywa. */
function lossReason(o: DuplicateOffer, keep: DuplicateOffer): string {
  const r = compare(keep, o);
  if (r.kind !== "decided") return "wyniki takie same jak oferty, która zostaje";
  if (r.by === "createdAt") return `utworzona ${shown(o, r.by)} (zostaje starsza z ${shown(keep, r.by)})`;
  return `${LABEL[r.by]}: ${shown(o, r.by)} (zostaje oferta z ${shown(keep, r.by)})`;
}

export function suggestInGroup(group: DuplicateGroup): GroupSuggestion {
  if (group.status !== "DUPLIKAT") {
    return { kind: "none", why: "grupa do weryfikacji — wybierz ofertę ręcznie" };
  }
  if (group.hasSet || group.offers.some((o) => o.kind === "ZESTAW")) {
    return { kind: "none", why: "w grupie jest zestaw — wybierz ofertę ręcznie" };
  }
  if (group.offers.length < 2) return { kind: "none", why: "w grupie jest jedna oferta" };

  // Turniej: zwycięzca musi wygrać z KAŻDĄ ofertą grupy.
  let keep = group.offers[0];
  for (const o of group.offers.slice(1)) {
    const r = compare(keep, o);
    if (r.kind === "missing") {
      return { kind: "none", why: `brak danych „${LABEL[r.by]}” potrzebnych do wyboru — wybierz ręcznie` };
    }
    if (r.kind === "tie") {
      return { kind: "none", why: "najlepsze oferty mają takie same wyniki we wszystkich kryteriach — wybierz ręcznie" };
    }
    keep = r.better;
  }
  for (const o of group.offers) {
    if (o === keep) continue;
    const r = compare(keep, o);
    if (r.kind !== "decided" || r.better !== keep) {
      return { kind: "none", why: "nie da się jednoznacznie wskazać najlepszej oferty — wybierz ręcznie" };
    }
  }
  if (String(keep.status ?? "").toUpperCase() !== "ACTIVE") {
    return { kind: "none", why: "najlepsza oferta nie jest na pewno aktywna — wybierz ręcznie" };
  }
  return {
    kind: "suggest",
    keepId: keep.offerId,
    end: group.offers.filter((o) => o !== keep).map((o) => ({ offerId: o.offerId, reason: lossReason(o, keep) })),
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
