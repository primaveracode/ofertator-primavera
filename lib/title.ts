/** Reguły długości tytułu Allegro. */
export const TITLE_MAX_LENGTH = 75; // twardy limit
export const TITLE_TARGET_MIN = 64; // dolny próg „pełnego" tytułu — zachęcamy do wykorzystania limitu
export const TITLE_TARGET_MAX = 75;
export const TITLE_MIN_LENGTH = 12;
export const TITLE_MIN_WORDS = 3;

/**
 * Jeden zapis polskich liter: „ó” bywa jednym znakiem albo „o” + znak łączący (NFD, np. tekst
 * skopiowany z macOS). Na ekranie wygląda tak samo, a liczył się podwójnie (audyt 10.12, D3).
 */
export function normalizeTitle(value: string): string {
  return value.normalize("NFC");
}

/**
 * Liczy znaki tak jak Allegro: polskie znaki = 1, emoji = 1.
 * Używamy iteratora ciągu (punkty kodowe), nie .length (jednostki UTF-16).
 */
export function countChars(value: string): number {
  return [...normalizeTitle(value)].length;
}

export type TitleSeverity =
  | "empty"
  | "short"
  | "ok"
  | "near-limit"
  | "over-limit";

/** Klasyfikacja długości tytułu — do kolorowania licznika w UI. */
export function titleSeverity(value: string): TitleSeverity {
  const len = countChars(value.trim());
  if (len === 0) return "empty";
  if (len > TITLE_MAX_LENGTH) return "over-limit";
  if (len < TITLE_TARGET_MIN) return "short"; // za krótki — zachęcamy do wypełnienia limitu
  return "ok";
}

/** Czy tytuł nadaje się do zapisania na Allegro (twarde reguły). */
export function isValidForSave(value: string): boolean {
  const trimmed = value.trim();
  const len = countChars(trimmed);
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  return (
    len >= TITLE_MIN_LENGTH &&
    len <= TITLE_MAX_LENGTH &&
    words >= TITLE_MIN_WORDS
  );
}
