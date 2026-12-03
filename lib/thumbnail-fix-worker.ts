/**
 * Web Worker „Poprawy miniatur" — ETAP 2: wymiana tła (ścieżka B).
 * Cała obróbka poza głównym wątkiem (zlecenie: „nigdy w głównym wątku
 * przeglądarki"; lekcja z Duplikatów).
 *
 * Dla jednego zdjęcia:
 *   oryginał z serwera Allegro (`a.allegroimg.com` ma CORS *) → SHA-256 bajtów
 *   → piksele → klasa tła → silniki w kolejności (lib/thumbnail-process.ts):
 *     bez modelu (tło jednolite) → model segmentacji (gdy kontrola odrzuci
 *     albo tło jest niejednolite) → kontrola jakości → JPEG 95 → kontrola PLIKU
 *   → wynik (Blob) wraca do strony; nic nie trafia do Allegro (etap 4).
 *
 * Pamięć podręczna wyników: TYLKO w tej sesji (decyzja 11.8-6 A), klucz =
 * SHA-256 bajtów oryginału + ustawienia — to samo zdjęcie na wielu kontach
 * obrabiamy raz.
 *
 * Model (IS-Net, 178,6 MB): pobierany za zgodą użytkownika, sprawdzany
 * SHA-256 i trzymany w Cache Storage przeglądarki — kolejne użycia bez
 * pobierania. onnxruntime-web ładowany dynamicznie, dopiero przy pierwszym
 * użyciu modelu (strona i skan go nie ładują).
 *
 * Protokół:
 *   → { type: "process", id, url, engine, allowModel, candidateHasOverlay }
 *   → { type: "model-status" }          ← { type: "model-status", cached, ready, backend }
 *   → { type: "cancel" }                czyści kolejkę (trwające kończą się)
 *   ← { type: "model-progress", loaded, total }
 *   ← { type: "processed", id, ok: true, result } | { type: "processed", id, ok: false, error }
 */
import { fitWithin, resizeRgba } from "@/lib/image-resample";
import type { RgbaImage } from "@/lib/image-phash";
import {
  ALLEGRO_IMAGE_RULES,
  COMPOSITION_CONFIG,
  FILL_CONFIG,
  HEURISTICS_CONFIG,
  QC_CONFIG,
} from "@/lib/thumbnail-config";
import { analyzeBackground, type BackgroundClass } from "@/lib/thumbnail-heuristics";
import {
  betterAttempt,
  engineOrder,
  finishAttempt,
  modelRawMask,
  rawMaskFor,
  type BgEngine,
  type EngineAttempt,
  type EnginePreference,
  type PipelineContext,
} from "@/lib/thumbnail-process";
import {
  encodedCheck,
  type EncodedMetrics,
  type QcFailureCode,
  type QcIssue,
  type QcMetrics,
  type QcWarningCode,
} from "@/lib/thumbnail-qc";
import {
  hexDigest,
  modelInputFromRgba,
  normalizeMatte,
  ORT_MODULE_URL,
  SEGMENTATION_MODEL,
} from "@/lib/thumbnail-segmentation";

export interface FixJob {
  id: string;
  url: string;
  engine: EnginePreference;
  /** Zgoda na pobranie i użycie modelu segmentacji. */
  allowModel: boolean;
  candidateHasOverlay: boolean;
}

export interface ProcessedImage {
  blob: Blob;
  /**
   * Mały podgląd (dłuższy bok ≤ PREVIEW_SIDE_PX) do kart raportu. Pełny plik (do 2560 px)
   * rozkodowany w karcie zajmował ok. 26 MB pamięci NA ZDJĘCIE (03.12.2026: laptop 16 GB
   * „jak turbina” przy porządkowaniu miniatur); podgląd — ok. 0,4 MB. Pełny `blob` zostaje
   * do publikacji i do „Otwórz w pełnym rozmiarze”.
   */
  preview: Blob;
  width: number;
  height: number;
  bytes: number;
  engine: BgEngine;
  /** Silniki, które próbowano (w kolejności). */
  tried: BgEngine[];
  bgClass: BackgroundClass;
  sourceWidth: number;
  sourceHeight: number;
  /** SHA-256 bajtów oryginału. */
  sha256: string;
  qc: {
    passed: boolean;
    failures: QcIssue<QcFailureCode>[];
    warnings: QcIssue<QcWarningCode>[];
    metrics: QcMetrics;
  };
  encoded: { failures: QcIssue<QcFailureCode>[]; metrics: EncodedMetrics | null };
  /** Gdy model był potrzebny, ale niedostępny (brak zgody albo błąd ładowania). */
  modelSkipped?: string;
  ms: number;
  fromCache: boolean;
}

