/**
 * Klient Anthropic API — WYWOŁYWANY WYŁĄCZNIE PO STRONIE SERWERA.
 * Klucz API nigdy nie trafia do przeglądarki.
 */
import {
  acceptsTemperature,
  isAllowedTitleModel,
  STATIC_MODELS,
  thinkingAlwaysOn,
  thinkingParams,
  type ModelOption,
} from "@/config/models";
import { getStoredAnthropicKey } from "@/lib/settings-store";
import { countChars, TITLE_MAX_LENGTH, TITLE_MIN_LENGTH } from "@/lib/title";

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
      400, // brak ustawienia, nie awaria serwera (audyt 10.12, D6)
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

/**
 * Strażnik długości (08.10): ile razy wolno poprosić model o skrócenie tytułu ponad limit Allegro.
 * Modele słabo liczą znaki, a prompt SEO każe celować w 70–75 — Haiku 5.5 w pomiarze przekraczał
 * limit w 6 z 9 tytułów. Poprawka to jedno krótkie zapytanie (na Haiku 5.5 ułamek centa).
 */
const MAX_LENGTH_FIXES = 2;

/** Wysyła pojedynczy tytuł do optymalizacji i zwraca sam tekst tytułu. */
export async function optimizeTitle({
  title,
  model,
  systemPrompt,
}: OptimizeArgs): Promise<string> {
  const apiKey = await resolveApiKey();
  const base = {
    model,
    // Tytuł to kilkadziesiąt tokenów; modele, które myślą zawsze, potrzebują miejsca na myślenie.
    max_tokens: thinkingAlwaysOn(model) ? 4096 : 256,
    // Tylko tam, gdzie model to przyjmuje — patrz `acceptsTemperature`.
    ...(acceptsTemperature(model) ? { temperature: 0.4 } : {}),
    // Bez tego Haiku 5.5 myśli i potrafi wypisać rozumowanie do treści (zmierzone 08.10).
    ...thinkingParams(model),
    system: systemPrompt,
  };
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [
    {
      role: "user",
      content:
        `Oryginalny tytuł oferty:\n${title}\n\n` +
        // Zakaz z promptu SEO dotyczy pojemności, SPF, ilości, modelu i marki — tańsze modele dopisywały
        // też nazwy odcieni („130 Coy”), więc przypominamy w każdym zapytaniu (prompt systemowy zostaje
        // nietknięty: zmiana jego wersji nadpisałaby własny prompt zapisany w przeglądarce).
        "Nie dodawaj nazw odcieni, zapachów, kolorów ani parametrów, których nie ma w oryginalnym tytule. " +
        "Zwróć wyłącznie zoptymalizowany tytuł w jednej linii, bez komentarzy.",
    },
  ];

  let result = await requestTitle(apiKey, { ...base, messages });
  for (let fix = 0; fix < MAX_LENGTH_FIXES && countChars(result) > TITLE_MAX_LENGTH; fix++) {
    const length = countChars(result);
    messages.push(
      { role: "assistant", content: result },
      {
        role: "user",
        content:
          `Ten tytuł ma ${length} znaków ze spacjami, a twardy limit Allegro to ${TITLE_MAX_LENGTH}. ` +
          `Skróć go do 66–72 znaków: usuń najmniej ważne określenia albo powtórzenia, zachowaj markę, ` +
          `typ produktu i parametry z oryginału, nie dodawaj nowych słów. Zwróć wyłącznie tytuł.`,
      },
    );
    let shorter: string;
    try {
      shorter = await requestTitle(apiKey, { ...base, messages });
    } catch (err) {
      // Odmowa przy skracaniu nie kasuje tytułu, który już mamy — UI oznaczy go jako „ponad limit”.
      if (err instanceof AnthropicError && err.code === "model_refusal") break;
      throw err;
    }
    // Bierzemy krótszą wersję tylko, gdy nadal jest sensownym tytułem (twarde minimum Allegro).
    if (countChars(shorter) >= TITLE_MIN_LENGTH && countChars(shorter) < length) result = shorter;
    else break;
  }
  // Nadal ponad limit → oddajemy najkrótszą wersję; UI oznacza ją jako „ponad limit” i nie pozwoli zapisać.
  return result;
}

