/**
 * Model kosztu analizy wizyjnej — CZYSTA LOGIKA (bez sieci, bez AI, bez node:*).
 *
 * 🔴 DLACZEGO TEN MODUŁ ISTNIEJE. Do 2026-09-21 koszt analizy szacowano stałą
 * „~1400 tokenów wizualnych na zdjęcie" (`config/models.ts`, komentarz przy
 * `costPer1k`). Ta stała nie ma parametru, który o koszcie decyduje najmocniej:
 * ROZDZIELCZOŚCI. Zdjęcie 2000×2000 na modelu `claude-sonnet-5` kosztuje
 * **4761 tokenów wizyjnych**, czyli 3,4× więcej — a Allegro dopuszcza zdjęcia
 * do 2560×2560. Bramka kosztu obiecywała więc kwotę, której nie widać na
 * fakturze. Tutaj liczymy koszt z RZECZYWISTYCH wymiarów.
 *
 * ŹRÓDŁO REGUŁ (zweryfikowane 2026-09-21):
 * https://platform.claude.com/docs/en/build-with-claude/vision
 *  - koszt zdjęcia = ⌈szerokość / 28⌉ × ⌈wysokość / 28⌉ tokenów wizyjnych
 *    (model widzi obraz w kafelkach 28×28 px, nie w pikselach),
 *  - każdy model ma sufit: dłuższy bok ORAZ maksymalną liczbę tokenów,
 *  - obraz przekraczający którykolwiek sufit jest skalowany w dół
 *    „do największego rozmiaru mieszczącego się w limitach, z zachowaniem
 *    proporcji" — czyli sufit tokenów jest TWARDY.
 *
 * 🔴 ZASADA NADRZĘDNA TEGO MODUŁU: **szacunek nigdy nie może być optymistyczny.**
 * Przy niepewności (nieznany model, nieznane wymiary) zaokrąglamy W GÓRĘ i w stronę
 * droższej warstwy. Zaniżony szacunek to dokładnie ten błąd, który naprawiamy —
 * użytkownik akceptuje w dialogu kwotę, a płaci wyższą.
 */

/** Bok kafelka, w jakim model widzi obraz (px). Stała Anthropic, nie zgadywana. */
export const VISUAL_PATCH_PX = 28;

/**
 * Warstwa rozdzielczości modelu. Nazwy jak w dokumentacji Anthropic.
 *  - `high` — „Claude 4.7 and later models": dłuższy bok 2576 px, do 4784 tokenów,
 *  - `standard` — wszystkie pozostałe: 1568 px, do 1568 tokenów.
 */
export type ResolutionTier = "standard" | "high";

export interface TierLimits {
  maxLongEdgePx: number;
  maxVisualTokens: number;
}

export const TIER_LIMITS: Record<ResolutionTier, TierLimits> = {
  standard: { maxLongEdgePx: 1568, maxVisualTokens: 1568 },
  high: { maxLongEdgePx: 2576, maxVisualTokens: 4784 },
};

/**
 * Warstwa rozdzielczości per model.
 *
 * ⚠️ To jest WNIOSEK z reguły „Claude 4.7 and later", nie odczyt z API. Ma dwa
 * skutki finansowe, więc jest do potwierdzenia pomiarem: `sonnet-5` jako jedyny
 * model z naszej listy wchodzi w warstwę wysoką, czyli płaci do 3× więcej tokenów
 * za to samo zdjęcie — a jest DOMYŚLNY.
 *
 * Potwierdzenie kosztuje 0 USD: `POST /v1/messages/count_tokens` z realnym
 * zdjęciem nie zużywa tokenów. Robi to `scripts/measure-vision-tokens.mjs`.
 */
export const MODEL_RESOLUTION_TIER: Record<string, ResolutionTier> = {
  // 08.10: modele z nowym tokenizerem (reguła „Claude 4.7 and later") — warstwa wysoka, jak Sonnet 5.
  // Przy zdjęciach 512 px warstwa nie ma znaczenia: count_tokens dał ~364 tokeny na każdym modelu.
  "claude-haiku-5-5": "high",
  "claude-sonnet-5-5": "high",
  "claude-opus-5-5": "high",
  "claude-opus-4-8": "high",
  "claude-sonnet-5": "high",
  "claude-opus-5": "high",
  "claude-sonnet-4-6": "standard",
  "claude-sonnet-4-5": "standard",
  "claude-haiku-4-5-20251001": "standard",
  "claude-haiku-4-5": "standard",
};

