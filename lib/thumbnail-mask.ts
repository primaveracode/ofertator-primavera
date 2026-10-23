/**
 * Maski produktu dla wymiany tła („Poprawa miniatur", etap 2, ścieżka B) —
 * CZYSTY moduł (bez sieci, bez DOM). Maska = kanał alfa 0–255 w rozmiarze
 * zdjęcia: 255 produkt, 0 tło, pomiędzy — wąski pas antyaliasingu krawędzi.
 *
 * Trzy źródła maski (silniki):
 *  1. WYPEŁNIENIE OD KRAWĘDZI (bez modelu, $0, deterministyczne) — dla teł
 *     jednolitych (złamana biel, jasnoszare, kolor, ciemne). Tło = piksele
 *     w kolorze tła (± tolerancja) POŁĄCZONE z krawędzią kadru. Piksel
 *     produktu w kolorze tła, ale zamknięty wewnątrz produktu, zostaje
 *     nietknięty (liczymy go jako „prześwit" do kontroli jakości).
 *  2. KANAŁ ALFA (PNG z przezroczystością) — wystarczy nałożyć na biel.
 *  3. MODEL SEGMENTACJI w przeglądarce — dla teł niejednolitych; tu tylko
 *     przeliczenie jego matowania na maskę (sieć jest w Workerze). Matowanie
 *     to pewność, nie przezroczystość — `hardenModelMask` zostawia miękką
 *     alfę tylko w pasie krawędzi.
 *
 * 🔴 Zakaz modeli generatywnych (zlecenie): maska mówi wyłącznie, KTÓRE piksele
 * są produktem. Piksele produktu przechodzą do wyniku bez zmian.
 */
import type { RgbaImage } from "@/lib/image-phash";
import { resizeChannel } from "@/lib/image-resample";

export interface AlphaMask {
  data: Uint8Array;
  width: number;
  height: number;
}

export type Rgb = [number, number, number];

/** Odległość koloru = największa różnica kanału (metryka Czebyszewa). */
export function colorDistance(data: ArrayLike<number>, i: number, bg: Rgb): number {
  return Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
}

export interface FillOptions {
  /**
   * Największa różnica między SĄSIEDNIMI pikselami tła — wypełnienie idzie
   * po łagodnych przejściach (gradient, winieta), zatrzymuje się na krawędzi
   * produktu (skok koloru).
   */
  bgTolerance: number;
  /** Największe odchylenie piksela tła od mediany tła (koloru z pasa przy krawędzi). */
  bgGlobalTolerance: number;
  /** Minimalny kontrast produktu wobec tła używany do liczenia alfy krawędzi. */
  fgTolerance: number;
  /** Szerokość pasa antyaliasingu wokół tła (px). */
  featherPx: number;
}

export interface FillResult {
  mask: AlphaMask;
  /** Piksele tła połączone z krawędzią (usunięte). */
  backgroundPixels: number;
  /** Piksele w kolorze tła zamknięte wewnątrz produktu (zostały — „prześwit"). */
  enclosedBackgroundPixels: number;
}

function assertImage(img: RgbaImage): void {
  if (!(img.width > 0 && img.height > 0) || img.data.length < img.width * img.height * 4) {
    throw new Error("Nieprawidłowe dane obrazu.");
  }
}

/**
 * Silnik 0 — maska z wypełnienia tła od krawędzi kadru.
 *
 * Wypełnienie startuje z pikseli krawędzi podobnych do mediany tła i idzie do
 * sąsiada, gdy (1) sąsiad różni się od bieżącego piksela tła najwyżej
 * o `bgTolerance` — łagodny gradient i winieta przechodzą, skok koloru na
 * krawędzi produktu zatrzymuje — i (2) odbiega od mediany tła najwyżej
 * o `bgGlobalTolerance`.
 *
 * Pas antyaliasingu: piksel produktu sąsiadujący z tłem jest mieszanką
 * I = a·P + (1 − a)·B. Odległość od tła rośnie liniowo z udziałem produktu,
 * więc a ≈ d(I,B) / d(P,B): B = średnie tło z najbliższego otoczenia, d(P,B)
 * z najbardziej „produktowego" sąsiada (okno 5×5). Kompozycja
 * (lib/thumbnail-compose.ts) odejmuje potem dokładnie ten udział starego tła.
 */
