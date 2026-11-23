/**
 * Ocena AI dubli — WARSTWA SERWEROWA (D-32, 23.11.2026). Wywoływana WYŁĄCZNIE po stronie
 * serwera: klucz Anthropic nie trafia do przeglądarki.
 *
 * Zasady:
 *  - Oferty pobieramy z Allegro SAMI (`fetchDedupOffers`, `no-store`) — przeglądarka podaje
 *    tylko numery ofert i klucz grupy, nie treść, którą AI miałoby oceniać.
 *  - Model z białej listy (`isAllowedDedupAiModel`), limity grup/ofert — przekroczenie limitu
 *    żądania = odmowa CAŁOŚCI (`DedupAiInputError`), bez cichego obcinania.
 *  - Rozstrzygnięcie pary zapisujemy pod odciskiem danych obu ofert (`pairVerdictKey`) na
 *    30 dni: ponowna ocena tych samych ofert nic nie kosztuje, a serwer przy zamykaniu
 *    (`lib/dedup-apply.ts`) sprawdza przesłankę „ten sam produkt” właśnie tutaj — nie wierzy
 *    przeglądarce. Zmiana tytułu, EAN-u lub karty produktu unieważnia rozstrzygnięcie.
 *  - AI nie nadpisuje twardych różnic reguł (`verdictsFromProducts`).
 */
import crypto from "node:crypto";

import { acceptsTemperature, isAllowedDedupAiModel, thinkingParams } from "@/config/models";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  actualDedupAiCost,
  buildDedupAiUserMessage,
  DEDUP_AI_LIMITS,
  DEDUP_AI_SYSTEM_PROMPT,
  hasAiDecidablePair,
  pairFingerprintSource,
  parseDedupAiResponse,
  verdictsFromProducts,
  type DedupAiGroupRequest,
  type DedupAiGroupResult,
  type DedupAiPairVerdict,
  type DedupAiPromptGroup,
  type DedupAiResponse,
} from "@/lib/dedup-ai";
import { compareOffers, DEFAULT_DEDUP_CONFIG, pairId } from "@/lib/dedup-detect";
import { fetchDedupOffers } from "@/lib/dedup-fetch";
import { readJsonMany, writeJson } from "@/lib/storage";
import type { DedupOfferInput } from "@/types";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
/** Odpowiedź dla 8 grup po 20 ofert z zapasem; myślenie wyłączone (Haiku 5.5 / Sonnet 5.5). */
const MAX_TOKENS = 8000;
const MAX_RETRIES = 3;
const RETRYABLE_STATUS = new Set([500, 502, 503, 529]);
const CALL_CONCURRENCY = 2;
/** Jak długo pamiętamy rozstrzygnięcie pary (s). */
export const DEDUP_AI_VERDICT_TTL_S = 30 * 24 * 3600;
/** Ile kluczy rozstrzygnięć czytamy jednym MGET (D-33). */
const PAIR_READ_CHUNK = 500;

export class DedupAiInputError extends Error {
  status = 400;
  code: string;
  constructor(message: string, code = "bad_request") {
    super(message);
    this.name = "DedupAiInputError";
    this.code = code;
  }
}

export interface StoredPairVerdict {
  relation: "SAME" | "DIFFERENT";
  reason: string;
  model: string;
  at: string;
}

/** Klucz magazynu rozstrzygnięcia pary — odcisk danych OBU ofert (bez dwukropka: nazwa pliku lokalnie). */
export function pairVerdictKey(a: DedupOfferInput, b: DedupOfferInput): string {
  const hash = crypto.createHash("sha256").update(pairFingerprintSource(a, b)).digest("hex");
  return `dedup-ai-pair.${hash.slice(0, 40)}`;
}