export type FixWorkerIn =
  | { type: "process"; job: FixJob }
  | { type: "model-status" }
  | { type: "cancel" };

export type FixWorkerOut =
  | { type: "processed"; id: string; ok: true; result: ProcessedImage }
  | { type: "processed"; id: string; ok: false; error: string }
  | { type: "model-progress"; loaded: number; total: number }
  | { type: "model-status"; cached: boolean; ready: boolean; backend: string | null; error?: string };

const ctx = self as unknown as {
  postMessage(message: FixWorkerOut): void;
  onmessage: ((event: MessageEvent<FixWorkerIn>) => void) | null;
};

const FETCH_TIMEOUT_MS = 30_000;
const MODEL_CACHE = "ofertator-modele-v1";
const LIMITS = {
  longerSideMinPx: ALLEGRO_IMAGE_RULES.image.longerSideMinPx,
  maxMegapixels: ALLEGRO_IMAGE_RULES.image.maxMegapixels,
};

// ---- obraz ------------------------------------------------------------------

type Img = RgbaImage & { data: Uint8ClampedArray };

async function bitmapToRgba(bitmap: ImageBitmap, width: number, height: number): Promise<Img> {
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("brak kontekstu 2D");
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, width, height);
  const d = g.getImageData(0, 0, width, height);
  return { data: d.data, width: d.width, height: d.height };
}

/** Piksele jako `ImageData` — bez kopii, gdy to już `Uint8ClampedArray` (płótno 2560² = 26 MB na kopię). */
function toImageData(img: RgbaImage): ImageData {
  const data =
    img.data instanceof Uint8ClampedArray ? img.data : Uint8ClampedArray.from(img.data as ArrayLike<number>);
  return new ImageData(data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height);
}

async function encodeJpeg(img: RgbaImage, quality: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("brak kontekstu 2D");
  g.putImageData(toImageData(img), 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality });
}

/** Dłuższy bok podglądu w kartach raportu (karta pokazuje go w 160 px; zapas na ekrany HiDPI). */
const PREVIEW_SIDE_PX = 320;

/** Mały podgląd z gotowego pliku — tylko do wyświetlenia, nigdy do publikacji. */
async function encodePreview(full: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(full);
  try {
    const fit = fitWithin(bitmap.width, bitmap.height, PREVIEW_SIDE_PX);
    const canvas = new OffscreenCanvas(fit.width, fit.height);
    const g = canvas.getContext("2d");
    if (!g) throw new Error("brak kontekstu 2D");
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, 0, 0, fit.width, fit.height);
    return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  } finally {
    bitmap.close();
  }
}

async function decodeBlob(blob: Blob): Promise<Img> {
  const bitmap = await createImageBitmap(blob);
  try {
    return await bitmapToRgba(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

// ---- model ------------------------------------------------------------------

type Ort = typeof import("onnxruntime-web/webgpu");
interface ModelRuntime {
  ort: Ort;
  session: import("onnxruntime-web/webgpu").InferenceSession;
  backend: string;
}
let runtime: Promise<ModelRuntime> | null = null;

async function modelCached(): Promise<boolean> {
  try {
    const cache = await caches.open(MODEL_CACHE);
    return !!(await cache.match(SEGMENTATION_MODEL.url));
  } catch {
    return false;
  }
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  return hexDigest(await crypto.subtle.digest("SHA-256", buf));
}

/** Plik modelu: z Cache Storage albo z sieci (z postępem); zawsze sprawdzany SHA-256. */
async function modelBytes(): Promise<ArrayBuffer> {
  const spec = SEGMENTATION_MODEL;
  let cache: Cache | null = null;
  try {
    cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(spec.url);
    if (hit) {
      const buf = await hit.arrayBuffer();
      if ((await sha256Hex(buf)) === spec.sha256) return buf;
      await cache.delete(spec.url); // uszkodzony wpis — pobieramy od nowa
    }
  } catch {
    cache = null; // Cache Storage niedostępne (np. tryb prywatny) — pobierzemy bez zapisu
  }
  const res = await fetch(spec.url, { mode: "cors" });
  if (!res.ok || !res.body) throw new Error(`Nie udało się pobrać modelu (HTTP ${res.status}).`);
  const total = Number(res.headers.get("content-length")) || spec.bytes;
  const out = new Uint8Array(total);
  const reader = res.body.getReader();
  let loaded = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > out.length) throw new Error("Plik modelu większy niż oczekiwano.");
    out.set(value, loaded);
    loaded += value.length;
    if (loaded - lastReport > 2_000_000) {
      lastReport = loaded;
      ctx.postMessage({ type: "model-progress", loaded, total });
    }
  }
  const buf = out.buffer.slice(0, loaded);
  if ((await sha256Hex(buf)) !== spec.sha256) {
    throw new Error("Pobrany model ma inną sumę SHA-256 niż oczekiwana — nie używam go.");
  }
  ctx.postMessage({ type: "model-progress", loaded, total: loaded });
  if (cache) {
    try {
      await cache.put(spec.url, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } }));
    } catch {
      // brak miejsca — model zadziała, tylko następnym razem pobierze się znowu
    }
  }
  return buf;
}

