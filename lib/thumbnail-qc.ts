/**
 * Kontrola jakości nowej miniatury („Poprawa miniatur", etap 2) — CZYSTY moduł.
 *
 * Zlecenie: „każdy warunek musi przejść, inaczej oferta trafia do ręcznej
 * weryfikacji"; przypadki trudne (produkt biały lub przezroczysty, włosy,
 * odbicia) — z obniżoną pewnością do ręcznej oceny. Stąd dwa poziomy:
 *  - `failures` — warunek złamany → „do ręcznej weryfikacji" (albo „wymaga
 *    zdjęcia", gdy napis nie dał się oddzielić od produktu),
 *  - `warnings` — wynik poprawny, ale trudny → „niska pewność".
 *
 * Progi: config/allegro-image-rules.json → ofertator.qualityControl.
 * 🔴 Awaria nie udaje wyniku: brak danych do sprawdzenia warunku to
 * ostrzeżenie, nigdy ciche „OK".
 */
import type { RgbaImage } from "@/lib/image-phash";
import { fitWithin, resizeRgba } from "@/lib/image-resample";
import type { HeuristicsConfig, QcConfig } from "@/lib/thumbnail-config";
import { cropRgba, onWhite, type BackgroundModel, type CanvasPlan } from "@/lib/thumbnail-compose";
import {
  analyzeBackground,
  checkImageSize,
  type BackgroundClass,
} from "@/lib/thumbnail-heuristics";
import {
  colorDistance,
  dilateBinary,
  erodeBinary,
  shadowLike,
  type AlphaMask,
  type Rgb,
} from "@/lib/thumbnail-mask";

export type QcFailureCode =
  | "product_changed"
  | "background_not_white"
  | "halo"
  | "product_cut"
  | "mask_fragmented"
  | "mask_empty"
  | "mask_full"
  | "size"
  | "overlay_not_removed"
  | "jpeg_background"
  | "jpeg_product"
  | "jpeg_detector"
  | "shadow_kept";

export type QcWarningCode =
  | "upscaled"
  | "removed_elements"
  | "enclosed_background"
  | "touches_edge"
  | "light_product"
  | "soft_mask"
  | "model_unsure"
  | "nonuniform_background";

export interface QcIssue<C extends string = string> {
  code: C;
  message: string;
}

export interface QcMetrics {
  /** Udział produktu (alfa ≥ 128) w zdjęciu. */
  maskShare: number;
  components: number;
  droppedArea: number;
  /** Największa różnica kanału w rdzeniu produktu (przed kompresją). */
  productMaxDiff: number;
  /** Udział pikseli krawędzi w kolorze starego tła; `null` — nie dało się ocenić. */
  haloShare: number | null;
  /** Udział pikseli „wyraźnie nie-tła" (bez cieni) pominiętych przez maskę; `null` — tło niejednolite. */
  lostObjectShare: number | null;
  /** Udział maski wyglądający na cień starego tła; `null` — tło niejednolite. */
  shadowKeptShare: number | null;
  enclosedShare: number;
  /** Piksele półprzezroczyste maski / obwód — wysokie = szkło, włosy, folia. */
  softRatio: number;
  /**
   * Model: udział powierzchni produktu, przy którym był wyraźnie niepewny
   * (rozstrzygnięty na produkt albo tło); `null` — maska nie z modelu.
   */
  unsureShare: number | null;
  /** Udział rdzenia produktu bliskiego bieli (produkt biały/jasny). */
  lightShare: number;
  /** Udział krawędzi oryginału zajętej przez produkt. */
  touchesEdgeShare: number;
  side: number;
  scale: number;
}

export interface QcResult {
  passed: boolean;
  failures: QcIssue<QcFailureCode>[];
  warnings: QcIssue<QcWarningCode>[];
  metrics: QcMetrics;
}

