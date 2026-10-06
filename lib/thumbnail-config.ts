/**
 * Typowany dostęp do `config/allegro-image-rules.json` — jedynego miejsca,
 * w którym leżą zasady Allegro dla zdjęć i progi funkcji „Poprawa miniatur".
 * Moduł czysty (bez sieci), wspólny dla przeglądarki, serwera i testów.
 *
 * 🔴 Nie wpisuj progów na sztywno w kodzie heurystyk ani UI — czytaj je stąd.
 */
import rules from "@/config/allegro-image-rules.json";

export interface HeuristicsConfig {
  /** Szerokość pasa przy krawędziach, w procentach krótszego boku. */
  edgeBandPercent: number;
  /** Piksel jasny (min kanał ≥) i neutralny = kandydat na tło. */
  backgroundMinChannel: number;
  /** max(R,G,B) − min(R,G,B) ≤ tej wartości = odcień neutralny (bez koloru). */
  backgroundMaxSaturation: number;
  /** Tło musi zajmować ≥ tej części pasa, żeby dało się je ocenić. */
  backgroundDominantShare: number;
  /** Kanał ≥ tej wartości = biel (tolerancja szumu JPEG w wariancie 128 px). */
  whiteMinChannel: number;
  /** Udział pikseli tła ≥ `whiteMinChannel`, przy którym tło jest białe. */
  whiteShareOfBackground: number;
}

function num(entry: { value: unknown } | undefined, fallback: number): number {
  return typeof entry?.value === "number" && Number.isFinite(entry.value)
    ? entry.value
    : fallback;
}

const h = rules.ofertator.heuristics;

export const HEURISTICS_CONFIG: HeuristicsConfig = {
  edgeBandPercent: num(h.edgeBandPercent, 4),
  backgroundMinChannel: num(h.backgroundMinChannel, 225),
  backgroundMaxSaturation: num(h.backgroundMaxSaturation, 10),
  backgroundDominantShare: num(h.backgroundDominantShare, 0.85),
  whiteMinChannel: num(h.whiteMinChannel, 250),
  whiteShareOfBackground: num(h.whiteShareOfBackground, 0.85),
};

/**
 * Wariant serwera Allegro, na którym liczymy heurystyki i hash percepcyjny.
 * Zawsze TEN SAM dla miniatury i galerii — hash z różnych wariantów się różni.
 */
export const ANALYSIS_VARIANT = "s80";

/** Zasady Allegro (sekcja `allegro`), np. do wyświetlenia w UI. */
export const ALLEGRO_IMAGE_RULES = rules.allegro;

/** Data, na którą zasady zostały sprawdzone u źródła. */
export const RULES_VERIFIED_AT: string = rules.verifiedAt;

/** Rozmiar wariantu zdjęcia wysyłanego do modelu (`/s512/`). */
export const CLASSIFY_IMAGE_PX: number = num(rules.ofertator.classification.imageSizePx, 512);

/** Model klasyfikacji domyślnie wybrany w UI (walidowany białą listą na serwerze). */
export const CLASSIFY_DEFAULT_MODEL: string = String(
  rules.ofertator.classification.model.value,
);
