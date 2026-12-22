/**
 * Dzienny limit wydatków na AI (pakiet S-B, audyt bezpieczeństwa 08.12.2026, S6).
 *
 * JEDYNE miejsce wysyłające płatne `POST /v1/messages`. Przed każdym wywołaniem (także ponowieniem)
 * rezerwuje najwyższy możliwy koszt, po odpowiedzi zamienia rezerwację na koszt z `usage`.
 *  - Limit wspólny dla wszystkich osób i kont: `AI_DAILY_LIMIT_USD` (brak = 100), dzień wg czasu polskiego.
 *  - Nieznany wynik (brak odpowiedzi, 500/502/504) zostawia rezerwację do końca dnia — mogło być naliczone.
 *  - Brak odczytu licznika wstrzymuje płatne zadanie. To świadomy wyjątek od „zabezpieczeń best-effort”:
 *    licznik, który przy awarii przepuszcza, nie jest limitem.
 *  - Świadomie BEZ limitu równoległości i blokady identycznych zapytań: 04 wysyła do 48 zapytań naraz
 *    (12 ofert × 4 zdjęcia), a oferty o tym samym tytule są w 01 normalne — odmowa przerywałaby pracę.
 * Kwoty w miliardowych częściach USD (liczby całkowite). Rozliczenia prowadzi Anthropic, to tylko bezpiecznik.
 */
import { AnthropicError } from "@/lib/anthropic-error";
import { MODEL_RATES, TIER_LIMITS, type ModelRates } from "@/lib/image-cost";
import { addCounters, readCounters } from "@/lib/storage";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
/** Twardy sufit jednego wywołania — trasy AI mają `maxDuration` 60–300 s. */
const MAX_TIMEOUT_MS = 120_000;
const USD = 1_000_000_000;
const TTL_SECONDS = 3 * 86_400;
const DAY_FORMAT = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" });
const keyFor = (now: number) => `ai-budget.${DAY_FORMAT.format(now)}`;
/** Model spoza cennika (tytuły dopuszczają listę z `GET /v1/models`) liczymy najdroższą stawką. */
const UNKNOWN_MODEL_RATES: ModelRates = { inputPerMTok: 10, outputPerMTok: 50 };

export interface AiBudgetStatus {
  day: string;
  limit: number;
  settled: number;
  held: number;
  available: number;
}

/** 0 = płatne zadania wstrzymane (także przy błędnej wartości — literówka nie może znieść limitu). */
function dailyLimit(): number {
  const raw = process.env.AI_DAILY_LIMIT_USD?.trim() ?? "100";
  return /^\d{1,5}(\.\d{1,6})?$/.test(raw) ? Math.round(Number(raw) * USD) : 0;
}

export async function budgetStatus(now: number = Date.now()): Promise<AiBudgetStatus> {
  // `total` = rozliczone + rezerwacje (trwające i te o nieznanym koszcie).
  const { total = 0, settled = 0 } = (await readCounters(keyFor(now))) ?? {};
  const limit = dailyLimit();
  return {
    day: DAY_FORMAT.format(now),
    limit: limit / USD,
    settled: settled / USD,
    held: Math.max(0, total - settled) / USD,
    available: Math.max(0, limit - total) / USD,
  };
}

function budgetRates(model: string, inputTokens: number): ModelRates {
  // Haiku 5.5 powyżej 100 tys. tokenów wejścia ma wyższą stawkę (config/models.ts).
  if (model === "claude-haiku-5-5" && inputTokens > 100_000) return { inputPerMTok: 0.5, outputPerMTok: 2.5 };
  // `GET /v1/models` oddaje starsze modele z datą (`…-20250929`).
  return MODEL_RATES[model] ?? MODEL_RATES[model.replace(/-\d{8}$/, "")] ?? UNKNOWN_MODEL_RATES;
}

interface TokenCounts {
  input: number;
  output: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  cacheRead?: number;
}

function price(model: string, t: TokenCounts): number {
  const { cacheWrite5m = 0, cacheWrite1h = 0, cacheRead = 0 } = t;
  const rates = budgetRates(model, t.input + cacheWrite5m + cacheWrite1h + cacheRead);
  // Odczyt cache 0,1× — część nowszych modeli płaci mniej, więc licznik najwyżej zawyża.
  const input = t.input + 1.25 * cacheWrite5m + 2 * cacheWrite1h + 0.1 * cacheRead;
  // USD za milion tokenów = 1000 miliardowych części USD za token.
  return Math.ceil(1000 * (rates.inputPerMTok * input + rates.outputPerMTok * t.output));
}

