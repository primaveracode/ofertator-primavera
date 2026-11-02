/**
 * Indeks ofert do „Zmiany zdjęć po EAN" — CZYSTA logika (bez sieci, bez AI,
 * bez magazynu). Testy: `tests/ean-index.test.js`.
 *
 * Po co indeks: Allegro NIE wyszukuje ofert sprzedawcy po EAN ani po ID produktu
 * (`GET /sale/offers` nie zwraca ani nie filtruje tych pól — patrz
 * `docs/EAN_PHOTO_UPDATE.md` §2.2). EAN jest wyłącznie w pełnej ofercie
 * (`GET /sale/product-offers/{id}`), więc „wszystkie oferty z tym EAN-em na
 * wszystkich kontach" wymaga własnego indeksu budowanego w tle.
 *
 * 🔴 Indeks NIGDY nie jest źródłem prawdy dla zapisu — przed każdą zmianą zdjęć
 * oferta jest czytana na żywo z API.
 */
import { foldText, normalizeEan } from "@/lib/dedup-detect";
import { allParameterValues, collectEanCandidates, type RawParameter } from "@/lib/offer-gtin";

/** Zmiana kształtu rekordu = pełna przebudowa indeksu. */
export const EAN_INDEX_VERSION = 1;

/** Statusy objęte indeksem (decyzja 4.3 A): bez ENDED — klient ich nie widzi. */
export const INDEXED_STATUSES = ["ACTIVE", "ACTIVATING", "INACTIVE"] as const;

/** Liczba kubełków wierszy na konto (klucze `ean-idx.b.{konto}.{k}`). */
export const EAN_INDEX_BUCKETS = 64;

/** Pełny rekord oferty — klucz `ean-idx.o.{konto}.{oferta}`. */
export interface EanIndexRecord {
  /** ID konta Allegro. */
  a: string;
  id: string;
  /** Tytuł oferty. */
  t: string;
  /** publication.status */
  s: string;
  /** EAN po normalizacji (cyfra kontrolna poprawna) albo null. */
  ean: string | null;
  /** Surowa wartość, gdy nie przeszła normalizacji (do diagnostyki). */
  eanRaw: string | null;
  /** Ile kodów niósł parametr GTIN (>1 = komplet / wiele EAN-ów). */
  eanCount: number;
  /** ID produktu z katalogu Allegro (pierwszy wpis productSet). */
  pid: string | null;
  /** Sygnatura sprzedawcy (external.id). */
  ext: string | null;
  brand: string | null;
  /** Linia / seria / kolekcja, jeśli oferta lub produkt ma taki parametr. */
  line: string | null;
  /** Odcień / kolor (wariant). */
  shade: string | null;
  cat: string | null;
  /**
   * Wznawianie oferty (`publication.republish`, zakładka „Oferty z wznawianiem").
   * `null` = Allegro nie podało pola (nie wiadomo — NIE znaczy „wyłączone").
   */
  rp: boolean | null;
  /** Zdjęcia OFERTY (pole `images`), w kolejności — pierwsze = miniatura. */
  imgs: string[];
  /** Ile zdjęć z karty produktu doklejono do galerii (`productSet[].product.images`). */
  catImgs: number;
  /** Odcisk listy zdjęć (kolejność ma znaczenie). */
  fp: string;
  /** Kiedy rekord odczytano z Allegro (epoch ms). */
  at: number;
  v: number;
}

/** Zwarty wiersz do wyszukiwania — w kubełkach `ean-idx.b.{konto}.{k}`. */
export interface EanIndexRow {
  id: string;
  t: string;
  s: string;
  ean: string | null;
  pid: string | null;
  ext: string | null;
  brand: string | null;
  line: string | null;
  shade: string | null;
  /** Identyfikator pierwszego zdjęcia (miniatura), bez wariantu rozmiaru. */
  th: string | null;
  /** Liczba zdjęć oferty. */
  n: number;
  /**
   * Wznawianie (`publication.republish`). Brak pola = wiersz sprzed 02.11.2026,
   * jeszcze niesprawdzony — dosprawdza go `syncAccountStep` z `checkRepublish`.
   */
  rp?: boolean | null;
  fp: string;
  at: number;
  /**
   * Odcisk całej treści rekordu bez `at` (`recordHash`, pakiet P5). Pozwala
   * pominąć zapis, gdy ponowny odczyt oferty nic nie zmienił. Starsze wiersze
   * go nie mają — taki wiersz raz zostanie zapisany i dostanie odcisk.
   */
  h?: string;
}

// ---- Zdjęcia -----------------------------------------------------------------

const ALLEGRO_IMG_RE = /^https?:\/\/[a-z0-9-]+\.allegroimg\.com\/(?:original|s\d+)\/([0-9a-f]+\/[0-9a-f]+)/i;

