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
  DEDUP_AI_VERIFY_LIMITS,
  DEDUP_AI_VERIFY_SYSTEM_PROMPT,
  hasAiDecidablePair,
  legacyPairFingerprintSource,
  liveStateOf,
  pairFingerprintSource,
  parseDedupAiResponse,
  verdictsFromProducts,
  verifyGroupFingerprintSource,
  verifyOutcomeFromProducts,
  type DedupAiGroupRequest,
  type DedupAiGroupResult,
  type DedupAiPairVerdict,
  type DedupAiProduct,
  type DedupAiPromptGroup,
  type DedupAiResponse,
  type DedupAiVerifyGroupResult,
  type DedupAiVerifyOfferState,
  type DedupAiVerifyResponse,
} from "@/lib/dedup-ai";
import { compareOffers, DEFAULT_DEDUP_CONFIG, pairId } from "@/lib/dedup-detect";
import { fetchDedupOffers, RATE_LIMITED_CODE } from "@/lib/dedup-fetch";
import { deleteKeys, readJsonMany, writeJson } from "@/lib/storage";
import type { DedupOfferInput } from "@/types";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
/** Odpowiedź dla 8 grup po 20 ofert z zapasem; myślenie wyłączone (Haiku 5.5 / Sonnet 5.5). */
const MAX_TOKENS = 8000;
const MAX_RETRIES = 3;
const RETRYABLE_STATUS = new Set([500, 502, 503, 529]);
const CALL_CONCURRENCY = 2;
/**
 * Audyt 07.12 (D8): budżet czasu `/api/dedup/ai` pod `maxDuration = 300` (jak w weryfikacji) — po nim
 * kolejnych wywołań modelu nie zaczynamy, grupy wracają „nie podjęto próby”. Bez niego 40 grup na Sonnecie
 * mogło przekroczyć limit funkcji: opłacone wywołania, a w przeglądarce koszt 0 i brak wyniku.
 */
const AI_TIME_BUDGET_MS = 230_000;
/** Limit jednego wywołania modelu (s × 1000) — zawieszone połączenie nie zjada całego budżetu. */
const CALL_TIMEOUT_MS = 90_000;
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

/** Klucz sprzed audytu 07.12 (odcisk bez opisu i sygnatury) — czytany przejściowo, patrz `readPairVerdictsChecked`. */
export function legacyPairVerdictKey(a: DedupOfferInput, b: DedupOfferInput): string {
  const hash = crypto.createHash("sha256").update(legacyPairFingerprintSource(a, b)).digest("hex");
  return `dedup-ai-pair.${hash.slice(0, 40)}`;
}

/** Zapisane rozstrzygnięcia par (best-effort: błąd magazynu = brak rozstrzygnięć). */
export async function readPairVerdicts(
  pairs: Array<[DedupOfferInput, DedupOfferInput]>,
): Promise<Array<StoredPairVerdict | null>> {
  return (await readPairVerdictsChecked(pairs)).rows;
}

/**
 * Jak `readPairVerdicts`, ale mówi, czy odczyt się udał (audyt 07.12, D4). Zamykanie (END) nie może
 * brać „brak rozstrzygnięcia” z awarii magazynu za „AI nie sprzeciwia się” — sprzeciw AI („inny
 * produkt”) przepadłby po cichu i oferta zostałaby zamknięta wbrew D-33.
 */
