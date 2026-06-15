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
