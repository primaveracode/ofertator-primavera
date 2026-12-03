/**
 * Pobieranie danych potrzebnych do wykrywania duplikatów — WARSTWA SERWEROWA.
 *
 * Oddzielona od `lib/dedup-detect.ts`, żeby logika wykrywania została czysta
 * (bez sieci, bez AI) i testowalna czystym Nodem. Ten moduł robi dokładnie jedno:
 * zamienia ID ofert na `DedupOfferInput[]`. Nie klasyfikuje, nie grupuje, nie
 * wygasza. Korzysta z ISTNIEJĄCEJ integracji Allegro (`allegroFetchForAccount`),
 * a nie z drugiego klienta.
 *
 * 🔴 DLACZEGO JEDNO ŻĄDANIE NA OFERTĘ: `GET /sale/offers` (lista) NIE zwraca ani
 * `parameters`, ani `productSet`, więc nie ma tam EAN-u. Zbiorczego odpowiednika
 * `GET /sale/product-offers` nie ma, a `/parts` obsługuje dziś tylko `stock`
 * i `price`. Potwierdzone w dokumentacji Allegro — szczegóły i linki w
 * `docs/dedup/CONTEXT.md`, sekcja 2.2.
 */
import {
  allegroFetchForAccount,
  fetchOfferCommerceStats,
  readAllegroError,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { findEansInText } from "@/lib/dedup-detect";
import { descriptionToPlainText } from "@/lib/description-edit";
import { collectEanCandidates } from "@/lib/offer-gtin";
import type {
  AllegroDescription,
  DedupOfferInput,
  DescriptionItem,
  PublicationErrorItem,
} from "@/types";

/**
 * Równoległość pobierania ofert. Zachowawczo — Allegro ponawia przy 429
 * (`allegroFetchByToken`), ale lepiej w limit nie wchodzić: przy skanie całego
 * konta jedno 30-sekundowe `Retry-After` kosztuje więcej niż spokojniejsze tempo.
 * 13.10: 6 → 10 przy 3 porcjach naraz z przeglądarki (~30 odczytów w locie).
 * 29.10: z powrotem 6, porcje po kolei — skan 584 ofert dostał 429 „per application".
 * Limity Allegro: 9000 zapytań/min na aplikację (po przekroczeniu blokada na minutę)
 * i 3500/min na konto dla `GET /sale/product-offers/{id}`.
 */
export const DEDUP_FETCH_CONCURRENCY = 6;

/** Kod błędu oferty nieodczytanej przez limit zapytań Allegro (do ponowienia po przerwie). */
export const RATE_LIMITED_CODE = "rate_limited";
/** Kod błędu oferty, której Allegro nie zna (404) — nie istnieje albo nie należy do konta. */
export const NOT_FOUND_CODE = "not_found";

export {
  GTIN_PARAMETER_IDS,
  collectEanCandidates,
  type EanCandidate,
} from "@/lib/offer-gtin";

/**
 * Zamienia surowy opis z Allegro w bezpieczną strukturę.
 *
 * Świadomie NIE używamy `parseDescription` z `lib/offer-description.ts` — ono
 * ODMAWIA przy nieznanym typie elementu, co jest słuszne przy EDYCJI opisu, ale
 * tutaj czytamy opis tylko po to, żeby poszukać w nim słowa „zestaw". Odmowa
 * z powodu egzotycznego elementu pozbawiłaby nas sygnału ochronnego bez powodu.
 */
function toSafeDescription(raw: unknown): AllegroDescription | null {
  const sections = (raw as { sections?: unknown })?.sections;
  if (!Array.isArray(sections)) return null;
  return {
    sections: sections.map((section) => {
      const rawItems = (section as { items?: unknown })?.items;
      const items: DescriptionItem[] = [];
      if (Array.isArray(rawItems)) {
        for (const item of rawItems) {
          const it = item as { type?: unknown; content?: unknown; url?: unknown };
          const type = String(it?.type ?? "").toUpperCase();
          if (type === "TEXT") {
            items.push({ type: "TEXT", content: String(it?.content ?? "") });
          } else if (type === "IMAGE") {
            items.push({ type: "IMAGE", url: String(it?.url ?? "") });
          }
        }
      }
      return { items };
    }),
  };
}

/** Kod jako GTIN-14 (same cyfry, dopełnione zerami) — UPC-12 i EAN-13 tego samego produktu są równe. */
function gtinKey(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits ? digits.padStart(14, "0") : "";
}

function numberOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stringOrNull(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

/**
 * Buduje wejście dla logiki wykrywania z surowej odpowiedzi
 * `GET /sale/product-offers/{offerId}`.
 *
 * Wybieramy PIERWSZY kandydat, który wygląda na kod (same cyfry po odsianiu
 * separatorów). Gdy żaden nie wygląda, zwracamy pierwszego jakiegokolwiek —
 * dzięki temu raport pokaże, co dokładnie siedzi w ofercie i dlaczego zostało
 * odrzucone, zamiast milczącego „brak EAN-u".
 */
export function offerToDedupInput(
  raw: unknown,
  opts: { includeDescription: boolean; fallbackId?: string },
): DedupOfferInput {
  const o = raw as {
    id?: unknown;
    name?: unknown;
    publication?: { status?: unknown; startedAt?: unknown };
    createdAt?: unknown;
    sellingMode?: { price?: { amount?: unknown; currency?: unknown } };
    stock?: { available?: unknown; sold?: unknown };
    stats?: { watchersCount?: unknown; visitsCount?: unknown };
    external?: { id?: unknown };
    images?: unknown;
    primaryImage?: { url?: unknown };
    description?: unknown;
  };

  const candidates = collectEanCandidates(raw);
  const looksLikeCode = (value: string) => value.replace(/\D/g, "").length >= 8;
  const chosen =
    candidates.find((c) => looksLikeCode(c.raw)) ?? candidates[0] ?? null;

  let descriptionText: string | null = null;
  let eansInDescription: string[] = [];
  if (opts.includeDescription) {
    const description = toSafeDescription(o?.description);
    descriptionText = descriptionToPlainText(description) || null;
    if (descriptionText) {
      const own = chosen ? gtinKey(chosen.raw) : "";
      // Własny EAN oferty często stoi w opisie („EAN: …") — nie jest sygnałem
      // zestawu, więc go odliczamy. Bez tego każda oferta z EAN-em w opisie
      // i jednym dodatkowym kodem wyglądałaby na komplet. Porównanie po GTIN-14:
      // własny kod zapisany w opisie jako UPC-12 to ten sam kod (audyt 30.10).
      eansInDescription = findEansInText(descriptionText).filter((e) => gtinKey(e) !== own);
    }
  }

  // Kilka RÓŻNYCH kodów w ofercie (parametr oferty vs produkt, kilka produktów
  // w `productSet`) = oferta niejednoznaczna, tak samo jak parametr z kilkoma
  // wartościami (audyt 30.10, pkt 4: liczyliśmy tylko wybranego kandydata).
  const distinctCodes = new Set(candidates.map((c) => gtinKey(c.raw)).filter((k) => k.length >= 8));
  const productSet = Array.isArray((raw as { productSet?: unknown })?.productSet)
    ? (raw as { productSet: Array<{ product?: { id?: unknown } }> }).productSet
    : [];
  const products = productSet.length;
  const eanValueCount = Math.max(chosen?.valueCount ?? 0, distinctCodes.size, products > 1 ? products : 0);
  // Karta produktu Allegro — klucz zapasowy, gdy oferta nie ma poprawnego EAN-u (D-32).
  // Tylko przy JEDNYM produkcie: oferta-zestaw kilku produktów nie ma jednej karty.
  const productId = products === 1 ? stringOrNull(productSet[0]?.product?.id) : null;

  const firstImage = Array.isArray(o?.images)
    ? o.images
        .map((img) =>
          typeof img === "string"
            ? img
            : stringOrNull((img as { url?: unknown })?.url),
        )
        .find((url): url is string => Boolean(url)) ?? null
    : null;

  return {
    id: String(o?.id ?? opts.fallbackId ?? ""),
    name: String(o?.name ?? ""),
    status: stringOrNull(o?.publication?.status) ?? undefined,
    rawEan: chosen?.raw ?? null,
    eanSource: chosen?.source ?? "none",
    eanValueCount,
    price: numberOrNull(o?.sellingMode?.price?.amount),
    currency: stringOrNull(o?.sellingMode?.price?.currency) ?? undefined,
    stockAvailable: numberOrNull(o?.stock?.available),
    sold30d: numberOrNull(o?.stock?.sold),
    startedAt: stringOrNull(o?.publication?.startedAt),
    watchersCount: numberOrNull(o?.stats?.watchersCount),
    visitsCount: numberOrNull(o?.stats?.visitsCount),
    externalId: stringOrNull(o?.external?.id),
    thumbnail: firstImage ?? stringOrNull(o?.primaryImage?.url),
    createdAt: stringOrNull(o?.createdAt),
    descriptionText,
    eansInDescription,
    productId,
  };
}

export interface DedupFetchResult {
  offers: DedupOfferInput[];
  errors: PublicationErrorItem[];
  /** Ostrzeżenie o niekompletnych danych handlowych (nie blokuje raportu). */
  statsWarning?: string;
}

/**
 * Pobiera dane ofert (z EAN-em) dla podanych ID. Operacja WYŁĄCZNIE CZYTAJĄCA —
 * żadnego PATCH-a, żadnej zmiany w Allegro.
 *
 * Błąd jednej oferty nie przerywa całości: ląduje w `errors`, a reszta leci
 * dalej (worker sam łapie wyjątki — wymaga tego `runWithConcurrency`).
 */
export async function fetchDedupOffers(opts: {
  accountId: string;
  offerIds: string[];
  includeDescription?: boolean;
  concurrency?: number;
}): Promise<DedupFetchResult> {
  const ids = Array.from(
    new Set(opts.offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s))),
  );
  const includeDescription = opts.includeDescription !== false;
  const errors: PublicationErrorItem[] = [];
  /**
   * Po pierwszym 429 (już po ponowieniach w `allegroFetchByToken`) przestajemy
   * pytać: Allegro blokuje aplikację na minutę, a każde kolejne zapytanie tylko
   * dokłada odmów. Cała porcja wraca jako `rate_limited` — przeglądarka pobierze
   * ją ponownie po przerwie (z kompletem danych handlowych, które idą osobnym
   * zapytaniem na całą porcję).
   */
  let rateLimitMessage: string | null = null;

  const results = await runWithConcurrency(
    ids,
    opts.concurrency ?? DEDUP_FETCH_CONCURRENCY,
    async (offerId): Promise<DedupOfferInput | null> => {
      if (rateLimitMessage) return null;
      try {
        const res = await allegroFetchForAccount(
          opts.accountId,
          `/sale/product-offers/${encodeURIComponent(offerId)}`,
          // `no-store`: dane, na których opiera się decyzja o zamknięciu oferty,
          // NIE MOGĄ przyjść z pamięci podręcznej. Poprawność nie może zależeć
          // od `dynamic = "force-dynamic"` ustawionego w sąsiednim pliku trasy.
          { method: "GET", cache: "no-store" },
        );
        if (res.status === 429) {
          rateLimitMessage = rateLimitMessage ?? (await readAllegroError(res));
          return null;
        }
        if (!res.ok) {
          // 404 osobnym kodem: weryfikacja AI dubli (03.12) pokazuje „oferta nie istnieje”
          // zamiast ogólnego błędu odczytu. Inne błędy — bez kodu, jak dotąd.
          errors.push({
            offerId,
            message: await readAllegroError(res),
            ...(res.status === 404 ? { code: NOT_FOUND_CODE } : {}),
          });
          return null;
        }
        return offerToDedupInput(await res.json(), {
          includeDescription,
          fallbackId: offerId,
        });
      } catch (err) {
        errors.push({
          offerId,
          message: err instanceof Error ? err.message : "Nieoczekiwany błąd pobierania oferty.",
        });
        return null;
      }
    },
  );

  if (rateLimitMessage) {
    console.warn(`[dedup] limit zapytań Allegro przy skanie ${ids.length} ofert: ${rateLimitMessage}`);
    return {
      offers: [],
      errors: ids.map((offerId) => ({
        offerId,
        message: `Allegro chwilowo ograniczyło liczbę zapytań (${rateLimitMessage}) — do ponownego pobrania.`,
        code: RATE_LIMITED_CODE,
      })),
    };
  }

  const offers = results.filter((o): o is DedupOfferInput => o !== null);

  // 🔴 DANE HANDLOWE Z OSOBNEGO ŹRÓDŁA. `GET /sale/product-offers/{id}` nie
  // zwraca `stock.sold`, `stats.*` ani `publication.startedAt` — potwierdzone na
  // realnym koncie (w raporcie wychodziło „sprzedaż 30 dni: —, od: —", podczas
  // gdy „stan" i „sygn." miały wartości). Bez nich nie da się odróżnić czystego
  // duplikatu od oferty ROZKRĘCONEJ, a to jest jedyna informacja, po którą
  // użytkownik sięga przed zamknięciem którejś z pary.
  //
  // Krok jest best-effort: nie rzuca i nie blokuje raportu.
  let statsWarning: string | undefined;
  if (offers.length > 0) {
    const { stats, warning } = await fetchOfferCommerceStats(
      opts.accountId,
      offers.map((o) => o.id),
    );
    statsWarning = warning;
    for (const offer of offers) {
      const s = stats.get(offer.id);
      if (!s) continue;
      // Uzupełniamy WYŁĄCZNIE to, czego pełna oferta nie dała — gdyby Allegro
      // kiedyś zaczęło zwracać te pola bezpośrednio, nie nadpisujemy ich.
      if (offer.sold30d == null) offer.sold30d = s.sold ?? null;
      if (offer.visitsCount == null) offer.visitsCount = s.visitsCount ?? null;
      if (offer.watchersCount == null) offer.watchersCount = s.watchersCount ?? null;
      if (offer.startedAt == null) offer.startedAt = s.startedAt ?? null;
      if (offer.externalId == null) offer.externalId = s.externalId ?? null;
    }
  }

  return { offers, errors, statsWarning };
}