/**
 * Stały identyfikator zdjęcia Allegro: `112d07/4715ad…` — bez wariantu rozmiaru
 * (`original`, `s512`…) i bez „slugu" z nazwą. Ten sam plik w miniaturze listy
 * (`primaryImage`) i w galerii ma inny adres, ale ten sam identyfikator.
 * Adres spoza allegroimg → sam adres bez query i kotwicy.
 */
export function imageId(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  const m = raw.match(ALLEGRO_IMG_RE);
  if (m) return m[1].toLowerCase();
  return raw.split(/[?#]/)[0];
}

/** FNV-1a 32-bit ×2 (różne ziarna) — krótki, deterministyczny odcisk. */
function shortHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/**
 * Odcisk GALERII: identyfikatory zdjęć w kolejności. Dwie oferty z tym samym
 * odciskiem mają identyczne zdjęcia w identycznej kolejności — inny odcisk przy
 * tym samym EAN-ie = „zdjęcia się różnią" (do oznaczenia w wyszukiwaniu).
 */
export function galleryFingerprint(urls: readonly string[]): string {
  const ids = urls.map((u) => imageId(u)).filter((x): x is string => !!x);
  if (ids.length === 0) return "empty";
  return shortHash(ids.join("|"));
}

// ---- Parametry: marka, linia, odcień -------------------------------------------

const BRAND_NAME_RE = /^marka$/i;
// Koniec słowa przez `(?!\p{L})`, nie `\b` — `\b` w JS nie zna polskich liter
// („Odcień" kończy się na „ń", więc `\b` za nim nigdy nie pasuje).
const LINE_NAME_RE = /^(linia|seria|kolekcja|linia produkt[oó]w|nazwa linii|nazwa serii)(?!\p{L})/iu;
const SHADE_NAME_RE = /^(odcie[nń]|kolor|nazwa koloru|nazwa odcienia|numer odcienia|kolor producenta)(?!\p{L})/iu;

function allParams(raw: unknown): RawParameter[] {
  const o = raw as { parameters?: unknown; productSet?: unknown };
  const out: RawParameter[] = [];
  if (Array.isArray(o?.parameters)) out.push(...(o.parameters as RawParameter[]));
  if (Array.isArray(o?.productSet)) {
    for (const entry of o.productSet) {
      const params = (entry as { product?: { parameters?: unknown } })?.product?.parameters;
      if (Array.isArray(params)) out.push(...(params as RawParameter[]));
    }
  }
  return out;
}

/**
 * Pierwsza wartość parametru o nazwie pasującej do wzorca. Etykiety
 * (`valuesLabels`) mają pierwszeństwo — przy parametrach słownikowych `values`
 * bywają identyfikatorami, a do wyszukiwania potrzebny jest tekst.
 */
export function paramValue(raw: unknown, nameRe: RegExp): string | null {
  for (const p of allParams(raw)) {
    if (!nameRe.test(String(p?.name ?? "").trim())) continue;
    const labels = Array.isArray(p?.valuesLabels)
      ? (p.valuesLabels as unknown[]).map((v) => String(v ?? "").trim()).filter(Boolean)
      : [];
    const values = labels.length > 0 ? labels : allParameterValues(p);
    if (values.length > 0) return values.join(", ");
  }
  return null;
}

// ---- Rekord z oferty ---------------------------------------------------------------

const toUrl = (img: unknown): string | null => {
  if (typeof img === "string") return img;
  const u = (img as { url?: unknown })?.url;
  return typeof u === "string" ? u : null;
};

const strOrNull = (v: unknown): string | null => {
  const t = String(v ?? "").trim();
  return t ? t : null;
};

/**
 * Buduje rekord indeksu z surowej odpowiedzi `GET /sale/product-offers/{id}`.
 * EAN: te same źródła i ta sama kolejność zaufania co w Duplikatach
 * (`collectEanCandidates`), potem normalizacja z cyfrą kontrolną.
 */
export function extractIndexRecord(raw: unknown, accountId: string, now: number): EanIndexRecord {
  const o = raw as {
    id?: unknown;
    name?: unknown;
    publication?: { status?: unknown; republish?: unknown };
    external?: { id?: unknown };
    category?: { id?: unknown };
    images?: unknown;
    productSet?: unknown;
  };

  const candidates = collectEanCandidates(raw);
  let ean: string | null = null;
  let eanRaw: string | null = null;
  let eanCount = 0;
  for (const c of candidates) {
    const norm = normalizeEan(c.raw);
    if (norm.valid && norm.ean) {
      ean = norm.ean;
      eanRaw = null;
      eanCount = c.valueCount;
      break;
    }
    if (eanRaw === null) {
      eanRaw = c.raw;
      eanCount = c.valueCount;
    }
  }

  const imgs = Array.isArray(o?.images)
    ? (o.images as unknown[]).map(toUrl).filter((u): u is string => !!u)
    : [];

  let pid: string | null = null;
  let catImgs = 0;
  if (Array.isArray(o?.productSet)) {
    for (const entry of o.productSet) {
      const product = (entry as { product?: { id?: unknown; images?: unknown } })?.product;
      if (!product) continue;
      if (pid === null) pid = strOrNull(product.id);
      if (Array.isArray(product.images)) catImgs += product.images.length;
    }
  }

  return {
    a: accountId,
    id: String(o?.id ?? ""),
    t: String(o?.name ?? "").trim(),
    s: String(o?.publication?.status ?? "").toUpperCase(),
    ean,
    eanRaw,
    eanCount,
    pid,
    ext: strOrNull(o?.external?.id),
    brand: paramValue(raw, BRAND_NAME_RE),
    line: paramValue(raw, LINE_NAME_RE),
    shade: paramValue(raw, SHADE_NAME_RE),
    cat: strOrNull(o?.category?.id),
    rp: typeof o?.publication?.republish === "boolean" ? o.publication.republish : null,
    imgs,
    catImgs,
    fp: galleryFingerprint(imgs),
    at: now,
    v: EAN_INDEX_VERSION,
  };
}

/**
 * Odcisk treści rekordu (bez znacznika `at`) — dwa 32-bitowe FNV-1a z różnymi
 * ziarnami. Rekordy buduje zawsze ta sama funkcja, więc kolejność pól jest stała.
 */
export function recordHash(r: EanIndexRecord): string {
  const text = JSON.stringify({ ...r, at: 0 });
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 0x2c) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

export function toRow(r: EanIndexRecord): EanIndexRow {
  return {
    id: r.id,
    t: r.t,
    s: r.s,
    ean: r.ean,
    pid: r.pid,
    ext: r.ext,
    brand: r.brand,
    line: r.line,
    shade: r.shade,
    th: imageId(r.imgs[0]),
    n: r.imgs.length,
    rp: r.rp,
    fp: r.fp,
    at: r.at,
    h: recordHash(r),
  };
}

/** Czy status oferty należy do zakresu indeksu. */
export function isIndexedStatus(status: string | null | undefined): boolean {
  return (INDEXED_STATUSES as readonly string[]).includes(String(status ?? "").toUpperCase());
}

/** Kubełek wiersza — stały dla danej oferty (ten sam hasz co odcisk). */
export function bucketOf(offerId: string, buckets = EAN_INDEX_BUCKETS): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < offerId.length; i++) h = Math.imul(h ^ offerId.charCodeAt(i), 0x01000193) >>> 0;
  return h % buckets;
}

