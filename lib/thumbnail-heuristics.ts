/**
 * Heurystyki tła zdjęcia — CZYSTY moduł (bez sieci, bez DOM). Pierwszy,
 * darmowy etap „Poprawy miniatur": przy 50 tys. ofert model może dostać
 * wyłącznie te przypadki, których piksele nie rozstrzygają.
 *
 * Mierzymy PAS PRZY KRAWĘDZIACH (domyślnie 4% krótszego boku) wariantu `s80`
 * serwera Allegro (128 px). Reguła Allegro: tło miniaturki = RGB 255.255.255
 * (config/allegro-image-rules.json).
 *
 * JAK (skalibrowane na 59 zdjęciach z tests/fixtures/thumbnails):
 *  1. W pasie wybieramy piksele JASNE i NEUTRALNE — to kandydaci na tło.
 *     Piksele produktu, który dotyka krawędzi kadru, nie psują wtedy pomiaru.
 *     (Pierwsza wersja liczyła czystą biel w CAŁYM pasie i zgłaszała 6 z 23
 *     poprawnych packshotów jako „prawie białe".)
 *  2. Jeśli tło zajmuje ≥ 85% pasa — oceniamy je: ≥ 85% jego pikseli
 *     ma kanały ≥ 250 → „białe", inaczej → „prawie białe / jasnoszare".
 *     Próg 250, nie 255: w wariancie 128 px kompresja JPEG zamienia biel
 *     na 250–254. Prawdziwa biel daje 92–100%, złamana biel (242–247) — 0%.
 *  3. Mniej tła w pasie (modelka, kolaż, scena) → jednolitość koloru pasa
 *     rozstrzyga: ciemne / kolorowe / niejednolite. O tych decyduje model.
 *
 * 🔴 „Prawie białe" to OSOBNA klasa, nie „białe" — dla oka nieodróżnialna,
 * dla reguły Allegro niezgodna (zdjęcie 4 oferty wzorcowej 18982111806).
 */
import type { HeuristicsConfig } from "@/lib/thumbnail-config";
import type { RgbaImage } from "@/lib/image-phash";

export type BackgroundClass =
  /** Biel — zgodne z zasadą Allegro. */
  | "white"
  /** Jednolite jasne, neutralne tło (złamana biel, jasnoszare) — tania korekta bez modelu. */
  | "near_white"
  /** Przezroczyste (PNG/WebP z kanałem alfa) — wystarczy nałożyć na biel. */
  | "transparent"
  /** Jednolite ciemne tło. */
  | "dark"
  /** Jednolite kolorowe tło (w tym jasny kolor, np. pudrowy róż, krem). */
  | "uniform_color"
  /** Niejednolite: scena, gradient, modelka, kolaż. */
  | "mixed";

export interface BackgroundStats {
  width: number;
  height: number;
  bandPx: number;
  /** Liczba pikseli w pasie. */
  samples: number;
  /** Udział pikseli pasa, które wyglądają na tło (jasne i neutralne). */
  backgroundShare: number;
  /** Udział BIAŁYCH wśród pikseli tła (0, gdy tła brak). */
  whiteShareOfBackground: number;
  /** Mediana najciemniejszego kanału pikseli tła (np. 255 biel, 247 złamana biel). */
  backgroundLevel: number | null;
  /** Udział pikseli przezroczystych (alfa ≤ 10). */
  transparentShare: number;
  /** Udział pikseli bliskich medianie pasa (±12 na kanał) — jednolitość. */
  uniformShare: number;
  /** Mediana koloru pasa (po kanałach, piksele nieprzezroczyste). */
  medianRgb: [number, number, number];
  bgClass: BackgroundClass;
}

const TRANSPARENT_ALPHA_MAX = 10;
const OPAQUE_ALPHA_MIN = 250;
const UNIFORM_TOLERANCE = 12;
const UNIFORM_SHARE_MIN = 0.8;
const DARK_LUMA_MAX = 60;

function medianFromHistogram(hist: Uint32Array, total: number): number {
  const half = total / 2;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= half) return v;
  }
  return 255;
}

/** Szerokość pasa przy krawędziach w pikselach (co najmniej 1). */
export function edgeBandPx(width: number, height: number, percent: number): number {
  return Math.max(1, Math.round((Math.min(width, height) * percent) / 100));
}

/** Wywołuje `visit(indeks RGBA)` dla każdego piksela pasa przy krawędziach. */
function forEachBandPixel(
  width: number,
  height: number,
  band: number,
  visit: (i: number) => void,
): void {
  for (let y = 0; y < height; y++) {
    if (y < band || y >= height - band) {
      for (let x = 0; x < width; x++) visit((y * width + x) * 4);
    } else {
      for (let x = 0; x < band; x++) visit((y * width + x) * 4);
      for (let x = Math.max(band, width - band); x < width; x++) visit((y * width + x) * 4);
    }
  }
}

