/**
 * ⭐ EDYTOWALNA LISTA MODELI ANTHROPIC ⭐
 *
 * To jest jedyne miejsce, w którym trzeba dodać/usunąć/zmienić model.
 * Każdy model: { id, label }.
 *  - id    → dokładny identyfikator modelu wysyłany do Anthropic API
 *  - label → przyjazna nazwa pokazywana w interfejsie
 *
 * Lista jest dodatkowo scalana z modelami pobranymi dynamicznie z
 * GET https://api.anthropic.com/v1/models (jeśli wywołanie się powiedzie).
 */

export interface ModelOption {
  id: string;
  label: string;
}

export const STATIC_MODELS: ModelOption[] = [
  { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
  { id: "claude-fable-5", label: "Claude Fable 5" },
];

/** Domyślnie zaznaczony model (dobry stosunek jakość/koszt). */
export const DEFAULT_MODEL_ID = "claude-sonnet-4-6";

/**
 * Modele, które przyjmują NIEDOMYŚLNE `temperature` (prefiksy identyfikatorów).
 *
 * 🔴 Claude Sonnet 5, Opus 4.7/4.8, Opus 5 i Fable 5 odrzucają niedomyślne
 * `temperature`/`top_p`/`top_k` błędem HTTP 400. Tytuły (0.4) i opisy AI (0.2)
 * wysyłały je bezwarunkowo, więc wybór Sonnet 5 albo Opus 4.8 w „Edycji
 * opisów" i Opus 4.8 albo Fable 5 w „Tytułach" kończył się błędem każdego
 * wywołania — działały tylko modele domyślne.
 *
 * Lista jest BIAŁA, nie czarna: nowy model zwrócony przez `GET /v1/models`
 * (tytuły go dopuszczają) dostanie żądanie bez `temperature`, czyli takie,
 * które każdy model przyjmuje. Gorszy scenariusz — 400 — jest wykluczony.
 */
const TEMPERATURE_MODEL_PREFIXES = [
  "claude-haiku-4-5",
  "claude-sonnet-4-6",
  "claude-sonnet-4-5",
  "claude-sonnet-4-2", // claude-sonnet-4-20250514
  "claude-opus-4-6",
  "claude-opus-4-5",
  "claude-opus-4-1",
  "claude-opus-4-2", // claude-opus-4-20250514
  "claude-3",
];

/** Czy wolno wysłać do tego modelu niedomyślne `temperature`. */
export function acceptsTemperature(modelId: string): boolean {
  return TEMPERATURE_MODEL_PREFIXES.some((p) => modelId.startsWith(p));
}

/**
 * Czy podany identyfikator jest modelem z listy statycznej (tytuły).
 *
 * Odpowiednik `isAllowedVisionModel` / `isAllowedDescriptionModel`. Do tytułów
 * dochodzi jeszcze lista pobierana dynamicznie z `GET /v1/models`, dlatego
 * ostateczną decyzję podejmuje `assertAllowedTitleModel` w `lib/anthropic.ts` —
 * ta funkcja odpowiada tylko za „czy to nasz model z konfiguracji".
 */
export function isAllowedTitleModel(id: string): boolean {
  return STATIC_MODELS.some((m) => m.id === id);
}

/**
 * ⭐ MODELE DO ANALIZY ZDJĘĆ (vision) ⭐
 *
 * Osobna lista od modeli do tytułów: analiza zdjęć to jedno wywołanie NA ZDJĘCIE,
 * więc koszt rośnie liniowo z liczbą zdjęć i wybór modelu ma tu duże znaczenie.
 * Zawiera wyłącznie aktywne modele Sonnet i Haiku (stan: 28.07.2026) — bez
 * wycofanych (Sonnet 4, Haiku 3.5) oraz bez Opus/Fable (zbyt drogie do masowej
 * klasyfikacji zdjęć).
 *
 * `costPer1k` = orientacyjny koszt analizy 1000 zdjęć w USD, przy założeniu
 * ~1400 tokenów wizualnych + ~1800 tokenów promptu + ~200 tokenów odpowiedzi.
 */
export interface VisionModelOption extends ModelOption {
  description: string;
  costPer1k: number;
}

export const VISION_MODELS: VisionModelOption[] = [
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    description:
      "Zalecany — najnowszy, cena wprowadzająca do 31.08.2026 i najlepsze czytanie drobnego tekstu na planszach",
    costPer1k: 9,
  },
  {
    id: "claude-haiku-4-5-20251001",
    label: "Claude Haiku 4.5",
    description: "Najtańszy — dobry do prostych przypadków (plansze, logo, kolaże)",
    costPer1k: 4,
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    description: "Sprawdzony, tańszy przy bardzo dużych zdjęciach",
    costPer1k: 13,
  },
  {
    id: "claude-sonnet-4-5",
    label: "Claude Sonnet 4.5",
    description: "Starsza generacja — wybieraj tylko dla zgodności z wcześniejszymi wynikami",
    costPer1k: 13,
  },
];

