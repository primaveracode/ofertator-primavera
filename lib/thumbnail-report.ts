/**
 * Raport „Poprawy miniatur" — CZYSTY moduł: model danych skanu w przeglądarce,
 * przypisanie oferty do kategorii raportu, kolejne kroki skanu i szacunek
 * kosztu. Bez sieci i bez DOM — testowany w tests/thumbnail-logic.test.js.
 */
import { ratesFor } from "@/lib/image-cost";
import type { BackgroundClass } from "@/lib/thumbnail-heuristics";
import { BACKGROUND_LABEL } from "@/lib/thumbnail-heuristics";
import { IMAGE_TYPE_LABEL, normalizeTitleForCache, parseImageCode } from "@/lib/thumbnail-contract";
import {
  decideOffer,
  STATE_LABEL,
  type DecisionState,
  type GalleryImageSignals,
  type OfferDecision,
} from "@/lib/thumbnail-verdict";

/** Jedno zdjęcie galerii w trakcie skanu. */
export interface ScanImage {
  url: string;
  /** `undefined` = piksele jeszcze nieprzeanalizowane; `null` = nie dało się odczytać. */
  bg?: BackgroundClass | null;
  whiteShare?: number;
  phash?: string | null;
  /** Kod oceny modelu; `undefined` = nie pytano, `null` = model nie ocenił. */
  code?: string | null;
  aiError?: string;
}

export interface ScanGallery {
  images: ScanImage[];
  catalogImages: string[];
  usesCatalogImages: boolean;
  erotica: boolean | null;
  productId: string | null;
  ean: string | null;
}

/** Oferta w trakcie skanu. Klucz = konto + ID (ta sama oferta nie istnieje na dwóch kontach). */
export interface ScanOffer {
  key: string;
  accountId: string;
  accountLabel: string;
  offerId: string;
  title: string;
  thumbUrl: string | null;
  categoryId: string | null;
  /** Zakaz analizy (NIVEA) — oferty nie sprawdzamy wcale. */
  excluded?: string;
  /** Wynik sita miniatury (piksele). */
  thumb?: { bg: BackgroundClass | null; whiteShare?: number };
  gallery?: ScanGallery;
  /** Galeria przeszła przez model (z sukcesem albo nie). */
  classified?: boolean;
  costUsd?: number;
  error?: string;
}

export type ReportBucket = DecisionState | "POMINIETE" | "KATALOG" | "BLAD" | "W_TOKU";

/** Kolejność kategorii w raporcie — najpierw to, co da się poprawić. */
export const BUCKET_ORDER: ReportBucket[] = [
  "ZLA_KOLEJNOSC",
  "DO_OBROBKI",
  "BRAK_PACKSHOTU",
  "DO_KLASYFIKACJI",
  "NIE_SPRAWDZONO",
  "BLAD",
  "KATALOG",
  "POMINIETE",
  "W_TOKU",
  "OK",
];

export const BUCKET_LABEL: Record<ReportBucket, string> = {
  ...STATE_LABEL,
  POMINIETE: "pominięte (zakaz)",
  KATALOG: "zdjęcia z karty produktu",
  BLAD: "błąd odczytu",
  W_TOKU: "w toku",
};

function toSignals(images: ScanImage[]): GalleryImageSignals[] {
  return images.map((img) => ({
    url: img.url,
    bg: img.bg ?? null,
    whiteShare: img.whiteShare,
    ai: img.code === undefined ? undefined : img.code === null ? null : parseImageCode(img.code),
  }));
}

/** Kategoria raportu i werdykt oferty na bieżącym etapie skanu. */
export function offerBucket(o: ScanOffer): { bucket: ReportBucket; decision: OfferDecision | null } {
  if (o.excluded) return { bucket: "POMINIETE", decision: null };
  if (o.gallery) {
    if (o.gallery.usesCatalogImages) return { bucket: "KATALOG", decision: null };
    if (o.gallery.images.some((img) => img.bg === undefined)) return { bucket: "W_TOKU", decision: null };
    const decision = decideOffer(toSignals(o.gallery.images), { erotica: o.gallery.erotica === true });
    return { bucket: decision.state, decision };
  }
  if (o.error) return { bucket: "BLAD", decision: null };
  if (o.thumb) {
    const decision = decideOffer([{ url: o.thumbUrl ?? "", bg: o.thumb.bg, whiteShare: o.thumb.whiteShare }], {
      erotica: false,
    });
    // Bez galerii nie wiemy nic o kolejności — niebiała miniatura czeka na galerię.
    return { bucket: decision.state === "OK" ? "OK" : "W_TOKU", decision };
  }
  return { bucket: "W_TOKU", decision: null };
}

/** Czy pobrać pełną galerię (miniatura nie przeszła sita albo tryb dokładny). */
export function needsGallery(o: ScanOffer, deep: boolean): boolean {
  if (o.excluded || o.gallery || o.error) return false;
  if (!o.thumb) return false;
  return deep || o.thumb.bg !== "white";
}