/**
 * Nieznany model traktujemy jak `high` — droższą warstwę.
 * Patrz „zasada nadrzędna": wolimy przeszacować niż obiecać za mało.
 */
export function resolutionTierFor(modelId: string): ResolutionTier {
  return MODEL_RESOLUTION_TIER[modelId] ?? "high";
}

/** Stawki modelu w USD za MILION tokenów. Stan cennika: 2026-10-08 (platform.claude.com/docs/en/about-claude/pricing). */
export interface ModelRates {
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * Cennik. Odczyt z cache kosztuje 0,1× stawki wejściowej, zapis do cache 1,25×
 * — mnożniki są wspólne dla wszystkich modeli, więc trzymamy je osobno niżej.
 */
export const MODEL_RATES: Record<string, ModelRates> = {
  // Modele wybierane tylko w tytułach (lista z `GET /v1/models`), cennik 10.12.2026.
  "claude-fable-5": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-fable-5-1": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-fable-5-2": { inputPerMTok: 8, outputPerMTok: 40 },
  "claude-opus-5-6": { inputPerMTok: 4, outputPerMTok: 20 },
  "claude-sonnet-5-6": { inputPerMTok: 2, outputPerMTok: 10 },
  // Haiku 5.5: stawka dla zapytań do 100 tys. tokenów (nasze to pojedyncze tysiące); powyżej 0,50/2,50.
  "claude-haiku-5-5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  // Sonnet 5.5 i Opus 5.5 czytają cache za 0,05× (nie 0,1×) — liczymy 0,1×, czyli szacunek wychodzi wyżej.
  "claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20 },
  "claude-opus-4-8": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-sonnet-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-opus-5": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-sonnet-4-6": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-sonnet-4-5": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-haiku-4-5-20251001": { inputPerMTok: 1, outputPerMTok: 5 },
  "claude-haiku-4-5": { inputPerMTok: 1, outputPerMTok: 5 },
};

/** Stawka orientacyjna dla UI, gdy modelu nie znamy. Dzienny limit liczy wtedy drożej (`lib/ai-budget.ts`). */
const FALLBACK_RATES: ModelRates = { inputPerMTok: 5, outputPerMTok: 25 };

export function ratesFor(modelId: string): ModelRates {
  return MODEL_RATES[modelId] ?? FALLBACK_RATES;
}

/** Mnożnik stawki wejściowej przy ODCZYCIE promptu z cache (prompt caching). */
export const CACHE_READ_MULTIPLIER = 0.1;
/** Mnożnik stawki wejściowej przy ZAPISIE promptu do cache (pierwsze żądanie). */
export const CACHE_WRITE_MULTIPLIER = 1.25;
/** Upust Batch API — przetwarzanie asynchroniczne, do 24 h. */
export const BATCH_DISCOUNT = 0.5;

// ---- Tokeny wizyjne ---------------------------------------------------------

/** Liczba kafelków 28×28, jaką zajmie obraz o podanych wymiarach (bez sufitów). */
function patchesFor(widthPx: number, heightPx: number): number {
  return (
    Math.ceil(widthPx / VISUAL_PATCH_PX) * Math.ceil(heightPx / VISUAL_PATCH_PX)
  );
}

export interface VisualTokenResult {
  /** Tokeny wizyjne, które faktycznie zapłacimy. */
  tokens: number;
  /** Wymiary, w jakich model zobaczy obraz (po ewentualnym skalowaniu). */
  widthPx: number;
  heightPx: number;
  /** Czy Anthropic musiał zmniejszyć obraz, żeby zmieścić go w limitach. */
  downscaled: boolean;
}

/**
 * Ile tokenów wizyjnych zajmie obraz na danej warstwie rozdzielczości.
 *
 * Odtwarza regułę Anthropic: gdy obraz przekracza sufit dłuższego boku ALBO
 * sufit tokenów, jest skalowany do NAJWIĘKSZEGO rozmiaru mieszczącego się
 * w obu limitach, z zachowaniem proporcji.
 *
 * Skalę znajdujemy wyszukiwaniem binarnym, bo `patchesFor` jest funkcją
 * SCHODKOWĄ (sufit na obu bokach) — wzór zamknięty dawałby wyniki rozjeżdżające
 * się z tabelą Anthropic na granicach kafelków. Poprawność jest sprawdzona
 * testem przeciwko OPUBLIKOWANEJ tabeli przykładów (6 rozmiarów × 2 warstwy),
 * a nie przeciwko mojemu rozumieniu reguły.
 */
export function visualTokensFor(
  widthPx: number,
  heightPx: number,
  tier: ResolutionTier,
): VisualTokenResult {
  const limits = TIER_LIMITS[tier];

  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    // Nieznane wymiary: przyjmujemy najgorszy przypadek dla tej warstwy.
    // Nigdy nie zwracamy 0 — to byłby szacunek „za darmo".
    return {
      tokens: limits.maxVisualTokens,
      widthPx: limits.maxLongEdgePx,
      heightPx: limits.maxLongEdgePx,
      downscaled: true,
    };
  }