/** Domyślny model analizy zdjęć. */
export const DEFAULT_VISION_MODEL_ID = "claude-sonnet-5";

/** Czy podany identyfikator jest dozwolonym modelem analizy zdjęć. */
export function isAllowedVisionModel(id: string): boolean {
  return VISION_MODELS.some((m) => m.id === id);
}

/**
 * ⭐ MODELE DO MASOWEJ EDYCJI OPISÓW ⭐
 *
 * Osobna lista, bo profil obciążenia jest inny niż przy tytułach i zdjęciach:
 * jedno wywołanie NA OFERTĘ, ale z dużym wejściem (cały opis) i dużym wyjściem
 * (przepisany opis). Domyślnie Haiku — do pracy masowej liczy się szybkość
 * i koszt, a zadanie (przeredagowanie fragmentu tekstu) nie jest trudne.
 *
 * Aby dodać kolejny model, wystarczy dopisać wpis tutaj — reszta aplikacji
 * (UI, walidacja po stronie serwera) korzysta wyłącznie z tej listy.
 * Dostępny jest też najnowszy `claude-opus-5`; nie ma go poniżej celowo —
 * do masowej edycji opisów byłby wielokrotnie droższy bez realnego zysku.
 *
 * `costPer100` = ORIENTACYJNY koszt 100 ofert w USD, przy założeniu ~1900
 * tokenów wejścia (opis + prompt) i ~1200 tokenów wyjścia na ofertę. To rząd
 * wielkości do decyzji „czy mnie na to stać", nie faktura.
 */
export interface DescriptionModelOption extends ModelOption {
  description: string;
  costPer100: number;
}

export const DESCRIPTION_MODELS: DescriptionModelOption[] = [
  {
    id: "claude-haiku-4-5-20251001",
    label: "Claude Haiku 4.5",
    description:
      "Zalecany do pracy masowej — najszybszy i najtańszy, wystarcza do zamian i przeredagowań w istniejącym tekście",
    costPer100: 0.8,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    description:
      "Dokładniejszy przy złożonych poleceniach (przebudowa sekcji, spójny styl w całym opisie)",
    costPer100: 1.6,
  },
  {
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8",
    description:
      "Najmocniejszy i najdroższy — tylko do trudnych, pojedynczych przypadków, nie do setek ofert",
    costPer100: 4,
  },
];

/** Domyślny model edycji opisów (szybki i tani — praca masowa). */
export const DEFAULT_DESCRIPTION_MODEL_ID = "claude-haiku-4-5-20251001";

/**
 * Czy podany identyfikator jest dozwolonym modelem edycji opisów.
 * Walidacja po stronie serwera — bez niej dałoby się podstawić z przeglądarki
 * dowolny, znacznie droższy model.
 */
export function isAllowedDescriptionModel(id: string): boolean {
  return DESCRIPTION_MODELS.some((m) => m.id === id);
}
