/**
 * Wyszukiwanie w indeksie „Zmiany zdjęć po EAN" — CZYSTA logika (bez sieci,
 * bez magazynu). Testy: `tests/ean-search.test.js`.
 *
 *  - po ofercie/linku: wszystkie oferty z tym samym EAN-em na wszystkich kontach;
 *    gdy EAN-u brak — dopasowanie po ID produktu z katalogu, potem po sygnaturze,
 *    pokazywane OSOBNO jako „prawdopodobnie ten sam produkt — sprawdź",
 *  - po linii produktów: fraza (+ opcjonalnie marka), wyniki pogrupowane po EAN.
 *
 * 🔴 Fałszywe dopasowanie jest tu groźniejsze niż brak dopasowania: w etapie 4
 * zdjęcie trafi do wszystkich wybranych ofert. Dlatego „pewne" = wyłącznie ten
 * sam poprawny EAN; reszta zawsze z ostrzeżeniem i do ręcznej decyzji.
 */
import { searchText, type EanIndexRow } from "@/lib/ean-index";

// ---- Numer albo link oferty ------------------------------------------------------

export type OfferRefResult =
  | { ok: true; offerId: string }
  | { ok: false; reason: string };

/**
 * Numer oferty z tego, co wkleił użytkownik: sam numer, link `allegro.pl/oferta/
 * …-14000639513`, link z `?offerId=…` (np. strona karty produktu), link
 * `allegro.pl/i…` albo `/moje-allegro/…/{id}`. Zapis wykładniczy Excela
 * (`1,4E+10`) jest ODRZUCANY — z niego nie da się odtworzyć numeru.
 */
