// Harness porównania silników tła — budowany przez build.mjs (README.md obok). NIE jest częścią aplikacji.
// Porównanie silników wymiany tła (etap 2, P-6 C) — harness poza repo.
// Używa TYCH SAMYCH modułów co aplikacja (lib/thumbnail-*.ts).
import * as ort from "onnxruntime-web/webgpu";
import { COMPOSITION_CONFIG, FILL_CONFIG, HEURISTICS_CONFIG, QC_CONFIG } from "@/lib/thumbnail-config";
import { analyzeBackground } from "@/lib/thumbnail-heuristics";
import { finishAttempt, rawMaskFor, engineOrder, modelRawMask, type EngineAttempt } from "@/lib/thumbnail-process";
import { encodedCheck } from "@/lib/thumbnail-qc";
import { fillBackgroundMask, matteToMask, type AlphaMask } from "@/lib/thumbnail-mask";
import { resizeRgba, fitWithin } from "@/lib/image-resample";
import type { RgbaImage } from "@/lib/image-phash";

type Img = RgbaImage & { data: Uint8ClampedArray };

const log = (...a: unknown[]) => {
  (document.getElementById("log") as HTMLElement).textContent += a.join(" ") + "\n";
  console.log(...a);
};

const MODELS = [
  { id: "isnet", file: "./model/isnet_general.onnx", mean: [0.485, 0.456, 0.406], std: [1, 1, 1], minmax: true },
  { id: "ormbg", file: "./model/ormbg_model_fp16.onnx", mean: [0, 0, 0], std: [1, 1, 1], minmax: false },
];

async function decodeBlob(blob: Blob): Promise<Img> {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: d.width, height: d.height };
}

async function fetchImage(url: string): Promise<Img> {
  const res = await fetch(url, { mode: "cors" });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return decodeBlob(await res.blob());
}

function toCanvas(img: RgbaImage): OffscreenCanvas {
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext("2d") as OffscreenCanvasRenderingContext2D;
  g.putImageData(new ImageData(Uint8ClampedArray.from(img.data as ArrayLike<number>), img.width, img.height), 0, 0);
  return c;
}

async function encodeJpeg(img: RgbaImage, q: number): Promise<Blob> {
  return toCanvas(img).convertToBlob({ type: "image/jpeg", quality: q });
}

async function previewDataUrl(img: RgbaImage, px = 360): Promise<string> {
  const s = fitWithin(img.width, img.height, px);
  const small = resizeRgba(img, s.width, s.height);
  const blob = await encodeJpeg(small, 0.85);
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return "data:image/jpeg;base64," + btoa(bin);
}

// ---- Deterministyczny pseudolos ----
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

type BgKind = "gray242" | "cream" | "pink" | "dark" | "gradient" | "scene" | "gray232shadow" | "lightgray248";