export function fillBackgroundMask(img: RgbaImage, bg: Rgb, opts: FillOptions): FillResult {
  assertImage(img);
  const { data, width: w, height: h } = img;
  const n = w * h;
  const step = opts.bgTolerance;
  const transparent = (p: number) => data[p * 4 + 3] < 128;
  const allowed = new Uint8Array(n);
  let enclosedCandidates = 0;
  const nearMedian = new Uint8Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (transparent(p)) {
      allowed[p] = 1;
      nearMedian[p] = 1;
      continue;
    }
    const d = colorDistance(data, i, bg);
    if (d <= opts.bgGlobalTolerance) allowed[p] = 1;
    if (d <= step) {
      nearMedian[p] = 1;
      enclosedCandidates++;
    }
  }
  const stepDist = (p: number, q: number) => {
    if (transparent(p) || transparent(q)) return 0;
    const i = p * 4;
    const j = q * 4;
    return Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]));
  };

  // Wypełnienie (4-sąsiedztwo — tło nie „przecieka" po przekątnej przez cienką krawędź).
  const region = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const seed = (p: number) => {
    if (region[p] === 0 && nearMedian[p] === 1) {
      region[p] = 1;
      queue[tail++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  const grow = (p: number, q: number) => {
    if (region[q] === 0 && allowed[q] === 1 && stepDist(p, q) <= step) {
      region[q] = 1;
      queue[tail++] = q;
    }
  };
  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    if (x > 0) grow(p, p - 1);
    if (x < w - 1) grow(p, p + 1);
    if (p >= w) grow(p, p - w);
    if (p < n - w) grow(p, p + w);
  }

  // Prześwity: DUŻE spójne obszary w kolorze tła zamknięte w produkcie (np. wnętrze
  // pierścienia). Małe obszary to zwykle biały nadruk na produkcie (litery) — nie liczymy.
  let enclosed = 0;
  if (enclosedCandidates > 0) {
    const minHole = Math.max(400, Math.round(n * 0.002));
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    for (let p0 = 0; p0 < n; p0++) {
      if (seen[p0] || region[p0] === 1 || nearMedian[p0] === 0) continue;
      let sp = 0;
      let area = 0;
      stack[sp++] = p0;
      seen[p0] = 1;
      while (sp > 0) {
        const p = stack[--sp];
        area++;
        const x = p % w;
        const visit = (q: number) => {
          if (!seen[q] && region[q] === 0 && nearMedian[q] === 1) {
            seen[q] = 1;
            stack[sp++] = q;
          }
        };
        if (x > 0) visit(p - 1);
        if (x < w - 1) visit(p + 1);
        if (p >= w) visit(p - w);
        if (p < n - w) visit(p + w);
      }
      if (area >= minHole) enclosed += area;
    }
  }

  // Pas antyaliasingu: piksele poza tłem w odległości (Czebyszew) ≤ featherPx od tła.
  const near = dilateBinary(region, w, h, Math.max(0, Math.round(opts.featherPx)));

  const mask = new Uint8Array(n);
  const fg = opts.fgTolerance;
  for (let p = 0; p < n; p++) {
    if (region[p] === 1) continue; // tło → 0
    if (near[p] === 0) {
      mask[p] = 255;
      continue;
    }
    const x = p % w;
    const y = (p - x) / w;
    const x0 = Math.max(0, x - 2);
    const x1 = Math.min(w - 1, x + 2);
    const y0 = Math.max(0, y - 2);
    const y1 = Math.min(h - 1, y + 2);
    // Lokalne tło: średnia pikseli tła w oknie 5×5.
    let r = 0;
    let g = 0;
    let b = 0;
    let k = 0;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const q = yy * w + xx;
        if (region[q] !== 1) continue;
        r += data[q * 4];
        g += data[q * 4 + 1];
        b += data[q * 4 + 2];
        k++;
      }
    }
    const B: Rgb = k > 0 ? [r / k, g / k, b / k] : bg;
    const d = colorDistance(data, p * 4, B);
    // Najbardziej „produktowy" sąsiad w oknie 5×5 (poza tłem).
    let ref = d;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const q = yy * w + xx;
        if (region[q] !== 0) continue;
        const dq = colorDistance(data, q * 4, B);
        if (dq > ref) ref = dq;
      }
    }
    const denom = Math.max(ref, fg) - step;
    const a = denom > 0 ? (d - step) / denom : 1;
    mask[p] = a >= 1 ? 255 : a <= 0 ? 0 : Math.round(a * 255);
  }

  return {
    mask: { data: mask, width: w, height: h },
    backgroundPixels: tail,
    enclosedBackgroundPixels: enclosed,
  };
}

