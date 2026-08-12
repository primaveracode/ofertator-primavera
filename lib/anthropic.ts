/**
 * Klient Anthropic API — WYWOŁYWANY WYŁĄCZNIE PO STRONIE SERWERA.
 * Klucz API nigdy nie trafia do przeglądarki.
 */
import { STATIC_MODELS, type ModelOption } from "@/config/models";
import { getStoredAnthropicKey } from "@/lib/settings-store";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models";
const ANTHROPIC_VERSION = "2023-06-01";

const MAX_RETRIES = 3;
// 429 (limit zapytań) obsługujemy osobno — zwracamy je od razu do klienta z
// informacją retryAfter, bo czekanie po stronie serwera ogranicza limit funkcji.
const RETRYABLE_STATUS = new Set([500, 502, 503, 529]);

export class AnthropicError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(
    message: string,
    status = 500,
    code = "anthropic_error",
    retryAfter?: number,
  ) {
    super(message);
    this.name = "AnthropicError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/**
 * Wybiera klucz API: najpierw zapisany w Ustawieniach (po stronie serwera),
 * a w razie jego braku — ze zmiennej środowiskowej .env.local.
 */
export async function resolveApiKey(): Promise<string> {
  const stored = await getStoredAnthropicKey();
  const key = stored || process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) {
    throw new AnthropicError(
      "Brak klucza API. Wpisz klucz w Ustawieniach (ikona koła zębatego) lub ustaw ANTHROPIC_API_KEY w .env.local.",
      500,
      "missing_api_key",
    );
  }
  return key;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface OptimizeArgs {
  title: string;
  model: string;
  systemPrompt: string;
}

/** Wysyła pojedynczy tytuł do optymalizacji i zwraca sam tekst tytułu. */
export async function optimizeTitle({
  title,
  model,
  systemPrompt,
}: OptimizeArgs): Promise<string> {
  const apiKey = await resolveApiKey();
  const payload = {
    model,
    max_tokens: 256,
    temperature: 0.4,
    system: systemPrompt,
    messages: [
      {
        role: "user",
        content: `Oryginalny tytuł oferty:\n${title}\n\nZwróć wyłącznie zoptymalizowany tytuł w jednej linii, bez komentarzy.`,
      },
    ],
  };

  let attempt = 0;
  while (true) {
    let res: Response;
    try {
      res = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify(payload),
      });
    } catch {
      if (attempt < MAX_RETRIES) {
        attempt++;
        await sleep(500 * attempt);
        continue;
      }
      throw new AnthropicError(
        "Błąd połączenia z Anthropic API. Sprawdź internet i spróbuj ponownie.",
        502,
        "network_error",
      );
    }

    if (res.ok) {
      const data = await res.json();
      return extractTitle(data);
    }

    const detail = await safeReadError(res);

    // Limit zapytań — zwróć od razu z czasem oczekiwania; ponawia klient.
    if (res.status === 429) {
      const headerRetry = Number(res.headers.get("retry-after"));
      const retryAfter =
        Number.isFinite(headerRetry) && headerRetry > 0
          ? headerRetry
          : undefined;
      throw new AnthropicError(
        "Przekroczono limit zapytań Anthropic (429).",
        429,
        "rate_limit",
        retryAfter,
      );
    }

    if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES) {
      attempt++;
      await sleep(700 * attempt);
      continue;
    }
    throw mapError(res.status, detail);
  }
}

/**
 * Pobiera listę modeli z Anthropic i scala ją z listą statyczną.
 * Statyczne etykiety mają pierwszeństwo (są przyjaźniejsze).
 * Rzuca tylko, gdy brakuje klucza API — błędy sieci są ignorowane
 * (wtedy zwracamy samą listę statyczną).
 */
export async function listModels(): Promise<ModelOption[]> {
  const apiKey = await resolveApiKey();
  const merged = new Map<string, ModelOption>();
  for (const m of STATIC_MODELS) merged.set(m.id, m);

  try {
    const res = await fetch(`${ANTHROPIC_MODELS_URL}?limit=100`, {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
    });
    if (res.ok) {
      const data = await res.json();
      const list: unknown[] = Array.isArray(data?.data) ? data.data : [];
      for (const item of list) {
        const m = item as { id?: string; display_name?: string };
        if (!m?.id || merged.has(m.id)) continue;
        merged.set(m.id, { id: m.id, label: m.display_name || m.id });
      }
    }
  } catch {
    // Brak sieci / błąd — używamy samej listy statycznej.
  }

  return Array.from(merged.values());
}

function extractTitle(data: unknown): string {
  const parts = (data as { content?: unknown })?.content;
  const content = Array.isArray(parts) ? parts : [];
  const text = content
    .filter(
      (p): p is { type: string; text: string } =>
        !!p &&
        typeof p === "object" &&
        (p as { type?: string }).type === "text" &&
        typeof (p as { text?: unknown }).text === "string",
    )
    .map((p) => p.text)
    .join(" ")
    .trim();

  if (!text) {
    throw new AnthropicError("Model nie zwrócił tekstu.", 502, "empty_response");
  }

  const firstLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? text;

  return stripWrapping(firstLine);
}

/** Usuwa otaczające cudzysłowy i ewentualny prefiks „Tytuł:". */
function stripWrapping(value: string): string {
  let out = value.trim();
  out = out.replace(/^["'„”«»\s]+/, "").replace(/["'„”«»\s]+$/, "").trim();
  out = out.replace(/^(tytuł|tytul|title)\s*[:\-–]\s*/i, "").trim();
  return out;
}

async function safeReadError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return (
      (data as { error?: { message?: string } })?.error?.message ||
      (data as { message?: string })?.message ||
      JSON.stringify(data)
    );
  } catch {
    try {
      return (await res.text()) || res.statusText;
    } catch {
      return res.statusText;
    }
  }
}

function mapError(status: number, detail: string): AnthropicError {
  switch (status) {
    case 400:
      return new AnthropicError(
        `Nieprawidłowe żądanie do Anthropic: ${detail}`,
        400,
        "bad_request",
      );
    case 401:
      return new AnthropicError(
        "Nieprawidłowy klucz API (401). Sprawdź ANTHROPIC_API_KEY.",
        401,
        "invalid_api_key",
      );
    case 404:
      return new AnthropicError(
        `Nie znaleziono modelu (404). Sprawdź ID modelu w config/models.ts. ${detail}`,
        404,
        "model_not_found",
      );
    case 429:
      return new AnthropicError(
        "Przekroczono limit zapytań Anthropic (429). Spróbuj ponownie za chwilę.",
        429,
        "rate_limit",
      );
    case 529:
      return new AnthropicError(
        "Anthropic API jest chwilowo przeciążone (529). Spróbuj ponownie.",
        529,
        "overloaded",
      );
    default:
      return new AnthropicError(
        `Błąd Anthropic API (${status}): ${detail}`,
        status,
        "anthropic_error",
      );
  }
}
