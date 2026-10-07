/**
 * „Poprawa miniatur" — odczyt danych z Allegro (SERVER-ONLY, tylko GET).
 *
 * Korzysta z istniejącego klienta (`allegroFetchForAccount`: token konta,
 * `no-store`, 429 z Retry-After, ponowienia 5xx dla GET) — zasada domu nr 3:
 * żadnego drugiego klienta HTTP.
 *
 * Etap 1 NICZEGO nie zapisuje w Allegro.
 */
import { AllegroError, allegroFetchForAccount, readAllegroError } from "@/lib/allegro";
import { collectEanCandidates } from "@/lib/dedup-fetch";
import { readJson, writeJson } from "@/lib/storage";
import { isEroticaCategoryPath } from "@/lib/thumbnail-verdict";

/** Limit czasu jednego odczytu (z ponowieniami po 429, które czekają do 30 s). */
const READ_TIMEOUT_MS = 45_000;

export interface ThumbnailOfferData {
  offerId: string;
  title: string;
  status: string;
  /** Zdjęcia OFERTY (edytowalne), kolejność = kolejność w ofercie; [0] = miniatura. */
  images: string[];
  /** Zdjęcia z karty produktu (tylko podgląd — nie da się ich zmienić z poziomu oferty). */
  catalogImages: string[];
  /** Oferta nie ma własnych zdjęć — miniaturą jest zdjęcie z karty produktu. */
  usesCatalogImages: boolean;
  categoryId: string | null;
  /** Produkt z katalogu, z którym oferta jest powiązana (ścieżka C w etapie 2). */
  productId: string | null;
  /** Pierwszy kandydat na EAN (parametr, stare pole, produkt) — informacyjnie. */
  ean: string | null;
}

const toUrl = (img: unknown): string | null => {
  if (typeof img === "string") return img;
  const u = (img as { url?: unknown })?.url;
  return typeof u === "string" ? u : null;
};

/** Jeden GET oferty → wszystko, czego potrzebuje werdykt miniatury. */
export async function readOfferForThumbnails(
  accountId: string,
  offerId: string,
): Promise<ThumbnailOfferData> {
  let res: Response;
  try {
    res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET", signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
    );
  } catch (err) {
    if (err instanceof AllegroError) throw err;
    const name = (err as { name?: string })?.name;
    throw new AllegroError(
      name === "TimeoutError" || name === "AbortError"
        ? `Brak odpowiedzi Allegro w ${READ_TIMEOUT_MS / 1000} s dla oferty ${offerId}.`
        : `Błąd połączenia z Allegro przy ofercie ${offerId}.`,
      504,
      "get_offer_timeout",
    );
  }
  if (!res.ok) {
    throw new AllegroError(
      `Nie udało się pobrać oferty ${offerId}: ${await readAllegroError(res)}`,
      res.status,
      "get_offer_failed",
    );
  }
  // Kształt oferty czytamy defensywnie — jak w getOfferImages.
  const offer = (await res.json()) as {
    id?: unknown;
    name?: unknown;
    publication?: { status?: unknown };
    images?: unknown;
    productSet?: unknown;
    category?: { id?: unknown };
  };

  const images = Array.isArray(offer?.images)
    ? offer.images.map(toUrl).filter((u): u is string => !!u)
    : [];

  const catalogImages: string[] = [];
  let productId: string | null = null;
  if (Array.isArray(offer?.productSet)) {
    for (const entry of offer.productSet) {
      const product = (entry as { product?: { id?: unknown; idType?: unknown; images?: unknown } })?.product;
      if (!product) continue;
      if (!productId && product.id != null && String(product.idType ?? "").toUpperCase() !== "GTIN") {
        productId = String(product.id);
      }
      if (Array.isArray(product.images)) {
        for (const img of product.images) {
          const u = toUrl(img);
          if (u) catalogImages.push(u);
        }
      }
    }
  }

  const ean = collectEanCandidates(offer)[0]?.raw ?? null;
  const categoryId = offer?.category?.id != null ? String(offer.category.id) : null;

  return {
    offerId: String(offer?.id ?? offerId),
    title: String(offer?.name ?? ""),
    status: String(offer?.publication?.status ?? ""),
    images,
    catalogImages,
    usesCatalogImages: images.length === 0 && catalogImages.length > 0,
    categoryId,
    productId,
    ean,
  };
}