/** Jedno żądanie tytułu z ponawianiem błędów sieci i 5xx; 429 wraca do klienta (on ponawia). */
async function requestTitle(apiKey: string, payload: Record<string, unknown>): Promise<string> {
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
      // Bez tego Next.js zapamiętałby listę modeli w Data Cache na rok
      // (trasa GET /api/models). Własny cache w pamięci procesu (10 min) zostaje.
      cache: "no-store",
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

// ---- Biała lista modeli do optymalizacji tytułów -----------------------------

/**
 * Jak długo trzymamy listę modeli z Anthropic w pamięci procesu. Bez tego
 * walidacja modelu dokładałaby jedno żądanie HTTP do KAŻDEGO tytułu.
 * `GET /v1/models` nie zużywa tokenów, ale kosztuje czas.
 */
const MODEL_LIST_TTL_MS = 10 * 60_000;

let knownModelsCache: { ids: Set<string>; at: number } | null = null;

async function knownAnthropicModelIds(): Promise<Set<string>> {
  if (knownModelsCache && Date.now() - knownModelsCache.at < MODEL_LIST_TTL_MS) {
    return knownModelsCache.ids;
  }
  const ids = new Set((await listModels()).map((m) => m.id));
  knownModelsCache = { ids, at: Date.now() };
  return ids;
}

/**
 * Sprawdza, czy model wolno użyć do optymalizacji tytułów, i zwraca go.
 *
 * 🔴 PO CO TO JEST: bez tej bramki trasa `/api/optimize` przyjmowała DOWOLNY
 * string jako `model` i wysyłała go prosto do Anthropic. Analiza zdjęć i edycja
 * opisów miały białe listy (`isAllowedVisionModel`, `isAllowedDescriptionModel`)
 * od początku — tytuły były jedynym torem bez walidacji.
 *
 * Dopuszczamy DWA źródła, żeby nie zabrać istniejącej funkcji: modele z
 * `config/models.ts` oraz te, które faktycznie zwraca `GET /v1/models` (UI
 * pokazuje scaloną listę, więc użytkownik może wybrać nowy model, zanim ktoś
 * dopisze go do konfiguracji). Cokolwiek innego jest odrzucane.
 */
export async function assertAllowedTitleModel(requested: string): Promise<string> {
  const id = String(requested ?? "").trim();
  if (!id) {
    throw new AnthropicError(
      "Nie wybrano modelu Anthropic.",
      400,
      "model_missing",
    );
  }
  if (isAllowedTitleModel(id)) return id;

  // Lista dynamiczna — gdy jej nie da się pobrać (brak klucza / brak sieci),
  // zostajemy przy liście statycznej. Lepiej odmówić z czytelnym komunikatem
  // niż wysłać do Anthropic nieznany identyfikator.
  let known: Set<string> | null = null;
  try {
    known = await knownAnthropicModelIds();
  } catch {
    known = null;
  }
  if (known?.has(id)) return id;

  throw new AnthropicError(
    `Model „${id}" nie jest dozwolony. Wybierz model z listy w aplikacji (dozwolone: ${STATIC_MODELS.map((m) => m.id).join(", ")}).`,
    400,
    "model_not_allowed",
  );
}

const REFUSAL_MESSAGE =
  "Model odmówił optymalizacji tego tytułu (zasady bezpieczeństwa modelu). Spróbuj innym modelem, np. Claude Sonnet, albo popraw tytuł ręcznie.";

/**
 * Odmowa podana prozą zamiast tytułu. Igły muszą być frazami, których w tytule
 * oferty nie ma — fałszywy alarm daje tylko błąd wiersza, przeoczenie dałoby
 * tekst odmowy jako tytuł do zapisu w Allegro.
 */
export function looksLikeTitleRefusal(text: string): boolean {
  const t = text.toLowerCase().replace(/[’`]/g, "'");
  return [
    "nie mogę",
    "nie moge",
    "nie jestem w stanie",
    "odmawiam",
    "przepraszam",
    "i can't",
    "i cannot",
    "i'm unable",
    "i am unable",
    "i'm sorry",
    "unable to assist",
    "unable to help",
    "acceptable use",
  ].some((needle) => t.includes(needle));
}

/**
 * 🔴 Odmowa NIE MOŻE wrócić jako tytuł (09.10): Haiku 5.5 ma klasyfikatory bezpieczeństwa
 * bez serwerowego fallbacku, a asortyment ma erotykę (Satisfyer, DORCEL). Wcześniej tekst
 * odmowy trafiał do tabeli jako „gotowy” tytuł. Teraz to błąd tej oferty (`model_refusal`).
 */
function extractTitle(data: unknown): string {
  const stopReason = (data as { stop_reason?: unknown })?.stop_reason;
  if (stopReason === "refusal") {
    console.warn("[optimize] model odmówił (stop_reason: refusal)");
    throw new AnthropicError(REFUSAL_MESSAGE, 422, "model_refusal");
  }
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
  if (looksLikeTitleRefusal(text)) {
    console.warn("[optimize] model odmówił (treść odmowy zamiast tytułu)");
    throw new AnthropicError(REFUSAL_MESSAGE, 422, "model_refusal");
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
