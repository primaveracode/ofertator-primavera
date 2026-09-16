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
import type {
  AllegroDescription,
  DedupOfferInput,
  DescriptionItem,
  EanSource,
  PublicationErrorItem,
} from "@/types";

/**
 * Równoległość pobierania ofert. Zachowawczo — Allegro ponawia przy 429
 * (`allegroFetchByToken`), ale lepiej w limit nie wchodzić: przy skanie całego
 * konta jedno 30-sekundowe `Retry-After` kosztuje więcej niż spokojniejsze tempo.
 */
export const DEDUP_FETCH_CONCURRENCY = 6;

/**
 * Parametry Allegro niosące kod GTIN. Potwierdzone w dokumentacji („Parametr GTIN
 * w ofertach oraz produktach"): EAN = 225693, ISBN = 245669, ISSN = 245673.
 * Rozpoznajemy je też po fladze `options.isGTIN` i po nazwie — Allegro może
 * dodać kolejne identyfikatory, a sztywna lista trzech id-ków by ich nie objęła.
 */
export const GTIN_PARAMETER_IDS = ["225693", "245669", "245673"];

const GTIN_NAME_RE = /\b(ean|gtin|isbn|issn)\b/i;

interface RawParameter {
  id?: unknown;
  name?: unknown;
  values?: unknown;
  valuesLabels?: unknown;
  options?: { isGTIN?: unknown };
}

/** Czy ten parametr oferty/produktu niesie kod GTIN. */
function isGtinParameter(param: RawParameter): boolean {
  if (param?.options?.isGTIN === true) return true;
  if (GTIN_PARAMETER_IDS.includes(String(param?.id ?? ""))) return true;
  return GTIN_NAME_RE.test(String(param?.name ?? ""));
}

/**
 * Wszystkie niepuste wartości parametru (`values` mają pierwszeństwo nad etykietami).
 *
 * 🔴 Zwracamy LISTĘ, nie pierwszy element. Parametr GTIN bywa WIELOWARTOŚCIOWY —
 * tak Allegro opisuje ofertę niosącą kilka kodów (np. komplet). Poprzednia wersja
 * brała po cichu pierwszą wartość, więc taka oferta trafiała do grupy EAN-u
 * swojego PIERWSZEGO składnika i wyglądała tam jak zwykły duplikat. Liczba
 * wartości jedzie dalej w `eanValueCount` i podnosi status grupy.
 */
function allParameterValues(param: RawParameter): string[] {
  const out: string[] = [];
  for (const key of ["values", "valuesLabels"] as const) {
    const list = param?.[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const text = String(item ?? "").trim();
      if (text && !out.includes(text)) out.push(text);
    }
    if (out.length > 0) break; // `values` wygrywa z etykietami
  }
  return out;
}

function findGtinInParameters(params: unknown): { value: string; count: number } | null {
  if (!Array.isArray(params)) return null;
  for (const param of params) {
    const p = param as RawParameter;
    if (isGtinParameter(p)) {
      const values = allParameterValues(p);
      if (values.length > 0) return { value: values[0], count: values.length };
    }
  }
  return null;
}

export interface EanCandidate {
  raw: string;
  source: EanSource;
  /** Ile wartości niósł parametr, z którego wzięto kod (1 = jednoznaczny). */
  valueCount: number;
}

/**
 * Zbiera WSZYSTKIE możliwe źródła EAN-u z oferty, w kolejności zaufania.
 *
 * Czytamy wszystkie, a nie jedno, bo Allegro jest w trakcie migracji: stare pole
 * `ean` jest już tylko do odczytu i ma zostać usunięte, a nowe oferty trzymają
 * kod w parametrze. Wybranie jednego źródła „na wyczucie" oznaczałoby ciche
 * pominięcie części ofert — a oferta bez rozpoznanego EAN-u jest dla dedupu
 * niewidoczna (decyzja D-2 w docs/dedup/DECISIONS.md).
 */
export function collectEanCandidates(offer: unknown): EanCandidate[] {
  const o = offer as {
    parameters?: unknown;
    ean?: unknown;
    productSet?: unknown;
  };
  const candidates: EanCandidate[] = [];

  const fromParameters = findGtinInParameters(o?.parameters);
  if (fromParameters) {
    candidates.push({
      raw: fromParameters.value,
      source: "parameter",
      valueCount: fromParameters.count,
    });
  }

  const legacy = String(o?.ean ?? "").trim();
  if (legacy) candidates.push({ raw: legacy, source: "legacyField", valueCount: 1 });

  if (Array.isArray(o?.productSet)) {
    for (const entry of o.productSet) {
      const product = (entry as { product?: unknown })?.product as
        | { id?: unknown; idType?: unknown; parameters?: unknown }
        | undefined;
      if (!product) continue;

      const fromProduct = findGtinInParameters(product.parameters);
      if (fromProduct) {
        candidates.push({
          raw: fromProduct.value,
          source: "productParameter",
          valueCount: fromProduct.count,
        });
      }
      // Gdy ofertę powiązano z produktem PO KODZIE GTIN, `product.id` JEST kodem.
      if (String(product.idType ?? "").toUpperCase() === "GTIN") {
        const id = String(product.id ?? "").trim();
        if (id) candidates.push({ raw: id, source: "productId", valueCount: 1 });
      }
    }
  }

  return candidates;
}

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
      const own = chosen ? chosen.raw.replace(/\D/g, "") : "";
      // Własny EAN oferty często stoi w opisie („EAN: …") — nie jest sygnałem
      // zestawu, więc go odliczamy. Bez tego każda oferta z EAN-em w opisie
      // i jednym dodatkowym kodem wyglądałaby na komplet.
      eansInDescription = findEansInText(descriptionText).filter((e) => e !== own);
    }
  }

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
    eanValueCount: chosen?.valueCount ?? 0,
    price: numberOrNull(o?.sellingMode?.price?.amount),
    currency: stringOrNull(o?.sellingMode?.price?.currency) ?? undefined,
    stockAvailable: numberOrNull(o?.stock?.available),
    sold30d: numberOrNull(o?.stock?.sold),
    startedAt: stringOrNull(o?.publication?.startedAt),
    watchersCount: numberOrNull(o?.stats?.watchersCount),
    visitsCount: numberOrNull(o?.stats?.visitsCount),
    externalId: stringOrNull(o?.external?.id),
    thumbnail: firstImage ?? stringOrNull(o?.primaryImage?.url),
    descriptionText,
    eansInDescription,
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

  const results = await runWithConcurrency(
    ids,
    opts.concurrency ?? DEDUP_FETCH_CONCURRENCY,
    async (offerId): Promise<DedupOfferInput | null> => {
      try {
        const res = await allegroFetchForAccount(
          opts.accountId,
          `/sale/product-offers/${encodeURIComponent(offerId)}`,
          // `no-store`: dane, na których opiera się decyzja o zamknięciu oferty,
          // NIE MOGĄ przyjść z pamięci podręcznej. Poprawność nie może zależeć
          // od `dynamic = "force-dynamic"` ustawionego w sąsiednim pliku trasy.
          { method: "GET", cache: "no-store" },
        );
        if (!res.ok) {
          errors.push({ offerId, message: await readAllegroError(res) });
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