/** Maska z kanału alfa (PNG/WebP z przezroczystością). */
export function maskFromAlpha(img: RgbaImage): AlphaMask {
  assertImage(img);
  const n = img.width * img.height;
  const data = new Uint8Array(n);
  for (let p = 0; p < n; p++) data[p] = img.data[p * 4 + 3];
  return { data, width: img.width, height: img.height };
}

/**
 * Matowanie z modelu (0–1, rozdzielczość modelu) → maska w rozmiarze zdjęcia.
 * Rozciągnięcie progów `lo`/`hi` zawęża pas półprzezroczysty: poniżej `lo`
 * czyste tło, powyżej `hi` pełny produkt (piksele bez zmian) — zgodnie
 * z zasadą „antyaliasing tylko w wąskim paśmie".
 */
export function matteToMask(
  matte: ArrayLike<number>,
  mw: number,
  mh: number,
  width: number,
  height: number,
  range: { lo: number; hi: number } = { lo: 0.1, hi: 0.9 },
): AlphaMask {
  const resized = resizeChannel(matte, mw, mh, width, height);
  const data = new Uint8Array(width * height);
  const span = range.hi - range.lo;
  for (let p = 0; p < data.length; p++) {
    const a = (resized[p] - range.lo) / span;
    data[p] = a >= 1 ? 255 : a <= 0 ? 0 : Math.round(a * 255);
  }
  return { data, width, height };
}

export interface HardenedMask {
  mask: AlphaMask;
  /**
   * Piksele, przy których model był wyraźnie niepewny (ok. 30–70%), rozstrzygnięte
   * poza pasem krawędzi: zostawione jako produkt (w tym wypełnione „dziury”)…
   */
  unsureKept: number;
  /** …albo usunięte razem z tłem. */
  unsureCut: number;
}

/** Alfa 64–191 po rozciągnięciu progów 0,1–0,9 ≈ pewność modelu 30–70%. */
const UNSURE_MIN = 64;
const UNSURE_MAX = 191;

/**
 * Matowanie modelu to PEWNOŚĆ („to jest produkt"), a nie przezroczystość. Użyte
 * wprost jako alfa rozjaśniało produkt: piksel, którego model był pewny w 60%,
 * dostawał 40% bieli — także w środku opakowania (zgłoszenie 23.10: „nie
 * przejaśniaj tych zdjęć"). Tu rozstrzygamy, CO jest produktem; miękka alfa
 * zostaje wyłącznie w pasie krawędzi (`bandPx`) — antyaliasing:
 *  - produkt = alfa ≥ 128 (model ≥ ok. 50%),
 *  - niepewna „dziura" w produkcie (otoczona produktem, bez ani jednego piksela
 *    pewnego tła) = produkt; prawdziwy prześwit (np. środek pierścienia) ma
 *    w środku pewne tło (alfa 0) i zostaje,
 *  - dalej niż `bandPx` od granicy: produkt 255 (piksele bez zmian), tło 0.
 */