// ---- Karta produktu (ścieżka C, etap 2) -----------------------------------------

export type CatalogLookupStatus =
  /** Są zdjęcia karty produktu (z powiązania oferty albo z wyszukiwania po EAN). */
  | "found"
  /** Pod tym EAN Allegro nie ma produktu (albo produkt nie ma zdjęć). */
  | "not_found"
  /** Kilka produktów pod jednym EAN — nie zgadujemy, decyzja człowieka. */
  | "ambiguous"
  /** Oferta nie jest powiązana z produktem i nie ma EAN. */
  | "no_ean"
  /** Allegro odmówiło dostępu do katalogu (uprawnienia aplikacji). */
  | "no_permission";

export interface CatalogLookup {
  status: CatalogLookupStatus;
  /** Skąd zdjęcia: produkt powiązany z ofertą (`offer`/`product`) albo wyszukanie po EAN (`gtin`). */
  source: "offer" | "product" | "gtin" | null;
  productId: string | null;
  productName: string | null;
  images: string[];
  /** Kandydaci przy `ambiguous`. */
  candidates: Array<{ id: string; name: string }>;
  message: string;
}

interface CatalogProduct {
  id?: unknown;
  name?: unknown;
  images?: unknown;
}

/** „2 produkty", „5 produktów" — po polsku. */
function plProducts(n: number): string {
  if (n === 1) return "1 produkt";
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? `${n} produkty` : `${n} produktów`;
}

function productImages(p: CatalogProduct): string[] {
  return Array.isArray(p?.images) ? p.images.map(toUrl).filter((u): u is string => !!u) : [];
}

