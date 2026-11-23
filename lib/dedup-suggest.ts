/**
 * Duplikaty ofert — PODPOWIEDŹ, którą ofertę zamknąć (D-28 z 21.10, kryteria D-30 z 04.11,
 * klastry D-32 z 23.11).
 *
 * Użytkownik 21.10: „niech ofertator od razu zaznacza ofertę mniej atrakcyjną
 * checkboxem, żebym mógł jednym kliknięciem to usunąć”. Tylko tam, gdzie wybór jest jednoznaczny.
 *
 * D-32: podpowiedź liczy się PER KLASTER pewnych dubli (`group.clusters` z `lib/dedup-detect.ts`),
 * nie per cała grupa EAN-u. W grupie „zestaw + dwa takie same pojedyncze produkty” zestaw zostaje
 * nietknięty (inny produkt), a z pary pojedynczych jedna dostaje podpowiedź zamknięcia.
 *
 * Reguła wyboru (D-30): zostaje oferta, która wygrywa porównanie kryteriów z
 * `config/dedup-keeper.ts` KOLEJNO — sprzedane → obserwujący → promowanie → wizyty → starsza;
 * na końcu (D-32) niższy numer oferty = starsza oferta (numery Allegro rosną z czasem).
 *
 * Brak danych handlowych (sprzedane, obserwujący, promowanie, wizyty) zatrzymuje podpowiedź —
 * „najlepsza” policzona z niepełnych danych mogłaby zamknąć ofertę, która sprzedaje albo jest
 * opłacona promowaniem. Wyjątek: data utworzenia, której nie ma żadna oferta klastra, jest
 * pomijana — wtedy rozstrzyga numer oferty (oba mówią to samo: „starsza zostaje”).
 *
 * 🔴 Bez podpowiedzi dla klastra, gdy zwycięzca nie jest na pewno aktywny (ACTIVATING / brak
 * statusu) — zostać musi oferta, która na pewno sprzedaje (audyt 30.10).
 * Nigdy nie podpowiadamy zamknięcia CAŁEGO klastra — jedna oferta zawsze zostaje.
 * Oferty niepewne i „inny produkt” nigdy nie są podpowiadane.
 *
 * CZYSTY moduł: bez sieci, bez AI (testy: `tests/dedup-suggest.test.js`).
 */
import { KEEPER_CRITERIA, type KeeperCriterion } from "@/config/dedup-keeper";
import type { DuplicateGroup, DuplicateOffer } from "@/types";

export type GroupSuggestion =
  | {
      kind: "suggest";
      /** Oferty, które zostają (po jednej na klaster z podpowiedzią). */
      keepIds: string[];
      /** Oferty podpowiedziane do zamknięcia, z uzasadnieniem po polsku. */
      end: Array<{ offerId: string; reason: string }>;
      /** Klastry bez podpowiedzi (np. remis) — dlaczego. */
      skipped?: string[];
    }
  | { kind: "none"; why: string };

type Criterion = KeeperCriterion | "offerId";
const CRITERIA: readonly Criterion[] = [...KEEPER_CRITERIA, "offerId"];

const LABEL: Record<Criterion, string> = {
  sold30d: "sprzedane",
  watchersCount: "obserwujący",
  promoted: "promowanie",
  visitsCount: "wizyty",
  createdAt: "utworzona",
  offerId: "numer oferty",
};