export function hardenModelMask(mask: AlphaMask, bandPx: number): HardenedMask {
  const { data, width: w, height: h } = mask;
  const n = w * h;
  const product = new Uint8Array(n);
  for (let p = 0; p < n; p++) product[p] = data[p] >= 128 ? 1 : 0;

  // Tło połączone z krawędzią kadru (4-sąsiedztwo, jak w silniku bez modelu).
  const outside = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const seed = (p: number) => {
    if (product[p] === 0 && outside[p] === 0) {
      outside[p] = 1;
      queue[tail++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    if (x > 0) seed(p - 1);
    if (x < w - 1) seed(p + 1);
    if (p >= w) seed(p - w);
    if (p < n - w) seed(p + w);
  }

  // Obszary „nie-produktu" zamknięte w produkcie: bez pewnego tła → produkt.
  const filled = new Uint8Array(n);
  const seen = new Uint8Array(n);
  for (let p0 = 0; p0 < n; p0++) {
    if (product[p0] === 1 || outside[p0] === 1 || seen[p0] === 1) continue;
    head = 0;
    tail = 0;
    seen[p0] = 1;
    queue[tail++] = p0;
    let certainBackground = false;
    while (head < tail) {
      const p = queue[head++];
      if (data[p] === 0) certainBackground = true;
      const x = p % w;
      const left = p - 1;
      const right = p + 1;
      const up = p - w;
      const down = p + w;
      if (x > 0 && product[left] === 0 && seen[left] === 0) {
        seen[left] = 1;
        queue[tail++] = left;
      }
      if (x < w - 1 && product[right] === 0 && seen[right] === 0) {
        seen[right] = 1;
        queue[tail++] = right;
      }
      if (p >= w && product[up] === 0 && seen[up] === 0) {
        seen[up] = 1;
        queue[tail++] = up;
      }
      if (p < n - w && product[down] === 0 && seen[down] === 0) {
        seen[down] = 1;
        queue[tail++] = down;
      }
    }
    if (!certainBackground) {
      for (let k = 0; k < tail; k++) {
        filled[queue[k]] = 1;
        product[queue[k]] = 1;
      }
    }
  }

  // Pas krawędzi: w odległości (Czebyszew) ≤ bandPx od granicy produkt/tło.
  const notProduct = new Uint8Array(n);
  for (let p = 0; p < n; p++) notProduct[p] = product[p] === 1 ? 0 : 1;
  const nearBackground = dilateBinary(notProduct, w, h, bandPx);
  const nearProduct = dilateBinary(product, w, h, bandPx);

  const out = new Uint8Array(n);
  let unsureKept = 0;
  let unsureCut = 0;
  for (let p = 0; p < n; p++) {
    const a = data[p];
    let v: number;
    if (product[p] === 1) v = filled[p] === 1 || nearBackground[p] === 0 ? 255 : a;
    else v = nearProduct[p] === 0 ? 0 : a;
    out[p] = v;
    if (filled[p] === 1) unsureKept++;
    else if (v !== a && a >= UNSURE_MIN && a <= UNSURE_MAX) {
      if (v === 255) unsureKept++;
      else unsureCut++;
    }
  }
  return { mask: { data: out, width: w, height: h }, unsureKept, unsureCut };
}

/**
 * Doprecyzowanie krawędzi maski z modelu KOLOREM (ta sama zasada co w silniku
 * bez modelu): piksel przy granicy maski, który kolorem odpowiada lokalnemu
 * tłu, dostaje alfę proporcjonalną do odległości od tego tła. Model często
 * „zagarnia" 1–2 px tła — bez tego zostaje cienka obwódka starego tła.
 * Funkcja WYŁĄCZNIE obniża alfę (nigdy nie dodaje produktu).
 */
export function refineMaskEdges(
  img: RgbaImage,
  mask: AlphaMask,
  opts: { bgTolerance: number; fgTolerance: number; maxPasses?: number },
): AlphaMask {
  assertImage(img);
  const { width: w, height: h } = mask;
  const data = new Uint8Array(mask.data);
  const src = img.data;
  // Pierścień po pierścieniu, dopóki coś się zmienia (maks. `maxPasses` px w głąb).
  for (let pass = 0; pass < (opts.maxPasses ?? 8); pass++) {
    let changed = false;
    const zero = new Uint8Array(w * h);
    for (let p = 0; p < zero.length; p++) zero[p] = data[p] === 0 ? 1 : 0;
    const nearZero = dilateBinary(zero, w, h, 1);
    const next = new Uint8Array(data);
    for (let p = 0; p < data.length; p++) {
      if (data[p] === 0 || !nearZero[p]) continue;
      const x = p % w;
      const y = (p - x) / w;
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(w - 1, x + 2);
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(h - 1, y + 2);
      let r = 0;
      let g = 0;
      let b = 0;
      let k = 0;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const q = yy * w + xx;
          if (data[q] !== 0) continue;
          r += src[q * 4];
          g += src[q * 4 + 1];
          b += src[q * 4 + 2];
          k++;
        }
      }
      if (k === 0) continue;
      const B: Rgb = [r / k, g / k, b / k];
      const d = colorDistance(src, p * 4, B);
      let ref = d;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const q = yy * w + xx;
          if (data[q] !== 255) continue;
          const dq = colorDistance(src, q * 4, B);
          if (dq > ref) ref = dq;
        }
      }
      const denom = Math.max(ref, opts.fgTolerance) - opts.bgTolerance;
      const a = denom > 0 ? (d - opts.bgTolerance) / denom : 1;
      const byColor = a >= 1 ? 255 : a <= 0 ? 0 : Math.round(a * 255);
      if (byColor < next[p]) {
        // Tylko piksele, które spadają do 0, otwierają kolejny pierścień.
        if (byColor === 0) changed = true;
        next[p] = byColor;
      }
    }
    data.set(next);
    if (!changed) break;
  }
  return { data, width: w, height: h };
}