/** Tło syntetyczne w rozmiarze w×h. */
function makeBackground(kind: BgKind, w: number, h: number, scene: Img | null, seed: number): Img {
  const out = new Uint8ClampedArray(w * h * 4);
  const r = rng(seed);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let c: [number, number, number];
      const vign = 1 - 0.02 * (((x - w / 2) ** 2 + (y - h / 2) ** 2) / ((w / 2) ** 2 + (h / 2) ** 2));
      switch (kind) {
        case "gray242": c = [242, 242, 244]; break;
        case "lightgray248": c = [248, 248, 248]; break;
        case "gray232shadow": c = [232, 232, 232]; break;
        case "cream": c = [250, 240, 222]; break;
        case "pink": c = [245, 218, 229]; break;
        case "dark": c = [22, 20, 26]; break;
        case "gradient": {
          const t = y / h;
          c = [246 + 9 * t, 205 + 50 * t, 222 + 33 * t];
          break;
        }
        case "scene": {
          if (!scene) throw new Error("brak sceny");
          const sx = Math.min(scene.width - 1, Math.floor((x * scene.width) / w));
          const sy = Math.min(scene.height - 1, Math.floor((y * scene.height) / h));
          const j = (sy * scene.width + sx) * 4;
          c = [scene.data[j], scene.data[j + 1], scene.data[j + 2]];
          break;
        }
      }
      const f = kind === "scene" || kind === "dark" ? 1 : vign;
      out[i] = c[0] * f + (r() - 0.5) * 3;
      out[i + 1] = c[1] * f + (r() - 0.5) * 3;
      out[i + 2] = c[2] * f + (r() - 0.5) * 3;
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Rozmyta kopia sceny (żeby była „tłem", nie drugim produktem). */
function blurBox(img: Img, radius: number): Img {
  const small = resizeRgba(img, Math.max(8, Math.round(img.width / radius)), Math.max(8, Math.round(img.height / radius)));
  return resizeRgba(small, img.width, img.height);
}

/**
 * Packshot z białego tła na inne tło: I' = I + (1 − a)·(B − 255),
 * a z wypełnienia od krawędzi na bieli. Cień (opcjonalnie) przyciemnia tło pod produktem.
 */
function placeOnBackground(white: Img, gtMask: AlphaMask, bg: Img, shadow: boolean): Img {
  const { width: w, height: h } = white;
  const out = new Uint8ClampedArray(w * h * 4);
  let shadowMap: Float32Array | null = null;
  if (shadow) {
    // przesunięta i rozmyta maska = cień
    const m = new Uint8ClampedArray(w * h * 4);
    const dx = Math.round(w * 0.03);
    const dy = Math.round(h * 0.04);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = x - dx, sy = y - dy;
      const a = sx >= 0 && sy >= 0 && sx < w && sy < h ? gtMask.data[sy * w + sx] : 0;
      const i = (y * w + x) * 4;
      m[i] = m[i + 1] = m[i + 2] = a; m[i + 3] = 255;
    }
    const blurred = blurBox({ data: m, width: w, height: h }, 24);
    shadowMap = new Float32Array(w * h);
    for (let p = 0; p < w * h; p++) shadowMap[p] = (blurred.data[p * 4] / 255) * 0.35;
  }
  for (let p = 0; p < w * h; p++) {
    const a = gtMask.data[p] / 255;
    const i = p * 4;
    const sh = shadowMap ? 1 - shadowMap[p] : 1;
    for (let ch = 0; ch < 3; ch++) {
      const B = bg.data[i + ch] * sh;
      out[i + ch] = white.data[i + ch] + (1 - a) * (B - 255);
    }
    out[i + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

/** Syntetyczne trudne przypadki (rysowane, potem JPEG). */
async function synthetic(kind: string, product: Img | null): Promise<Img> {
  const W = 1000;
  const c = new OffscreenCanvas(W, W);
  const g = c.getContext("2d") as OffscreenCanvasRenderingContext2D;
  g.fillStyle = "rgb(240,240,242)";
  g.fillRect(0, 0, W, W);
  const bottle = (x: number, y: number, alpha: number) => {
    g.save();
    g.globalAlpha = alpha;
    g.fillStyle = "#c9e3f2";
    g.beginPath();
    g.roundRect(x, y + 120, 260, 520, 40);
    g.fill();
    g.globalAlpha = 1;
    g.fillStyle = "#222";
    g.fillRect(x + 80, y, 100, 130);
    g.restore();
  };
  switch (kind) {
    case "syn-glass":
      bottle(370, 160, 0.35);
      g.strokeStyle = "rgba(120,140,160,0.6)";
      g.lineWidth = 4;
      g.strokeRect(370, 280, 260, 520);
      break;
    case "syn-hair": {
      const r = rng(7);
      g.fillStyle = "#6b3b2a";
      g.beginPath();
      g.ellipse(500, 520, 200, 260, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#6b3b2a";
      g.lineWidth = 2;
      for (let k = 0; k < 400; k++) {
        const ang = r() * Math.PI * 2;
        const x0 = 500 + Math.cos(ang) * 195, y0 = 520 + Math.sin(ang) * 255;
        g.beginPath();
        g.moveTo(x0, y0);
        g.quadraticCurveTo(x0 + Math.cos(ang) * 40 + (r() - 0.5) * 30, y0 + Math.sin(ang) * 40, x0 + Math.cos(ang) * (50 + r() * 50), y0 + Math.sin(ang) * (50 + r() * 50));
        g.stroke();
      }
      break;
    }
    case "syn-reflection": {
      if (!product) break;
      const pc = toCanvas(product);
      g.drawImage(pc, 250, 40, 500, 500);
      g.save();
      g.globalAlpha = 0.25;
      g.translate(0, 1080);
      g.scale(1, -1);
      g.drawImage(pc, 250, 40, 500, 500);
      g.restore();
      break;
    }
    case "syn-text-outside":
      g.fillStyle = "#5b2a1f";
      g.beginPath();
      g.roundRect(420, 220, 160, 560, 30);
      g.fill();
      g.fillStyle = "#d0021b";
      g.font = "bold 90px sans-serif";
      g.fillText("-30%", 660, 200);
      break;
    case "syn-text-on-product":
      g.fillStyle = "#5b2a1f";
      g.beginPath();
      g.roundRect(380, 220, 240, 560, 30);
      g.fill();
      g.fillStyle = "#ffd400";
      g.font = "bold 90px sans-serif";
      g.fillText("NOWOŚĆ", 300, 520);
      break;
    case "syn-white-on-gray":
      g.fillStyle = "#fbfbfb";
      g.strokeStyle = "#e9e9e9";
      g.lineWidth = 3;
      g.beginPath();
      g.roundRect(360, 240, 280, 520, 50);
      g.fill();
      g.stroke();
      g.fillStyle = "#cfcfcf";
      g.fillRect(400, 200, 200, 50);
      break;
  }
  const blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.88 });
  return decodeBlob(blob);
}

interface ModelSession {
  id: string;
  s: ort.InferenceSession;
  mean: number[];
  std: number[];
  minmax: boolean;
}

async function runModel(m: ModelSession, img: Img): Promise<{ mask: AlphaMask; ms: number }> {
  const t0 = performance.now();
  const c = new OffscreenCanvas(1024, 1024);
  const g = c.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  g.imageSmoothingQuality = "high";
  g.drawImage(toCanvas(img), 0, 0, 1024, 1024);
  const d = g.getImageData(0, 0, 1024, 1024).data;
  const n = 1024 * 1024;
  const f = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) f[ch * n + i] = (d[i * 4 + ch] / 255 - m.mean[ch]) / m.std[ch];
  const out = await m.s.run({ [m.s.inputNames[0]]: new ort.Tensor("float32", f, [1, 3, 1024, 1024]) });
  const raw = out[m.s.outputNames[0]].data as Float32Array;
  let data: Float32Array = raw;
  if (m.minmax) {
    let mi = Infinity, ma = -Infinity;
    for (const v of raw) { if (v < mi) mi = v; if (v > ma) ma = v; }
    data = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = (raw[i] - mi) / (ma - mi || 1);
  }
  const rawMask = modelRawMask(img, data, 1024, 1024, FILL_CONFIG);
  return { mask: rawMask.mask, ms: performance.now() - t0 };
}

interface CaseDef {
  name: string;
  kind: "real" | "semi" | "synthetic";
  note: string;
  load: () => Promise<{ img: Img; gtWhite?: Img; gtMask?: AlphaMask }>;
}

async function main() {
  const q = new URLSearchParams(location.search);
  const manifest = await (await fetch("./manifest.json")).json();
  const URL_OF = (name: string) => manifest.fixtures.find((f: { name: string }) => f.name === name).url as string;
  const original = (name: string) => URL_OF(name);

  const scene = blurBox(await fetchImage(URL_OF("loreal-9").replace("/original/", "/s720/")), 1);
  const SEMI: Array<[string, BgKind, boolean]> = [
    ["essence-1-konturowka", "gray242", false],
    ["vinyl-1", "cream", false],
    ["vinyl-3", "pink", true],
    ["vinyl-6", "dark", false],
    ["crayon-1", "gradient", false],
    ["maxfactor-1", "scene", false],
    ["maxfactor-2", "lightgray248", true],
    ["cloud-1", "gray232shadow", true],
    ["cloud-2", "pink", false],
    ["cloud-7", "scene", false],
    ["cloud-11", "cream", true],
    ["loreal-1", "gray242", true],
    ["loreal-8", "dark", false],
    ["loreal-10", "gradient", true],
    ["dior-1", "lightgray248", false],
    ["dior-2", "scene", false],
  ];
  const REAL: Array<[string, string]> = [
    ["essence-4-konturowka-szare", "prawdziwe: konturówka na złamanej bieli 247"],
    ["dior-3", "prawdziwe: szklany błyszczyk na jasnoszarym 242 (trudny: przezroczystość)"],
    ["essence-6-dwie-kredki-roz", "prawdziwe: dwie kredki na różowym gradiencie"],
    ["essence-3-piec-kredek-roz", "prawdziwe: 5 kredek + kropki koloru na różu"],
    ["loreal-9", "prawdziwe: szminki w aranżacji (tło niejednolite)"],
    ["vinyl-5", "prawdziwe: pudełko na czerwonym tle z logo i napisem"],
  ];
  const SYN: Array<[string, string]> = [
    ["syn-glass", "syntetyczne: przezroczysta butelka (szkło)"],
    ["syn-hair", "syntetyczne: włosy/futro wokół obiektu"],
    ["syn-reflection", "syntetyczne: produkt z odbiciem na szarym tle"],
    ["syn-text-outside", "syntetyczne: napis -30% obok produktu (wolno usunąć)"],
    ["syn-text-on-product", "syntetyczne: napis NA produkcie (nie wolno ruszać → wymaga zdjęcia)"],
    ["syn-white-on-gray", "syntetyczne: biały produkt na jasnoszarym"],
  ];
  const cases: CaseDef[] = [];
  for (const [name, bg, shadow] of SEMI) {
    cases.push({
      name: `${name}+${bg}${shadow ? "+cien" : ""}`,
      kind: "semi",
      note: `prawdziwy packshot ${name} przeniesiony na tło ${bg}${shadow ? " z cieniem" : ""}`,
      load: async () => {
        const white = await fetchImage(original(name));
        const gt = fillBackgroundMask(white, [255, 255, 255], { bgTolerance: 4, bgGlobalTolerance: 6, fgTolerance: 48, featherPx: 2 });
        const back = makeBackground(bg, white.width, white.height, bg === "scene" ? resizeRgba(scene, white.width, white.height) : null, name.length * 31);
        const placed = placeOnBackground(white, gt.mask, back, shadow);
        const img = await decodeBlob(await encodeJpeg(placed, 0.88));
        return { img, gtWhite: white, gtMask: gt.mask };
      },
    });
  }
  for (const [name, note] of REAL) cases.push({ name, kind: "real", note, load: async () => ({ img: await fetchImage(original(name)) }) });
  for (const [name, note] of SYN) {
    cases.push({
      name,
      kind: "synthetic",
      note,
      load: async () => ({ img: await synthetic(name, name === "syn-reflection" ? await fetchImage(original("loreal-10")) : null) }),
    });
  }
  const only = q.get("only");
  const selected = only ? cases.filter((c) => only.split(",").includes(c.name.split("+")[0])) : cases;

  ort.env.wasm.numThreads = 1;
  const sessions: ModelSession[] = [];
  for (const m of MODELS) {
    const t0 = performance.now();
    const s = await ort.InferenceSession.create(m.file, { executionProviders: ["webgpu"] });
    sessions.push({ id: m.id, s, mean: m.mean, std: m.std, minmax: m.minmax });
    log("model", m.id, "load ms", Math.round(performance.now() - t0));
  }

  const results: unknown[] = [];
  for (const cdef of selected) {
    const { img, gtWhite, gtMask } = await cdef.load();
    const stats = analyzeBackground(img, HEURISTICS_CONFIG);
    const ctx = {
      composition: COMPOSITION_CONFIG,
      qc: QC_CONFIG,
      heuristics: HEURISTICS_CONFIG,
      limits: { longerSideMinPx: 400, maxMegapixels: 26 },
      bgClass: stats.bgClass,
      medianRgb: stats.medianRgb,
      candidateHasOverlay: cdef.name.startsWith("syn-text"),
    };
    const entry: Record<string, unknown> = {
      name: cdef.name,
      kind: cdef.kind,
      note: cdef.note,
      bgClass: stats.bgClass,
      medianRgb: stats.medianRgb,
      size: [img.width, img.height],
      before: await previewDataUrl(img),
      engines: {} as Record<string, unknown>,
    };
    const tries: Array<{ id: string; run: () => Promise<{ attempt: EngineAttempt; ms: number; modelMs?: number }> }> = [];
    if (engineOrder(stats.bgClass, "fill", false).length > 0) {
      tries.push({
        id: "fill",
        run: async () => {
          const t0 = performance.now();
          const raw = rawMaskFor("fill", img, stats, FILL_CONFIG, COMPOSITION_CONFIG.featherPx);
          const attempt = finishAttempt("fill", img, raw, ctx);
          return { attempt, ms: performance.now() - t0 };
        },
      });
    }
    for (const m of sessions) {
      tries.push({
        id: m.id,
        run: async () => {
          const t0 = performance.now();
          const { mask, ms } = await runModel(m, img);
          const attempt = finishAttempt("model", img, { mask, bg: { kind: "local" }, enclosedBackgroundPixels: 0 }, ctx);
          return { attempt, ms: performance.now() - t0, modelMs: ms };
        },
      });
    }
    for (const t of tries) {
      try {
        const { attempt, ms, modelMs } = await t.run();
        const r: Record<string, unknown> = {
          ms: Math.round(ms),
          modelMs: modelMs !== undefined ? Math.round(modelMs) : undefined,
          passed: attempt.qc.passed,
          failures: attempt.qc.failures.map((f) => f.code),
          warnings: attempt.qc.warnings.map((w) => w.code),
          metrics: attempt.qc.metrics,
        };
        if (attempt.canvas && attempt.canvasMask) {
          const t1 = performance.now();
          const blob = await encodeJpeg(attempt.canvas, COMPOSITION_CONFIG.jpegQuality);
          const decoded = await decodeBlob(blob);
          const enc = encodedCheck(decoded, attempt.canvas, attempt.canvasMask, QC_CONFIG, HEURISTICS_CONFIG);
          r.encMs = Math.round(performance.now() - t1);
          r.bytes = blob.size;
          r.encFailures = enc.failures.map((f) => f.code);
          r.encoded = enc.metrics;
          r.after = await previewDataUrl(decoded);
          if (q.get("full")) {
            await fetch("/save", { method: "POST", headers: { "x-name": `full-${cdef.name.replace(/[^a-z0-9-]/gi, "_")}-${t.id}.jpg` }, body: blob });
            if (t.id === tries[0].id) await fetch("/save", { method: "POST", headers: { "x-name": `full-${cdef.name.replace(/[^a-z0-9-]/gi, "_")}-input.jpg` }, body: await encodeJpeg(img, 0.95) });
          }
          // Wzorzec: ten sam plan płótna na packshocie z bieli (prawda).
          if (gtWhite && gtMask && attempt.plan) {
            let inter = 0, uni = 0, err = 0, k = 0;
            const { minX, minY, maxX, maxY } = attempt.plan.bbox;
            // maska ostateczna nie jest zwracana — liczymy IoU w układzie płótna względem maski wzorca w tym samym planie
            const mPlan = attempt.canvasMask;
            const S = attempt.plan.side;
            for (let y = 0; y < attempt.plan.productHeight; y++) {
              for (let x = 0; x < attempt.plan.productWidth; x++) {
                if (attempt.plan.scale !== 1) continue;
                const sx = x + minX, sy = y + minY;
                const t2 = (y + attempt.plan.offsetY) * S + (x + attempt.plan.offsetX);
                const a = mPlan.data[t2] >= 128;
                const b = gtMask.data[sy * gtWhite.width + sx] >= 128;
                if (a && b) inter++;
                if (a || b) uni++;
                for (let ch = 0; ch < 3; ch++) {
                  err += Math.abs(attempt.canvas.data[t2 * 4 + ch] - gtWhite.data[(sy * gtWhite.width + sx) * 4 + ch]);
                  k++;
                }
              }
            }
            // piksele produktu wzorca poza obrysem wyniku = ucięte
            let gtArea = 0, gtOutside = 0;
            for (let y = 0; y < gtWhite.height; y++) for (let x = 0; x < gtWhite.width; x++) {
              if (gtMask.data[y * gtWhite.width + x] < 128) continue;
              gtArea++;
              if (x < minX || x > maxX || y < minY || y > maxY) gtOutside++;
            }
            r.gt = {
              iou: uni > 0 ? inter / uni : null,
              meanAbsErr: k > 0 ? err / k : null,
              outsideBBox: gtArea > 0 ? gtOutside / gtArea : null,
            };
          }
        }
        (entry.engines as Record<string, unknown>)[t.id] = r;
        log(cdef.name, t.id, r.passed ? "QC OK" : "QC FAIL", (r.failures as string[]).join(","), "|", (r.warnings as string[]).join(","), "enc:", (r.encFailures as string[] | undefined)?.join(",") ?? "-", "gt:", JSON.stringify(r.gt ?? null), "ms", r.ms);
      } catch (e) {
        (entry.engines as Record<string, unknown>)[t.id] = { error: (e as Error).message };
        log(cdef.name, t.id, "ERR", (e as Error).message);
      }
    }
    results.push(entry);
  }
  await fetch("/save", { method: "POST", headers: { "x-name": q.get("out") || "results.json" }, body: JSON.stringify(results) });
  log("ZAPISANO", results.length);
}

main()
  .catch((e) => log("ERR", (e as Error).message, (e as Error).stack))
  .finally(() => {
    (window as unknown as { __done: boolean }).__done = true;
  });
