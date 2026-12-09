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
  chooseCatalogImage,
  FIX_PATH_LABEL,
  FIX_STATUS_LABEL,
  fixPathFor,
  NEW_IMAGE,
  planInsertNew,
  planReorder,
  statusFromQc,
  type FixPath,
  type FixStatus,
} from "@/lib/thumbnail-fix-plan";
import type { BgEngine } from "@/lib/thumbnail-process";
import { ENGINE_LABEL } from "@/lib/thumbnail-process";
import type { QcIssue, QcResult } from "@/lib/thumbnail-qc";
import {
  decideOffer,
  DEFAULT_MIN_CONFIDENCE,
  STATE_LABEL,
  thumbnailProblems,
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
  /**
   * Kod oceny modelu; `undefined` = nie pytano albo ocena się nie udała (wtedy `aiError`)
   * — do ponowienia; `null` = model nie ocenił (tylko stan sprzed 07.12 i karta produktu).
   * Audyt 07.12 (M4): awaria oceny galerii zostaje `undefined` + `aiError`, żeby nie
   * zamknęła oferty jako „ocenionej” i dała się ponowić bez nowego skanu.
   */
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

/** Wynik obróbki zdjęcia (ścieżka B) — w pamięci sesji przeglądarki. */
export interface ScanFixProcessed {
  /** Adres pełnego pliku (URL obiektu w tej sesji przeglądarki) — do publikacji i podglądu w pełnym rozmiarze. */
  previewUrl: string;
  /** Mały podgląd do kart raportu (≤ 320 px) — pełny plik rozkodowany w karcie to ok. 26 MB pamięci. */
  smallUrl?: string;
  /** Obrabiane zdjęcie (oryginał). */
  sourceUrl: string;
  width: number;
  height: number;
  bytes: number;
  engine: BgEngine;
  tried: BgEngine[];
  qcPassed: boolean;
  failures: QcIssue[];
  warnings: QcIssue[];
  ms: number;
  fromCache: boolean;
}

/** Karta produktu (ścieżka C). */
export interface ScanCatalog {
  status: "found" | "not_found" | "ambiguous" | "no_ean" | "no_permission";
  source: "offer" | "product" | "gtin" | null;
  productId: string | null;
  productName: string | null;
  images: ScanImage[];
  candidates: Array<{ id: string; name: string }>;
  message: string;
  /** Zdjęcia karty przeszły przez model (z sukcesem albo nie). */
  classified?: boolean;
  costUsd?: number;
}

/**
 * Propozycja poprawki (etap 2). NIC nie jest jeszcze zapisane w Allegro —
 * publikacja i kolejka akceptacji to etap 4.
 */
export interface ScanFix {
  path: FixPath;
  /** `PENDING` — przygotowanie trwa (obróbka, katalog, ocena). */
  status: FixStatus | "PENDING";
  reasons: string[];
  lowConfidence: boolean;
  /** Proponowana kolejność galerii: adresy + `NEW_IMAGE` (adres powstanie przy publikacji). */
  order: string[] | null;
  /** Oryginał zastąpiony przez nową wersję (pełna galeria — decyzja 11.8-1 A). */
  replaced: string | null;
  /** Nowa miniatura: istniejący adres (A, C) albo `NEW_IMAGE` (zdjęcie obrobione). */
  newImage: string | null;
  processed?: ScanFixProcessed;
  catalog?: ScanCatalog;
  /**
   * Człowiek zatwierdził poprawkę „do ręcznej weryfikacji” mimo nieudanej
   * kontroli jakości (09.12.2026) — status `READY`, powody kontroli zostają.
   */
  manualApproval?: boolean;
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
  thumb?: { bg: BackgroundClass | null; whiteShare?: number; phash?: string | null };
  /**
   * Tanie sprawdzenie TREŚCI białej miniatury (03.11) — sama miniatura, model
   * `SCREEN_MODEL`. `code: null` = model nie ocenił (można ponowić). Zastrzeżenie
   * kieruje ofertę do galerii i oceny modelem-sędzią; po ocenie galerii o wyniku
   * decydują już oceny galerii, nie to sprawdzenie.
   */
  screen?: { code: string | null; error?: string; erotica?: boolean | null };
  gallery?: ScanGallery;
  /** Galeria przeszła przez model (z sukcesem albo nie). */
  classified?: boolean;
  costUsd?: number;
  error?: string;
  /** Etap 2: propozycja poprawki. */
  fix?: ScanFix;
}

export type FixBucket = "FIX_READY" | "FIX_REVIEW" | "FIX_NEEDS_PHOTO" | "FIX_NEEDS_DECISION" | "FIX_FAILED";

export type ReportBucket = DecisionState | FixBucket | "POMINIETE" | "KATALOG" | "BLAD" | "W_TOKU";

const FIX_BUCKET: Record<FixStatus, FixBucket> = {
  READY: "FIX_READY",
  REVIEW: "FIX_REVIEW",
  NEEDS_PHOTO: "FIX_NEEDS_PHOTO",
  NEEDS_DECISION: "FIX_NEEDS_DECISION",
  FAILED: "FIX_FAILED",
};

/** Kolejność kategorii w raporcie — najpierw przygotowane poprawki, potem to, co da się poprawić. */
export const BUCKET_ORDER: ReportBucket[] = [
  "FIX_READY",
  "FIX_REVIEW",
  "FIX_NEEDS_PHOTO",
  "FIX_NEEDS_DECISION",
  "FIX_FAILED",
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
  FIX_READY: FIX_STATUS_LABEL.READY,
  FIX_REVIEW: FIX_STATUS_LABEL.REVIEW,
  FIX_NEEDS_PHOTO: FIX_STATUS_LABEL.NEEDS_PHOTO,
  FIX_NEEDS_DECISION: FIX_STATUS_LABEL.NEEDS_DECISION,
  FIX_FAILED: FIX_STATUS_LABEL.FAILED,
  POMINIETE: "pominięte (NIVEA, zestaw)",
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

/**
 * ETAPOWANIE OCENY MODELEM — oszczędność bez zmiany wyniku.
 *
 * Tura 1: miniatura + zdjęcia, które piksele uznały za białe (albo nieczytelne —
 * wtedy o bieli rozstrzyga model). Tylko one mogą dać werdykt OK albo ZŁA KOLEJNOŚĆ
 * (kandydat ścieżki A musi mieć białe tło — `thumbnailProblems`), więc gdy tura 1
 * go da, reszta galerii nic by nie zmieniła.
 * Tura 2: pozostałe zdjęcia — wyłącznie gdy po turze 1 wychodzi DO OBRÓBKI albo
 * BRAK PACKSHOTU (lepszy kandydat do obróbki może być na zdjęciu z tłem).
 *
 * Zwraca adresy do wysłania w następnej turze albo `null`, gdy nie ma czego wysyłać.
 * Gwarancja (test „etapowanie = ocena całej galerii”): werdykt i kandydat po
 * turach są takie same jak po ocenie wszystkich zdjęć naraz.
 */
export function nextClassifyUrls(o: ScanOffer): string[] | null {
  const images = o.gallery?.images ?? [];
  const pending = images.filter((img) => img.code === undefined);
  if (pending.length === 0) return null;
  // Piksele części zdjęć jeszcze nieznane (oferta zmieniła się od skanu) — bez etapowania.
  if (images.some((img) => img.bg === undefined)) return pending.map((img) => img.url);
  const first = pending.filter((img) => img === images[0] || img.bg === "white" || img.bg === null);
  if (first.length > 0) return first.map((img) => img.url);
  const state = decideOffer(toSignals(images), { erotica: o.gallery?.erotica === true }).state;
  return state === "DO_OBROBKI" || state === "BRAK_PACKSHOTU" ? pending.map((img) => img.url) : null;
}

/** Zdjęcia galerii, których ocena modelem się nie udała (do ponowienia) — M4. */
export function failedImages(o: ScanOffer): ScanImage[] {
  return (o.gallery?.images ?? []).filter((img) => img.code === undefined && !!img.aiError);
}

/** Część galerii oceniona, ale werdykt wymaga kolejnej tury (np. przerwana ocena). */
function partiallyClassified(o: ScanOffer): boolean {
  const images = o.gallery?.images ?? [];
  return images.some((img) => img.code !== undefined) && nextClassifyUrls(o) !== null;
}

/**
 * Liczba zdjęć do oceny: `first` — pierwsza tura (najmniej, jeśli wszystkie oferty
 * rozstrzygną się na zdjęciach z białym tłem), `all` — wszystkie nieocenione
 * (górna granica). Do szacunku kosztu w UI.
 */
export function classifyImageCounts(o: ScanOffer): { first: number; all: number } {
  const all = (o.gallery?.images ?? []).filter((img) => img.code === undefined).length;
  return { first: nextClassifyUrls(o)?.length ?? 0, all };
}

/**
 * Wynik sprawdzenia treści białej miniatury: `null` — nie sprawdzano albo model
 * nie ocenił; `problems` puste — miniatura zgodna z zasadami.
 */
export function screenResult(o: ScanOffer): { problems: string[]; lowConfidence: boolean } | null {
  const ai = o.screen?.code ? parseImageCode(o.screen.code) : null;
  const bg = thumbBg(o);
  if (!ai || bg === undefined) return null;
  const img: GalleryImageSignals = { url: o.thumbUrl ?? "", bg, ai };
  const problems = thumbnailProblems(img, o.screen?.erotica ?? o.gallery?.erotica === true);
  return { problems, lowConfidence: ai.confidence < DEFAULT_MIN_CONFIDENCE };
}

/** Tło miniatury z pikseli: z galerii (świeższa), a bez niej z sita listy. */
function thumbBg(o: ScanOffer): BackgroundClass | null | undefined {
  return o.gallery ? o.gallery.images[0]?.bg : o.thumb?.bg;
}

/** Sprawdzenie miniatury zgłosiło zastrzeżenie — oferta potrzebuje galerii i sędziego. */
export function screenFlagged(o: ScanOffer): boolean {
  return (screenResult(o)?.problems.length ?? 0) > 0;
}

/**
 * Czy białą miniaturę sprawdzić modelem (tanio, sama miniatura). Ponawiamy też awarię.
 * Także z galerią (tryb „Wybrane oferty”), dopóki galerii nie ocenił sędzia; w trybie
 * dokładnym sędzia i tak ocenia każdą galerię — sprawdzenie byłoby podwójnym kosztem.
 */
export function needsScreen(o: ScanOffer, deep: boolean): boolean {
  if (deep || o.excluded || o.error || o.classified) return false;
  // Galerię już oceniano (także nieudanie — M4: ponawia się ocena galerii, nie sprawdzenie).
  if (o.gallery && (o.gallery.usesCatalogImages || o.gallery.images.some((img) => img.code !== undefined || img.aiError))) return false;
  return thumbBg(o) === "white" && (o.screen === undefined || o.screen.code === null);
}

function screenOkDecision(lowConfidence: boolean): OfferDecision {
  return {
    state: "OK",
    source: "model",
    candidateIndex: null,
    lowConfidence,
    candidateHasOverlay: false,
    reasons: ["Miniatura na białym tle (pomiar pikseli), treść sprawdzona modelem — zgodna z zasadami."],
  };
}

/** Kategoria raportu i werdykt oferty na bieżącym etapie skanu. */
export function offerBucket(o: ScanOffer): { bucket: ReportBucket; decision: OfferDecision | null } {
  if (o.excluded) return { bucket: "POMINIETE", decision: null };
  if (o.gallery) {
    if (o.gallery.usesCatalogImages) return { bucket: "KATALOG", decision: null };
    if (o.gallery.images.some((img) => img.bg === undefined)) return { bucket: "W_TOKU", decision: null };
    const screen = screenResult(o);
    // M4 (audyt 07.12): nieudana ocena modelem to nie wynik — oferta czeka na ponowienie.
    const failed = o.classified ? [] : failedImages(o);
    if (failed.length > 0) {
      const first = o.gallery.images[0];
      return {
        bucket: "DO_KLASYFIKACJI",
        decision: {
          state: "DO_KLASYFIKACJI",
          source: "model",
          candidateIndex: null,
          lowConfidence: false,
          candidateHasOverlay: false,
          reasons: [
            `Model nie ocenił ${failed.includes(first) ? "miniatury" : `${failed.length} zdj. galerii`} (${failed[0].aiError}) — wyniku nie ma; ponów ocenę modelem.`,
            ...(screen && screen.problems.length > 0 ? [`Sprawdzenie miniatury: ${screen.problems.join("; ")}.`] : []),
          ],
        },
      };
    }
    if (screen && o.gallery.images.every((img) => img.code === undefined)) {
      // Biała miniatura z zastrzeżeniem: bez oceny galerii piksele dałyby „OK” — nie dają.
      if (screen.problems.length > 0) {
        return {
          bucket: "DO_KLASYFIKACJI",
          decision: {
            state: "DO_KLASYFIKACJI",
            source: "model",
            candidateIndex: null,
            lowConfidence: false,
            candidateHasOverlay: false,
            reasons: [`Sprawdzenie miniatury: ${screen.problems.join("; ")} — galeria czeka na ocenę modelem.`],
          },
        };
      }
      return { bucket: "OK", decision: screenOkDecision(screen.lowConfidence) };
    }
    // M5 (audyt 07.12): zastrzeżenie ze sprawdzenia, a sędzia nie ocenił miniatury — wyniku
    // nie ma. Bez tego piksele (białe tło) dawały „OK” i zastrzeżenie znikało.
    if (screen && screen.problems.length > 0 && o.gallery.images[0]?.code === null) {
      return {
        bucket: "NIE_SPRAWDZONO",
        decision: {
          state: "NIE_SPRAWDZONO",
          source: null,
          candidateIndex: null,
          lowConfidence: false,
          candidateHasOverlay: false,
          reasons: [`Sprawdzenie miniatury: ${screen.problems.join("; ")} — model nie ocenił miniatury w galerii, wyniku nie ma.`],
        },
      };
    }
    if (!o.classified && partiallyClassified(o)) {
      // Werdykt z części galerii nie jest ostateczny — nie pokazujemy go jako wyniku.
      return {
        bucket: "DO_KLASYFIKACJI",
        decision: {
          state: "DO_KLASYFIKACJI",
          source: "model",
          candidateIndex: null,
          lowConfidence: false,
          candidateHasOverlay: false,
          reasons: ["Oceniono miniaturę i zdjęcia z białym tłem — potrzebna ocena pozostałych zdjęć galerii."],
        },
      };
    }
    const decision = decideOffer(toSignals(o.gallery.images), { erotica: o.gallery.erotica === true });
    if (o.fix && o.fix.status !== "PENDING") return { bucket: FIX_BUCKET[o.fix.status], decision };
    return { bucket: decision.state, decision };
  }
  if (o.error) return { bucket: "BLAD", decision: null };
  if (o.thumb) {
    const screen = o.thumb.bg === "white" ? screenResult(o) : null;
    if (screen) {
      // Zastrzeżenie → czeka na galerię (pobiera ją krok sprawdzania); bez zastrzeżeń → OK z modelu.
      if (screen.problems.length > 0) return { bucket: "W_TOKU", decision: null };
      return { bucket: "OK", decision: screenOkDecision(screen.lowConfidence) };
    }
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
  return deep || o.thumb.bg !== "white" || screenFlagged(o);
}

/** Czy galeria czeka na ocenę modelu. */
export function needsClassification(o: ScanOffer, deep: boolean): boolean {
  if (o.excluded || o.classified || o.fix || !o.gallery || o.gallery.usesCatalogImages) return false;
  if (o.gallery.images.length === 0) return false;
  if (o.gallery.images.some((img) => img.bg === undefined)) return false;
  // Ocena przerwana między turami — dokończyć (oceny z tury 1 są w cache, nie płacimy drugi raz).
  if (o.gallery.images.some((img) => img.code !== undefined)) return nextClassifyUrls(o) !== null;
  // Ocena nieudana (M4) — do ponowienia także bez trybu dokładnego.
  if (failedImages(o).length > 0) return true;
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
export function planClassifyWaves(
  offers: ScanOffer[],
  imagesOf: (o: ScanOffer) => ScanImage[] = (o) => o.gallery?.images ?? [],
): ScanOffer[][] {
  const waves: ScanOffer[][] = [];
  /** Klucze ocenione we wcześniejszych falach — będą w cache, więc nie kolidują. */
  const done = new Set<string>();
  let pending = offers;
  while (pending.length > 0) {
    const seen = new Set<string>();
    const wave: ScanOffer[] = [];
    const deferred: ScanOffer[] = [];
    for (const o of pending) {
      const fresh = imagesOf(o)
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

/** Szacunek sprawdzenia białych miniatur: jedno zdjęcie na ofertę (górna granica jak wyżej). */
export function estimateScreenCostUsd(offers: number, model: string): number {
  return estimateClassifyCostUsd(new Array<number>(offers).fill(1), model);
}

/** Wiersz eksportu (CSV/XLSX) — jedna oferta. */
export function reportRow(o: ScanOffer): Array<string | number> {
  const { bucket, decision } = offerBucket(o);
  const images = o.gallery?.images ?? [];
  const cand = decision?.candidateIndex ?? null;
  const thumbCode = images[0]?.code
    ? parseImageCode(images[0].code)
    : o.screen?.code
      ? parseImageCode(o.screen.code)
      : null;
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
    o.fix ? FIX_PATH_LABEL[o.fix.path] : "",
    o.fix ? (o.fix.status === "PENDING" ? "w toku" : FIX_STATUS_LABEL[o.fix.status]) + (o.fix.manualApproval ? " (zatwierdzone ręcznie)" : "") : "",
    o.fix?.lowConfidence ? "tak" : "",
    o.fix?.newImage && o.fix.newImage !== NEW_IMAGE ? o.fix.newImage : o.fix?.processed ? "obrobione (w sesji)" : "",
    o.fix?.order ? o.fix.order.map((u) => (u === NEW_IMAGE ? "NOWA" : u)).join(" , ") : "",
    o.fix?.replaced ?? "",
    o.fix?.processed ? ENGINE_LABEL[o.fix.processed.engine] : "",
    o.fix?.processed ? `${o.fix.processed.width}×${o.fix.processed.height}` : "",
    o.fix?.catalog ? o.fix.catalog.message : "",
    o.fix ? o.fix.reasons.join(" | ") : "",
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
  "Poprawka — ścieżka",
  "Poprawka — status",
  "Poprawka — niska pewność",
  "Nowa miniatura",
  "Proponowana kolejność zdjęć",
  "Zastąpiony oryginał (pełna galeria)",
  "Silnik tła",
  "Wymiary nowej miniatury",
  "Karta produktu",
  "Poprawka — uwagi",
] as const;

// ---- Etap 2: przygotowanie poprawek (czysta logika) ---------------------------

/** Liczba zdjęć liczonych do limitu Allegro poza zdjęciami oferty (karta produktu). */
function catalogCount(o: ScanOffer): number {
  return o.gallery?.catalogImages.length ?? 0;
}

/** Ścieżka poprawki dla oferty (`null` — nic do zrobienia albo za wcześnie). */
export function fixPathOf(o: ScanOffer): { path: FixPath; decision: OfferDecision } | null {
  if (o.excluded || !o.gallery || o.gallery.usesCatalogImages) return null;
  const { decision } = offerBucket(o);
  if (!decision) return null;
  const path = fixPathFor(decision.state);
  return path ? { path, decision } : null;
}

/** Ścieżka A: kandydat na 1. miejsce — gotowe od razu (nic nie obrabiamy). */
export function reorderFix(o: ScanOffer, decision: OfferDecision): ScanFix {
  const images = (o.gallery?.images ?? []).map((img) => img.url);
  const cand = decision.candidateIndex;
  if (cand === null || cand <= 0 || cand >= images.length) {
    return {
      path: "A",
      status: "FAILED",
      reasons: ["Brak kandydata na miniaturę w galerii."],
      lowConfidence: true,
      order: null,
      replaced: null,
      newImage: null,
    };
  }
  return {
    path: "A",
    status: "READY",
    reasons: [
      `Zdjęcie ${cand + 1} na 1. miejsce; pozostałe zdjęcia w tej samej kolejności. Nic nie jest obrabiane ani wgrywane.`,
      ...(decision.lowConfidence ? ["Niska pewność oceny modelu — obejrzyj przed akceptacją."] : []),
    ],
    lowConfidence: decision.lowConfidence,
    order: planReorder(images, cand),
    replaced: null,
    newImage: images[cand],
  };
}

/** Wynik obróbki (z Workera) w postaci potrzebnej do planu. */
export interface ProcessedInput {
  previewUrl: string;
  smallUrl?: string;
  sourceUrl: string;
  width: number;
  height: number;
  bytes: number;
  engine: BgEngine;
  tried: BgEngine[];
  qc: Pick<QcResult, "passed" | "failures" | "warnings">;
  encodedFailures: QcIssue[];
  modelSkipped?: string;
  ms: number;
  fromCache: boolean;
}

/**
 * Ścieżki B i C (po obróbce): nowa miniatura na 1. miejscu.
 * `originalIndex` — indeks obrabianego zdjęcia w galerii oferty (B) albo
 * `null`, gdy źródłem jest karta produktu (C).
 */
export function processedFix(
  o: ScanOffer,
  path: FixPath,
  originalIndex: number | null,
  p: ProcessedInput,
  opts: { maxImages: number; candidateHasOverlay: boolean; catalog?: ScanCatalog },
): ScanFix {
  const images = (o.gallery?.images ?? []).map((img) => img.url);
  const qc = statusFromQc(p.qc, p.encodedFailures);
  const reasons = [...qc.reasons];
  let status: FixStatus = qc.status;
  let lowConfidence = qc.lowConfidence;
  if (opts.candidateHasOverlay) {
    lowConfidence = true;
    reasons.push("Model galerii widział na tym zdjęciu nałożony napis — sprawdź, czy nic nie zostało na produkcie.");
  }
  if (p.modelSkipped && status !== "READY") reasons.push(p.modelSkipped);
  const plan = planInsertNew(images, {
    newImage: NEW_IMAGE,
    originalIndex,
    catalogCount: catalogCount(o),
    maxImages: opts.maxImages,
  });
  let order: string[] | null = null;
  let replaced: string | null = null;
  if (plan.ok) {
    order = plan.order;
    replaced = plan.replaced;
    if (replaced) reasons.push("Galeria pełna — nowa wersja zastępuje swój oryginał (wyjątek od zasady „oryginał zostaje”).");
  } else {
    if (status === "READY") status = "NEEDS_DECISION";
    reasons.push(plan.reason);
  }
  return {
    path,
    status,
    reasons,
    lowConfidence,
    order,
    replaced,
    newImage: NEW_IMAGE,
    processed: {
      previewUrl: p.previewUrl,
      ...(p.smallUrl ? { smallUrl: p.smallUrl } : {}),
      sourceUrl: p.sourceUrl,
      width: p.width,
      height: p.height,
      bytes: p.bytes,
      engine: p.engine,
      tried: p.tried,
      qcPassed: p.qc.passed && p.encodedFailures.length === 0,
      failures: [...p.qc.failures, ...p.encodedFailures],
      warnings: p.qc.warnings,
      ms: p.ms,
      fromCache: p.fromCache,
    },
    ...(opts.catalog ? { catalog: opts.catalog } : {}),
  };
}

/**
 * Czy poprawkę „do ręcznej weryfikacji” wolno zatwierdzić ręcznie: jest
 * proponowana kolejność, a nowa miniatura (gdy jest) leży jeszcze w tej karcie
 * przeglądarki. Inne statusy (wymaga zdjęcia, wymaga decyzji, błąd) — nie.
 */
export function canApproveManually(fix: ScanFix | undefined): boolean {
  if (!fix || fix.status !== "REVIEW" || fix.manualApproval) return false;
  if (!fix.order || fix.order.length === 0) return false;
  if (fix.order.includes(NEW_IMAGE) && !fix.processed?.previewUrl) return false;
  return true;
}

/** Ręczne zatwierdzenie (REVIEW → READY); `null`, gdy nie wolno. Powody kontroli zostają. */
export function approveFixManually(fix: ScanFix | undefined): ScanFix | null {
  if (!fix || !canApproveManually(fix)) return null;
  return { ...fix, status: "READY", lowConfidence: true, manualApproval: true };
}

/** Cofnięcie ręcznego zatwierdzenia (READY → REVIEW); `null`, gdy nie było zatwierdzenia. */
export function revokeManualApproval(fix: ScanFix | undefined): ScanFix | null {
  if (!fix || !fix.manualApproval || fix.status !== "READY") return null;
  const next: ScanFix = { ...fix, status: "REVIEW" };
  delete next.manualApproval;
  return next;
}

/** Błąd przygotowania (np. zdjęcie nieczytelne) — można ponowić. */
export function failedFix(path: FixPath, message: string, catalog?: ScanCatalog): ScanFix {
  return {
    path,
    status: "FAILED",
    reasons: [message],
    lowConfidence: true,
    order: null,
    replaced: null,
    newImage: null,
    ...(catalog ? { catalog } : {}),
  };
}

export type CatalogStep =
  | { kind: "fix"; fix: ScanFix }
  /** Zdjęcia karty czekają na piksele albo na ocenę modelem. */
  | { kind: "wait" }
  /** Packshot z karty z innym tłem — do obróbki (ścieżka B na zdjęciu karty). */
  | { kind: "process"; url: string };

/**
 * Ścieżka C: co zrobić z kartą produktu. Packshot na białym → gotowe
 * (istniejący adres z bazy Allegro, bez wgrywania); packshot z innym tłem →
 * obróbka; brak packshotu / brak karty → „wymaga zdjęcia"; kilka produktów
 * pod jednym EAN → „wymaga decyzji".
 */
export function catalogStep(o: ScanOffer, maxImages: number): CatalogStep {
  const c = o.fix?.catalog;
  if (!c) return { kind: "wait" };
  const base = { path: "C" as const, order: null, replaced: null, newImage: null, catalog: c };
  if (c.status === "ambiguous") {
    return {
      kind: "fix",
      fix: { ...base, status: "NEEDS_DECISION", lowConfidence: true, reasons: [c.message, ...c.candidates.map((p) => `• ${p.name} (${p.id})`)] },
    };
  }
  if (c.status === "no_permission") return { kind: "fix", fix: failedFix("C", c.message, c) };
  if (c.status !== "found" || c.images.length === 0) {
    return {
      kind: "fix",
      fix: { ...base, status: "NEEDS_PHOTO", lowConfidence: false, reasons: [c.message, "Potrzebne zdjęcie produktu (nie generujemy go)."] },
    };
  }
  if (c.images.some((img) => img.bg === undefined) || !c.classified) return { kind: "wait" };
  const choice = chooseCatalogImage(toSignals(c.images), o.gallery?.erotica === true);
  if (choice.kind === "none") {
    return { kind: "fix", fix: { ...base, status: "NEEDS_PHOTO", lowConfidence: false, reasons: [choice.reason] } };
  }
  const url = c.images[choice.index].url;
  if (choice.kind === "process") return { kind: "process", url };
  const images = (o.gallery?.images ?? []).map((img) => img.url);
  const plan = planInsertNew(images, { newImage: url, originalIndex: null, catalogCount: catalogCount(o), maxImages });
  const ai = c.images[choice.index].code ? parseImageCode(c.images[choice.index].code as string) : null;
  return {
    kind: "fix",
    fix: {
      ...base,
      status: plan.ok ? "READY" : "NEEDS_DECISION",
      lowConfidence: !!ai && ai.confidence < 6 / 9,
      reasons: [
        `Zdjęcie ${choice.index + 1} karty produktu (${c.productName ?? c.productId ?? "produkt"}) na 1. miejsce — istniejący plik Allegro, bez wgrywania.`,
        ...(plan.ok ? [] : [plan.reason]),
      ],
      order: plan.ok ? plan.order : null,
      newImage: url,
    },
  };
}

/** Oferty ścieżki C, których zdjęcia karty czekają na ocenę modelem (płatne). */
export function needsCatalogClassification(o: ScanOffer): boolean {
  const c = o.fix?.catalog;
  return (
    !!c &&
    o.fix?.status === "PENDING" &&
    c.status === "found" &&
    !c.classified &&
    c.images.length > 0 &&
    c.images.every((img) => img.bg !== undefined)
  );
}