/**
 * Odwrotność `refineMaskEdges` dla strony PRODUKTU pasa krawędzi (maska z modelu):
 * piksel z alfą 128–254, który kolorem jest wyraźnie produktem — tak daleko od
 * lokalnego tła jak sąsiedzi z rdzenia — dostaje alfę z koloru, czyli zwykle 255.
 * Model bywa niepewny na OSTREJ krawędzi; kompozycja dodawała wtedy takiemu
 * pikselowi bieli i na ciemnym tle zostawała jasna obwódka. Prawdziwie
 * zmieszany piksel krawędzi (część tła) dostaje alfę proporcjonalną do
 * odległości od tła — jak w silniku bez modelu. Funkcja WYŁĄCZNIE podnosi alfę
 * pikseli, które już są po stronie produktu (nigdy nie dodaje produktu w tle).
 */
export function firmProductEdge(
  img: RgbaImage,
  mask: AlphaMask,
  opts: { bgTolerance: number; fgTolerance: number; bandPx: number },
): AlphaMask {
  assertImage(img);
  const { width: w, height: h } = mask;
  const src = img.data;
  const data = new Uint8Array(mask.data);
  // Okno musi sięgnąć pewnego tła za pasem po drugiej stronie granicy.
  const r = Math.min(2 * Math.max(1, opts.bandPx) + 1, 17);
  for (let p = 0; p < data.length; p++) {
    const a0 = mask.data[p];
    if (a0 < 128 || a0 === 255) continue;
    const x = p % w;
    const y = (p - x) / w;
    const x0 = Math.max(0, x - r);
    const x1 = Math.min(w - 1, x + r);
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    let rr = 0;
    let gg = 0;
    let bb = 0;
    let k = 0;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const q = yy * w + xx;
        if (mask.data[q] !== 0) continue;
        rr += src[q * 4];
        gg += src[q * 4 + 1];
        bb += src[q * 4 + 2];
        k++;
      }
    }
    if (k === 0) {
      data[p] = 255; // brak pewnego tła w pobliżu — nie ma z czym mieszać
      continue;
    }
    const B: Rgb = [rr / k, gg / k, bb / k];
    const d = colorDistance(src, p * 4, B);
    let ref = d;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const q = yy * w + xx;
        if (mask.data[q] !== 255) continue;
        const dq = colorDistance(src, q * 4, B);
        if (dq > ref) ref = dq;
      }
    }
    const denom = Math.max(ref, opts.fgTolerance) - opts.bgTolerance;
    const a = denom > 0 ? (d - opts.bgTolerance) / denom : 1;
    const byColor = a >= 1 ? 255 : a <= 0 ? 0 : Math.round(a * 255);
    if (byColor > a0) data[p] = byColor;
  }
  return { data, width: w, height: h };
}

