/**
 * Oferty WYŁĄCZONE z analizy zdjęć — CZYSTA LOGIKA (bez sieci, bez AI).
 *
 * 🔴 DECYZJA UŻYTKOWNIKA (2026-09-30): „absolutny zakaz sprawdzania produktów
 * NIVEA — w przypadku oferty, która ma w tytule NIVEA, ofertator nawet nie
 * zaczyna sprawdzać infografik". Zakaz obejmuje OBA tryby analizy (tryb
 * infografik i pełny ruleset) i jest egzekwowany PO STRONIE SERWERA
 * (`app/api/cleanup/analyze/route.ts`), przed jakimkolwiek wywołaniem modelu.
 *
 * Nie zmieniaj ani nie usuwaj tej listy bez wyraźnej prośby użytkownika.
 */

export interface AnalysisExclusion {
  /** Marka, której dotyczy zakaz — do komunikatu w raporcie. */
  brand: string;
  /** Powód dla człowieka (raport, eksport). */
  reason: string;
}

interface ExclusionRule {
  brand: string;
  /**
   * Dopasowanie w TYTULE oferty, bez rozróżniania wielkości liter.
   * `nivea(?!u)` łapie „NIVEA", „Nivea Men", „NIVEAMEN", „NIVEA-Q10",
   * ale nie francuskie „niveau" (poziom), które pojawia się w opisach
   * kosmetyków z importu.
   */
  pattern: RegExp;
}

const RULES: readonly ExclusionRule[] = [{ brand: "NIVEA", pattern: /nivea(?!u)/i }];

/**
 * Litery z innych alfabetów łudząco podobne do łacińskich (cyrylica, greka) — zamieniane przed
 * dopasowaniem, żeby „NIVЕA” z cyrylickim „Е” nie przechodziło obok zakazu.
 */
const LOOKALIKES: Readonly<Record<string, string>> = {
  "а": "a", "е": "e", "і": "i", "о": "o", "ѕ": "s", "ν": "v", "α": "a", "ε": "e", "ι": "i", "ο": "o",
  "А": "a", "Е": "e", "І": "i", "О": "o", "Ν": "n", "Α": "a", "Ε": "e", "Ι": "i", "Ο": "o",
};

/**
 * Tytuł sprowadzony do postaci porównywalnej (audyt 10.12.2026, W4): `NFKD` (pełna szerokość
 * „ＮＩＶＥＡ” → „NIVEA”), bez znaków diakrytycznych („NIVÉA”), bez znaków niewidocznych
 * (zerowej szerokości, miękki dywiz — trafiają się przy kopiowaniu tytułów), z podmianą
 * liter-sobowtórów. Wcześniej każdy z tych wariantów omijał zakaz i szedł do modelu.
 */
export function foldTitleForExclusion(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]/g, "")
    .replace(/[\u0370-\u03FF\u0400-\u04FF]/g, (ch) => LOOKALIKES[ch] ?? ch)
    .toLowerCase();
}

/**
 * Marka zapisana z odstępami między literami („N I V E A”, „N.I.V.E.A”) — tylko pełne słowo
 * (granice liter po obu stronach), żeby nie łapać przypadkowych sekwencji w zwykłym tekście.
 */
function spacedPattern(brand: string): RegExp {
  const letters = brand.toLowerCase().split("").join("[\\s.\\-_*·•]+");
  return new RegExp(`(?<!\\p{L})${letters}(?!\\p{L})`, "u");
}
const SPACED = new Map(RULES.map((r) => [r.brand, spacedPattern(r.brand)]));

/** Marki objęte zakazem — do komunikatów w UI. */
export const EXCLUDED_BRANDS: readonly string[] = RULES.map((r) => r.brand);

/**
 * Czy ofertę o tym tytule wolno analizować. `null` = wolno.
 * Brak tytułu (np. oferty nie dało się pobrać) nie jest podstawą do zakazu —
 * taka oferta i tak nie trafi do modelu, bo nie ma czego analizować.
 */
export function analysisExclusionFor(title: string | null | undefined): AnalysisExclusion | null {
  const t = String(title ?? "");
  if (!t) return null;
  const folded = foldTitleForExclusion(t);
  for (const rule of RULES) {
    if (rule.pattern.test(t) || rule.pattern.test(folded) || SPACED.get(rule.brand)!.test(folded)) {
      return {
        brand: rule.brand,
        reason: `Pominięto: produkty ${rule.brand} są wyłączone z analizy zdjęć (decyzja właściciela sklepu).`,
      };
    }
  }
  return null;
}