// ---- Promowanie (kryterium „która oferta zostaje”, D-30) ------------------------------------

/** Ile wpisów na stronę `GET /sale/offers/promo-options` (maksimum Allegro). */
const PROMO_PAGE = 5000;
/** Pułap stron (200 tys. ofert) — chroni przed pętlą przy błędnym `totalCount`. */
const PROMO_MAX_PAGES = 40;

interface PromoPackage {
  validTo?: unknown;
}

/** Pakiet jest aktywny, gdy istnieje i nie wygasł (brak `validTo` = bezterminowo). */
function packageActive(p: PromoPackage | null | undefined, now: number): boolean {
  if (!p || typeof p !== "object") return false;
  const to = typeof p.validTo === "string" ? Date.parse(p.validTo) : NaN;
  return !Number.isFinite(to) || to > now;
}

/**
 * Strona `GET /sale/offers/promo-options` → numery ofert z AKTYWNYM promowaniem
 * (pakiet bazowy albo dodatkowy). CZYSTA funkcja.
 */
export function parsePromoOptionsPage(
  raw: unknown,
  now: number,
): { promoted: string[]; count: number; totalCount: number | null } {
  const data = raw as { promoOptions?: unknown; count?: unknown; totalCount?: unknown } | null;
  const list = Array.isArray(data?.promoOptions) ? data.promoOptions : [];
  const promoted: string[] = [];
  for (const entry of list as Array<{ offerId?: unknown; basePackage?: PromoPackage; extraPackages?: unknown }>) {
    const id = entry?.offerId == null ? "" : String(entry.offerId);
    if (!id) continue;
    const extras = Array.isArray(entry.extraPackages) ? (entry.extraPackages as PromoPackage[]) : [];
    if (packageActive(entry.basePackage, now) || extras.some((p) => packageActive(p, now))) promoted.push(id);
  }
  const total = Number(data?.totalCount);
  return { promoted, count: list.length, totalCount: Number.isFinite(total) ? total : null };
}