// ---- Porównanie z listą ofert ----------------------------------------------------

/** Pozycja z `GET /sale/offers` (to, co tanio widać bez pełnego odczytu). */
export interface ListingItem {
  id: string;
  status: string;
  name: string;
  /** primaryImage.url */
  thumbnail?: string | null;
  externalId?: string | null;
}

export interface ListingDiff {
  /** Nowe albo zmienione (status, tytuł, miniatura, sygnatura) — do pełnego odczytu. */
  toFetch: string[];
  /** W indeksie, a na liście już nie ma (zakończone, usunięte szkice) — do usunięcia. */
  toRemove: string[];
  unchanged: number;
}

/**
 * Tanie wykrycie zmian bez pełnego odczytu każdej oferty: lista ofert konta
 * niesie status, tytuł, miniaturę i sygnaturę. Zmiana galerii POZA pierwszym
 * zdjęciem tędy nie wyjdzie — tę lukę domykają zdarzenia `offer-events`
 * i rolowane odświeżanie najstarszych rekordów.
 *
 * Oferty spoza zakresu statusów (np. ENDED) z listy są ignorowane, a jeśli są
 * w indeksie — trafiają do usunięcia.
 */
export function diffListing(
  rows: ReadonlyMap<string, EanIndexRow>,
  listing: readonly ListingItem[],
): ListingDiff {
  const toFetch: string[] = [];
  const seen = new Set<string>();
  let unchanged = 0;
  for (const item of listing) {
    if (!item.id || seen.has(item.id)) continue;
    if (!isIndexedStatus(item.status)) continue;
    seen.add(item.id);
    const row = rows.get(item.id);
    if (!row) {
      toFetch.push(item.id);
      continue;
    }
    const thumbChanged =
      item.thumbnail != null && imageId(item.thumbnail) !== row.th;
    const changed =
      row.s !== String(item.status).toUpperCase() ||
      row.t !== String(item.name ?? "").trim() ||
      thumbChanged ||
      (item.externalId ?? null) !== (row.ext ?? null);
    if (changed) toFetch.push(item.id);
    else unchanged++;
  }
  const toRemove: string[] = [];
  rows.forEach((_, id) => {
    if (!seen.has(id)) toRemove.push(id);
  });
  return { toFetch, toRemove, unchanged };
}