/** Zapisane rozstrzygnięcia par (best-effort: błąd magazynu = brak rozstrzygnięć). */
export async function readPairVerdicts(
  pairs: Array<[DedupOfferInput, DedupOfferInput]>,
): Promise<Array<StoredPairVerdict | null>> {
  if (pairs.length === 0) return [];
  try {
    const keys = pairs.map(([a, b]) => pairVerdictKey(a, b));
    // Porcjami: od D-33 zamykanie pyta o KAŻDĄ parę bez twardej różnicy (nie tylko niepewne),
    // więc przy dużej grupie kluczy jest wiele — jedno MGET na kilka tysięcy kluczy to zbędne ryzyko.
    const rows: Array<StoredPairVerdict | null> = [];
    for (let i = 0; i < keys.length; i += PAIR_READ_CHUNK) {
      rows.push(...(await readJsonMany<StoredPairVerdict>(keys.slice(i, i + PAIR_READ_CHUNK))));
    }
    return rows.map((r) => (r && (r.relation === "SAME" || r.relation === "DIFFERENT") ? r : null));
  } catch (err) {
    console.warn(`[dedup-ai] odczyt rozstrzygnięć nieudany: ${err instanceof Error ? err.message : String(err)}`);
    return pairs.map(() => null);
  }
}

function sanitizeGroups(raw: unknown): DedupAiGroupRequest[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new DedupAiInputError("Brak grup do oceny.", "no_groups");
  if (raw.length > DEDUP_AI_LIMITS.maxGroups) {
    throw new DedupAiInputError(
      `Limit: najwyżej ${DEDUP_AI_LIMITS.maxGroups} grup na jedno uruchomienie oceny AI (wskazano ${raw.length}).`,
      "too_many_groups",
    );
  }
  const seenKeys = new Set<string>();
  const groups: DedupAiGroupRequest[] = [];
  for (const g of raw) {
    const key = String((g as { key?: unknown })?.key ?? "").trim().slice(0, 200);
    const ids = Array.isArray((g as { offerIds?: unknown })?.offerIds)
      ? Array.from(
          new Set(((g as { offerIds: unknown[] }).offerIds).map((x) => String(x ?? "").trim()).filter((x) => /^\d{1,20}$/.test(x))),
        )
      : [];
    if (!key || seenKeys.has(key) || ids.length < 2) continue;
    seenKeys.add(key);
    groups.push({ key, offerIds: ids });
  }
  if (groups.length === 0) throw new DedupAiInputError("Brak poprawnych grup do oceny (co najmniej 2 oferty w grupie).", "no_groups");
  const total = new Set(groups.flatMap((g) => (g.offerIds.length <= DEDUP_AI_LIMITS.maxOffersPerGroup ? g.offerIds : []))).size;
  if (total > DEDUP_AI_LIMITS.maxOffersTotal) {
    throw new DedupAiInputError(
      `Limit: najwyżej ${DEDUP_AI_LIMITS.maxOffersTotal} ofert na jedno uruchomienie oceny AI (wskazano ${total}). Wybierz mniej grup.`,
      "too_many_offers",
    );
  }
  return groups;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface CallResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string;
}