/** Czy galeria czeka na ocenę modelu. */
export function needsClassification(o: ScanOffer, deep: boolean): boolean {
  if (o.excluded || o.classified || !o.gallery || o.gallery.usesCatalogImages) return false;
  if (o.gallery.images.length === 0) return false;
  if (o.gallery.images.some((img) => img.bg === undefined)) return false;
  return deep || offerBucket(o).bucket === "DO_KLASYFIKACJI";
}

/** Klucz treści zdjęcia po stronie klienta — to samo, co serwer bierze do klucza cache (bez modelu). */
function contentKey(img: ScanImage, title: string): string {
  return `${img.phash ?? img.url}|${normalizeTitleForCache(title)}`;
}

/**
 * Dzieli oferty do oceny na FALE, w których żadne dwie oferty nie mają
 * wspólnego zdjęcia (ta sama treść + ten sam tytuł).
 *
 * 🔴 Po co: cache ocen zapisuje się PO wywołaniu modelu. Gdy dwie kopie tej
 * samej oferty (np. na dwóch kontach) lecą równolegle, obie sprawdzają cache,
 * zanim któraś do niego zapisze — i płacimy dwa razy (zmierzone w teście UI
 * 06.10: 12 ofert, 0 trafień w cache). Kopia trafia więc do KOLEJNEJ fali,
 * która startuje po zakończeniu poprzedniej — i wtedy wszystko ma w cache.
 * Wewnątrz fali równoległość jest bezpieczna.
 */
export function planClassifyWaves(offers: ScanOffer[]): ScanOffer[][] {
  const waves: ScanOffer[][] = [];
  /** Klucze ocenione we wcześniejszych falach — będą w cache, więc nie kolidują. */
  const done = new Set<string>();
  let pending = offers;
  while (pending.length > 0) {
    const seen = new Set<string>();
    const wave: ScanOffer[] = [];
    const deferred: ScanOffer[] = [];
    for (const o of pending) {
      const fresh = (o.gallery?.images ?? [])
        .map((img) => contentKey(img, o.title))
        .filter((k) => !done.has(k));
      if (fresh.some((k) => seen.has(k))) {
        deferred.push(o);
      } else {
        fresh.forEach((k) => seen.add(k));
        wave.push(o);
      }
    }
    waves.push(wave);
    seen.forEach((k) => done.add(k));
    pending = deferred;
  }
  return waves;
}

/**
 * Szacunek kosztu oceny modelem (USD) — z POMIARU 2026-10-06 (7 galerii,
 * 43 zdjęcia): zdjęcie 512 px = 361 tokenów, narzut oferty ~790 tokenów
 * (prompt + tytuł + podpisy), odpowiedź ~16 tokenów na zdjęcie. Mnożnik 1,2
 * — szacunek ma być górną granicą (bez trafień w cache), nie obietnicą.
 */
export function estimateClassifyCostUsd(imagesPerOffer: number[], model: string): number {
  const r = ratesFor(model);
  let input = 0;
  let output = 0;
  for (const n of imagesPerOffer) {
    input += 361 * n + 800;
    output += 18 * n + 20;
  }
  return ((input * r.inputPerMTok + output * r.outputPerMTok) / 1_000_000) * 1.2;
}

/** Wiersz eksportu (CSV/XLSX) — jedna oferta. */
export function reportRow(o: ScanOffer): Array<string | number> {
  const { bucket, decision } = offerBucket(o);
  const images = o.gallery?.images ?? [];
  const cand = decision?.candidateIndex ?? null;
  const thumbCode = images[0]?.code ? parseImageCode(images[0].code) : null;
  const thumbBg = images[0]?.bg ?? o.thumb?.bg ?? null;
  return [
    o.accountLabel,
    o.offerId,
    o.title,
    BUCKET_LABEL[bucket],
    cand !== null ? cand + 1 : "",
    o.thumbUrl ?? images[0]?.url ?? "",
    cand !== null ? images[cand]?.url ?? "" : "",
    thumbBg ? BACKGROUND_LABEL[thumbBg] : "",
    thumbCode ? IMAGE_TYPE_LABEL[thumbCode.type] : "",
    o.gallery?.erotica === true ? "tak" : o.gallery?.erotica === false ? "nie" : "",
    o.gallery?.ean ?? "",
    o.gallery?.productId ?? "",
    decision?.lowConfidence ? "tak" : "",
    o.excluded ?? o.error ?? (decision?.reasons ?? []).join(" | "),
    o.costUsd !== undefined ? Number(o.costUsd.toFixed(5)) : "",
  ];
}

export const REPORT_HEADERS = [
  "Konto",
  "ID oferty",
  "Tytuł",
  "Wynik",
  "Kandydat na miniaturę (pozycja)",
  "Obecna miniatura",
  "Zdjęcie-kandydat",
  "Tło miniatury",
  "Treść miniatury",
  "Erotyka",
  "EAN",
  "Produkt w katalogu",
  "Niska pewność",
  "Uzasadnienie",
  "Koszt modelu (USD)",
] as const;