/**
 * Piksel wygląda na CIEŃ na tle `bg`: ciemniejszy od tła (ale nie czarny)
 * i o tej samej barwie (proporcje kanałów). Na tle neutralnym (szarym)
 * cieniem wygląda każda szarość — także srebrna nakrętka; dlatego to sygnał
 * do kontroli jakości, nie do wycinania.
 */
export function shadowLike(data: ArrayLike<number>, i: number, bg: Rgb): boolean {
  const r = data[i];
  const g = data[i + 1];
  const b = data[i + 2];
  const s = r + g + b;
  const sb = bg[0] + bg[1] + bg[2];
  if (s <= 0 || sb <= 0) return false;
  const ratio = s / sb;
  if (ratio >= 0.97 || ratio < 0.45) return false;
  return (
    Math.abs(r / s - bg[0] / sb) <= 0.02 &&
    Math.abs(g / s - bg[1] / sb) <= 0.02 &&
    Math.abs(b / s - bg[2] / sb) <= 0.02
  );
}

export interface MaskComponent {
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Składowe spójne maski (alfa ≥ `threshold`, 8-sąsiedztwo); etykiety 1…k, 0 = tło. */
export function maskComponents(
  mask: AlphaMask,
  threshold = 1,
): { labels: Int32Array; components: MaskComponent[] } {
  const { data, width: w, height: h } = mask;
  const n = w * h;
  const labels = new Int32Array(n);
  const components: MaskComponent[] = [];
  const stack = new Int32Array(n);
  for (let p0 = 0; p0 < n; p0++) {
    if (labels[p0] !== 0 || data[p0] < threshold) continue;
    const label = components.length + 1;
    const c: MaskComponent = { area: 0, minX: w, minY: h, maxX: -1, maxY: -1 };
    let sp = 0;
    stack[sp++] = p0;
    labels[p0] = label;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      c.area++;
      if (x < c.minX) c.minX = x;
      if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y;
      if (y > c.maxY) c.maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (labels[q] === 0 && data[q] >= threshold) {
            labels[q] = label;
            stack[sp++] = q;
          }
        }
      }
    }
    components.push(c);
  }
  return { labels, components };
}

export interface CleanResult {
  mask: AlphaMask;
  kept: MaskComponent[];
  dropped: MaskComponent[];
  /** Powierzchnia usuniętych składowych (piksele). */
  droppedArea: number;
  /** W tym: części odłączone od produktu (np. nałożony napis) — bez drobinek szumu. */
  detachedArea: number;
  /**
   * Któraś usunięta część leży tuż przy produkcie (≤ 2% boku zdjęcia) — napis
   * prawdopodobnie PRZECHODZI przez produkt, a usunęliśmy tylko jego fragment.
   */
  detachedNearProduct: boolean;
}

function intersects(a: MaskComponent, b: MaskComponent): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

/**
 * Sprzątanie maski:
 *  - zawsze: drobinki (< 0,1% największej części, min. 4 px) — szum JPEG, kurz,
 *  - gdy model galerii widział NAŁOŻONY napis/logo (`dropDetached`): małe
 *    części (< 15% największej) leżące CAŁKOWICIE poza obrysem produktu —
 *    zlecenie pozwala usunąć nakładkę tylko wtedy, gdy leży poza produktem.
 * Domyślnie NIE usuwamy innych części: osobny aplikator, nakrętka czy kilka
 * sztuk zestawu to część produktu.
 */