export function parseOfferRef(input: string): OfferRefResult {
  const text = String(input ?? "").trim();
  if (!text) return { ok: false, reason: "Wpisz numer oferty albo wklej link do aukcji." };
  if (/\d[.,]\d+e\+?\d+/i.test(text)) {
    return {
      ok: false,
      reason: "To zapis wykładniczy z Excela (np. 1,4E+10) — z niego nie da się odczytać numeru. Skopiuj numer jako tekst.",
    };
  }
  const q = text.match(/[?&]offerId=(\d{8,})/i);
  if (q) return { ok: true, offerId: q[1] };
  const noQuery = text.split(/[?#]/)[0];
  const runs = noQuery.match(/\d{8,}/g);
  if (runs && runs.length > 0) return { ok: true, offerId: runs[runs.length - 1] };
  // Separator tysięcy („14 000 639 513", „14.000.639.513").
  const grouped = text.replace(/[\s. ]/g, "");
  if (/^\d{8,}$/.test(grouped)) return { ok: true, offerId: grouped };
  return { ok: false, reason: "Nie znaleziono numeru oferty (oczekiwano co najmniej 8 cyfr)." };
}

// ---- Klucze i obrazy ------------------------------------------------------------------

/** Klucz porównania GTIN: cyfry dopełnione do 14 (EAN-13 i UPC-12 tego samego produktu się zgadzają). */
export function eanKey(ean: string | null | undefined): string | null {
  const d = String(ean ?? "").replace(/\D/g, "");
  return d ? d.padStart(14, "0") : null;
}

/** Adres miniatury z identyfikatora zdjęcia z indeksu (`112d07/4715ad…`). */
export function thumbUrl(th: string | null | undefined, size = 128): string | null {
  if (!th) return null;
  if (th.startsWith("http")) return th;
  return `https://a.allegroimg.com/s${size}/${th}`;
}

/** Wiersz indeksu z kontem — jednostka wyników wyszukiwania. */
export interface IndexedOffer extends EanIndexRow {
  accountId: string;
  accountLabel: string;
}

export interface ImageSet {
  /** Odcisk galerii. */
  fp: string;
  /** Litera zestawu: A = najczęstszy. */
  label: string;
  count: number;
}

/**
 * Zestawy zdjęć w grupie ofert: A = najczęstszy (remis → pierwszy napotkany).
 * Oferta spoza zestawu A ma INNE zdjęcia niż większość — tam zwykle są nieaktualne.
 */
export function imageSets(offers: readonly { fp: string }[]): ImageSet[] {
  const counts = new Map<string, number>();
  for (const o of offers) counts.set(o.fp, (counts.get(o.fp) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return sorted.map(([fp, count], i) => ({ fp, count, label: setLabel(i) }));
}

function setLabel(i: number): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return i < A.length ? A[i] : `Z${i - A.length + 1}`;
}

// ---- Po ofercie -------------------------------------------------------------------------

/** Dane oferty źródłowej (świeżo z Allegro albo z indeksu). */
export interface SourceOffer {
  accountId: string;
  id: string;
  ean: string | null;
  pid: string | null;
  ext: string | null;
}

export type ProbableReason = "product" | "signature";

export interface RelatedResult {
  /** Jak dopasowano pewne wyniki: po EAN-ie albo brak (źródło bez EAN-u). */
  matchBy: "ean" | "none";
  /** Ten sam poprawny EAN (łącznie z ofertą źródłową, jeśli jest w indeksie). */
  same: IndexedOffer[];
  /** Bez EAN-u w indeksie, ale ten sam produkt z katalogu albo ta sama sygnatura. */
  probable: Array<IndexedOffer & { reason: ProbableReason }>;
}

const byAccountThenId = (a: IndexedOffer, b: IndexedOffer) =>
  a.accountLabel.localeCompare(b.accountLabel, "pl") || a.id.localeCompare(b.id);

/**
 * Oferty powiązane z ofertą źródłową.
 *
 * „Prawdopodobne" biorą się WYŁĄCZNIE z ofert BEZ poprawnego EAN-u — oferta
 * z innym poprawnym EAN-em to inny produkt (np. inny odcień tej samej linii,
 * który dzieli kartę katalogową albo sygnaturę), nawet jeśli produkt w katalogu
 * jest wspólny. Sygnatura porównywana bez wielkości liter i odstępów — tylko gdy
 * ma co najmniej 3 znaki (krótkie „1", „A" pasowałyby przypadkiem).
 */
export function findRelated(source: SourceOffer, rows: readonly IndexedOffer[]): RelatedResult {
  const key = eanKey(source.ean);
  const same: IndexedOffer[] = [];
  const probable: Array<IndexedOffer & { reason: ProbableReason }> = [];
  const extNorm = (v: string | null) => String(v ?? "").replace(/\s+/g, "").toLowerCase();
  const sourceExt = extNorm(source.ext);
  const useExt = sourceExt.length >= 3;

  for (const r of rows) {
    const rk = eanKey(r.ean);
    if (key && rk === key) {
      same.push(r);
      continue;
    }
    if (rk) continue; // inny poprawny EAN = inny produkt
    // Źródło bez EAN-u w indeksie nie jest „prawdopodobnym" samego siebie —
    // wołający pokazuje je osobno (świeży odczyt z Allegro).
    if (r.accountId === source.accountId && r.id === source.id) continue;
    if (source.pid && r.pid && r.pid === source.pid) probable.push({ ...r, reason: "product" });
    else if (useExt && extNorm(r.ext) === sourceExt) probable.push({ ...r, reason: "signature" });
  }
  same.sort(byAccountThenId);
  probable.sort((a, b) => (a.reason === b.reason ? byAccountThenId(a, b) : a.reason === "product" ? -1 : 1));
  return { matchBy: key ? "ean" : "none", same, probable };
}

// ---- Po linii ------------------------------------------------------------------------------

export interface LineQuery {
  phrase: string;
  brand?: string;
}

/** Tokeny frazy po normalizacji (małe litery, bez ogonków). */
export function queryTokens(phrase: string): string[] {
  return searchText(phrase).split(" ").filter(Boolean);
}

/**
 * Czy oferta pasuje do frazy: KAŻDY token frazy jest początkiem któregoś słowa
 * z tytułu, marki albo linii. Początek słowa, a nie dowolny fragment — inaczej
 * „lip" trafiałoby w „flip", a „pout" w „spout". (Początek wystarcza, więc
 * „ess" znajdzie „Essence"; ceną jest „red" → „redukcja".)
 */
export function matchesLine(row: Pick<EanIndexRow, "t" | "brand" | "line">, tokens: readonly string[], brandTokens: readonly string[] = []): boolean {
  if (tokens.length === 0 && brandTokens.length === 0) return false;
  const words = searchText(`${row.t} ${row.brand ?? ""} ${row.line ?? ""}`).split(" ");
  const hasPrefix = (tok: string) => words.some((w) => w.startsWith(tok));
  if (!tokens.every(hasPrefix)) return false;
  if (brandTokens.length > 0) {
    // Marka: z parametru, a gdy oferta go nie ma — z tytułu.
    const brandWords = row.brand ? searchText(row.brand).split(" ") : words;
    if (!brandTokens.every((tok) => brandWords.some((w) => w.startsWith(tok)))) return false;
  }
  return true;
}

export interface LineGroup {
  /** Klucz grupy: `ean:…`, `pid:…` (brak EAN-u, wspólny produkt) albo `none:{oferta}`. */
  key: string;
  ean: string | null;
  /** Gdy brak EAN-u — skąd grupa. */
  kind: "ean" | "product" | "none";
  /** Nazwa wariantu do pokazania: najczęstszy odcień albo najkrótszy tytuł. */
  label: string;
  offers: IndexedOffer[];
  accounts: number;
  sets: ImageSet[];
  /** W grupie są co najmniej dwa różne zestawy zdjęć. */
  mixedImages: boolean;
}

function groupLabel(offers: readonly IndexedOffer[]): string {
  const shades = new Map<string, number>();
  for (const o of offers) if (o.shade) shades.set(o.shade, (shades.get(o.shade) ?? 0) + 1);
  const topShade = [...shades.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const shortest = [...offers].sort((a, b) => a.t.length - b.t.length)[0]?.t ?? "";
  return topShade ? `${topShade} — ${shortest}` : shortest;
}

/**
 * Grupuje oferty po EAN-ie. Oferty bez EAN-u: po wspólnym produkcie z katalogu,
 * a gdy i tego brak — każda osobno (nie zgadujemy, że to ten sam wariant).
 * Kolejność grup: najwięcej ofert, potem etykieta.
 */
export function groupByEan(offers: readonly IndexedOffer[]): LineGroup[] {
  const map = new Map<string, { kind: LineGroup["kind"]; ean: string | null; offers: IndexedOffer[] }>();
  for (const o of offers) {
    const k = eanKey(o.ean);
    const key = k ? `ean:${k}` : o.pid ? `pid:${o.pid}` : `none:${o.accountId}:${o.id}`;
    let g = map.get(key);
    if (!g) map.set(key, (g = { kind: k ? "ean" : o.pid ? "product" : "none", ean: k ? o.ean : null, offers: [] }));
    g.offers.push(o);
  }
  const groups: LineGroup[] = [];
  for (const [key, g] of map) {
    g.offers.sort(byAccountThenId);
    const sets = imageSets(g.offers);
    groups.push({
      key,
      ean: g.ean,
      kind: g.kind,
      label: groupLabel(g.offers),
      offers: g.offers,
      accounts: new Set(g.offers.map((o) => o.accountId)).size,
      sets,
      mixedImages: sets.length > 1,
    });
  }
  groups.sort((a, b) => b.offers.length - a.offers.length || a.label.localeCompare(b.label, "pl"));
  return groups;
}

/** Ile ofert najwyżej zwraca wyszukiwanie linii — powyżej: komunikat „zawęź frazę". */
export const LINE_SEARCH_MAX_OFFERS = 1500;

export interface LineSearchResult {
  groups: LineGroup[];
  /** Wszystkich pasujących ofert (także ponad limitem). */
  total: number;
  truncated: boolean;
}

export function searchLine(rows: readonly IndexedOffer[], q: LineQuery, max = LINE_SEARCH_MAX_OFFERS): LineSearchResult {
  const tokens = queryTokens(q.phrase);
  const brandTokens = queryTokens(q.brand ?? "");
  const hits = rows.filter((r) => matchesLine(r, tokens, brandTokens));
  const truncated = hits.length > max;
  // Przy przekroczeniu limitu NIE zwracamy części grup — pół wyniku wyglądałoby
  // jak komplet (warianty z pominiętymi ofertami pokazałyby za mało kont).
  return { groups: truncated ? [] : groupByEan(hits), total: hits.length, truncated };
}

// ---- Filtry widoku (klient) ------------------------------------------------------------------

export interface GroupFilter {
  accountIds?: readonly string[];
  statuses?: readonly string[];
  onlyMixed?: boolean;
}

/**
 * Filtr grup w widoku: konto i status zawężają OFERTY w grupie (grupa bez ofert
 * znika); „tylko różniące się zdjęcia" patrzy na zestawy PO zawężeniu.
 */
export function filterGroups(groups: readonly LineGroup[], f: GroupFilter): LineGroup[] {
  const acc = f.accountIds && f.accountIds.length > 0 ? new Set(f.accountIds) : null;
  const st = f.statuses && f.statuses.length > 0 ? new Set(f.statuses) : null;
  const out: LineGroup[] = [];
  for (const g of groups) {
    const offers = g.offers.filter((o) => (!acc || acc.has(o.accountId)) && (!st || st.has(o.s)));
    if (offers.length === 0) continue;
    const sets = offers.length === g.offers.length ? g.sets : imageSets(offers);
    const mixed = sets.length > 1;
    if (f.onlyMixed && !mixed) continue;
    out.push(
      offers.length === g.offers.length
        ? g
        : { ...g, offers, sets, mixedImages: mixed, accounts: new Set(offers.map((o) => o.accountId)).size },
    );
  }
  return out;
}