export interface QcInput {
  original: RgbaImage;
  /** Maska przed sprzątaniem (do wykrycia ucięcia). */
  rawMask: AlphaMask;
  /** Maska ostateczna. */
  mask: AlphaMask;
  /** Kompozycja 1:1 obrysu produktu (lib/thumbnail-compose.ts → composeCrop). */
  crop: RgbaImage;
  canvas: RgbaImage;
  canvasMask: AlphaMask;
  plan: CanvasPlan;
  bg: BackgroundModel;
  /** Klasa tła oryginału (lib/thumbnail-heuristics.ts). */
  bgClass: BackgroundClass;
  keptComponents: number;
  droppedArea: number;
  /** Usunięte części odłączone od produktu (np. napis) — bez drobinek szumu. */
  detachedArea: number;
  /** Usunięta część leżała tuż przy produkcie — napis mógł przechodzić przez produkt. */
  detachedNearProduct: boolean;
  enclosedBackgroundPixels: number;
  /** Model: piksele wyraźnie niepewne, zostawione jako produkt / usunięte z tłem. */
  unsure: { kept: number; cut: number } | null;
  /**
   * Kolor tła oryginału, gdy tło jest jednolite (mediana pasa przy krawędzi) —
   * do wykrycia ucięcia produktu. `null` przy tle niejednolitym.
   */
  uniformBackground: Rgb | null;
  /** Model galerii widział na tym zdjęciu nałożony napis/logo. */
  candidateHasOverlay: boolean;
}