export interface PromotedOffersResult {
  /** Oferty konta z aktywnym promowaniem. */
  promoted: string[];
  /** Czy przejrzano całą listę — tylko wtedy brak oferty na liście znaczy „nie promowana”. */
  complete: boolean;
  error?: string;
}

/**
 * Wszystkie oferty konta z aktywnym promowaniem — kilka żądań na całe konto
 * zamiast jednego na ofertę. Best-effort: błąd nie rzuca, tylko `complete: false`
 * (podpowiedź zatrzyma się wtedy na kryterium „promowanie”, gdy do niego dojdzie).
 */
export async function fetchPromotedOfferIds(accountId: string, budgetMs: number): Promise<PromotedOffersResult> {
  const deadline = Date.now() + budgetMs;
  const promoted = new Set<string>();
  let offset = 0;
  try {
    for (let page = 0; page < PROMO_MAX_PAGES; page++) {
      if (Date.now() > deadline) {
        return { promoted: [...promoted], complete: false, error: "Nie zdążono przejrzeć całej listy promowania." };
      }
      const res = await allegroFetchForAccount(accountId, `/sale/offers/promo-options?limit=${PROMO_PAGE}&offset=${offset}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        return { promoted: [...promoted], complete: false, error: await readAllegroError(res) };
      }
      const pageData = parsePromoOptionsPage(await res.json(), Date.now());
      for (const id of pageData.promoted) promoted.add(id);
      offset += pageData.count;
      if (pageData.count === 0 || (pageData.totalCount !== null && offset >= pageData.totalCount)) {
        return { promoted: [...promoted], complete: true };
      }
    }
    return { promoted: [...promoted], complete: false, error: "Lista promowania dłuższa niż pułap stron." };
  } catch (err) {
    return { promoted: [...promoted], complete: false, error: err instanceof Error ? err.message : String(err) };
  }
}
