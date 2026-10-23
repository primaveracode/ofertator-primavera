/**
 * Kompozycja nowej miniatury („Poprawa miniatur", etap 2, ścieżka B) —
 * CZYSTY moduł (bez sieci, bez DOM).
 *
 * Zasady ze zlecenia i decyzji użytkownika (config/allegro-image-rules.json):
 *  - płótno KWADRATOWE, tło #FFFFFF, produkt wyśrodkowany;
 *  - dłuższy bok produktu = 85% boku płótna (P-5 A);
 *  - produkt w skali 1:1 — piksele produktu DOSŁOWNIE te same co w oryginale;
 *    skalowanie wyłącznie proporcjonalne i tylko, gdy płótno wyszłoby poniżej
 *    400 px (powiększenie → „niska pewność", 11.8-3 A) albo powyżej 2560 px;
 *  - wygładzanie TYLKO w wąskim paśmie antyaliasingu maski.
 *
 * Pas krawędzi: piksel I = a·P + (1 − a)·B (produkt P, stare tło B). Na białym
 * powinien być a·P + (1 − a)·255 = I + (1 − a)·(255 − B) — dodajemy dokładnie
 * brakującą biel zamiast mieszać z szarym tłem. Tak znika szara obwódka (halo).
 */
import type { RgbaImage } from "@/lib/image-phash";
import { resizeChannel, resizeRgba } from "@/lib/image-resample";
import type { AlphaMask, Rgb } from "@/lib/thumbnail-mask";

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CanvasPlan {
  /** Bok kwadratowego płótna (px). */
  side: number;
  /** Skala produktu (1 = piksele bez zmian). */
  scale: number;
  /** Obrys produktu w oryginale (włącznie). */
  bbox: BBox;
  /** Rozmiar produktu na płótnie. */
  productWidth: number;
  productHeight: number;
  offsetX: number;
  offsetY: number;
  /** Produkt powiększony (płótno w skali 1:1 byłoby < minSide). */
  upscaled: boolean;
  /** Produkt zmniejszony (płótno w skali 1:1 byłoby > maxSide). */
  downscaled: boolean;
}

export interface CanvasRules {
  fill: number;
  minSide: number;
  maxSide: number;
}

/** Plan płótna dla obrysu produktu. */
export function planCanvas(bbox: BBox, rules: CanvasRules): CanvasPlan {
  if (!(rules.fill > 0 && rules.fill <= 1)) throw new Error("Wypełnienie kadru musi być w (0, 1].");
  const bw = bbox.maxX - bbox.minX + 1;
  const bh = bbox.maxY - bbox.minY + 1;
  if (!(bw > 0 && bh > 0)) throw new Error("Pusty obrys produktu.");
  const longer = Math.max(bw, bh);
  let side = Math.ceil(longer / rules.fill);
  let scale = 1;
  let upscaled = false;
  let downscaled = false;
  if (side < rules.minSide) {
    side = rules.minSide;
    scale = (side * rules.fill) / longer;
    upscaled = true;
  } else if (side > rules.maxSide) {
    side = rules.maxSide;
    scale = (side * rules.fill) / longer;
    downscaled = true;
  }
  const productWidth = Math.min(side, Math.max(1, Math.round(bw * scale)));
  const productHeight = Math.min(side, Math.max(1, Math.round(bh * scale)));
  return {
    side,
    scale,
    bbox,
    productWidth,
    productHeight,
    offsetX: Math.floor((side - productWidth) / 2),
    offsetY: Math.floor((side - productHeight) / 2),
    upscaled,
    downscaled,
  };
}

/**
 * Jak traktować stare tło w pasie krawędzi:
 *  - `uniform` — znany jednolity kolor (silnik bez modelu),
 *  - `local`   — średnia z pikseli tła w sąsiedztwie (model, tło niejednolite),
 *  - `none`    — tła nie było (przezroczystość) → zwykłe nałożenie na biel.
 */
export type BackgroundModel = { kind: "uniform"; rgb: Rgb } | { kind: "local" } | { kind: "none" };

const LOCAL_RADIUS = 4;

/** Średni kolor pikseli tła (maska = 0) w oknie wokół (x, y); `null` — brak tła w pobliżu. */
function localBackground(img: RgbaImage, mask: AlphaMask, x: number, y: number): Rgb | null {
  const { width: w, height: h } = mask;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let yy = Math.max(0, y - LOCAL_RADIUS); yy <= Math.min(h - 1, y + LOCAL_RADIUS); yy++) {
    for (let xx = Math.max(0, x - LOCAL_RADIUS); xx <= Math.min(w - 1, x + LOCAL_RADIUS); xx++) {
      const p = yy * w + xx;
      if (mask.data[p] !== 0) continue;
      const i = p * 4;
      r += img.data[i];
      g += img.data[i + 1];
      b += img.data[i + 2];
      n++;
    }
  }
  return n > 0 ? [r / n, g / n, b / n] : null;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Kolor piksela po przeniesieniu na biel (wspólne dla kompozycji i kontroli halo). */