  const w = Math.round(widthPx);
  const h = Math.round(heightPx);

  const fits = (cw: number, ch: number): boolean =>
    Math.max(cw, ch) <= limits.maxLongEdgePx &&
    patchesFor(cw, ch) <= limits.maxVisualTokens;

  if (fits(w, h)) {
    return { tokens: patchesFor(w, h), widthPx: w, heightPx: h, downscaled: false };
  }

  /*
   * Górna granica poszukiwań.
   *
   * ⚠️ Celowo `maxLongEdgePx + 1`, a nie `maxLongEdgePx`. Skalę stosujemy przez
   * `floor`, więc dopuszczalna skala sięga odrobinę WYŻEJ niż ta, przy której
   * dłuższy bok równa się dokładnie sufitowi — a IEEE 754 dokłada swoje:
   * `3840 * (2576/3840)` to `2575.9999999999995`, czyli po `floor` 2575.
   * Przy zbyt niskim `hi` przeszukiwanie gubiło cały kafelek i zwracało
   * 2548×1433 zamiast 2576×1449. Właściwy limit i tak egzekwuje `fits`.
   */
  let hi = Math.min(1, (limits.maxLongEdgePx + 1) / Math.max(w, h));
  let lo = 0;

  // 40 iteracji to znacznie więcej, niż potrzeba przy wymiarach ≤ 8000 px,
  // a daje pewność, że trafiamy w dokładną granicę schodka.
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fits(Math.floor(w * mid), Math.floor(h * mid))) lo = mid;
    else hi = mid;
  }

  /*
   * PRZYCIĄGNIĘCIE DO GRANICY KAFELKA.
   *
   * Sama maksymalizacja skali daje poprawną liczbę TOKENÓW, ale wymiary
   * rozjeżdżają się z tabelą Anthropic o 1 px (2000×1500 → 1270×952 zamiast
   * 1269×952). Odtworzenie tabeli wymaga jeszcze jednego kroku: wymiar WIĄŻĄCY
   * ląduje na dokładnej wielokrotności 28 px, a drugi jest skalowany
   * proporcjonalnie i obcinany w dół. Który wymiar jest wiążący — zależy od
   * proporcji, więc liczymy obu kandydatów i bierzemy większego:
   *   1920×1080 → wiąże szerokość (1456 = 52×28), wysokość 819,
   *   2000×1500 → wiąże WYSOKOŚĆ  ( 952 = 34×28), szerokość 1269,
   *   3840×2160 → wiąże szerokość (2576 = 92×28), wysokość 1449.
   *
   * 🔴 Kandydatów liczymy w ARYTMETYCE CAŁKOWITEJ, a nie przez ponowne mnożenie
   * przez skalę zmiennoprzecinkową. Wariant z float dawał 2575 zamiast 2576 przy
   * 3840×2160, bo `3840 * (2576/3840)` to w IEEE 754 `2575.9999999999995`.
   * Przy `floor` błąd o jeden ULP zjada cały kafelek.
   *
   * To korekta WIERNOŚCI wobec źródła, nie korekta kosztu — tokeny wychodzą
   * tak samo. Ma znaczenie, bo te wymiary sterują naszym własnym zmniejszaniem
   * obrazu i pomiarem na zbiorze złotym.
   */
  const candidateFromWidth = (): [number, number] => {
    const targetW = Math.max(
      VISUAL_PATCH_PX,
      Math.floor((w * lo) / VISUAL_PATCH_PX) * VISUAL_PATCH_PX,
    );
    return [targetW, Math.max(1, Math.floor((h * targetW) / w))];
  };
  const candidateFromHeight = (): [number, number] => {
    const targetH = Math.max(
      VISUAL_PATCH_PX,
      Math.floor((h * lo) / VISUAL_PATCH_PX) * VISUAL_PATCH_PX,
    );
    return [Math.max(1, Math.floor((w * targetH) / h)), targetH];
  };

  /*
   * Wygrywa kandydat PRZYCIĄGNIĘTY o większej liczbie tokenów.
   *
   * ⚠️ Wariant surowy (samo `floor(wymiar × skala)`) świadomie NIE startuje
   * w tym porównaniu, choć bywa o piksel większy i też się mieści — przy
   * 2000×1500 daje 1270×952 wobec 1269×952 z tabeli. Gdyby regułą było
   * „największy mieszczący się rozmiar w pikselach", Anthropic zwróciłby 1270.
   * Zwraca 1269, więc regułą jest przyciągnięcie wymiaru wiążącego do kafelka.
   * Liczba tokenów jest w obu wariantach ta sama, więc to nie zmienia kosztu.
   */
  const snapped = [candidateFromWidth(), candidateFromHeight()].filter((cand) =>
    fits(cand[0], cand[1]),
  );

  let best: [number, number] | null = null;
  for (const candidate of snapped) {
    if (best === null || patchesFor(...candidate) > patchesFor(...best)) {
      best = candidate;
    }
  }

  // Awaryjnie: gdy żaden przyciągnięty kandydat się nie mieści (obraz mniejszy
  // niż jeden kafelek po skalowaniu), wracamy do wariantu surowego. Nie wolno
  // zwrócić rozmiaru przekraczającego sufity — to zaniżyłoby koszt.
  if (best === null) {
    best = [Math.max(1, Math.floor(w * lo)), Math.max(1, Math.floor(h * lo))];
  }

  return {
    tokens: patchesFor(best[0], best[1]),
    widthPx: best[0],
    heightPx: best[1],
    downscaled: true,
  };
}