async function catalogGet(accountId: string, path: string): Promise<Response> {
  return allegroFetchForAccount(accountId, path, {
    method: "GET",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
}

/**
 * Zdjęcia karty produktu dla oferty (tylko odczyt):
 *  1. produkt już powiązany z ofertą — zdjęcia z `productSet` (bez zapytań),
 *     a gdy ich tam nie ma — `GET /sale/products/{id}`,
 *  2. bez powiązania — `GET /sale/products?phrase={EAN}&mode=GTIN`; dokładnie
 *     jeden produkt → jego zdjęcia; kilka → „ambiguous" (nie zgadujemy:
 *     jeden EAN potrafi wskazywać kilka produktów — poradnik Allegro).
 * 403 = brak uprawnienia aplikacji do katalogu → `no_permission`, nie wyjątek.
 */
export async function lookupCatalog(accountId: string, data: ThumbnailOfferData): Promise<CatalogLookup> {
  const base = { productId: data.productId, productName: null, images: [], candidates: [] };
  if (data.catalogImages.length > 0) {
    return {
      ...base,
      status: "found",
      source: "offer",
      images: data.catalogImages,
      message: "Zdjęcia karty produktu, z którą oferta jest powiązana.",
    };
  }
  if (data.productId) {
    const res = await catalogGet(accountId, `/sale/products/${encodeURIComponent(data.productId)}?language=pl-PL`);
    if (res.status === 403) {
      return { ...base, status: "no_permission", source: null, message: "Allegro odmówiło dostępu do katalogu produktów." };
    }
    if (!res.ok) {
      throw new AllegroError(`Nie udało się pobrać karty produktu: ${await readAllegroError(res)}`, res.status, "get_product_failed");
    }
    const p = (await res.json()) as CatalogProduct;
    const images = productImages(p);
    return {
      ...base,
      status: images.length > 0 ? "found" : "not_found",
      source: "product",
      productName: typeof p?.name === "string" ? p.name : null,
      images,
      message: images.length > 0 ? "Zdjęcia karty produktu powiązanej z ofertą." : "Karta produktu nie ma zdjęć.",
    };
  }
  if (!data.ean) {
    return { ...base, status: "no_ean", source: null, message: "Oferta nie ma EAN ani karty produktu." };
  }
  const params = new URLSearchParams({ phrase: data.ean, mode: "GTIN", language: "pl-PL" });
  const res = await catalogGet(accountId, `/sale/products?${params.toString()}`);
  if (res.status === 403) {
    return { ...base, status: "no_permission", source: null, message: "Allegro odmówiło dostępu do katalogu produktów." };
  }
  if (!res.ok) {
    throw new AllegroError(`Nie udało się wyszukać produktu po EAN: ${await readAllegroError(res)}`, res.status, "search_product_failed");
  }
  const body = (await res.json()) as { products?: CatalogProduct[] };
  const products = Array.isArray(body?.products) ? body.products : [];
  if (products.length === 0) {
    return { ...base, status: "not_found", source: "gtin", message: `W katalogu Allegro nie ma produktu z EAN ${data.ean}.` };
  }
  if (products.length > 1) {
    return {
      ...base,
      status: "ambiguous",
      source: "gtin",
      candidates: products.map((p) => ({ id: String(p.id ?? ""), name: String(p.name ?? "") })),
      message: `Pod EAN ${data.ean} Allegro ma ${plProducts(products.length)} — trzeba wskazać właściwy.`,
    };
  }
  const p = products[0];
  let images = productImages(p);
  const productId = p.id != null ? String(p.id) : null;
  if (images.length === 0 && productId) {
    const det = await catalogGet(accountId, `/sale/products/${encodeURIComponent(productId)}?language=pl-PL`);
    if (det.ok) images = productImages((await det.json()) as CatalogProduct);
  }
  return {
    ...base,
    status: images.length > 0 ? "found" : "not_found",
    source: "gtin",
    productId,
    productName: typeof p.name === "string" ? p.name : null,
    images,
    message:
      images.length > 0
        ? `Produkt znaleziony po EAN ${data.ean} (oferta nie jest z nim powiązana).`
        : "Znaleziony produkt nie ma zdjęć.",
  };
}

// ---- Kategorie: rozpoznanie Erotyki ------------------------------------------

/** Ścieżka kategorii od korzenia (nazwy). Drzewo kategorii zmienia się rzadko. */
const CATEGORY_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_CATEGORY_DEPTH = 8;
const categoryMemo = new Map<string, string[]>();

interface CategoryCacheEntry {
  names: string[];
  t: number;
}

/**
 * Nazwy kategorii od korzenia do wskazanej (np. ["Zdrowie", "Erotyka", …]).
 * `GET /sale/categories/{id}` zwraca rodzica, więc idziemy w górę drzewa.
 * Wynik trzymamy w pamięci procesu i w magazynie (`allegro-category.{id}`).
 */
export async function categoryPath(accountId: string, categoryId: string): Promise<string[]> {
  const memo = categoryMemo.get(categoryId);
  if (memo) return memo;
  const key = `allegro-category.${categoryId}`;
  try {
    const cached = await readJson<CategoryCacheEntry>(key);
    if (cached && Array.isArray(cached.names) && Date.now() - cached.t < CATEGORY_TTL_MS) {
      categoryMemo.set(categoryId, cached.names);
      return cached.names;
    }
  } catch {
    // Cache jest optymalizacją — idziemy do Allegro.
  }

  const names: string[] = [];
  let current: string | null = categoryId;
  for (let depth = 0; current && depth < MAX_CATEGORY_DEPTH; depth++) {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/categories/${encodeURIComponent(current)}`,
      { method: "GET", signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
    );
    if (!res.ok) {
      throw new AllegroError(
        `Nie udało się pobrać kategorii ${current}: ${await readAllegroError(res)}`,
        res.status,
        "get_category_failed",
      );
    }
    const cat = (await res.json()) as { name?: unknown; parent?: { id?: unknown } | null };
    names.unshift(String(cat?.name ?? ""));
    current = cat?.parent?.id != null ? String(cat.parent.id) : null;
  }

  categoryMemo.set(categoryId, names);
  try {
    await writeJson(key, { names, t: Date.now() } satisfies CategoryCacheEntry);
  } catch {
    // brak zapisu nie może wywrócić skanu
  }
  return names;
}

/**
 * Czy kategoria należy do Erotyki. Błąd odczytu → `null` („nie wiadomo"):
 * werdykt liczy się wtedy wg zasad ogólnych, a UI pokazuje ostrzeżenie.
 */
export async function isEroticaCategory(
  accountId: string,
  categoryId: string | null,
): Promise<boolean | null> {
  if (!categoryId) return null;
  try {
    return isEroticaCategoryPath(await categoryPath(accountId, categoryId));
  } catch {
    return null;
  }
}