function getRuntime(): Promise<ModelRuntime> {
  if (!runtime) {
    runtime = (async () => {
      // Natywny import() z naszej domeny — poza webpackiem (scripts/copy-onnxruntime.mjs).
      const ort = (await import(/* webpackIgnore: true */ ORT_MODULE_URL)) as Ort;
      ort.env.wasm.numThreads = 1;
      const bytes = new Uint8Array(await modelBytes());
      const hasGpu = typeof navigator !== "undefined" && "gpu" in navigator;
      const providers = hasGpu ? ["webgpu", "wasm"] : ["wasm"];
      const session = await ort.InferenceSession.create(bytes, { executionProviders: providers });
      return { ort, session, backend: hasGpu ? "WebGPU" : "procesor (WASM)" };
    })();
    runtime.catch(() => {
      runtime = null; // następna próba może się udać (np. sieć)
    });
  }
  return runtime;
}

async function runModel(img: Img): Promise<Float32Array> {
  const { ort, session } = await getRuntime();
  const size = SEGMENTATION_MODEL.inputSize;
  // Bez kopii pikseli (oryginał do 4096² = 67 MB) — createImageBitmap ich nie zmienia.
  const bitmap = await createImageBitmap(toImageData(img));
  let input: Img;
  try {
    input = await bitmapToRgba(bitmap, size, size);
  } finally {
    bitmap.close();
  }
  const tensor = new ort.Tensor("float32", modelInputFromRgba(input.data, SEGMENTATION_MODEL), [1, 3, size, size]);
  const out = await session.run({ [session.inputNames[0]]: tensor });
  return normalizeMatte(out[session.outputNames[0]].data as Float32Array, SEGMENTATION_MODEL);
}

// ---- obróbka ----------------------------------------------------------------

const results = new Map<string, ProcessedImage>();