async function callModel(apiKey: string, model: string, userMessage: string): Promise<CallResult> {
  const payload = {
    model,
    max_tokens: MAX_TOKENS,
    ...(acceptsTemperature(model) ? { temperature: 0 } : {}),
    ...thinkingParams(model),
    system: DEDUP_AI_SYSTEM_PROMPT,
    messages: [{ role: "user", content: userMessage }],
  };
  let attempt = 0;
  while (true) {
    let res: Response;
    try {
      res = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        body: JSON.stringify(payload),
      });
    } catch {
      if (attempt < MAX_RETRIES) {
        attempt++;
        await sleep(500 * attempt);
        continue;
      }
      throw new AnthropicError("Błąd połączenia z Anthropic API przy ocenie dubli.", 502, "network_error");
    }
    if (res.ok) {
      const data = await res.json();
      const parts: unknown[] = Array.isArray(data?.content) ? data.content : [];
      const text = parts
        .filter((p): p is { type: string; text: string } => (p as { type?: string })?.type === "text" && typeof (p as { text?: unknown }).text === "string")
        .map((p) => p.text)
        .join("\n");
      return {
        text,
        inputTokens: Number(data?.usage?.input_tokens ?? 0),
        outputTokens: Number(data?.usage?.output_tokens ?? 0),
        stopReason: String(data?.stop_reason ?? ""),
      };
    }
    if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES) {
      attempt++;
      await sleep(800 * attempt);
      continue;
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    let detail = res.statusText;
    try {
      const err = await res.json();
      detail = (err as { error?: { message?: string } })?.error?.message || detail;
    } catch {
      // zostaje statusText
    }
    throw new AnthropicError(
      `Błąd Anthropic API (${res.status}) przy ocenie dubli: ${detail}`,
      res.status,
      res.status === 429 ? "rate_limited" : "anthropic_error",
      res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
}

/** Pary niepewne wg reguł (to one wymagają rozstrzygnięcia). */
function unsurePairs(offers: DedupOfferInput[]): Array<[DedupOfferInput, DedupOfferInput]> {
  const out: Array<[DedupOfferInput, DedupOfferInput]> = [];
  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      const r = compareOffers(offers[i], offers[j], DEFAULT_DEDUP_CONFIG);
      if (r.relation === "UNSURE" && r.link) out.push([offers[i], offers[j]]);
    }
  }
  return out;
}

