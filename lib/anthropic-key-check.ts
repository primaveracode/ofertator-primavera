/**
 * „Sprawdź klucz" (Ustawienia, 04.11) — CZYSTA interpretacja odpowiedzi
 * `GET /v1/models` Anthropic. Zapytanie jest DARMOWE (nie zużywa tokenów), więc
 * nie wymaga bramki kosztu; klucz nigdy nie wraca do przeglądarki.
 *
 * Czego to NIE sprawdza: salda i limitów wydatków — Anthropic odrzuca je dopiero
 * przy płatnym `POST /v1/messages` („credit balance is too low"). Takie błędy
 * widać w logu „[thumbnails] ocena" (pole `pierwszyBlad`) i w komunikacie oceny.
 */

export interface KeyCheckResult {
  /** `true` — Anthropic przyjął klucz. */
  ok: boolean;
  /** Kod HTTP odpowiedzi Anthropic; `null` — brak odpowiedzi (sieć) albo brak klucza. */
  status: number | null;
  /** Skąd serwer bierze klucz (jak w statusie klucza). */
  source: "stored" | "env" | "none";
  /** Komunikat dla człowieka. */
  message: string;
  /** Modele używane przez aplikację: czy Anthropic je udostępnia temu kluczowi (`null` — nie sprawdzono). */
  models: Array<{ id: string; label: string; available: boolean | null }>;
}

/** Modele, na których działa aplikacja (domyślny wszędzie i sędzia galerii w 08). */
export const APP_MODELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
];

const SOURCE_LABEL: Record<KeyCheckResult["source"], string> = {
  stored: "klucz zapisany w Ustawieniach",
  env: "klucz ze zmiennych serwera",
  none: "brak klucza",
};

/**
 * Wynik sprawdzenia z odpowiedzi Anthropic. `body` — sparsowany JSON odpowiedzi
 * (`{ data: [{ id }] }` przy 200, `{ error: { message } }` przy błędzie) albo `null`.
 */
export function describeKeyCheck(
  source: KeyCheckResult["source"],
  status: number | null,
  body: unknown,
): KeyCheckResult {
  const unknownModels = APP_MODELS.map((m) => ({ ...m, available: null }));
  const where = SOURCE_LABEL[source];
  if (source === "none") {
    return { ok: false, status: null, source, message: "Brak klucza — wpisz klucz w Ustawieniach.", models: unknownModels };
  }
  if (status === null) {
    return {
      ok: false,
      status,
      source,
      message: `Nie udało się połączyć z Anthropic — nie wiadomo, czy ${where} działa. Spróbuj ponownie.`,
      models: unknownModels,
    };
  }
  const detail = String((body as { error?: { message?: unknown } } | null)?.error?.message ?? "").slice(0, 200);
  if (status >= 200 && status < 300) {
    const ids = new Set(
      (Array.isArray((body as { data?: unknown } | null)?.data) ? ((body as { data: unknown[] }).data) : [])
        .map((m) => String((m as { id?: unknown })?.id ?? "")),
    );
    const models = APP_MODELS.map((m) => ({ ...m, available: ids.has(m.id) }));
    const missing = models.filter((m) => !m.available).map((m) => m.label);
    return {
      ok: true,
      status,
      source,
      message:
        `Klucz działa (${where}). ` +
        (missing.length === 0
          ? "Modele aplikacji są dostępne."
          : `Ten klucz nie widzi modeli: ${missing.join(", ")} — ocena nimi się nie uda.`) +
        " Saldo konta sprawdza dopiero płatna ocena — błąd salda pokaże komunikat oceny.",
      models,
    };
  }
  const tail = detail ? ` Anthropic: „${detail}”.` : "";
  if (status === 401) {
    return { ok: false, status, source, message: `Anthropic odrzuca ${where} (401) — klucz jest nieważny albo usunięty. Wpisz nowy klucz.${tail}`, models: unknownModels };
  }
  if (status === 403) {
    return { ok: false, status, source, message: `Klucz nie ma uprawnień (403) — sprawdź workspace i uprawnienia klucza w console.anthropic.com.${tail}`, models: unknownModels };
  }
  if (status === 429) {
    return { ok: true, status, source, message: `Klucz przyjęty, ale Anthropic ogranicza liczbę zapytań (429) — spróbuj za chwilę.${tail}`, models: unknownModels };
  }
  if (status >= 500) {
    return { ok: false, status, source, message: `Anthropic chwilowo nie odpowiada (${status}) — nie wiadomo, czy klucz działa. Spróbuj ponownie.${tail}`, models: unknownModels };
  }
  return { ok: false, status, source, message: `Anthropic odrzuca żądanie (${status}).${tail}`, models: unknownModels };
}