export async function readPairVerdictsChecked(
  pairs: Array<[DedupOfferInput, DedupOfferInput]>,
): Promise<{ ok: boolean; rows: Array<StoredPairVerdict | null> }> {
  if (pairs.length === 0) return { ok: true, rows: [] };
  try {
    // Audyt 07.12 (D3): odcisk obejmuje opis i sygnaturę. Przez okres TTL czytamy też klucz sprzed zmiany —
    // ale tylko jego „inny produkt” (sprzeciw nie może przepaść przez zmianę odcisku); dawny „ten sam”
    // nie wie o opisie, więc nie liczy się (para wraca do „niepewne”, ocena AI od nowa).
    const keys = pairs.flatMap(([a, b]) => [pairVerdictKey(a, b), legacyPairVerdictKey(a, b)]);
    // Porcjami: od D-33 zamykanie pyta o KAŻDĄ parę bez twardej różnicy (nie tylko niepewne),
    // więc przy dużej grupie kluczy jest wiele — jedno MGET na kilka tysięcy kluczy to zbędne ryzyko.
    const rows: Array<StoredPairVerdict | null> = [];
    for (let i = 0; i < keys.length; i += PAIR_READ_CHUNK) {
      rows.push(...(await readJsonMany<StoredPairVerdict>(keys.slice(i, i + PAIR_READ_CHUNK))));
    }
    const valid = (r: StoredPairVerdict | null | undefined) => (r && (r.relation === "SAME" || r.relation === "DIFFERENT") ? r : null);
    return {
      ok: true,
      rows: pairs.map((_, i) => {
        const current = valid(rows[2 * i]);
        if (current) return current;
        const legacy = valid(rows[2 * i + 1]);
        return legacy && legacy.relation === "DIFFERENT" ? legacy : null;
      }),
    };
  } catch (err) {
    console.warn(`[dedup-ai] odczyt rozstrzygnięć nieudany: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, rows: pairs.map(() => null) };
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

async function callModel(
  apiKey: string,
  model: string,
  userMessage: string,
  system: string = DEDUP_AI_SYSTEM_PROMPT,
  deadline: number = Date.now() + AI_TIME_BUDGET_MS + CALL_TIMEOUT_MS,
): Promise<CallResult> {
  const payload = {
    model,
    max_tokens: MAX_TOKENS,
    ...(acceptsTemperature(model) ? { temperature: 0 } : {}),
    ...thinkingParams(model),
    system,
    messages: [{ role: "user", content: userMessage }],
  };
  let attempt = 0;
  while (true) {
    let res: Response;
    const left = deadline - Date.now();
    if (left < 5_000) {
      throw new AnthropicError("Model nie odpowiedział w limicie czasu żądania (wywołanie mogło zostać naliczone).", 504, "timeout");
    }
    try {
      res = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)),
      });
    } catch {
      if (attempt < MAX_RETRIES && deadline - Date.now() >= 5_000) {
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
    throw new DedupAiInputError("Niedozwolony model do oceny dubli.", "model_not_allowed");
  }
  const requested = sanitizeGroups(opts.groups);
  const startedAt = Date.now();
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
    // Wszystkie pary niepewne już rozstrzygnięte (te same dane ofert) TYM SAMYM modelem → bez kosztu.
    // Audyt 07.12 (D3): wybór innego modelu („dla pewności” Sonnet) to nowa ocena, nie werdykt Haiku z pamięci.
    const pairs = unsurePairs(offers);
    const stored = await readPairVerdicts(pairs);
    if (stored.length > 0 && stored.every((s) => s !== null && s.model === model)) {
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
      if (fatal || Date.now() - startedAt > AI_TIME_BUDGET_MS) {
        const why = fatal ? `nie oceniono: ${fatal.message}` : "nie podjęto próby (limit czasu żądania) — uruchom ocenę ponownie";
        for (const g of chunk) {
          results.set(g.key, { key: g.key, verdicts: [], products: [], skipped: why });
        }
        return;
      }
      try {
        const call = await callModel(
          apiKey,
          model,
          buildDedupAiUserMessage(chunk),
          DEDUP_AI_SYSTEM_PROMPT,
          startedAt + AI_TIME_BUDGET_MS + CALL_TIMEOUT_MS / 2,
        );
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
  // Audyt 07.12 (D3): ponowna ocena bez wysokiej pewności dla pary niepewnej kasuje jej stary werdykt —
  // inaczej zamykanie dalej korzystałoby z dawnego „ten sam”, którego model już nie potwierdza.
  const decided = new Set(verdicts.map((v) => pairId(v.a, v.b)));
  const stale = unsurePairs(offers)
    .filter(([a, b]) => !decided.has(pairId(a.id, b.id)))
    .flatMap(([a, b]) => [pairVerdictKey(a, b), legacyPairVerdictKey(a, b)]);
  if (stale.length > 0) {
    try {
      await deleteKeys(stale);
    } catch (err) {
      const msg = "Nie udało się usunąć części starych rozstrzygnięć AI — sprawdź grupy przed zamknięciem.";
      if (!warnings.includes(msg)) warnings.push(msg);
      console.warn(`[dedup-ai] usunięcie starych rozstrzygnięć nieudane: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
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

// ---- Weryfikacja AI wszystkich dubli (03.12.2026) ------------------------------------------
//
// Prośba 03.12: AI ma sprawdzić WSZYSTKIE grupy „Pewne duble” i „Do weryfikacji”, a zamknięte
// oferty mają zaktualizować sekcję. Kolejność na serwerze:
//  1. świeży odczyt KAŻDEJ oferty z Allegro (`no-store`) — to on rozstrzyga „zamknięta / nie istnieje”
//     (model nie ma dostępu do konta, zgadywanie stanu = udawanie wyniku);
//  2. grupy z najwyżej jedną aktywną ofertą → „to już nie jest dubel”, bez kosztu AI;
//  3. pozostałe → model dzieli AKTYWNE oferty na produkty (wszystkie grupy, nie tylko niepewne);
//     rozstrzygnięcia par zapisujemy jak przy „Oceń niepewne przez AI” (serwer używa ich przy END),
//     a podział grupy pamiętamy 30 dni pod odciskiem (model + dane ofert) — powtórka nic nie kosztuje.
// Nic w Allegro nie zmieniamy.

/** Jak długo pamiętamy podział grupy z weryfikacji (s). */
const VERIFY_GROUP_TTL_S = 30 * 24 * 3600;
/** Budżet czasu żądania pod `maxDuration = 300` — po nim kolejnych wywołań modelu nie zaczynamy. */
const VERIFY_TIME_BUDGET_MS = 230_000;

interface StoredVerifyGroup {
  products: DedupAiProduct[];
  model: string;
  at: string;
}

export function verifyGroupKey(model: string, offers: DedupOfferInput[]): string {
  const hash = crypto.createHash("sha256").update(verifyGroupFingerprintSource(model, offers)).digest("hex");
  return `dedup-ai-verify.${hash.slice(0, 40)}`;
}

async function readVerifyGroup(key: string): Promise<StoredVerifyGroup | null> {
  try {
    const [row] = await readJsonMany<StoredVerifyGroup>([key]);
    return row && Array.isArray(row.products) && row.products.length > 0 ? row : null;
  } catch (err) {
    console.warn(`[dedup-ai-verify] odczyt pamięci nieudany: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function sanitizeVerifyInput(rawGroups: unknown, rawRecheck: unknown): { groups: DedupAiGroupRequest[]; recheckIds: string[] } {
  const groupsIn = Array.isArray(rawGroups) ? rawGroups : [];
  if (groupsIn.length > DEDUP_AI_VERIFY_LIMITS.maxGroups) {
    throw new DedupAiInputError(
      `Limit: najwyżej ${DEDUP_AI_VERIFY_LIMITS.maxGroups} grup na jedno żądanie weryfikacji (wskazano ${groupsIn.length}).`,
      "too_many_groups",
    );
  }
  const seenKeys = new Set<string>();
  const groups: DedupAiGroupRequest[] = [];
  for (const g of groupsIn) {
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
  const recheckIds = Array.isArray(rawRecheck)
    ? Array.from(new Set(rawRecheck.map((x) => String(x ?? "").trim()).filter((x) => /^\d{1,20}$/.test(x))))
    : [];
  if (groups.length === 0 && recheckIds.length === 0) {
    throw new DedupAiInputError("Brak grup ani ofert do weryfikacji.", "no_groups");
  }
  const total = new Set([...groups.flatMap((g) => g.offerIds), ...recheckIds]).size;
  if (total > DEDUP_AI_VERIFY_LIMITS.maxOffersTotal) {
    throw new DedupAiInputError(
      `Limit: najwyżej ${DEDUP_AI_VERIFY_LIMITS.maxOffersTotal} ofert na jedno żądanie weryfikacji (wskazano ${total}). Podziel na porcje.`,
      "too_many_offers",
    );
  }
  return { groups, recheckIds };
}

export async function runDedupAiVerify(opts: {
  accountId: string;
  groups: unknown;
  recheckIds?: unknown;
  model: unknown;
}): Promise<DedupAiVerifyResponse> {
  const startedAt = Date.now();
  const model = String(opts.model ?? "").trim();
  if (!isAllowedDedupAiModel(model)) {
    throw new DedupAiInputError("Niedozwolony model do weryfikacji dubli.", "model_not_allowed");
  }
  const { groups, recheckIds } = sanitizeVerifyInput(opts.groups, opts.recheckIds);
  const warnings: string[] = [];

  // 1. Świeży odczyt — z opisem (sygnały zestawu w raporcie i treść dla modelu), bez pamięci podręcznej.
  const allIds = Array.from(new Set([...groups.flatMap((g) => g.offerIds), ...recheckIds]));
  const fetched = await fetchDedupOffers({ accountId: opts.accountId, offerIds: allIds, includeDescription: true });
  const rateLimited = fetched.errors.length > 0 && fetched.errors.every((e) => e.code === RATE_LIMITED_CODE);
  const byId = new Map(fetched.offers.map((o) => [o.id, o]));
  const errById = new Map(fetched.errors.map((e) => [e.offerId, e]));
  const stateOf = (id: string): DedupAiVerifyOfferState => liveStateOf(id, byId.get(id), errById.get(id));

  const results = new Map<string, DedupAiVerifyGroupResult>();
  const toAsk: Array<DedupAiPromptGroup & { cacheKey: string }> = [];
  const skip = (
    key: string,
    states: DedupAiVerifyOfferState[],
    outcome: "ZAMKNIETE" | "NIEOCENIONE",
    skipped: string,
  ) => results.set(key, { key, verdicts: [], products: [], states, outcome, skipped });

  for (const g of groups) {
    const states = g.offerIds.map(stateOf);
    const active = states.filter((s) => s.state === "aktywna").map((s) => byId.get(s.offerId)!);
    const unread = states.filter((s) => s.state === "nieodczytana");
    if (unread.length > 0) {
      skip(
        g.key,
        states,
        "NIEOCENIONE",
        rateLimited
          ? "Allegro chwilowo ograniczyło liczbę zapytań — grupa do ponownej weryfikacji"
          : `nie udało się odczytać ofert ${unread.slice(0, 5).map((s) => s.offerId).join(", ")} z Allegro — spróbuj ponownie`,
      );
      continue;
    }
    if (active.length < 2) {
      skip(
        g.key,
        states,
        "ZAMKNIETE",
        active.length === 1
          ? "w Allegro aktywna została tylko jedna oferta — to już nie jest dubel"
          : "w Allegro nie ma już aktywnej oferty z tej grupy",
      );
      continue;
    }
    if (active.length > DEDUP_AI_LIMITS.maxOffersPerGroup) {
      skip(
        g.key,
        states,
        "NIEOCENIONE",
        `za duża grupa dla AI (${active.length} aktywnych ofert, limit ${DEDUP_AI_LIMITS.maxOffersPerGroup}) — stan ofert odświeżony, produkty oceń ręcznie`,
      );
      continue;
    }
    const cacheKey = verifyGroupKey(model, active);
    const stored = await readVerifyGroup(cacheKey);
    if (stored) {
      results.set(g.key, {
        key: g.key,
        verdicts: verdictsFromProducts(stored.products, active),
        products: stored.products,
        states,
        outcome: verifyOutcomeFromProducts(stored.products),
        fromCache: true,
      });
      continue;
    }
    toAsk.push({ key: g.key, offers: active, cacheKey });
  }

  // 2. Model — porcjami po kilka grup, dwa wywołania naraz, w budżecie czasu żądania.
  let inputTokens = 0;
  let outputTokens = 0;
  let aiCalls = 0;
  if (toAsk.length > 0) {
    const apiKey = await resolveApiKey();
    const chunks: Array<typeof toAsk> = [];
    for (let i = 0; i < toAsk.length; i += DEDUP_AI_LIMITS.groupsPerCall) {
      chunks.push(toAsk.slice(i, i + DEDUP_AI_LIMITS.groupsPerCall));
    }
    const statesFor = (g: DedupAiPromptGroup) =>
      (groups.find((x) => x.key === g.key)?.offerIds ?? []).map(stateOf);
    const state: { fatal: AnthropicError | null } = { fatal: null };
    await runWithConcurrency(chunks, CALL_CONCURRENCY, async (chunk) => {
      const fatal = state.fatal;
      if (fatal || Date.now() - startedAt > VERIFY_TIME_BUDGET_MS) {
        const why = fatal ? `nie oceniono: ${fatal.message}` : "nie podjęto próby (limit czasu żądania) — uruchom weryfikację ponownie";
        for (const g of chunk) skip(g.key, statesFor(g), "NIEOCENIONE", why);
        return;
      }
      try {
        aiCalls += 1;
        const call = await callModel(
          apiKey,
          model,
          buildDedupAiUserMessage(chunk),
          DEDUP_AI_VERIFY_SYSTEM_PROMPT,
          startedAt + VERIFY_TIME_BUDGET_MS + CALL_TIMEOUT_MS / 2,
        );
        inputTokens += call.inputTokens;
        outputTokens += call.outputTokens;
        const parsed = parseDedupAiResponse(call.text, chunk);
        for (const g of chunk) {
          const p = parsed.get(g.key);
          if (!p || "error" in p) {
            const why = p && "error" in p ? p.error : "brak odpowiedzi";
            skip(
              g.key,
              statesFor(g),
              "NIEOCENIONE",
              `${why}${call.stopReason === "max_tokens" ? " (odpowiedź obcięta)" : ""} — grupa nieoceniona`,
            );
            continue;
          }
          const verdicts = verdictsFromProducts(p.products, g.offers);
          results.set(g.key, {
            key: g.key,
            verdicts,
            products: p.products,
            states: statesFor(g),
            outcome: verifyOutcomeFromProducts(p.products),
          });
          await storeVerdicts(verdicts, g.offers, model, warnings);
          try {
            const row: StoredVerifyGroup = { products: p.products, model, at: new Date().toISOString() };
            await writeJson(g.cacheKey, row, VERIFY_GROUP_TTL_S);
          } catch (err) {
            // Best-effort: bez pamięci powtórka po prostu znów zapyta model.
            console.warn(`[dedup-ai-verify] zapis pamięci nieudany: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        const e =
          err instanceof AnthropicError
            ? err
            : new AnthropicError(err instanceof Error ? err.message : "Nieoczekiwany błąd weryfikacji AI.", 500, "anthropic_error");
        if (e.status === 401 || e.status === 403 || e.status === 429 || e.code === "missing_api_key") state.fatal = e;
        for (const g of chunk) skip(g.key, statesFor(g), "NIEOCENIONE", `nie oceniono: ${e.message}`);
      }
    });
    // Żadna grupa nie dostała oceny, a przyczyną jest klucz/limit — zwracamy błąd całości
    // (ale tylko gdy nie mamy też czego zaktualizować ze świeżego odczytu).
    if (
      state.fatal &&
      fetched.offers.length === 0 &&
      Array.from(results.values()).every((r) => r.outcome === "NIEOCENIONE")
    ) {
      throw state.fatal;
    }
  }

  const costUsd = actualDedupAiCost(model, inputTokens, outputTokens);
  const out = groups.map(
    (g) =>
      results.get(g.key) ?? {
        key: g.key,
        verdicts: [],
        products: [],
        states: g.offerIds.map(stateOf),
        outcome: "NIEOCENIONE" as const,
        skipped: "nie oceniono",
      },
  );
  const count = (o: string) => out.filter((r) => r.outcome === o).length;
  const closedOffers = new Set(
    out.flatMap((r) => r.states.filter((s) => s.state === "zamknieta" || s.state === "brak").map((s) => s.offerId)),
  ).size;
  console.info(
    `[dedup-ai-verify] konto ${opts.accountId}: grup ${groups.length} (dubel ${count("DUBEL")}, różne ${count("ROZNE")}, ` +
      `zamknięte ${count("ZAMKNIETE")}, niepewne ${count("NIEPEWNE")}, nieocenione ${count("NIEOCENIONE")}), ` +
      `ofert zamkniętych/brak ${closedOffers}, ponownie sprawdzanych ${recheckIds.length}, wywołań ${aiCalls}, ` +
      `tokeny ${inputTokens}/${outputTokens}, koszt $${costUsd.toFixed(4)}, model ${model}` +
      (rateLimited ? ", LIMIT ALLEGRO" : ""),
  );
  return {
    groups: out,
    offers: fetched.offers,
    rechecked: recheckIds.map(stateOf),
    model,
    inputTokens,
    outputTokens,
    costUsd,
    aiCalls,
    rateLimited,
    warnings,
  };
}
