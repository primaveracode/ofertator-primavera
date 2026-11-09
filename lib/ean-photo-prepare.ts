/**
 * „Zmiana zdjęć po EAN" — ETAP 3: świeży odczyt ofert przed podglądem zmiany.
 * Z Allegro WYŁĄCZNIE odczyt.
 *
 * 🔴 Indeks nigdy nie jest źródłem prawdy dla zmiany (docs/EAN_PHOTO_UPDATE.md
 * §2.6, §4.2): galerię, status i kartę produktu każdej oferty czytamy na żywo,
 * a podgląd „przed → po" liczy się z tego odczytu.
 *
 * Karta produktu: od 21.07.2025 Allegro wymusza zgodność „zaufanych wartości"
 * (`trustedContent`) karty z ofertą — gdy obejmują `images`, zmiana zdjęć oferty
 * zostanie odrzucona albo nadpisana. Takie oferty oznaczamy jako zablokowane
 * PRZED zapisem, zamiast meldować błąd po fakcie. Brak dostępu do katalogu (403)
 * = „niesprawdzone" (etap 4 rozstrzygnie odczytem potwierdzającym).
 */
import { allegroFetchForAccount, getAllegroConfig, readAllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { extractIndexRecord, isIndexedStatus, type EanIndexRecord } from "@/lib/ean-index";
import { patchIndex } from "@/lib/ean-index-search";
import { trustBlocksImages, trustedPaths, type TrustState } from "@/lib/ean-photo-plan";
import { collectImageUrls, parseDescription } from "@/lib/offer-description";
import { listAccounts } from "@/lib/token-store";

/** Ile ofert najwyżej w jednym żądaniu (klient dzieli większe listy). */
export const PREPARE_MAX_OFFERS = 60;

const READ_CONCURRENCY = 10;
const PRODUCT_CONCURRENCY = 4;
const READ_TIMEOUT_MS = 20_000;
/** Pamięć kart produktu w ciepłej funkcji — ta sama karta dla wielu ofert i kolejnych podglądów. */
const PRODUCT_MEMO_MS = 10 * 60 * 1000;

export interface PreparedOffer {
  accountId: string;
  accountLabel: string;
  offerId: string;
  readState: "ok" | "gone" | "error";
  /** Komunikat przy `gone`/`error`. */
  message?: string;
  title: string;
  status: string | null;
  ean: string | null;
  /** Zdjęcia OFERTY (pole `images`), w kolejności — pierwsze = miniatura. */
  images: string[];
  /** Zdjęcia karty produktu doklejone do galerii (liczą się do limitu 16). */
  catImgs: number;
  /**
   * Adresy zdjęć KARTY PRODUKTU (z `productSet` odczytanej oferty — bez
   * dodatkowego żądania). Krok 3 oznacza je pieczątką: to zwykle one wracają
   * na koniec galerii po zmianie zdjęć (logi 13–14.10).
   */
  catalogImages: string[];
  /**
   * Zdjęcia z OPISU oferty (w kolejności). Allegro trzyma w galerii każde z nich, więc
   * usunięcie takiego zdjęcia z galerii działa tylko razem ze zmianą opisu (09.11).
   */
  descImages: string[];
  /** Powód, dla którego opisu nie da się bezpiecznie zmienić (nieznany element) — brak = da się. */
  descUnsupported?: string;
  pid: string | null;
  trust: TrustState;
  /** Ścieżki `trustedContent` karty (null — karta ich nie ma albo nie czytano). */
  trustPaths: string[] | null;
  trustNote?: string;
  /** Kiedy odczytano (epoch ms). */
  at: number;
}

interface ProductTrust {
  trust: TrustState;
  paths: string[] | null;
  note?: string;
}

const productMemo = new Map<string, { at: number; value: ProductTrust }>();

/** Tylko do testów: czyści pamięć kart produktu. */
export function clearProductMemo(): void {
  productMemo.clear();
}

function trustFromPaths(paths: string[] | null): ProductTrust {
  if (trustBlocksImages(paths)) {
    return { trust: "blocked", paths, note: "Karta produktu Allegro wymusza swoje zdjęcia (zaufane wartości) — zmiany zdjęć oferty zostaną odrzucone." };
  }
  return { trust: "free", paths };
}

async function readProductTrust(accountId: string, productId: string): Promise<ProductTrust> {
  const hit = productMemo.get(productId);
  if (hit && Date.now() - hit.at < PRODUCT_MEMO_MS) return hit.value;
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/products/${encodeURIComponent(productId)}?language=pl-PL`,
      { method: "GET", signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
    );
    if (res.status === 403) {
      return { trust: "unknown", paths: null, note: "Allegro odmówiło dostępu do katalogu produktów — blokady karty nie da się sprawdzić." };
    }
    if (res.status === 404) {
      return { trust: "unknown", paths: null, note: "Nie znaleziono karty produktu w katalogu Allegro." };
    }
    if (!res.ok) {
      return { trust: "unknown", paths: null, note: `Nie udało się odczytać karty produktu: ${await readAllegroError(res)}` };
    }
    const value = trustFromPaths(trustedPaths(await res.json()));
    productMemo.set(productId, { at: Date.now(), value });
    return value;
  } catch (err) {
    return {
      trust: "unknown",
      paths: null,
      note: `Nie udało się odczytać karty produktu: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

type Read =
  | { kind: "ok"; raw: unknown; record: EanIndexRecord }
  | { kind: "gone" }
  | { kind: "error"; message: string };

async function readOffer(accountId: string, offerId: string): Promise<Read> {
  try {
    const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(offerId)}`, {
      method: "GET",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (res.status === 404) return { kind: "gone" };
    if (res.status === 403) return { kind: "error", message: "Brak dostępu do oferty z tego konta." };
    if (!res.ok) return { kind: "error", message: await readAllegroError(res) };
    const raw = await res.json();
    return { kind: "ok", raw, record: extractIndexRecord(raw, accountId, Date.now()) };
  } catch (err) {
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/** Adresy zdjęć karty produktu z `productSet` oferty (string albo `{ url }`). */
function catalogImagesOf(raw: unknown): string[] {
  const set = (raw as { productSet?: unknown })?.productSet;
  if (!Array.isArray(set)) return [];
  const out: string[] = [];
  for (const entry of set) {
    const images = (entry as { product?: { images?: unknown } })?.product?.images;
    if (!Array.isArray(images)) continue;
    for (const img of images) {
      const url = typeof img === "string" ? img : (img as { url?: unknown })?.url;
      if (typeof url === "string" && url) out.push(url);
    }
  }
  return out;
}

/** `trustedContent` bywa też w samym wpisie `productSet` oferty — wtedy bez dodatkowego żądania. */
function trustInOffer(raw: unknown): string[] | null {
  const set = (raw as { productSet?: unknown })?.productSet;
  if (!Array.isArray(set)) return null;
  for (const entry of set) {
    const paths = trustedPaths((entry as { product?: unknown })?.product);
    if (paths !== null) return paths;
  }
  return null;
}

/**
 * Świeży odczyt wskazanych ofert + stan karty produktu. Przy okazji poprawia
 * indeks (jak „Odśwież z Allegro") — tylko gdy synchronizacja konta nie trwa.
 */
export async function prepareOffers(refs: Array<{ accountId: string; offerId: string }>): Promise<PreparedOffer[]> {
  const accounts = await listAccounts(getAllegroConfig().env);
  const labelOf = new Map(accounts.map((a) => [a.id, a.label]));
  const seen = new Set<string>();
  const valid = refs.filter((r) => {
    const key = `${r.accountId}:${r.offerId}`;
    if (seen.has(key) || !labelOf.has(r.accountId) || !/^\d{6,}$/.test(r.offerId)) return false;
    seen.add(key);
    return true;
  });

  const reads = await runWithConcurrency(valid, READ_CONCURRENCY, async (r) => ({ ref: r, res: await readOffer(r.accountId, r.offerId) }));

  // Karty produktu: raz na produkt (z kontem pierwszej oferty, która go wskazuje).
  const productOwner = new Map<string, string>();
  for (const { ref, res } of reads) {
    if (res.kind !== "ok" || !res.record.pid) continue;
    if (trustInOffer(res.raw) !== null) continue;
    if (!productOwner.has(res.record.pid)) productOwner.set(res.record.pid, ref.accountId);
  }
  const trustOf = new Map<string, ProductTrust>();
  await runWithConcurrency([...productOwner.entries()], PRODUCT_CONCURRENCY, async ([pid, acc]) => {
    trustOf.set(pid, await readProductTrust(acc, pid));
  });

  const out: PreparedOffer[] = [];
  const perAccount = new Map<string, { up: EanIndexRecord[]; rm: string[] }>();
  const slot = (id: string) => {
    let s = perAccount.get(id);
    if (!s) perAccount.set(id, (s = { up: [], rm: [] }));
    return s;
  };
  for (const { ref, res } of reads) {
    const base = {
      accountId: ref.accountId,
      accountLabel: labelOf.get(ref.accountId) ?? ref.accountId,
      offerId: ref.offerId,
      title: "",
      status: null,
      ean: null,
      images: [],
      catImgs: 0,
      catalogImages: [] as string[],
      descImages: [] as string[],
      pid: null,
      trust: "none" as TrustState,
      trustPaths: null,
      at: Date.now(),
    };
    if (res.kind === "gone") {
      out.push({ ...base, readState: "gone", message: "Oferty nie ma już w Allegro." });
      slot(ref.accountId).rm.push(ref.offerId);
      continue;
    }
    if (res.kind === "error") {
      out.push({ ...base, readState: "error", message: res.message });
      continue;
    }
    const rec = res.record;
    let trust: ProductTrust = { trust: "none", paths: null };
    const inOffer = trustInOffer(res.raw);
    if (inOffer !== null) trust = trustFromPaths(inOffer);
    else if (rec.pid) trust = trustOf.get(rec.pid) ?? { trust: "unknown", paths: null };
    const desc = parseDescription((res.raw as { description?: unknown })?.description);
    out.push({
      ...base,
      readState: "ok",
      title: rec.t,
      status: rec.s || null,
      ean: rec.ean,
      images: rec.imgs,
      catImgs: rec.catImgs,
      catalogImages: catalogImagesOf(res.raw),
      descImages: collectImageUrls(desc.description),
      ...(desc.unsupported ? { descUnsupported: desc.unsupported } : {}),
      pid: rec.pid,
      trust: trust.trust,
      trustPaths: trust.paths,
      ...(trust.note ? { trustNote: trust.note } : {}),
      at: rec.at,
    });
    if (isIndexedStatus(rec.s)) slot(ref.accountId).up.push(rec);
    else slot(ref.accountId).rm.push(rec.id);
  }
  for (const [acc, ch] of perAccount) {
    try {
      await patchIndex(acc, ch.up, ch.rm);
    } catch (err) {
      // Poprawka indeksu to dodatek — jej błąd nie może zepsuć podglądu.
      console.error("[ean-photos] nie udało się poprawić indeksu", { konto: acc, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