export async function runDedupAi(opts: {
  accountId: string;
  groups: unknown;
  model: unknown;
}): Promise<DedupAiResponse> {
  const model = String(opts.model ?? "").trim();
  if (!isAllowedDedupAiModel(model)) {
    throw new DedupAiInputError("Niedozwolony model do oceny dubli.", "bad_model");
  }
  const requested = sanitizeGroups(opts.groups);
  const results = new Map<string, DedupAiGroupResult>();
  const warnings: string[] = [];

  const sized = requested.filter((g) => {
    if (g.offerIds.length > DEDUP_AI_LIMITS.maxOffersPerGroup) {
      results.set(g.key, {
        key: g.key,
        verdicts: [],
        products: [],
        skipped: `za duża grupa dla AI (${g.offerIds.length} ofert, limit ${DEDUP_AI_LIMITS.maxOffersPerGroup}) — oceń ręcznie`,
      });
      return false;
    }
    return true;
  });

  // Oferty pobieramy sami — z opisem, bez pamięci podręcznej.
  const allIds = Array.from(new Set(sized.flatMap((g) => g.offerIds)));
  const fetched = allIds.length
    ? await fetchDedupOffers({ accountId: opts.accountId, offerIds: allIds, includeDescription: true })
    : { offers: [], errors: [] };
  const byId = new Map(fetched.offers.map((o) => [o.id, o]));

  const toAsk: DedupAiPromptGroup[] = [];
  for (const g of sized) {
    const missing = g.offerIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      results.set(g.key, {
        key: g.key,
        verdicts: [],
        products: [],
        skipped: `nie udało się pobrać ofert ${missing.slice(0, 5).join(", ")} z Allegro — spróbuj ponownie`,
      });
      continue;
    }
    const offers = g.offerIds.map((id) => byId.get(id)!);
    if (!hasAiDecidablePair(offers)) {
      results.set(g.key, { key: g.key, verdicts: [], products: [], skipped: "reguły nie mają tu wątpliwości — nic do oceny" });
      continue;
    }
    // Wszystkie pary niepewne już rozstrzygnięte (te same dane ofert) → bez kosztu.
    const pairs = unsurePairs(offers);
    const stored = await readPairVerdicts(pairs);
    if (stored.length > 0 && stored.every((s) => s !== null)) {
      results.set(g.key, {
        key: g.key,
        verdicts: pairs.map(([a, b], i) => {
          const [x, y] = pairId(a.id, b.id).split("|");
          return { a: x, b: y, relation: stored[i]!.relation, reason: stored[i]!.reason };
        }),
        products: [],
        fromCache: true,
      });
      continue;
    }
    toAsk.push({ key: g.key, offers });
  }

  let inputTokens = 0;
  let outputTokens = 0;
  if (toAsk.length > 0) {
    const apiKey = await resolveApiKey();
    const chunks: DedupAiPromptGroup[][] = [];
    for (let i = 0; i < toAsk.length; i += DEDUP_AI_LIMITS.groupsPerCall) {
      chunks.push(toAsk.slice(i, i + DEDUP_AI_LIMITS.groupsPerCall));
    }
    const state: { fatal: AnthropicError | null } = { fatal: null };
    await runWithConcurrency(chunks, CALL_CONCURRENCY, async (chunk) => {
      const fatal = state.fatal;
      if (fatal) {
        for (const g of chunk) {
          results.set(g.key, { key: g.key, verdicts: [], products: [], skipped: `nie oceniono: ${fatal.message}` });
        }
        return;
      }
      try {
        const call = await callModel(apiKey, model, buildDedupAiUserMessage(chunk));
        inputTokens += call.inputTokens;
        outputTokens += call.outputTokens;
        const parsed = parseDedupAiResponse(call.text, chunk);
        for (const g of chunk) {
          const p = parsed.get(g.key);
          if (!p || "error" in p) {
            const why = p && "error" in p ? p.error : "brak odpowiedzi";
            results.set(g.key, {
              key: g.key,
              verdicts: [],
              products: [],
              skipped: `${why}${call.stopReason === "max_tokens" ? " (odpowiedź obcięta)" : ""} — grupa nieoceniona`,
            });
            continue;
          }
          const verdicts = verdictsFromProducts(p.products, g.offers);
          results.set(g.key, { key: g.key, verdicts, products: p.products });
          await storeVerdicts(verdicts, g.offers, model, warnings);
        }
      } catch (err) {
        const e =
          err instanceof AnthropicError
            ? err
            : new AnthropicError(err instanceof Error ? err.message : "Nieoczekiwany błąd oceny AI.", 500, "anthropic_error");
        // Brak klucza / limit / odmowa dostępu — dalsze wywołania też by nie przeszły.
        if (e.status === 401 || e.status === 403 || e.status === 429 || e.code === "missing_api_key") state.fatal = e;
        for (const g of chunk) {
          results.set(g.key, { key: g.key, verdicts: [], products: [], skipped: `nie oceniono: ${e.message}` });
        }
      }
    });
    if (state.fatal && Array.from(results.values()).every((r) => r.skipped)) throw state.fatal;
  }

  const costUsd = actualDedupAiCost(model, inputTokens, outputTokens);
  const groups = requested.map(
    (g) => results.get(g.key) ?? { key: g.key, verdicts: [], products: [], skipped: "nie oceniono" },
  );
  console.info(
    `[dedup-ai] konto ${opts.accountId}: grup ${requested.length}, do AI ${toAsk.length}, ` +
      `tokeny ${inputTokens}/${outputTokens}, koszt $${costUsd.toFixed(4)}, model ${model}`,
  );
  return {
    groups,
    model,
    inputTokens,
    outputTokens,
    costUsd,
    fetchErrors: fetched.errors.map((e) => ({ offerId: e.offerId, message: e.message })),
    warnings,
  };
}

async function storeVerdicts(
  verdicts: DedupAiPairVerdict[],
  offers: DedupOfferInput[],
  model: string,
  warnings: string[],
): Promise<void> {
  const byId = new Map(offers.map((o) => [o.id, o]));
  const at = new Date().toISOString();
  for (const v of verdicts) {
    const a = byId.get(v.a);
    const b = byId.get(v.b);
    if (!a || !b) continue;
    try {
      const row: StoredPairVerdict = { relation: v.relation, reason: v.reason, model, at };
      await writeJson(pairVerdictKey(a, b), row, DEDUP_AI_VERDICT_TTL_S);
    } catch (err) {
      const msg = "Nie udało się zapisać części rozstrzygnięć AI — zamknięcie tych ofert będzie wymagało zgody na niepewne.";
      if (!warnings.includes(msg)) warnings.push(msg);
      console.warn(`[dedup-ai] zapis rozstrzygnięcia nieudany: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
