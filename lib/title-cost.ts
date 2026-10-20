/**
 * Szacunek kosztu optymalizacji tytułów modelem (zakładka 01) — CZYSTA logika,
 * bez sieci; używana w dialogu przed dużym przebiegiem (pakiet P3b).
 *
 * To SZACUNEK z zapasem, nie górna granica: prompt systemowy liczymy ~3 znaki
 * na token (polski tekst, nowy tokenizer modeli 5.5 liczy go o ~35% drożej niż
 * stary), a na każdy tytuł zakładamy 2 zapytania — strażnik 75 znaków
 * (`optimizeTitle`) odsyła zbyt długi tytuł do poprawki, zmierzone ~2 zapytania
 * na tytuł przy Haiku 5.5. Modele „zawsze myślące” dostają większy zapas
 * na wyjściu, bo płaci się też za blok rozumowania.
 */

import { ratesFor } from "@/lib/image-cost";
import { thinkingAlwaysOn } from "@/config/models";

/** Powyżej tylu tytułów przebieg AI wymaga potwierdzenia w dialogu. */
export const TITLE_COST_CONFIRM_ABOVE = 25;

const CHARS_PER_TOKEN = 3;
/** Tytuł + obudowa wiadomości użytkownika. */
const TITLE_INPUT_TOKENS = 80;
const OUTPUT_TOKENS = 80;
const OUTPUT_TOKENS_THINKING = 800;
const REQUESTS_PER_TITLE = 2;

export interface TitleCostEstimate {
  /** Szacowany koszt jednego tytułu w USD. */
  perTitleUsd: number;
  /** Szacowany koszt całego przebiegu w USD. */
  totalUsd: number;
}

export function estimateTitleCost(
  modelId: string,
  titleCount: number,
  systemPromptChars: number,
): TitleCostEstimate {
  const rates = ratesFor(modelId);
  const inputTokens =
    Math.ceil(Math.max(0, systemPromptChars) / CHARS_PER_TOKEN) + TITLE_INPUT_TOKENS;
  const outputTokens = thinkingAlwaysOn(modelId) ? OUTPUT_TOKENS_THINKING : OUTPUT_TOKENS;
  const perRequest =
    (inputTokens * rates.inputPerMTok + outputTokens * rates.outputPerMTok) / 1_000_000;
  const perTitleUsd = perRequest * REQUESTS_PER_TITLE;
  return { perTitleUsd, totalUsd: perTitleUsd * Math.max(0, titleCount) };
}

/** Kwota w USD do dialogu: grosze z dokładnością do 4 miejsc, większe do 2. */
export function formatUsd(value: number): string {
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}