async function processJob(job: FixJob): Promise<ProcessedImage> {
  const t0 = performance.now();
  const res = await fetch(job.url, { mode: "cors", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Nie udało się pobrać zdjęcia (HTTP ${res.status}).`);
  const bytes = await res.arrayBuffer();
  const sha256 = await sha256Hex(bytes);
  const key = `${sha256}|${job.engine}|${job.allowModel ? 1 : 0}|${job.candidateHasOverlay ? 1 : 0}`;
  const cached = results.get(key);
  if (cached) return { ...cached, fromCache: true, ms: Math.round(performance.now() - t0) };

  const bitmap = await createImageBitmap(new Blob([bytes]));
  let img: Img;
  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  try {
    const fit = fitWithin(bitmap.width, bitmap.height, COMPOSITION_CONFIG.maxInputSide);
    img = await bitmapToRgba(bitmap, fit.width, fit.height);
  } finally {
    bitmap.close();
  }

  const stats = analyzeBackground(img, HEURISTICS_CONFIG);
  const pipeline: PipelineContext = {
    composition: COMPOSITION_CONFIG,
    qc: QC_CONFIG,
    heuristics: HEURISTICS_CONFIG,
    limits: LIMITS,
    bgClass: stats.bgClass,
    medianRgb: stats.medianRgb,
    candidateHasOverlay: job.candidateHasOverlay,
  };
  const order = engineOrder(stats.bgClass, job.engine, job.allowModel);
  const wantedModel = engineOrder(stats.bgClass, job.engine, true).includes("model");
  let modelSkipped: string | undefined =
    wantedModel && !job.allowModel ? "Model segmentacji nie został włączony (wymaga jednorazowego pobrania)." : undefined;
  if (order.length === 0) {
    throw new Error(
      job.engine === "fill"
        ? "Tło niejednolite — silnik bez modelu tu nie działa."
        : "Tło niejednolite — potrzebny model segmentacji (włącz go w ustawieniach obróbki).",
    );
  }

  let best: EngineAttempt | null = null;
  let bestEncoded: { blob: Blob; check: ReturnType<typeof encodedCheck> } | null = null;
  const tried: BgEngine[] = [];
  for (const engine of order) {
    let attempt: EngineAttempt;
    try {
      const raw =
        engine === "model"
          ? modelRawMask(
              img,
              await runModel(img),
              SEGMENTATION_MODEL.inputSize,
              SEGMENTATION_MODEL.inputSize,
              FILL_CONFIG,
              COMPOSITION_CONFIG.featherPx,
            )
          : rawMaskFor(engine, img, stats, FILL_CONFIG, COMPOSITION_CONFIG.featherPx);
      attempt = finishAttempt(engine, img, raw, pipeline);
    } catch (err) {
      if (engine === "model") {
        modelSkipped = `Model segmentacji niedostępny: ${err instanceof Error ? err.message : String(err)}`;
        continue;
      }
      throw err;
    }
    tried.push(engine);
    if (attempt.qc.passed && attempt.canvas && attempt.canvasMask) {
      const blob = await encodeJpeg(attempt.canvas, COMPOSITION_CONFIG.jpegQuality);
      const check = encodedCheck(await decodeBlob(blob), attempt.canvas, attempt.canvasMask, QC_CONFIG, HEURISTICS_CONFIG);
      if (check.failures.length === 0) {
        best = attempt;
        bestEncoded = { blob, check };
        break;
      }
      if (!best || !bestEncoded) {
        best = attempt;
        bestEncoded = { blob, check };
      }
      continue;
    }
    best = best ? betterAttempt(best, attempt) : attempt;
    if (best === attempt) bestEncoded = null;
  }
  if (!best) throw new Error(modelSkipped ?? "Nie udało się przygotować maski produktu.");
  if (!best.canvas || !best.canvasMask) {
    throw new Error(best.qc.failures.map((f) => f.message).join(" ") || "Nie znaleziono produktu.");
  }
  if (!bestEncoded) {
    const blob = await encodeJpeg(best.canvas, COMPOSITION_CONFIG.jpegQuality);
    bestEncoded = {
      blob,
      check: encodedCheck(await decodeBlob(blob), best.canvas, best.canvasMask, QC_CONFIG, HEURISTICS_CONFIG),
    };
  }

  const result: ProcessedImage = {
    blob: bestEncoded.blob,
    preview: await encodePreview(bestEncoded.blob),
    width: best.canvas.width,
    height: best.canvas.height,
    bytes: bestEncoded.blob.size,
    engine: best.engine,
    tried,
    bgClass: stats.bgClass,
    sourceWidth,
    sourceHeight,
    sha256,
    qc: { passed: best.qc.passed, failures: best.qc.failures, warnings: best.qc.warnings, metrics: best.qc.metrics },
    encoded: { failures: bestEncoded.check.failures, metrics: bestEncoded.check.metrics },
    ...(modelSkipped && best.engine !== "model" && !best.qc.passed ? { modelSkipped } : {}),
    ms: Math.round(performance.now() - t0),
    fromCache: false,
  };
  results.set(key, result);
  return result;
}

// ---- kolejka ------------------------------------------------------------------

const queue: FixJob[] = [];
let busy = false;

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    // Jedno zdjęcie naraz: obróbka i model obciążają procesor/kartę, a kolejność
    // „pierwsze zlecone — pierwsze gotowe" jest czytelniejsza w interfejsie.
    while (queue.length > 0) {
      const job = queue.shift() as FixJob;
      try {
        ctx.postMessage({ type: "processed", id: job.id, ok: true, result: await processJob(job) });
      } catch (err) {
        ctx.postMessage({
          type: "processed",
          id: job.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    busy = false;
  }
}

ctx.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "cancel") {
    for (const job of queue.splice(0)) {
      ctx.postMessage({ type: "processed", id: job.id, ok: false, error: "Przerwano." });
    }
    return;
  }
  if (msg.type === "model-status") {
    void (async () => {
      ctx.postMessage({ type: "model-status", cached: await modelCached(), ready: runtime !== null, backend: null });
    })();
    return;
  }
  if (msg.type === "process") {
    queue.push(msg.job);
    void pump();
  }
};