/**
 * Do jakich wymiarów zmniejszyć obraz PRZED wysyłką, żeby dłuższy bok miał
 * `targetLongEdgePx`. Nigdy nie POWIĘKSZAMY — zdjęcie 400 px zostaje 400 px
 * (powiększenie nie doda informacji, a doda tokenów).
 */
export function fitToLongEdge(
  widthPx: number,
  heightPx: number,
  targetLongEdgePx: number,
): { widthPx: number; heightPx: number } {
  const longest = Math.max(widthPx, heightPx);
  if (longest <= targetLongEdgePx) {
    return { widthPx: Math.round(widthPx), heightPx: Math.round(heightPx) };
  }
  const scale = targetLongEdgePx / longest;
  return {
    widthPx: Math.max(1, Math.round(widthPx * scale)),
    heightPx: Math.max(1, Math.round(heightPx * scale)),
  };
}

// ---- Koszt pojedynczego zdjęcia --------------------------------------------

export interface ImageCostInput {
  modelId: string;
  /** Wymiary obrazu FAKTYCZNIE wysłanego do modelu (już po naszym zmniejszeniu). */
  widthPx: number;
  heightPx: number;
  /**
   * Tokeny promptu systemowego przypadające na TO zdjęcie. Przy grupowaniu
   * kilku zdjęć w jedno wywołanie prompt dzieli się na nie wszystkie, więc tu
   * trafia wartość już podzielona.
   */
  promptTokens: number;
  /** Czy prompt systemowy został odczytany z cache (0,1×) czy zapisany (1,25×). */
  promptCached: boolean;
  /** Tokeny odpowiedzi przypadające na to zdjęcie. */
  outputTokens: number;
  /** Czy żądanie idzie przez Batch API (−50 %). */
  batch?: boolean;
}

export interface ImageCostBreakdown {
  visualTokens: number;
  /** Koszt samych tokenów wizyjnych (USD). */
  visualUsd: number;
  /** Koszt promptu systemowego przypisany temu zdjęciu (USD). */
  promptUsd: number;
  /** Koszt odpowiedzi (USD). */
  outputUsd: number;
  /** Suma (USD). */
  totalUsd: number;
}