/** Wartość kryterium: WIĘKSZA = lepsza; `undefined` = brak danych. */
function value(o: DuplicateOffer, c: Criterion): number | undefined {
  if (c === "promoted") return typeof o.promoted === "boolean" ? (o.promoted ? 1 : 0) : undefined;
  if (c === "createdAt") {
    const t = o.createdAt ? Date.parse(o.createdAt) : NaN;
    return Number.isFinite(t) ? -t : undefined; // starsza = lepsza
  }
  if (c === "offerId") {
    // Numer oferty Allegro rośnie z czasem → niższy = starsza oferta. Tylko same cyfry.
    return /^\d{1,20}$/.test(o.offerId) ? -Number(o.offerId) : undefined;
  }
  const v = o[c];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function shown(o: DuplicateOffer, c: Criterion): string {
  if (c === "promoted") return o.promoted ? "tak" : "nie";
  if (c === "createdAt") return (o.createdAt ?? "").slice(0, 10);
  if (c === "offerId") return o.offerId;
  return String(value(o, c) ?? 0);
}

type Comparison =
  | { kind: "decided"; better: DuplicateOffer; worse: DuplicateOffer; by: Criterion }
  | { kind: "missing"; by: Criterion }
  | { kind: "tie" };

/** Porównanie dwóch ofert po kolejnych kryteriach (pierwsze rozróżniające rozstrzyga). */
function compare(a: DuplicateOffer, b: DuplicateOffer, skip: ReadonlySet<Criterion>): Comparison {
  for (const c of CRITERIA) {
    if (skip.has(c)) continue;
    const va = value(a, c);
    const vb = value(b, c);
    if (va === undefined || vb === undefined) return { kind: "missing", by: c };
    if (va !== vb) return va > vb ? { kind: "decided", better: a, worse: b, by: c } : { kind: "decided", better: b, worse: a, by: c };
  }
  return { kind: "tie" };
}

/** „obserwujący: 0 (zostaje oferta z 3)” — kryterium, na którym oferta przegrywa. */
function lossReason(o: DuplicateOffer, keep: DuplicateOffer, skip: ReadonlySet<Criterion>): string {
  const r = compare(keep, o, skip);
  if (r.kind !== "decided") return "wyniki takie same jak oferty, która zostaje";
  if (r.by === "createdAt") return `utworzona ${shown(o, r.by)} (zostaje starsza z ${shown(keep, r.by)})`;
  if (r.by === "offerId") return `te same wyniki — zostaje starsza oferta ${keep.offerId} (niższy numer)`;
  return `${LABEL[r.by]}: ${shown(o, r.by)} (zostaje oferta z ${shown(keep, r.by)})`;
}

/** Podpowiedź dla jednego klastra pewnych dubli. */
export function suggestInCluster(
  offers: DuplicateOffer[],
): { kind: "suggest"; keepId: string; end: Array<{ offerId: string; reason: string }> } | { kind: "none"; why: string } {
  if (offers.length < 2) return { kind: "none", why: "w klastrze jest jedna oferta" };
  // Data utworzenia nieznana u WSZYSTKICH ofert — rozstrzyga numer oferty (ta sama informacja).
  const skip = new Set<Criterion>(
    (["createdAt"] as Criterion[]).filter((c) => offers.every((o) => value(o, c) === undefined)),
  );

  // Turniej: zwycięzca musi wygrać z KAŻDĄ ofertą klastra.
  let keep = offers[0];
  for (const o of offers.slice(1)) {
    const r = compare(keep, o, skip);
    if (r.kind === "missing") {
      return { kind: "none", why: `brak danych „${LABEL[r.by]}” potrzebnych do wyboru — wybierz ręcznie` };
    }
    if (r.kind === "tie") {
      return { kind: "none", why: "oferty mają takie same wyniki we wszystkich kryteriach — wybierz ręcznie" };
    }
    keep = r.better;
  }
  for (const o of offers) {
    if (o === keep) continue;
    const r = compare(keep, o, skip);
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
    end: offers.filter((o) => o !== keep).map((o) => ({ offerId: o.offerId, reason: lossReason(o, keep, skip) })),
  };
}

export function suggestInGroup(group: DuplicateGroup): GroupSuggestion {
  const clusters = group.clusters ?? [];
  if (clusters.length === 0) {
    return {
      kind: "none",
      why:
        group.status === "ROZNE"
          ? "różne produkty pod tym samym kodem — nic do zamknięcia"
          : "brak pewnych dubli — oferty niepewne sprawdź ręcznie albo oceną AI",
    };
  }
  const byId = new Map(group.offers.map((o) => [o.offerId, o]));
  const keepIds: string[] = [];
  const end: Array<{ offerId: string; reason: string }> = [];
  const skipped: string[] = [];
  for (const c of clusters) {
    const members = c.offerIds.map((id) => byId.get(id)).filter((o): o is DuplicateOffer => Boolean(o));
    const s = suggestInCluster(members);
    if (s.kind === "suggest") {
      keepIds.push(s.keepId);
      end.push(...s.end);
    } else {
      skipped.push(clusters.length > 1 ? `${c.id}: ${s.why}` : s.why);
    }
  }
  if (keepIds.length === 0) return { kind: "none", why: skipped.join("; ") };
  return { kind: "suggest", keepIds, end, ...(skipped.length ? { skipped } : {}) };
}

export interface SuggestionSummary {
  /** Grupa → podpowiedź (także „brak podpowiedzi” z powodem). */
  byGroup: Map<string, GroupSuggestion>;
  /** ID ofert podpowiedzianych do zamknięcia, w kolejności grup z raportu. */
  endIds: string[];
  /** Ile grup dostało podpowiedź (choćby dla jednego klastra). */
  suggestedGroups: number;
  /** Ile grup ma pewne duble, ale bez podpowiedzi (remis, brak danych…). */
  unsuggestedCertainGroups: number;
}

export function suggestOffersToEnd(groups: DuplicateGroup[]): SuggestionSummary {
  const byGroup = new Map<string, GroupSuggestion>();
  const endIds: string[] = [];
  const seen = new Set<string>();
  let suggestedGroups = 0;
  let unsuggestedCertainGroups = 0;
  for (const g of groups) {
    const s = suggestInGroup(g);
    byGroup.set(g.key, s);
    if (s.kind === "suggest") {
      suggestedGroups += 1;
      for (const e of s.end) {
        if (seen.has(e.offerId)) continue;
        seen.add(e.offerId);
        endIds.push(e.offerId);
      }
    } else if ((g.clusters ?? []).length > 0) {
      unsuggestedCertainGroups += 1;
    }
  }
  return { byGroup, endIds, suggestedGroups, unsuggestedCertainGroups };
}

/**
 * Dlaczego podpowiedź NIE zaznacza oferty mimo słabszych wyników (D-33, 23.11.2026):
 * `allowlist` — oferta albo jej EAN jest na liście wyjątków (serwer i tak by jej nie zamknął);
 * `skipped` — serwer pominął ją przy ostatnim zamykaniu (do następnego skanu — inaczej
 * „Zaznacz podpowiedzi” zaznaczałoby ją w kółko, a każde zamknięcie kończyło tą samą odmową).
 */
export type SuggestionExclusionReason = "allowlist" | "skipped";

/** Oferty raportu wyłączone z podpowiedzi. Lista wyjątków ma pierwszeństwo przed pominięciem. */
export function collectExclusions(
  groups: DuplicateGroup[],
  opts: {
    allowOfferIds?: ReadonlySet<string>;
    /** Klucze GTIN-14 z listy wyjątków (jak `normalizeEan().key`). */
    allowEanKeys?: ReadonlySet<string>;
    skippedIds?: Iterable<string>;
    /** Klucz GTIN-14 EAN-u oferty albo `null` (wstrzykiwane — moduł zostaje bez zależności). */
    eanKeyOf: (ean: string) => string | null;
  },
): Map<string, SuggestionExclusionReason> {
  const out = new Map<string, SuggestionExclusionReason>();
  const skipped = new Set(opts.skippedIds ?? []);
  for (const g of groups) {
    for (const o of g.offers) {
      if (out.has(o.offerId)) continue;
      const key = o.ean ? opts.eanKeyOf(o.ean) : null;
      if (opts.allowOfferIds?.has(o.offerId) || (key && opts.allowEanKeys?.has(key))) out.set(o.offerId, "allowlist");
      else if (skipped.has(o.offerId)) out.set(o.offerId, "skipped");
    }
  }
  return out;
}

/** Podsumowanie podpowiedzi bez ofert wyłączonych (`collectExclusions`). Oferty, które zostają, bez zmian. */
export function withoutExcluded(
  summary: SuggestionSummary,
  excluded: ReadonlyMap<string, SuggestionExclusionReason>,
): SuggestionSummary {
  if (excluded.size === 0) return summary;
  let suggestedGroups = 0;
  for (const s of summary.byGroup.values()) {
    if (s.kind === "suggest" && s.end.some((e) => !excluded.has(e.offerId))) suggestedGroups += 1;
  }
  return {
    ...summary,
    endIds: summary.endIds.filter((id) => !excluded.has(id)),
    suggestedGroups,
  };
}

/**
 * Zaznaczone oferty, które podpowiedź właśnie WYCOFAŁA (były w `prev`, nie ma ich w `next`) —
 * np. po ocenie AI („inny produkt”), po zmianie zwycięzcy w produkcie albo po dodaniu do listy
 * wyjątków. Takie zaznaczenie nie jest już przesłanką dubla, więc ekran je zdejmuje (D-33).
 * Oferty zaznaczone ręcznie (nigdy niepodpowiedziane) zostają nietknięte.
 */
export function withdrawnSelection(
  selected: ReadonlySet<string>,
  prev: Iterable<string>,
  next: Iterable<string>,
): string[] {
  const now = new Set(next);
  const out: string[] = [];
  for (const id of prev) if (!now.has(id) && selected.has(id)) out.push(id);
  return out;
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