/**
 * Statystyki pasa przy krawędziach i klasa tła.
 * Rzuca przy uszkodzonych danych — awaria nie może udawać wyniku.
 */
export function analyzeBackground(img: RgbaImage, cfg: HeuristicsConfig): BackgroundStats {
  const { data, width, height } = img;
  if (!(width > 0 && height > 0) || data.length < width * height * 4) {
    throw new Error("Nieprawidłowe dane obrazu.");
  }
  const band = Math.max(
    1,
    Math.min(edgeBandPx(width, height, cfg.edgeBandPercent), Math.floor(Math.min(width, height) / 2)),
  );

  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  const histBgLevel = new Uint32Array(256);
  let samples = 0;
  let transparent = 0;
  let opaque = 0;
  let background = 0;
  let white = 0;

  forEachBandPixel(width, height, band, (i) => {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    samples++;
    if (a <= TRANSPARENT_ALPHA_MAX) {
      transparent++;
      return;
    }
    if (a < OPAQUE_ALPHA_MIN) return; // półprzezroczysta krawędź — nie rozstrzyga
    opaque++;
    histR[r]++;
    histG[g]++;
    histB[b]++;
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    if (min >= cfg.backgroundMinChannel && max - min <= cfg.backgroundMaxSaturation) {
      background++;
      histBgLevel[min]++;
      if (min >= cfg.whiteMinChannel) white++;
    }
  });

  const medianRgb: [number, number, number] =
    opaque > 0
      ? [
          medianFromHistogram(histR, opaque),
          medianFromHistogram(histG, opaque),
          medianFromHistogram(histB, opaque),
        ]
      : [255, 255, 255];

  let uniform = 0;
  forEachBandPixel(width, height, band, (i) => {
    if (data[i + 3] < OPAQUE_ALPHA_MIN) return;
    if (
      Math.abs(data[i] - medianRgb[0]) <= UNIFORM_TOLERANCE &&
      Math.abs(data[i + 1] - medianRgb[1]) <= UNIFORM_TOLERANCE &&
      Math.abs(data[i + 2] - medianRgb[2]) <= UNIFORM_TOLERANCE
    ) {
      uniform++;
    }
  });

  const share = (n: number) => (samples > 0 ? n / samples : 0);
  const stats: Omit<BackgroundStats, "bgClass"> = {
    width,
    height,
    bandPx: band,
    samples,
    backgroundShare: share(background),
    whiteShareOfBackground: background > 0 ? white / background : 0,
    backgroundLevel: background > 0 ? medianFromHistogram(histBgLevel, background) : null,
    transparentShare: share(transparent),
    uniformShare: share(uniform),
    medianRgb,
  };
  return { ...stats, bgClass: classifyBackground(stats, cfg) };
}

/** Klasa tła ze statystyk pasa. Kolejność sprawdzeń jest celowa. */
export function classifyBackground(
  s: Omit<BackgroundStats, "bgClass">,
  cfg: HeuristicsConfig,
): BackgroundClass {
  if (s.transparentShare >= 0.5) return "transparent";
  if (s.backgroundShare >= cfg.backgroundDominantShare) {
    return s.whiteShareOfBackground >= cfg.whiteShareOfBackground ? "white" : "near_white";
  }
  if (s.uniformShare >= UNIFORM_SHARE_MIN) {
    const [r, g, b] = s.medianRgb;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    return luma <= DARK_LUMA_MAX ? "dark" : "uniform_color";
  }
  return "mixed";
}

/** Krótki opis klasy tła po polsku (UI, eksport). */
export const BACKGROUND_LABEL: Record<BackgroundClass, string> = {
  white: "białe",
  near_white: "prawie białe / jasnoszare",
  transparent: "przezroczyste",
  dark: "ciemne jednolite",
  uniform_color: "kolorowe jednolite",
  mixed: "scena / niejednolite",
};

export interface ImageSizeIssue {
  code: "too_small" | "too_many_megapixels";
  message: string;
}

/** Wymiary względem zasad Allegro (dla zdjęć wgrywanych i wyników obróbki). */
export function checkImageSize(
  width: number,
  height: number,
  limits: { longerSideMinPx: number; maxMegapixels: number },
): ImageSizeIssue[] {
  const issues: ImageSizeIssue[] = [];
  if (Math.max(width, height) < limits.longerSideMinPx) {
    issues.push({
      code: "too_small",
      message: `Dłuższy bok ${Math.max(width, height)} px — Allegro wymaga co najmniej ${limits.longerSideMinPx} px.`,
    });
  }
  if ((width * height) / 1_000_000 > limits.maxMegapixels) {
    issues.push({
      code: "too_many_megapixels",
      message: `Zdjęcie ma ${((width * height) / 1_000_000).toFixed(1)} Mpx — Allegro przyjmuje do ${limits.maxMegapixels} Mpx.`,
    });
  }
  return issues;
}
