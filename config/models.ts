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

/*
 * Stan cennika 2026-10-08 (platform.claude.com/docs/en/about-claude/pricing), $/MTok wejście/wyjście:
 *   Haiku 5.5 0,10/0,50 (zapytania ≤ 100 tys. tokenów) · Haiku 4.5 1/5 · Sonnet 5.5 i Sonnet 5 2/10 ·
 *   Sonnet 4.6 3/15 · Opus 5.5 4/20 · Opus 4.8 5/25 · Fable 5/5.1 10/50.
 * 🔴 Haiku 5.5, Sonnet 5.5, Opus 5.5 i Fable odrzucają niedomyślne `temperature` (400) — patrz
 * `acceptsTemperature`. Nowy tokenizer (od Claude 4.7, w tym Haiku 5.5): ten sam tekst ≈ 30–35%
 * więcej tokenów niż na Haiku 4.5 / Sonnet 4.6 (zmierzone 08.10: 76 → 103); obraz 512 px bez zmian (~364).
 */
export const STATIC_MODELS: ModelOption[] = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (najtańszy)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
  { id: "claude-fable-5", label: "Claude Fable 5" },
];

/**
 * Domyślnie zaznaczony model (dobry stosunek jakość/koszt).
 * Pomiar 08.10 (9 tytułów, prompt SEO aplikacji): Sonnet 4.6 — 9/9 w limicie 75 znaków, bez zmyśleń;
 * Sonnet 5.5 — 3/9 ponad limit (76–77); Haiku 5.5 — 6/9 ponad limit (do 87) i zmyślony odcień („130 Coy”).
 * Po dodaniu strażnika długości w `lib/anthropic.ts` (poprawka, gdy tytuł > 75 znaków, maks. 2) i zakazu
 * dopisywania odcieni w poleceniu: Haiku 5.5 — 30/30 tytułów w limicie (2 przebiegi × 15), bez zmyślonych
 * odcieni, średnio 2 zapytania na tytuł; ~$0,0003/tytuł wobec ~$0,0035 na Sonnet 4.6 (ok. 10× taniej).
 * Drobne wady: czasem powtórzone „do ust”, wersaliki marki z oryginału. Decyzja użytkownika 08.10: Haiku 5.5.
 */
export const DEFAULT_MODEL_ID = "claude-haiku-5-5";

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

/*
 * Sterowanie MYŚLENIEM — jedno miejsce dla WSZYSTKICH wywołań Anthropic (tytuły, opisy,
 * analiza zdjęć, miniatury). Myślenie to tokeny płatne stawką WYJŚCIOWĄ i liczone do
 * `max_tokens`; przy naszych zadaniach (tytuł, kod 6 znaków, litera na zdjęcie) jest
 * czystym kosztem i ryzykiem obcięcia odpowiedzi. Każdy model wyłącza je inaczej:
 *  - `disabled`: Haiku 5.5 (domyślnie MYŚLI — adaptive), Sonnet 5, Opus 5 (przy effort ≤ high,
 *    a domyślne jest high) — Models API `capabilities.thinking.types.disabled = true`;
 *  - `between_tools`: Sonnet 5.5 — `disabled` daje tam 400, a to jest jego wyłącznik;
 *  - nie da się wyłączyć: Opus 5.5, Fable 5/5.1 → najniższy `effort` (myślą najmniej);
 *  - Haiku 4.5, Sonnet 4.x, Opus 4.6–4.8: bez pola `thinking` nie myślą — nic nie wysyłamy.
 * Lista jest BIAŁA: model spoza niej (np. nowy z `GET /v1/models` w tytułach) dostaje żądanie
 * bez tych pól, czyli takie, które przyjmie każdy model — w najgorszym razie pomyśli (koszt),
 * ale nie dostanie 400.
 */
const THINKING_DISABLED = new Set(["claude-haiku-5-5", "claude-sonnet-5", "claude-opus-5"]);
const THINKING_BETWEEN_TOOLS = new Set(["claude-sonnet-5-5"]);
const THINKING_LOW_EFFORT = new Set(["claude-opus-5-5", "claude-fable-5", "claude-fable-5-1"]);

/**
 * Model myśli ZAWSZE (Opus 5.5, Fable) — limit odpowiedzi musi zmieścić myślenie.
 * Zmierzone 08.10: Opus 5.5 przy `effort: low` i `max_tokens: 256` (tytuły) oddał sam blok
 * `thinking`, bez tekstu (`stop_reason: max_tokens`).
 */
export function thinkingAlwaysOn(modelId: string): boolean {
  return THINKING_LOW_EFFORT.has(modelId);
}