/** Koszt jednego zdjęcia w USD, rozbity na składniki. */
export function estimateImageCost(input: ImageCostInput): ImageCostBreakdown {
  const rates = ratesFor(input.modelId);
  const tier = resolutionTierFor(input.modelId);
  const { tokens: visualTokens } = visualTokensFor(
    input.widthPx,
    input.heightPx,
    tier,
  );

  const discount = input.batch ? BATCH_DISCOUNT : 1;
  const perInputTok = (rates.inputPerMTok / 1_000_000) * discount;
  const perOutputTok = (rates.outputPerMTok / 1_000_000) * discount;

  const promptMultiplier = input.promptCached
    ? CACHE_READ_MULTIPLIER
    : CACHE_WRITE_MULTIPLIER;

  const visualUsd = visualTokens * perInputTok;
  const promptUsd = Math.max(0, input.promptTokens) * perInputTok * promptMultiplier;
  const outputUsd = Math.max(0, input.outputTokens) * perOutputTok;

  return {
    visualTokens,
    visualUsd,
    promptUsd,
    outputUsd,
    totalUsd: visualUsd + promptUsd + outputUsd,
  };
}

// ---- Koszt przebiegu --------------------------------------------------------

/** Skąd wziął się werdykt — rozbicie wymagane w raporcie kosztowym. */
export type VerdictSource = "cache" | "heuristic" | "ai" | "ai_escalated";

export interface RunCostInput {
  modelId: string;
  /** Wymiary zdjęć, które FAKTYCZNIE pójdą do modelu (po cache i heurystykach). */
  images: Array<{ widthPx: number; heightPx: number }>;
  /** Długość promptu systemowego w tokenach (zmierzona, nie zgadnięta). */
  promptTokens: number;
  /** Ile zdjęć w jednym wywołaniu modelu (grupowanie amortyzuje prompt). */
  imagesPerCall: number;
  /** Tokeny odpowiedzi na JEDNO zdjęcie. */
  outputTokensPerImage: number;
  batch?: boolean;
}

export interface RunCostEstimate {
  /** Ile zdjęć trafi do modelu. */
  imagesToModel: number;
  /** Ile wywołań modelu z tego wyniknie. */
  calls: number;
  totalVisualTokens: number;
  totalUsd: number;
  /** Metryka, po której oceniamy optymalizację (sekcja 5 zlecenia). */
  usdPer1000Images: number;
}

/**
 * Szacunek kosztu CAŁEGO przebiegu — liczony po odsianiu trafień w cache
 * i rozstrzygnięć lokalnych, czyli na tym, co naprawdę pójdzie do modelu.
 *
 * Prompt systemowy: pierwsze wywołanie ZAPISUJE go do cache (1,25×), każde
 * kolejne ODCZYTUJE (0,1×). Przy grupowaniu koszt promptu dzieli się na zdjęcia
 * w wywołaniu — i to jest cała oszczędność z grupowania po stronie wejścia,
 * bo tokeny OBRAZÓW grupowanie się nie zmieniają.
 */
export function estimateRunCost(input: RunCostInput): RunCostEstimate {
  const perCall = Math.max(1, Math.floor(input.imagesPerCall));
  const imagesToModel = input.images.length;
  const calls = Math.ceil(imagesToModel / perCall);

  let totalUsd = 0;
  let totalVisualTokens = 0;

  input.images.forEach((img, index) => {
    // Zdjęcia z PIERWSZEGO wywołania płacą za zapis promptu do cache,
    // wszystkie następne czytają go po 0,1× stawki.
    const promptCached = Math.floor(index / perCall) > 0;
    const c = estimateImageCost({
      modelId: input.modelId,
      widthPx: img.widthPx,
      heightPx: img.heightPx,
      promptTokens: input.promptTokens / perCall,
      promptCached,
      outputTokens: input.outputTokensPerImage,
      batch: input.batch,
    });
    totalUsd += c.totalUsd;
    totalVisualTokens += c.visualTokens;
  });

  return {
    imagesToModel,
    calls,
    totalVisualTokens,
    totalUsd,
    usdPer1000Images:
      imagesToModel > 0 ? (totalUsd / imagesToModel) * 1000 : 0,
  };
}
