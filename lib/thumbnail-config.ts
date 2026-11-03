/**
 * Typowany dostęp do `config/allegro-image-rules.json` — jedynego miejsca,
 * w którym leżą zasady Allegro dla zdjęć i progi funkcji „Poprawa miniatur".
 * Moduł czysty (bez sieci), wspólny dla przeglądarki, serwera i testów.
 *
 * 🔴 Nie wpisuj progów na sztywno w kodzie heurystyk ani UI — czytaj je stąd.
 */
import rules from "@/config/allegro-image-rules.json";

export interface HeuristicsConfig {
  /** Szerokość pasa przy krawędziach, w procentach krótszego boku. */
  edgeBandPercent: number;
  /** Piksel jasny (min kanał ≥) i neutralny = kandydat na tło. */
  backgroundMinChannel: number;
  /** max(R,G,B) − min(R,G,B) ≤ tej wartości = odcień neutralny (bez koloru). */
  backgroundMaxSaturation: number;
  /** Tło musi zajmować ≥ tej części pasa, żeby dało się je ocenić. */
  backgroundDominantShare: number;
  /** Kanał ≥ tej wartości = biel (tolerancja szumu JPEG w wariancie 128 px). */
  whiteMinChannel: number;
  /** Udział pikseli tła ≥ `whiteMinChannel`, przy którym tło jest białe. */
  whiteShareOfBackground: number;
}

function num(entry: { value: unknown } | undefined, fallback: number): number {
  return typeof entry?.value === "number" && Number.isFinite(entry.value)
    ? entry.value
    : fallback;
}

const h = rules.ofertator.heuristics;

export const HEURISTICS_CONFIG: HeuristicsConfig = {
  edgeBandPercent: num(h.edgeBandPercent, 4),
  backgroundMinChannel: num(h.backgroundMinChannel, 225),
  backgroundMaxSaturation: num(h.backgroundMaxSaturation, 10),
  backgroundDominantShare: num(h.backgroundDominantShare, 0.85),
  whiteMinChannel: num(h.whiteMinChannel, 250),
  whiteShareOfBackground: num(h.whiteShareOfBackground, 0.85),
};

/**
 * Wariant serwera Allegro, na którym liczymy heurystyki i hash percepcyjny.
 * Zawsze TEN SAM dla miniatury i galerii — hash z różnych wariantów się różni.
 */
export const ANALYSIS_VARIANT = "s80";

/** Zasady Allegro (sekcja `allegro`), np. do wyświetlenia w UI. */
export const ALLEGRO_IMAGE_RULES = rules.allegro;

/** Data, na którą zasady zostały sprawdzone u źródła. */
export const RULES_VERIFIED_AT: string = rules.verifiedAt;

/** Rozmiar wariantu zdjęcia wysyłanego do modelu (`/s512/`). */
export const CLASSIFY_IMAGE_PX: number = num(rules.ofertator.classification.imageSizePx, 512);

/**
 * Model-sędzia galerii domyślnie wybrany w UI (walidowany białą listą na serwerze).
 * Od 03.11 Sonnet 5.5 — pomiar w `config/allegro-image-rules.json`.
 */
export const CLASSIFY_DEFAULT_MODEL: string = String(
  rules.ofertator.classification.model.value,
);

/** Model taniego sprawdzenia treści białej miniatury (sama miniatura, bez galerii). */
export const SCREEN_MODEL: string = String(rules.ofertator.classification.screenModel.value);

// ---- Etap 2: kompozycja, wymiana tła, kontrola jakości ---------------------

export interface CompositionConfig {
  /** Dłuższy bok produktu jako część boku kwadratowego płótna (P-5 A: 0,85). */
  fill: number;
  /** Najmniejszy bok płótna (zasada Allegro: dłuższy bok ≥ 400 px). */
  minSide: number;
  /** Największy bok płótna (Allegro wyświetla do 2560 px). */
  maxSide: number;
  /** Dłuższy bok oryginału, powyżej którego najpierw zmniejszamy (pamięć). */
  maxInputSide: number;
  /** Szerokość pasa antyaliasingu silnika bez modelu (px). */
  featherPx: number;
  jpegQuality: number;
}

const c = rules.ofertator.composition;
export const COMPOSITION_CONFIG: CompositionConfig = {
  fill: num(c.targetFillLongerSide, 0.85),
  minSide: num(c.minSidePx, 400),
  maxSide: num(c.maxSidePx, 2560),
  maxInputSide: num(c.maxInputSidePx, 4096),
  featherPx: num(c.edgeFeatherPx, 2),
  jpegQuality: num(c.jpegQuality, 0.95),
};

export interface FillConfig {
  /** Największa różnica sąsiednich pikseli tła (wypełnienie idzie po gradiencie). */
  bgTolerance: number;
  /** Największe odchylenie piksela tła od mediany tła. */
  bgGlobalTolerance: number;
  /** Minimalny kontrast produktu wobec tła w pasie antyaliasingu. */
  fgTolerance: number;
}

const f = rules.ofertator.backgroundRemoval.fill;
export const FILL_CONFIG: FillConfig = {
  bgTolerance: num(f.bgTolerance, 10),
  bgGlobalTolerance: num(f.bgGlobalTolerance, 32),
  fgTolerance: num(f.fgTolerance, 48),
};

export interface QcConfig {
  maxProductPixelDiff: number;
  maxEncodedProductMeanDiff: number;
  minEncodedExactWhiteShare: number;
  jpegMarginPx: number;
  maxHaloShare: number;
  haloTolerance: number;
  maxLostObjectShare: number;
  lostObjectTolerance: number;
  maxShadowShare: number;
  maxMaskComponents: number;
  minMaskShare: number;
  maxMaskShare: number;
}

const q = rules.ofertator.qualityControl;
export const QC_CONFIG: QcConfig = {
  maxProductPixelDiff: num(q.maxProductPixelDiff, 0),
  maxEncodedProductMeanDiff: num(q.maxEncodedProductMeanDiff, 4),
  minEncodedExactWhiteShare: num(q.minEncodedExactWhiteShare, 0.995),
  jpegMarginPx: num(q.jpegMarginPx, 16),
  maxHaloShare: num(q.maxHaloShare, 0.15),
  haloTolerance: num(q.haloTolerance, 12),
  maxLostObjectShare: num(q.maxLostObjectShare, 0.005),
  lostObjectTolerance: num(q.lostObjectTolerance, 40),
  maxShadowShare: num(q.maxShadowShare, 0.08),
  maxMaskComponents: num(q.maxMaskComponents, 8),
  minMaskShare: num(q.minMaskShare, 0.01),
  maxMaskShare: num(q.maxMaskShare, 0.97),
};

/** Limit zdjęć w ofercie łącznie ze zdjęciami z karty produktu. */
export const MAX_OFFER_IMAGES: number = rules.allegro.image.imagesPerOfferMax;