/** Pola żądania wyłączające (albo minimalizujące) myślenie — do rozpakowania w payloadzie. */
export function thinkingParams(modelId: string): Record<string, unknown> {
  if (THINKING_DISABLED.has(modelId)) return { thinking: { type: "disabled" } };
  if (THINKING_BETWEEN_TOOLS.has(modelId)) return { thinking: { type: "between_tools" } };
  if (THINKING_LOW_EFFORT.has(modelId)) return { output_config: { effort: "low" } };
  return {};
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
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    description:
      "Najtańszy (od 07.10.2026), ok. 20× taniej niż Sonnet 5. Infografiki 08.10: 6/6 wykrytych, 3 fałszywe alarmy na 29 czystych (Sonnet 5: 1)",
    // ~1400 tok. obrazu + ~2400 tok. promptu (nowy tokenizer, +35%) + ~270 odpowiedzi × $0,10/$0,50
    costPer1k: 0.6,
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    description: "Najnowszy Sonnet (28.09.2026), ta sama cena co Sonnet 5",
    costPer1k: 10,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    description:
      "Najlepsze czytanie drobnego tekstu na planszach w teście z 30.09 ($2/$10 to od 01.09 cena stała)",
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

/**
 * Domyślny model PEŁNEJ analizy zdjęć (zakładka 04). Od 21.10 Haiku 5.5 —
 * decyzja użytkownika („Haiku”), tak jak we wszystkich innych płatnych funkcjach.
 * Pełnego rulesetu na Haiku 5.5 nie mierzono na zbiorze testowym (pomiar 08.10
 * dotyczył trybu infografik) — UI prosi o przejrzenie zaznaczonych przed usunięciem.
 * Sonnet 5 zostaje do wyboru.
 */
export const DEFAULT_VISION_MODEL_ID = "claude-haiku-5-5";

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
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    description:
      "Zalecany do pracy masowej — najtańszy (od 07.10.2026), ok. 7× taniej niż Haiku 4.5; myślenie wyłączone",
    // ~2600 tok. wejścia + ~1600 wyjścia (nowy tokenizer, +35%) × $0,10/$0,50 na ofertę
    costPer100: 0.11,
  },
  {
    id: "claude-haiku-4-5-20251001",
    label: "Claude Haiku 4.5",
    description:
      "Poprzedni Haiku — wystarcza do zamian i przeredagowań, ok. 7× droższy od Haiku 5.5",
    costPer100: 0.8,
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    description:
      "Dokładniejszy przy złożonych poleceniach (przebudowa sekcji, spójny styl w całym opisie)",
    costPer100: 2.1,
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    description: "Poprzedni Sonnet — ta sama cena co 5.5",
    costPer100: 2.1,
  },
  {
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8",
    description:
      "Najmocniejszy i najdroższy — tylko do trudnych, pojedynczych przypadków, nie do setek ofert",
    costPer100: 5.3,
  },
];

/**
 * Domyślny model edycji opisów (szybki i tani — praca masowa).
 * 08.10: Haiku 5.5 — ok. 7× taniej niż Haiku 4.5; w teście poprawił polskie znaki zgodnie z kontraktem
 * JSON, a Haiku 4.5 w tym samym teście zwrócił niepoprawny JSON (jeden przypadek, nie statystyka).
 */
export const DEFAULT_DESCRIPTION_MODEL_ID = "claude-haiku-5-5";

/**
 * Czy podany identyfikator jest dozwolonym modelem edycji opisów.
 * Walidacja po stronie serwera — bez niej dałoby się podstawić z przeglądarki
 * dowolny, znacznie droższy model.
 */
export function isAllowedDescriptionModel(id: string): boolean {
  return DESCRIPTION_MODELS.some((m) => m.id === id);
}

/**
 * ⭐ MODELE DO OCENY DUBLI (zakładka 06, D-32 z 23.11.2026) ⭐
 *
 * AI rozstrzyga tylko pary, których reguły nie umiały ocenić (kolory, słabe oznaczenia,
 * oferty bez EAN-u) — tekst, bez zdjęć, kilka grup w jednym wywołaniu. Haiku 5.5 wystarcza
 * do porównania tytułów i opisów; Sonnet 5.5 dla trudnych przypadków. Bez Opus/Fable
 * (myślą zawsze — drożej, a zadanie tego nie wymaga). Walidacja po stronie serwera.
 */
export const DEDUP_AI_MODELS: ModelOption[] = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (zalecany, najtańszy)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (dokładniejszy, ok. 20× droższy)" },
];

export const DEFAULT_DEDUP_AI_MODEL_ID = "claude-haiku-5-5";

export function isAllowedDedupAiModel(id: string): boolean {
  return DEDUP_AI_MODELS.some((m) => m.id === id);
}
