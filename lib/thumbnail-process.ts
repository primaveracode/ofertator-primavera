/**
 * Potok wymiany tła jednego zdjęcia („Poprawa miniatur", etap 2, ścieżka B) —
 * CZYSTY moduł. Sieć, dekodowanie/kodowanie plików i model segmentacji są
 * w Web Workerze (lib/thumbnail-fix-worker.ts); tu jest logika, którą da się
 * przetestować w Node na tablicach RGBA.
 *
 *   klasa tła (heurystyka z etapu 1, pełna rozdzielczość)
 *     → kolejność silników: bez modelu (tło jednolite) / alfa (PNG) / model
 *     → maska → sprzątanie → płótno 85% → kontrola jakości
 *     → pierwszy wynik, który przejdzie kontrolę; inaczej najlepszy z prób
 */
import type { RgbaImage } from "@/lib/image-phash";
import type { CompositionConfig, FillConfig, HeuristicsConfig, QcConfig } from "@/lib/thumbnail-config";
import {
  composeCrop,
  cropMask,
  placeOnCanvas,
  planCanvas,
  type BackgroundModel,
  type CanvasPlan,
} from "@/lib/thumbnail-compose";
import type { BackgroundClass, BackgroundStats } from "@/lib/thumbnail-heuristics";
import {
  cleanMask,
  fillBackgroundMask,
  firmProductEdge,
  hardenModelMask,
  maskBBox,
  maskFromAlpha,
  matteToMask,
  refineMaskEdges,
  type AlphaMask,
  type Rgb,
} from "@/lib/thumbnail-mask";
import { qualityCheck, type ImageLimits, type QcResult } from "@/lib/thumbnail-qc";

export type BgEngine = "fill" | "alpha" | "model";
export type EnginePreference = "auto" | "fill" | "model";

export const ENGINE_LABEL: Record<BgEngine, string> = {
  fill: "bez modelu (wypełnienie tła)",
  alpha: "przezroczystość pliku",
  model: "model w przeglądarce",
};

/** Klasy tła, które silnik bez modelu umie zamienić (tło jednolite). */
const FILLABLE: BackgroundClass[] = ["white", "near_white", "uniform_color", "dark"];

/**
 * Kolejność silników. `auto`: tło jednolite → najpierw bez modelu (darmowo,
 * deterministycznie), model jako zapas; tło niejednolite → tylko model;
 * przezroczystość → nałożenie na biel.
 */
export function engineOrder(
  bgClass: BackgroundClass,
  preference: EnginePreference,
  modelAvailable: boolean,
): BgEngine[] {
  if (bgClass === "transparent") return ["alpha"];
  const fillable = FILLABLE.includes(bgClass);
  if (preference === "fill") return fillable ? ["fill"] : [];
  if (preference === "model") return modelAvailable ? ["model"] : [];
  const order: BgEngine[] = [];
  if (fillable) order.push("fill");
  if (modelAvailable) order.push("model");
  return order;
}

export interface RawMask {
  mask: AlphaMask;
  bg: BackgroundModel;
  enclosedBackgroundPixels: number;
  /** Tylko model: piksele, przy których był wyraźnie niepewny (lib/thumbnail-mask.ts `hardenModelMask`). */
  unsure?: { kept: number; cut: number };
}

/** Maska silnika bez modelu albo z kanału alfa (model liczy Worker). */
export function rawMaskFor(
  engine: "fill" | "alpha",
  img: RgbaImage,
  stats: BackgroundStats,
  fill: FillConfig,
  featherPx: number,
): RawMask {
  if (engine === "alpha") {
    return { mask: maskFromAlpha(img), bg: { kind: "none" }, enclosedBackgroundPixels: 0 };
  }
  const res = fillBackgroundMask(img, stats.medianRgb, {
    bgTolerance: fill.bgTolerance,
    bgGlobalTolerance: fill.bgGlobalTolerance,
    fgTolerance: fill.fgTolerance,
    featherPx,
  });
  // Tło „lokalne": średnia z najbliższych pikseli tła — znosi łagodny gradient i winietę.
  return { mask: res.mask, bg: { kind: "local" }, enclosedBackgroundPixels: res.enclosedBackgroundPixels };
}

/**
 * Maska z modelu segmentacji: matowanie (0–1) → maska w rozmiarze zdjęcia →
 * twardy środek produktu, miękka alfa tylko w pasie krawędzi (matowanie to
 * pewność, nie przezroczystość — inaczej produkt wychodził rozjaśniony) →
 * doprecyzowanie krawędzi kolorem: zdjęcie tła, które model zagarnął (1–2 px),
 * i pełna alfa dla pikseli krawędzi, które kolorem są wyraźnie produktem
 * (bez tego na ciemnym tle zostawała jasna obwódka).
 *
 * Pas krawędzi = `featherPx` w skali matowania: wejście modelu ma 1024 px, więc
 * na zdjęciu 2048 px jego przejście jest dwa razy szersze.
 */