/** Najwyższy możliwy koszt wywołania: bajty zamiast tokenów, pełna rozdzielczość zdjęć, cały `max_tokens`. */
export function reservedCost(payload: Record<string, unknown>, body: string): number {
  const max = Number(payload.max_tokens);
  if (!Number.isSafeInteger(max) || max <= 0 || !Array.isArray(payload.messages)) throw new Error("invalid_ai_payload");
  const images = payload.messages.reduce(
    (n: number, message: { content?: unknown }) =>
      n + (Array.isArray(message.content) ? message.content.filter((p: { type?: string }) => p?.type === "image").length : 0),
    0,
  );
  const input = 1024 + Buffer.byteLength(body) + images * (TIER_LIMITS.high.maxVisualTokens + 128);
  const model = String(payload.model);
  return body.includes('"cache_control"')
    ? price(model, { input: 0, cacheWrite1h: input, output: max })
    : price(model, { input, output: max });
}

/** Koszt z `usage` odpowiedzi; `null`, gdy nie da się go odczytać (rezerwacja zostaje). */
export function usageCost(model: string, usage: unknown): number | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const count = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : NaN);
  const write = count(u.cache_creation_input_tokens ?? 0);
  const detail = u.cache_creation as { ephemeral_1h_input_tokens?: number } | null | undefined;
  const write1h = count(detail?.ephemeral_1h_input_tokens ?? 0);
  const cost = price(model, {
    input: count(u.input_tokens),
    output: count(u.output_tokens),
    cacheWrite5m: write - write1h,
    cacheWrite1h: write1h,
    cacheRead: count(u.cache_read_input_tokens ?? 0),
  });
  return write1h <= write && Number.isSafeInteger(cost) && cost > 0 ? cost : null;
}

async function reserve(payload: Record<string, unknown>, body: string): Promise<{ key: string; hold: number }> {
  const cap = dailyLimit();
  if (cap === 0) throw new AnthropicError("Płatne zadania AI są wstrzymane (dzienny limit = 0).", 403, "ai_paused");
  const hold = reservedCost(payload, body);
  const key = keyFor(Date.now());
  // Najpierw dodajemy, potem sprawdzamy: równoległe instancje nie przekroczą limitu bez żadnej blokady.
  const { total } = await addCounters(key, TTL_SECONDS, { total: hold, settled: 0 });
  if (total > cap) {
    // Nieudane wycofanie najwyżej zawyży licznik — odmowa i tak obowiązuje.
    await addCounters(key, TTL_SECONDS, { total: -hold, settled: 0 }).catch(() => {});
    console.warn("[ai-budget] odmowa — dzienny limit wyczerpany", { limitUsd: cap / USD });
    throw new AnthropicError(
      `Dzienny limit wydatków na AI (${cap / USD} USD) jest wyczerpany. Odnowi się o północy — stan w Ustawieniach.`,
      429,
      "ai_budget_limit",
    );
  }
  return { key, hold };
}

async function settle({ key, hold }: { key: string; hold: number }, cost: number): Promise<void> {
  const threshold = dailyLimit() * 0.8;
  const { settled } = await addCounters(key, TTL_SECONDS, { total: cost - hold, settled: cost });
  if (settled >= threshold && settled - cost < threshold) console.warn("[ai-budget] wydano 80% dziennego limitu");
  if (cost > hold) console.error("[ai-budget] koszt wyższy niż rezerwacja — sprawdź cennik", { cost, hold });
}

/** 500/502/504 mogły zostać naliczone; pozostałe błędy to odrzucenie żądania przed pracą modelu. */
const UNKNOWN_COST_STATUS = new Set([500, 502, 504]);

/** Wysyła żądanie do modelu w ramach dziennego limitu. Błędy sieci i limit czasu przechodzą jak z `fetch`. */
export async function sendMessage(
  apiKey: string,
  payload: Record<string, unknown>,
  timeoutMs: number = MAX_TIMEOUT_MS,
): Promise<Response> {
  const body = JSON.stringify(payload);
  let ticket: { key: string; hold: number };
  try {
    ticket = await reserve(payload, body);
  } catch (err) {
    if (err instanceof AnthropicError) throw err;
    console.error("[ai-budget] nie można odczytać licznika — płatne zadanie wstrzymane", err);
    throw new AnthropicError(
      "Nie można sprawdzić dziennego limitu AI — zadanie nie zostało wysłane. Spróbuj ponownie za chwilę.",
      503,
      "ai_budget_unavailable",
    );
  }

  let cost: number | null = null;
  try {
    const res = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body,
      signal: AbortSignal.timeout(Math.min(timeoutMs, MAX_TIMEOUT_MS)),
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.clone().json().catch(() => null);
      cost = usageCost(String(payload.model), data?.usage);
    } else if (!UNKNOWN_COST_STATUS.has(res.status)) {
      cost = 0;
    }
    return res;
  } finally {
    if (cost === null) {
      console.warn("[ai-budget] nieznany koszt wywołania — rezerwacja zostaje do końca dnia");
    } else {
      // Błąd rozliczenia nie może zgubić opłaconej odpowiedzi; rezerwacja i tak jest już odjęta.
      await settle(ticket, cost).catch((err) => console.error("[ai-budget] rozliczenie nieudane — rezerwacja zostaje", err));
    }
  }
}
