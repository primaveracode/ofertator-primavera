/**
 * Model segmentacji (usuwanie tła) dla „Poprawy miniatur" — CZYSTY moduł:
 * opis modelu, przygotowanie wejścia i normalizacja wyjścia. Samo
 * uruchomienie (onnxruntime-web, WebGPU) jest w Workerze
 * (lib/thumbnail-fix-worker.ts) — tu nic nie pobieramy.
 *
 * WYBÓR MODELU (pomiar 2026-10-06, 28 zdjęć, docs/THUMBNAIL_FIX.md §15):
 *  - IS-Net „general use" (DIS, Apache-2.0) — WYBRANY. Ten sam plik co
 *    w rembg (`isnet-general-use.onnx`, SHA-256 identyczny); serwujemy go
 *    z Hugging Face, bo tylko tam są nagłówki CORS. Pomiar: model 1,5 s, cały potok ok. 2,5 s/zdjęcie (WebGPU); procesor (WASM) ok. 12 s.
 *  - ormbg (Apache-2.0) — odrzucony: trenowany na ludziach, na kosmetykach
 *    zostawia produkt półprzezroczysty.
 *  - BiRefNet_lite (MIT, decyzja P-6/11.8-5) — NIE DZIAŁA w przeglądarce:
 *    konwolucje deformowalne rozbite na GatherND przekraczają 4 GB pamięci
 *    WASM albo trafiają na błąd shadera (onnxruntime-web 1.20/1.22/1.30).
 *
 * 🔴 Zakaz modeli generatywnych (zlecenie): model daje WYŁĄCZNIE maskę —
 * piksele produktu przechodzą do wyniku bez zmian.
 */

/**
 * Wersja onnxruntime-web — MUSI być równa wersji z package.json (pilnuje test).
 * Pliki silnika kopiuje do public/ort/<wersja>/ skrypt scripts/copy-onnxruntime.mjs.
 */
export const ORT_VERSION = "1.30.0";

/** Adres modułu ORT (WebGPU + WASM) na naszej domenie. */
export const ORT_MODULE_URL = `/ort/${ORT_VERSION}/ort.webgpu.bundle.min.mjs`;

/** Rozmiar pliku silnika WASM (jednorazowe pobranie razem z modelem). */
export const ORT_WASM_BYTES = 26_781_914;

export interface SegmentationModelSpec {
  id: string;
  label: string;
  license: string;
  /** Adres pliku przypięty do commita (niezmienny). */
  url: string;
  /** SHA-256 pliku — sprawdzany w przeglądarce przed użyciem. */
  sha256: string;
  bytes: number;
  /** Rozmiar wejścia (kwadrat). */
  inputSize: number;
  mean: [number, number, number];
  std: [number, number, number];
  /** Wyjście normalizowane do 0–1 przez min–max (jak w rembg). */
  minMaxOutput: boolean;
}

export const SEGMENTATION_MODEL: SegmentationModelSpec = {
  id: "isnet-general-use",
  label: "IS-Net general use (DIS)",
  license: "Apache-2.0",
  url: "https://huggingface.co/jellybox/isnet-general-use/resolve/bc3706ce4ee38a3db2c3c58082a92582fcdfcfdc/isnet-general-use_1024.onnx",
  sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a",
  bytes: 178_648_008,
  inputSize: 1024,
  mean: [0.485, 0.456, 0.406],
  std: [1, 1, 1],
  minMaxOutput: true,
};

/**
 * Tensor wejściowy NCHW (float32) z pikseli RGBA już przeskalowanych do
 * `inputSize`×`inputSize`.
 */
export function modelInputFromRgba(rgba: ArrayLike<number>, spec: SegmentationModelSpec): Float32Array {
  const n = spec.inputSize * spec.inputSize;
  if (rgba.length < n * 4) throw new Error("Za mało pikseli dla wejścia modelu.");
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 3; ch++) {
      out[ch * n + i] = (rgba[i * 4 + ch] / 255 - spec.mean[ch]) / spec.std[ch];
    }
  }
  return out;
}

/** Wyjście modelu → matowanie 0–1 (min–max albo przycięcie). */
export function normalizeMatte(raw: ArrayLike<number>, spec: SegmentationModelSpec): Float32Array {
  const out = new Float32Array(raw.length);
  if (!spec.minMaxOutput) {
    for (let i = 0; i < raw.length; i++) out[i] = raw[i] < 0 ? 0 : raw[i] > 1 ? 1 : raw[i];
    return out;
  }
  let mi = Infinity;
  let ma = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] < mi) mi = raw[i];
    if (raw[i] > ma) ma = raw[i];
  }
  const span = ma - mi;
  if (!(span > 1e-6)) return out; // płaskie wyjście = brak produktu
  for (let i = 0; i < raw.length; i++) out[i] = (raw[i] - mi) / span;
  return out;
}

/** SHA-256 jako tekst szesnastkowy (do porównania z `sha256`). */
export function hexDigest(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
