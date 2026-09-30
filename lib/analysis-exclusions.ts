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
  for (const rule of RULES) {
    if (rule.pattern.test(t)) {
      return {
        brand: rule.brand,
        reason: `Pominięto: produkty ${rule.brand} są wyłączone z analizy zdjęć (decyzja właściciela sklepu).`,
      };
    }
  }
  return null;
}