export function cleanMask(mask: AlphaMask, opts: { dropDetached: boolean }): CleanResult {
  const { labels, components } = maskComponents(mask, 1);
  if (components.length === 0) {
    return { mask, kept: [], dropped: [], droppedArea: 0, detachedArea: 0, detachedNearProduct: false };
  }
  let largest = components[0];
  for (const c of components) if (c.area > largest.area) largest = c;
  const speck = Math.max(4, largest.area * 0.001);
  const drop = new Uint8Array(components.length + 1);
  const kept: MaskComponent[] = [];
  const dropped: MaskComponent[] = [];
  let detachedArea = 0;
  let detachedNearProduct = false;
  const nearPx = Math.max(4, Math.round(Math.max(mask.width, mask.height) * 0.02));
  components.forEach((c, i) => {
    const tiny = c.area < speck;
    const detached =
      !tiny && opts.dropDetached && c !== largest && c.area < largest.area * 0.15 && !intersects(c, largest);
    if (tiny || detached) {
      drop[i + 1] = 1;
      dropped.push(c);
      if (detached) {
        detachedArea += c.area;
        const gapX = Math.max(0, c.minX - largest.maxX, largest.minX - c.maxX);
        const gapY = Math.max(0, c.minY - largest.maxY, largest.minY - c.maxY);
        if (Math.max(gapX, gapY) <= nearPx) detachedNearProduct = true;
      }
    } else {
      kept.push(c);
    }
  });
  if (dropped.length === 0) return { mask, kept, dropped, droppedArea: 0, detachedArea: 0, detachedNearProduct: false };
  const data = new Uint8Array(mask.data);
  let droppedArea = 0;
  for (let p = 0; p < data.length; p++) {
    if (labels[p] !== 0 && drop[labels[p]] === 1) {
      data[p] = 0;
      droppedArea++;
    }
  }
  return {
    mask: { data, width: mask.width, height: mask.height },
    kept,
    dropped,
    droppedArea,
    detachedArea,
    detachedNearProduct,
  };
}

/** Prostokąt obejmujący maskę (alfa ≥ `threshold`); `null` — maska pusta. */
export function maskBBox(
  mask: AlphaMask,
  threshold = 1,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const { data, width: w, height: h } = mask;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (data[row + x] >= threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

/**
 * Dylatacja maski binarnej kwadratem o promieniu `r` (O(n) — sumy prefiksowe).
 * Wejście: 1 = zaznaczone. Wynik: 1, gdy w odległości Czebyszewa ≤ r jest zaznaczony piksel.
 */
export function dilateBinary(bin: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return new Uint8Array(bin);
  const rows = new Uint8Array(w * h);
  const prefix = new Int32Array(w + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + bin[row + x];
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, x - r);
      const b = Math.min(w, x + r + 1);
      rows[row + x] = prefix[b] - prefix[a] > 0 ? 1 : 0;
    }
  }
  const out = new Uint8Array(w * h);
  const col = new Int32Array(h + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) col[y + 1] = col[y] + rows[y * w + x];
    for (let y = 0; y < h; y++) {
      const a = Math.max(0, y - r);
      const b = Math.min(h, y + r + 1);
      out[y * w + x] = col[b] - col[a] > 0 ? 1 : 0;
    }
  }
  return out;
}

/** Erozja = dopełnienie dylatacji dopełnienia (piksele poza obrazem liczą się jako zaznaczone). */
export function erodeBinary(bin: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return new Uint8Array(bin);
  const inv = new Uint8Array(bin.length);
  for (let p = 0; p < bin.length; p++) inv[p] = bin[p] ? 0 : 1;
  const d = dilateBinary(inv, w, h, r);
  const out = new Uint8Array(bin.length);
  for (let p = 0; p < bin.length; p++) out[p] = d[p] ? 0 : 1;
  return out;
}