export function onWhite(
  img: RgbaImage,
  mask: AlphaMask,
  p: number,
  bg: BackgroundModel,
): Rgb {
  const a = mask.data[p];
  const i = p * 4;
  const d = img.data;
  if (a === 255) return [d[i], d[i + 1], d[i + 2]];
  if (a === 0) return [255, 255, 255];
  const f = a / 255;
  let B: Rgb | null = null;
  if (bg.kind === "uniform") B = bg.rgb;
  else if (bg.kind === "local") {
    const x = p % mask.width;
    B = localBackground(img, mask, x, (p - x) / mask.width);
  }
  if (B) {
    return [
      clampByte(d[i] + (1 - f) * (255 - B[0])),
      clampByte(d[i + 1] + (1 - f) * (255 - B[1])),
      clampByte(d[i + 2] + (1 - f) * (255 - B[2])),
    ];
  }
  // Brak tła w pobliżu: nie ma czego odejmować. Piksel po stronie produktu
  // zostaje bez zmian — mieszanie go z bielą tylko rozjaśniało produkt (23.10).
  if (bg.kind === "local" && a >= 128) return [d[i], d[i + 1], d[i + 2]];
  return [
    clampByte(d[i] * f + 255 * (1 - f)),
    clampByte(d[i + 1] * f + 255 * (1 - f)),
    clampByte(d[i + 2] * f + 255 * (1 - f)),
  ];
}

/** Wycinek obrazu (obrys produktu) przeniesiony na biel w skali 1:1. */
export function composeCrop(img: RgbaImage, mask: AlphaMask, bbox: BBox, bg: BackgroundModel): RgbaImage & {
  data: Uint8ClampedArray;
} {
  const cw = bbox.maxX - bbox.minX + 1;
  const ch = bbox.maxY - bbox.minY + 1;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const p = (y + bbox.minY) * mask.width + (x + bbox.minX);
      const [r, g, b] = onWhite(img, mask, p, bg);
      const o = (y * cw + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: cw, height: ch };
}

/** Wycinek maski. */
export function cropMask(mask: AlphaMask, bbox: BBox): AlphaMask {
  const cw = bbox.maxX - bbox.minX + 1;
  const ch = bbox.maxY - bbox.minY + 1;
  const data = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const src = (y + bbox.minY) * mask.width + bbox.minX;
    data.set(mask.data.subarray(src, src + cw), y * cw);
  }
  return { data, width: cw, height: ch };
}

/** Wycinek obrazu RGBA (bez zmian pikseli). */
export function cropRgba(img: RgbaImage, bbox: BBox): RgbaImage & { data: Uint8ClampedArray } {
  const cw = bbox.maxX - bbox.minX + 1;
  const ch = bbox.maxY - bbox.minY + 1;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = ((y + bbox.minY) * img.width + (x + bbox.minX)) * 4;
      const o = (y * cw + x) * 4;
      out[o] = img.data[i];
      out[o + 1] = img.data[i + 1];
      out[o + 2] = img.data[i + 2];
      out[o + 3] = img.data[i + 3];
    }
  }
  return { data: out, width: cw, height: ch };
}

/**
 * Płótno wynikowe: biel + wycinek (w skali planu) na środku.
 * Zwraca też maskę produktu w układzie płótna — do kontroli jakości.
 */
export function placeOnCanvas(
  crop: RgbaImage,
  mask: AlphaMask,
  plan: CanvasPlan,
): { image: RgbaImage & { data: Uint8ClampedArray }; mask: AlphaMask } {
  const S = plan.side;
  const out = new Uint8ClampedArray(S * S * 4).fill(255);
  const outMask = new Uint8Array(S * S);
  let src: ArrayLike<number> = crop.data;
  let srcMask: ArrayLike<number> = mask.data;
  const pw = plan.productWidth;
  const ph = plan.productHeight;
  if (plan.scale !== 1 || crop.width !== pw || crop.height !== ph) {
    src = resizeRgba(crop, pw, ph).data;
    const m = resizeChannel(mask.data, mask.width, mask.height, pw, ph);
    const mm = new Uint8Array(pw * ph);
    for (let i = 0; i < mm.length; i++) mm[i] = clampByte(m[i]);
    srcMask = mm;
  }
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const s = y * pw + x;
      const t = (y + plan.offsetY) * S + (x + plan.offsetX);
      out[t * 4] = src[s * 4];
      out[t * 4 + 1] = src[s * 4 + 1];
      out[t * 4 + 2] = src[s * 4 + 2];
      outMask[t] = srcMask[s];
    }
  }
  return { image: { data: out, width: S, height: S }, mask: { data: outMask, width: S, height: S } };
}