export function modelRawMask(
  img: RgbaImage,
  matte: ArrayLike<number>,
  matteWidth: number,
  matteHeight: number,
  fill: FillConfig,
  featherPx = 2,
): RawMask {
  const soft = matteToMask(matte, matteWidth, matteHeight, img.width, img.height);
  const upscale = Math.max(img.width, img.height) / Math.max(matteWidth, matteHeight);
  const bandPx = Math.max(1, Math.round(featherPx), Math.ceil(featherPx * upscale));
  const hard = hardenModelMask(soft, bandPx);
  const tol = { bgTolerance: fill.bgTolerance, fgTolerance: fill.fgTolerance };
  const refined = refineMaskEdges(img, hard.mask, tol);
  const firm = firmProductEdge(img, refined, { ...tol, bandPx });
  return {
    mask: firm,
    bg: { kind: "local" },
    enclosedBackgroundPixels: 0,
    unsure: { kept: hard.unsureKept, cut: hard.unsureCut },
  };
}

export interface PipelineContext {
  composition: CompositionConfig;
  qc: QcConfig;
  heuristics: HeuristicsConfig;
  limits: ImageLimits;
  bgClass: BackgroundClass;
  /** Mediana pasa przy krawędzi oryginału (lib/thumbnail-heuristics.ts). */
  medianRgb: Rgb;
  candidateHasOverlay: boolean;
}

export interface EngineAttempt {
  engine: BgEngine;
  /** Kompozycja przed kompresją (null — nie powstała, patrz `qc.failures`). */
  canvas: (RgbaImage & { data: Uint8ClampedArray }) | null;
  canvasMask: AlphaMask | null;
  plan: CanvasPlan | null;
  qc: QcResult;
}

function emptyAttempt(engine: BgEngine, message: string): EngineAttempt {
  return {
    engine,
    canvas: null,
    canvasMask: null,
    plan: null,
    qc: {
      passed: false,
      failures: [{ code: "mask_empty", message }],
      warnings: [],
      metrics: {
        maskShare: 0,
        components: 0,
        droppedArea: 0,
        productMaxDiff: 0,
        haloShare: null,
        lostObjectShare: null,
        shadowKeptShare: null,
        enclosedShare: 0,
        softRatio: 0,
        unsureShare: null,
        lightShare: 0,
        touchesEdgeShare: 0,
        side: 0,
        scale: 1,
      },
    },
  };
}

/** Maska → sprzątanie → płótno → kontrola jakości. */
export function finishAttempt(engine: BgEngine, img: RgbaImage, raw: RawMask, ctx: PipelineContext): EngineAttempt {
  const cleaned = cleanMask(raw.mask, { dropDetached: ctx.candidateHasOverlay });
  const bbox = maskBBox(cleaned.mask, 1);
  if (!bbox) return emptyAttempt(engine, "Maska jest pusta — nie znaleziono produktu.");
  const plan = planCanvas(bbox, ctx.composition);
  const crop = composeCrop(img, cleaned.mask, bbox, raw.bg);
  const placed = placeOnCanvas(crop, cropMask(cleaned.mask, bbox), plan);
  const qc = qualityCheck(
    {
      original: img,
      rawMask: raw.mask,
      mask: cleaned.mask,
      crop,
      canvas: placed.image,
      canvasMask: placed.mask,
      plan,
      bg: raw.bg,
      bgClass: ctx.bgClass,
      keptComponents: cleaned.kept.length,
      droppedArea: cleaned.droppedArea,
      detachedArea: cleaned.detachedArea,
      detachedNearProduct: cleaned.detachedNearProduct,
      enclosedBackgroundPixels: raw.enclosedBackgroundPixels,
      unsure: raw.unsure ?? null,
      uniformBackground: FILLABLE.includes(ctx.bgClass) ? ctx.medianRgb : null,
      candidateHasOverlay: ctx.candidateHasOverlay,
    },
    ctx.qc,
    ctx.heuristics,
    ctx.limits,
  );
  return { engine, canvas: placed.image, canvasMask: placed.mask, plan, qc };
}

/** Lepsza z dwóch prób: przeszła kontrolę > mniej błędów > mniej ostrzeżeń > wcześniejsza. */
export function betterAttempt(a: EngineAttempt, b: EngineAttempt): EngineAttempt {
  if (a.qc.passed !== b.qc.passed) return a.qc.passed ? a : b;
  if (a.qc.failures.length !== b.qc.failures.length) return a.qc.failures.length < b.qc.failures.length ? a : b;
  if (a.qc.warnings.length !== b.qc.warnings.length) return a.qc.warnings.length < b.qc.warnings.length ? a : b;
  return a;
}
