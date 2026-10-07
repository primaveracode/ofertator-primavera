/**
 * Zmiana rozmiaru obrazu i masek — CZYSTY moduł (bez DOM, bez bibliotek).
 *
 * Po co własny: kontrola jakości „Poprawy miniatur" porównuje produkt PO
 * kompozycji z oryginałem „po tym samym skalowaniu" (zlecenie). To wymaga
 * skalowania deterministycznego i identycznego w przeglądarce, w Workerze
 * i w testach — wynik `drawImage` zależy od przeglądarki i karty graficznej.
 *
 * Filtr: trójkątny (dwuliniowy) z antyaliasingiem — przy zmniejszaniu nośnik
 * rośnie do stosunku skali (każdy piksel źródła ma udział), przy powiększaniu
 * to zwykła interpolacja dwuliniowa. Separowalny: najpierw wiersze, potem kolumny.
 */
import type { RgbaImage } from "@/lib/image-phash";

interface AxisWeights {
  /** Pierwszy indeks źródła dla każdego indeksu celu. */
  start: Int32Array;
  /** Liczba wag dla każdego indeksu celu. */
  count: Int32Array;
  /** Wagi (znormalizowane do 1), `maxCount` na indeks celu. */
  weights: Float32Array;
  maxCount: number;
}

function axisWeights(src: number, dst: number): AxisWeights {
  const ratio = src / dst;
  const support = Math.max(1, ratio);
  const maxCount = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(dst);
  const count = new Int32Array(dst);
  const weights = new Float32Array(dst * maxCount);
  for (let i = 0; i < dst; i++) {
    const center = (i + 0.5) * ratio - 0.5;
    // Wszystkie j z (center − support, center + support) mają wagę > 0.
    const lo = Math.max(0, Math.floor(center - support) + 1);
    const hi = Math.min(src - 1, Math.ceil(center + support) - 1, lo + maxCount - 1);
    let sum = 0;
    let n = 0;
    start[i] = lo;
    for (let j = lo; j <= hi; j++) {
      const w = Math.max(0, 1 - Math.abs(j - center) / support);
      weights[i * maxCount + (j - lo)] = w;
      sum += w;
      n = j - lo + 1;
    }
    if (n === 0 || sum <= 0) {
      // Skrajny przypadek (cel większy niż źródło o 1 px): najbliższy piksel.
      start[i] = Math.min(src - 1, Math.max(0, Math.round(center)));
      weights[i * maxCount] = 1;
      n = 1;
      sum = 1;
    }
    for (let k = 0; k < n; k++) weights[i * maxCount + k] /= sum;
    count[i] = n;
  }
  return { start, count, weights, maxCount };
}

/**
 * Zmienia rozmiar `channels` kanałów (dane przeplecione, `stride` wartości na
 * piksel). Wynik w Float32 (bez zaokrąglania — robi to wywołujący).
 */
function resizeInterleaved(
  data: ArrayLike<number>,
  sw: number,
  sh: number,
  stride: number,
  channels: number,
  dw: number,
  dh: number,
): Float32Array {
  const xw = axisWeights(sw, dw);
  const yw = axisWeights(sh, dh);
  // Wiersze: sh × dw
  const tmp = new Float32Array(sh * dw * channels);
  for (let y = 0; y < sh; y++) {
    const rowIn = y * sw * stride;
    const rowOut = y * dw * channels;
    for (let x = 0; x < dw; x++) {
      const s = xw.start[x];
      const n = xw.count[x];
      const wBase = x * xw.maxCount;
      for (let ch = 0; ch < channels; ch++) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += data[rowIn + (s + k) * stride + ch] * xw.weights[wBase + k];
        tmp[rowOut + x * channels + ch] = acc;
      }
    }
  }
  // Kolumny: dh × dw
  const out = new Float32Array(dh * dw * channels);
  for (let y = 0; y < dh; y++) {
    const s = yw.start[y];
    const n = yw.count[y];
    const wBase = y * yw.maxCount;
    const rowOut = y * dw * channels;
    for (let x = 0; x < dw; x++) {
      for (let ch = 0; ch < channels; ch++) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += tmp[((s + k) * dw + x) * channels + ch] * yw.weights[wBase + k];
        out[rowOut + x * channels + ch] = acc;
      }
    }
  }
  return out;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Obraz RGBA o nowym rozmiarze (kanał alfa skalowany razem z kolorem). */
export function resizeRgba(img: RgbaImage, dw: number, dh: number): RgbaImage & { data: Uint8ClampedArray } {
  const { width: sw, height: sh } = img;
  if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) throw new Error("Nieprawidłowy rozmiar obrazu.");
  if (sw === dw && sh === dh) {
    return { data: Uint8ClampedArray.from(img.data as ArrayLike<number>), width: sw, height: sh };
  }
  const f = resizeInterleaved(img.data, sw, sh, 4, 4, dw, dh);
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let i = 0; i < out.length; i++) out[i] = clampByte(f[i]);
  return { data: out, width: dw, height: dh };
}

/** Jeden kanał (np. maska 0–255 albo matowanie 0–1) o nowym rozmiarze — wynik Float32. */
export function resizeChannel(
  data: ArrayLike<number>,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Float32Array {
  if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) throw new Error("Nieprawidłowy rozmiar maski.");
  if (sw === dw && sh === dh) return Float32Array.from(data);
  return resizeInterleaved(data, sw, sh, 1, 1, dw, dh);
}

/** Rozmiar po proporcjonalnym zmniejszeniu tak, by dłuższy bok ≤ `maxSide`. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longer = Math.max(width, height);
  if (longer <= maxSide) return { width, height };
  const s = maxSide / longer;
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
}