export interface ImageLimits {
  longerSideMinPx: number;
  maxMegapixels: number;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(v < 0.01 ? 2 : 1).replace(".", ",")}%`;
}

/**
 * Ostrzeżenie „model niepewny": fragmenty, przy których model był pewny tylko
 * w ok. 30–70%, zajmują ponad 5% powierzchni produktu. Wynik i tak przechodzi
 * (o tym, co jest produktem, rozstrzyga próg 50%), ale może mieć wycięty
 * fragment produktu albo kawałek starego tła — do obejrzenia przed akceptacją.
 */
const MODEL_UNSURE_WARN_SHARE = 0.05;

/** Kontrola wyniku przed kompresją. */
export function qualityCheck(
  input: QcInput,
  cfg: QcConfig,
  heur: HeuristicsConfig,
  limits: ImageLimits,
): QcResult {
  const { original, mask, rawMask, crop, canvas, canvasMask, plan, bg } = input;
  const w = mask.width;
  const h = mask.height;
  const n = w * h;
  const failures: QcIssue<QcFailureCode>[] = [];
  const warnings: QcIssue<QcWarningCode>[] = [];

  // ---- powierzchnia, obwód, piksele półprzezroczyste ----
  let area = 0;
  let soft = 0;
  let perimeter = 0;
  for (let p = 0; p < n; p++) {
    const a = mask.data[p];
    if (a >= 16 && a <= 239) soft++;
    if (a < 128) continue;
    area++;
    const x = p % w;
    if (
      x === 0 ||
      x === w - 1 ||
      p < w ||
      p >= n - w ||
      mask.data[p - 1] < 128 ||
      mask.data[p + 1] < 128 ||
      mask.data[p - w] < 128 ||
      mask.data[p + w] < 128
    ) {
      perimeter++;
    }
  }
  const maskShare = area / n;
  const softRatio = perimeter > 0 ? soft / perimeter : 0;

  if (maskShare < cfg.minMaskShare) {
    failures.push({ code: "mask_empty", message: `Maska produktu zajmuje tylko ${pct(maskShare)} zdjęcia — nie znaleziono produktu.` });
  }
  if (maskShare > cfg.maxMaskShare) {
    failures.push({ code: "mask_full", message: `Maska zajmuje ${pct(maskShare)} zdjęcia — nie udało się oddzielić tła.` });
  }

  // ---- 1. piksele produktu bez zmian (rdzeń: alfa 255 z pełnym sąsiedztwem) ----
  let productMaxDiff = 0;
  let core = 0;
  let light = 0;
  const cw = crop.width;
  for (let y = plan.bbox.minY; y <= plan.bbox.maxY; y++) {
    for (let x = plan.bbox.minX; x <= plan.bbox.maxX; x++) {
      const p = y * w + x;
      if (mask.data[p] !== 255) continue;
      if (
        (x > 0 && mask.data[p - 1] !== 255) ||
        (x < w - 1 && mask.data[p + 1] !== 255) ||
        (y > 0 && mask.data[p - w] !== 255) ||
        (y < h - 1 && mask.data[p + w] !== 255)
      ) {
        continue;
      }
      core++;
      const i = p * 4;
      const o = ((y - plan.bbox.minY) * cw + (x - plan.bbox.minX)) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const d = Math.abs(crop.data[o + ch] - original.data[i + ch]);
        if (d > productMaxDiff) productMaxDiff = d;
      }
      const r = original.data[i];
      const g = original.data[i + 1];
      const b = original.data[i + 2];
      const mn = Math.min(r, g, b);
      if (mn >= 230 && Math.max(r, g, b) - mn <= 12) light++;
    }
  }
  // Ten sam warunek po skalowaniu: rdzeń płótna vs oryginał przeskalowany tą samą funkcją.
  if (plan.scale !== 1) {
    const ref = resizeRgba(cropRgba(original, plan.bbox), plan.productWidth, plan.productHeight);
    const S = canvas.width;
    const coreBin = new Uint8Array(S * S);
    for (let t = 0; t < coreBin.length; t++) coreBin[t] = canvasMask.data[t] === 255 ? 1 : 0;
    const radius = Math.ceil(Math.max(1, plan.scale)) + 1;
    const eroded = erodeBinary(coreBin, S, S, radius);
    for (let y = 0; y < plan.productHeight; y++) {
      for (let x = 0; x < plan.productWidth; x++) {
        const t = (y + plan.offsetY) * S + (x + plan.offsetX);
        if (!eroded[t]) continue;
        const s = (y * plan.productWidth + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const d = Math.abs(canvas.data[t * 4 + ch] - ref.data[s + ch]);
          if (d > productMaxDiff) productMaxDiff = d;
        }
      }
    }
  }
  if (productMaxDiff > cfg.maxProductPixelDiff) {
    failures.push({
      code: "product_changed",
      message: `Piksele produktu różnią się od oryginału (do ${productMaxDiff} poziomów) — produkt musi zostać nietknięty.`,
    });
  }
  const lightShare = core > 0 ? light / core : 0;

  // ---- 2. tło dokładnie białe (przed kompresją) ----
  const S = canvas.width;
  const near = dilateBinary(
    Uint8Array.from(canvasMask.data, (a) => (a > 0 ? 1 : 0)),
    S,
    S,
    plan.scale === 1 ? 0 : 2,
  );
  let notWhite = 0;
  for (let t = 0; t < S * S; t++) {
    if (near[t]) continue;
    const i = t * 4;
    if (canvas.data[i] !== 255 || canvas.data[i + 1] !== 255 || canvas.data[i + 2] !== 255) notWhite++;
  }
  const detector = analyzeBackground(canvas, heur).bgClass;
  if (notWhite > 0 || detector !== "white") {
    failures.push({
      code: "background_not_white",
      message:
        notWhite > 0
          ? `${notWhite} pikseli tła nie jest białe (255).`
          : `Detektor tła z etapu 1 nie uznaje wyniku za białe tło (${detector}).`,
    });
  }

  // ---- 3. halo: piksele krawędzi w kolorze starego tła ----
  let haloShare: number | null = null;
  if (bg.kind !== "none") {
    const zero = new Uint8Array(n);
    for (let p = 0; p < n; p++) zero[p] = mask.data[p] === 0 ? 1 : 0;
    const nearZero = dilateBinary(zero, w, h, 2);
    let halo = 0;
    for (let p = 0; p < n; p++) {
      const a = mask.data[p];
      if (a === 0 || !nearZero[p]) continue;
      const i = p * 4;
      let B: Rgb | null = null;
      if (bg.kind === "uniform") B = bg.rgb;
      else {
        // Średnie tło w pobliżu — ta sama funkcja co w kompozycji widzi tło przy a = 0.
        let r = 0;
        let g = 0;
        let b = 0;
        let k = 0;
        const x = p % w;
        const y = (p - x) / w;
        for (let yy = Math.max(0, y - 4); yy <= Math.min(h - 1, y + 4); yy++) {
          for (let xx = Math.max(0, x - 4); xx <= Math.min(w - 1, x + 4); xx++) {
            const q = yy * w + xx;
            if (mask.data[q] !== 0) continue;
            r += original.data[q * 4];
            g += original.data[q * 4 + 1];
            b += original.data[q * 4 + 2];
            k++;
          }
        }
        if (k > 0) B = [r / k, g / k, b / k];
      }
      if (!B || Math.min(B[0], B[1], B[2]) >= 245) continue; // tło prawie białe — halo niewidoczne
      if (colorDistance(original.data, i, B) > cfg.haloTolerance) continue;
      const out = onWhite(original, mask, p, bg);
      // Liczy się tylko WIDOCZNA różnica od bieli (≥ 12 poziomów).
      if (Math.min(out[0], out[1], out[2]) <= 243) halo++;
    }
    // Względem obwodu produktu: 1,0 ≈ obwódka 1 px dookoła całego produktu.
    haloShare = perimeter > 0 ? halo / perimeter : 0;
    if (haloShare > cfg.maxHaloShare) {
      failures.push({
        code: "halo",
        message: `Na krawędzi produktu zostało stare tło (obwódka na ${pct(Math.min(1, haloShare))} obwodu).`,
      });
    }
  }

  // ---- 4. ucięcie produktu (tylko przy tle jednolitym — znamy jego kolor) ----
  let lostObjectShare: number | null = null;
  let shadowKeptShare: number | null = null;
  const ub = input.uniformBackground;
  if (ub) {
    let lost = 0;
    let shadowKept = 0;
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      if (rawMask.data[p] === 0) {
        // Cień na tle to nie produkt — model słusznie go pomija.
        if (colorDistance(original.data, i, ub) > cfg.lostObjectTolerance && !shadowLike(original.data, i, ub)) lost++;
      } else if (mask.data[p] >= 128 && shadowLike(original.data, i, ub)) {
        shadowKept++;
      }
    }
    lostObjectShare = area > 0 ? lost / area : 0;
    shadowKeptShare = area > 0 ? shadowKept / area : 0;
    if (lostObjectShare > cfg.maxLostObjectShare) {
      failures.push({
        code: "product_cut",
        message: `Maska pominęła ${pct(lostObjectShare)} powierzchni produktu (fragmenty wyraźnie różne od tła).`,
      });
    }
    if (shadowKeptShare > cfg.maxShadowShare) {
      failures.push({
        code: "shadow_kept",
        message: `Przy produkcie został cień ze starego tła (${pct(shadowKeptShare)} powierzchni maski).`,
      });
    }
  } else if (input.bgClass === "mixed") {
    warnings.push({
      code: "nonuniform_background",
      message: "Tło niejednolite — nie da się automatycznie sprawdzić, czy maska nie ucięła produktu.",
    });
  }

  // ---- 5. rozdrobnienie maski ----
  if (input.keptComponents > cfg.maxMaskComponents) {
    failures.push({
      code: "mask_fragmented",
      message: `Maska rozpada się na ${input.keptComponents} części (dopuszczalne ${cfg.maxMaskComponents}).`,
    });
  }

  // ---- 6. wymiary wg zasad Allegro ----
  for (const issue of checkImageSize(S, S, limits)) {
    failures.push({ code: "size", message: issue.message });
  }

  // ---- 7. nakładka (napis/logo) — usuwamy tylko leżącą poza produktem ----
  if (input.candidateHasOverlay && input.detachedArea === 0) {
    failures.push({
      code: "overlay_not_removed",
      message: "Na zdjęciu jest nałożony napis lub logo, którego nie dało się oddzielić od produktu — potrzebne inne zdjęcie.",
    });
  } else if (input.candidateHasOverlay && input.detachedNearProduct) {
    failures.push({
      code: "overlay_not_removed",
      message: "Nałożony napis styka się z produktem — prawdopodobnie przechodzi przez produkt, a usunąć wolno tylko to, co leży poza nim. Potrzebne inne zdjęcie.",
    });
  }

  // ---- ostrzeżenia (trudne przypadki) ----
  if (plan.upscaled) {
    warnings.push({
      code: "upscaled",
      message: `Produkt mały — powiększony ${plan.scale.toFixed(2).replace(".", ",")}× do minimum Allegro (400 px).`,
    });
  }
  if (input.detachedArea > 0) {
    warnings.push({
      code: "removed_elements",
      message: `Usunięto element odłączony od produktu (${input.detachedArea} px, prawdopodobnie nałożony napis) — sprawdź podgląd.`,
    });
  }
  const enclosedShare = area > 0 ? input.enclosedBackgroundPixels / area : 0;
  // Prześwit w kolorze tła prawie białego jest niewidoczny na bieli — nie ostrzegamy.
  const bgNearWhite = ub !== null && Math.min(ub[0], ub[1], ub[2]) >= 250;
  if (enclosedShare > 0.01 && !bgNearWhite) {
    warnings.push({
      code: "enclosed_background",
      message: `W obrysie produktu zostały prześwity w kolorze starego tła (${pct(enclosedShare)}).`,
    });
  }
  let border = 0;
  let borderHit = 0;
  for (let x = 0; x < w; x++) {
    border += 2;
    if (mask.data[x] >= 128) borderHit++;
    if (mask.data[(h - 1) * w + x] >= 128) borderHit++;
  }
  for (let y = 1; y < h - 1; y++) {
    border += 2;
    if (mask.data[y * w] >= 128) borderHit++;
    if (mask.data[y * w + w - 1] >= 128) borderHit++;
  }
  const touchesEdgeShare = border > 0 ? borderHit / border : 0;
  if (touchesEdgeShare > 0.01) {
    warnings.push({
      code: "touches_edge",
      message: "Produkt dotyka krawędzi oryginalnego zdjęcia — sprawdź, czy nie jest ucięty.",
    });
  }
  if (lightShare > 0.4) {
    warnings.push({
      code: "light_product",
      message: "Produkt w większości biały lub bardzo jasny — trudny przypadek, sprawdź krawędzie.",
    });
  }
  if (softRatio > 3) {
    warnings.push({
      code: "soft_mask",
      message: "Maska ma szerokie półprzezroczyste krawędzie (szkło, folia, włosy?) — sprawdź podgląd.",
    });
  }
  const unsure = input.unsure;
  const unsureShare = unsure ? (area > 0 ? (unsure.kept + unsure.cut) / area : 0) : null;
  if (unsure && unsureShare !== null && unsureShare > MODEL_UNSURE_WARN_SHARE) {
    const cut = area > 0 ? unsure.cut / area : 0;
    warnings.push({
      code: "model_unsure",
      message:
        `Model nie był pewny ${pct(Math.min(1, unsureShare))} powierzchni produktu (szkło, folia, cień, drugi przedmiot?)` +
        (cut > 0.005
          ? ` — ${pct(Math.min(1, cut))} usunięto razem z tłem, resztę zostawiono bez zmian. Sprawdź, czy nic nie zniknęło.`
          : " — te fragmenty zostały bez zmian. Sprawdź podgląd."),
    });
  }

  return {
    passed: failures.length === 0,
    failures,
    warnings,
    metrics: {
      maskShare,
      components: input.keptComponents,
      droppedArea: input.droppedArea,
      productMaxDiff,
      haloShare,
      lostObjectShare,
      shadowKeptShare,
      enclosedShare,
      softRatio,
      unsureShare,
      lightShare,
      touchesEdgeShare,
      side: S,
      scale: plan.scale,
    },
  };
}

export interface EncodedMetrics {
  /** Udział pikseli tła (z dala od produktu) równych dokładnie 255. */
  exactWhiteShare: number;
  /** Średnia różnica rdzenia produktu: plik po kompresji vs kompozycja. */
  productMeanDiff: number;
  /** Klasa tła pliku wg detektora z etapu 1 (pełny rozmiar i 128 px). */
  detector: BackgroundClass;
  detector128: BackgroundClass;
}

/** Kontrola PLIKU po kompresji (to on trafi do Allegro), zdekodowanego z powrotem. */
export function encodedCheck(
  decoded: RgbaImage,
  canvas: RgbaImage,
  canvasMask: AlphaMask,
  cfg: QcConfig,
  heur: HeuristicsConfig,
): { failures: QcIssue<QcFailureCode>[]; metrics: EncodedMetrics | null } {
  const failures: QcIssue<QcFailureCode>[] = [];
  if (decoded.width !== canvas.width || decoded.height !== canvas.height) {
    failures.push({
      code: "jpeg_background",
      message: `Plik po kompresji ma inny rozmiar (${decoded.width}×${decoded.height}) niż kompozycja.`,
    });
    return { failures, metrics: null };
  }
  const S = canvas.width;
  const bin = Uint8Array.from(canvasMask.data, (a) => (a > 0 ? 1 : 0));
  const near = dilateBinary(bin, S, S, cfg.jpegMarginPx);
  let far = 0;
  let exact = 0;
  for (let t = 0; t < S * S; t++) {
    if (near[t]) continue;
    far++;
    const i = t * 4;
    if (decoded.data[i] === 255 && decoded.data[i + 1] === 255 && decoded.data[i + 2] === 255) exact++;
  }
  const exactWhiteShare = far > 0 ? exact / far : 1;

  const coreBin = Uint8Array.from(canvasMask.data, (a) => (a === 255 ? 1 : 0));
  const core = erodeBinary(coreBin, S, S, 2);
  let sum = 0;
  let k = 0;
  for (let t = 0; t < S * S; t++) {
    if (!core[t]) continue;
    const i = t * 4;
    sum +=
      Math.abs(decoded.data[i] - canvas.data[i]) +
      Math.abs(decoded.data[i + 1] - canvas.data[i + 1]) +
      Math.abs(decoded.data[i + 2] - canvas.data[i + 2]);
    k += 3;
  }
  const productMeanDiff = k > 0 ? sum / k : 0;

  const detector = analyzeBackground(decoded, heur).bgClass;
  const small = fitWithin(S, S, 128);
  const detector128 = analyzeBackground(resizeRgba(decoded, small.width, small.height), heur).bgClass;

  if (exactWhiteShare < cfg.minEncodedExactWhiteShare) {
    failures.push({
      code: "jpeg_background",
      message: `Po kompresji tylko ${pct(exactWhiteShare)} pikseli tła ma dokładnie 255.`,
    });
  }
  if (productMeanDiff > cfg.maxEncodedProductMeanDiff) {
    failures.push({
      code: "jpeg_product",
      message: `Kompresja zmieniła produkt średnio o ${productMeanDiff.toFixed(1).replace(".", ",")} poziomu.`,
    });
  }
  if (detector !== "white" || detector128 !== "white") {
    failures.push({
      code: "jpeg_detector",
      message: `Detektor tła z etapu 1 nie uznaje pliku za białe tło (${detector}/${detector128}).`,
    });
  }
  return { failures, metrics: { exactWhiteShare, productMeanDiff, detector, detector128 } };
}

/** Krótkie etykiety kodów (UI, eksport). */
export const QC_LABEL: Record<QcFailureCode | QcWarningCode, string> = {
  product_changed: "produkt zmieniony",
  background_not_white: "tło nie jest białe",
  halo: "obwódka starego tła",
  product_cut: "maska ucina produkt",
  mask_fragmented: "maska rozdrobniona",
  mask_empty: "nie znaleziono produktu",
  mask_full: "nie oddzielono tła",
  size: "wymiary",
  overlay_not_removed: "napis na produkcie",
  jpeg_background: "tło po kompresji",
  jpeg_product: "produkt po kompresji",
  jpeg_detector: "detektor tła",
  shadow_kept: "cień starego tła",
  upscaled: "powiększone",
  removed_elements: "usunięte elementy",
  enclosed_background: "prześwity",
  touches_edge: "dotyka krawędzi",
  light_product: "jasny produkt",
  soft_mask: "miękka maska",
  model_unsure: "model niepewny",
  nonuniform_background: "tło niejednolite",
};