// ---- Zdarzenia ofert (`GET /sale/offer-events`) -----------------------------------

export interface OfferEvent {
  id: string;
  type: string;
  offerId: string;
  occurredAt?: string;
}

/** Surowa odpowiedź → zdarzenia (defensywnie: pomija wpisy bez ID oferty). */
export function parseOfferEvents(body: unknown): OfferEvent[] {
  const list = (body as { offerEvents?: unknown })?.offerEvents;
  if (!Array.isArray(list)) return [];
  const out: OfferEvent[] = [];
  for (const e of list) {
    const ev = e as { id?: unknown; type?: unknown; offer?: { id?: unknown }; occurredAt?: unknown };
    const offerId = String(ev?.offer?.id ?? "").trim();
    const id = String(ev?.id ?? "").trim();
    if (!offerId || !id) continue;
    out.push({
      id,
      type: String(ev?.type ?? ""),
      offerId,
      occurredAt: typeof ev?.occurredAt === "string" ? ev.occurredAt : undefined,
    });
  }
  return out;
}

/** Zdarzenia bez wpływu na zdjęcia, EAN i status — nie warto czytać oferty. */
const IGNORED_EVENT_TYPES = new Set([
  "OFFER_STOCK_CHANGED",
  "OFFER_PRICE_CHANGED",
  "OFFER_BID_PLACED",
  "OFFER_BID_CANCELED",
]);

/**
 * Zdarzenia → oferty do ponownego odczytu. Jedna zmiana potrafi dać kilka
 * zdarzeń, więc wynik jest bez powtórzeń. ENDED/ARCHIVED też idą do odczytu
 * (a nie wprost do usunięcia): odczyt pokaże status, a oferta wznowiona
 * w międzyczasie nie zniknie z indeksu przez stare zdarzenie.
 */
export function offersFromEvents(events: readonly OfferEvent[]): string[] {
  const out = new Set<string>();
  for (const e of events) {
    if (IGNORED_EVENT_TYPES.has(e.type)) continue;
    out.add(e.offerId);
  }
  return [...out];
}

// ---- Rolowane odświeżanie -------------------------------------------------------------

/**
 * Najstarsze rekordy (do ponownego odczytu), starsze niż `maxAgeMs`.
 * Dzięki temu indeks z czasem dogania zmiany, których nie złapały ani zdarzenia
 * (24 h), ani lista ofert (tylko miniatura).
 */
export function pickStale(
  rows: Iterable<EanIndexRow>,
  now: number,
  maxAgeMs: number,
  limit: number,
): string[] {
  const stale: EanIndexRow[] = [];
  for (const r of rows) if (now - r.at > maxAgeMs) stale.push(r);
  stale.sort((x, y) => x.at - y.at);
  return stale.slice(0, Math.max(0, limit)).map((r) => r.id);
}

/**
 * Oferty, których wiersz nie ma jeszcze pola wznawiania (`rp`) — zapisane przed
 * 02.11.2026. `null` (Allegro nie podało pola) to wiersz SPRAWDZONY, nie bierzemy go.
 */
export function pickUncheckedRepublish(rows: Iterable<EanIndexRow>): string[] {
  const out: string[] = [];
  for (const r of rows) if (r.rp === undefined) out.push(r.id);
  return out;
}

/** Kolejka bez powtórzeń, z zachowaniem kolejności (najpierw istniejące). */
export function mergeQueue(queue: readonly string[], add: readonly string[]): string[] {
  const seen = new Set(queue);
  const out = [...queue];
  for (const id of add) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

// ---- Wyszukiwanie (tekst) ----------------------------------------------------------------

/** Tekst do wyszukiwania: małe litery, bez ogonków, pojedyncze spacje. */
export function searchText(value: string | null | undefined): string {
  return foldText(value);
}

// ---- Stan dla UI -------------------------------------------------------------------------

/** Stan indeksu jednego konta — odpowiedź `GET /api/ean-index/status` (bez kolejki i tokenów). */
export interface EanIndexAccountStatus {
  accountId: string;
  label: string;
  phase: "new" | "list" | "fetch" | "idle";
  full: boolean;
  count: number;
  queue: number;
  listTotal: number | null;
  fullStartedAt: number | null;
  fullDoneAt: number | null;
  eventsAt: number | null;
  lastListAt: number | null;
  lastStepAt: number | null;
  errors: Array<{ offerId: string; message: string; at: number }>;
}
