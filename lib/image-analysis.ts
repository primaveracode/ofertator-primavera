/**
 * Analiza wizualna zdjęć ofert — WYWOŁYWANA WYŁĄCZNIE PO STRONIE SERWERA.
 *
 * Ten moduł odpowiada za KONTAKT Z MODELEM: budowę żądania, ponowienia, cache
 * i telemetrię. Reguły oceny i walidacja odpowiedzi mieszkają w CZYSTYM module
 * `lib/image-ruleset.ts`, który jest pokryty testami bez sieci i bez klucza API.
 *
 * ===========================================================================
 * CO ZMIENIŁO SIĘ W RULESET v3 (2026-09-21) — i czego nie wolno cofnąć
 * ===========================================================================
 * 1. 🔴 ODPOWIEDŹ NIEZGODNA Z KONTRAKTEM JEST ODRZUCANA, NIE RATOWANA.
 *    Poprzednia wersja miała w parserze `: "OK"` jako gałąź domyślną, więc
 *    nierozpoznana klasyfikacja cicho stawała się „zdjęcie czyste". Zaśmiecone
 *    zdjęcie znikało z raportu bez błędu. Teraz odpowiedź jest ponawiana
 *    z korektą, a po drugiej porażce zdjęcie dostaje `ANALYSIS_FAILED`.
 * 2. 🔴 PROMPT SYSTEMOWY JEST STAŁY CO DO BAJTU. Czułość i lista kryteriów
 *    wyszły z promptu do lokalnego filtru, a pozycja zdjęcia do wiadomości
 *    użytkownika. Bez tego prompt caching nie ma czego trafiać.
 * 3. 🔴 KLUCZ CACHE ZAWIERA KLASĘ POZYCJI. Kategorie `MAIN_*` zależą od tego,
 *    czy zdjęcie jest miniaturką, więc ten sam plik ma prawo dostać dwa różne
 *    werdykty. Klucz bez pozycji podałby werdykt oferty, która trafiła pierwsza.
 * 4. `UNCERTAIN` to NIE naruszenie. Nie wolno go liczyć do naruszeń ani
 *    zaznaczać do usunięcia.
 */
import { createHash } from "node:crypto";

import {
  DEFAULT_VISION_MODEL_ID,
  isAllowedVisionModel,
  thinkingParams,
} from "@/config/models";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  buildInfographicSystemPrompt,
  buildInfographicUserInstruction,
  infographicImageLabel,
  infographicMaxTokens,
  INFOGRAPHIC_DEFAULT_MODEL,
  INFOGRAPHIC_IMAGE_PX,
  INFOGRAPHIC_IMAGES_PER_CALL,
  INFOGRAPHIC_RULESET_VERSION,
  parseInfographicAnswer,
  resizedAllegroImageUrl,
} from "@/lib/image-infographic";
import {
  applyDetectionFilter,
  buildSystemPrompt,
  buildUserInstruction,
  coversAllCategories,
  enabledCategoriesFrom,
  parseAssessments,
  positionClassFor,
  RULESET_VERSION,
  type PhotoAssessment,
  type ViolationCategory,
} from "@/lib/image-ruleset";
import { deleteKey, readJson, readJsonMany, withLock, writeJsonMany } from "@/lib/storage";
import type { AnalysisMode, AnalysisSettings, AnalyzedImage } from "@/types";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

/** Model wizualny używany do klasyfikacji zdjęć (gdy UI nie wskaże innego). */
export const DEFAULT_VISION_MODEL = DEFAULT_VISION_MODEL_ID;

/**
 * Zwraca model do użycia: wskazany przez UI, o ile jest na białej liście.
 * Walidacja po stronie serwera — nie ufamy identyfikatorowi z przeglądarki
 * (inaczej dałoby się wymusić dowolny, np. bardzo drogi model).
 */
function resolveVisionModel(settings: AnalysisSettings): string {
  const requested = settings.model?.trim();
  if (requested && isAllowedVisionModel(requested)) return requested;
  // Tryb infografik ma własny, tańszy model domyślny.
  return settings.mode === "infographic"
    ? INFOGRAPHIC_DEFAULT_MODEL
    : DEFAULT_VISION_MODEL;
}

const MAX_RETRIES = 3;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 529]);

/**
 * Limit czasu JEDNEGO żądania do Anthropic. Bez niego zawieszone połączenie
 * trzymało funkcję do `maxDuration`, a cała oferta ginęła bez raportu.
 */
const ANTHROPIC_TIMEOUT_MS = 90_000;

/**
 * Odmowa dotycząca CAŁEGO KONTA API (nie zdjęcia): zły klucz, brak środków,
 * brak przypisania do workspace'u, brak uprawnień. Taki błąd powtórzy się dla
 * każdej z tysięcy ofert — przebieg ma się zatrzymać jednym komunikatem,
 * zamiast przemielić konto na „bez oceny".
 */
export function isAnthropicAccountProblem(status: number, detail: string): boolean {
  if (status === 401 || status === 403) return true;
  return /credit balance|billing|anthropic-workspace-id|invalid x-api-key|api key/i.test(detail);
}

/** Odmowę konta przepuszczamy przez wszystkie `catch` ocen — ma zatrzymać przebieg. */
function rethrowAccountProblem(err: unknown): void {
  if (err instanceof AnthropicError && err.code === "anthropic_account") throw err;
}
/** Allegro/Anthropic lubią spokój — kilka równoległych zapytań, nie kilkadziesiąt. */
export const VISION_CONCURRENCY = 4;

/**
 * Ile razy wolno poprosić model o poprawienie odpowiedzi niezgodnej z kontraktem.
 * Dwie próby łącznie — potem `ANALYSIS_FAILED`. Zgodnie ze zleceniem: „po drugim
 * niepowodzeniu → ANALYSIS_FAILED, nigdy domyślne »czyste«".
 */
const CONTRACT_ATTEMPTS = 2;

/**
 * Cache ocen: JEDEN KLUCZ NA ZDJĘCIE (`img-cls.{skrót}`), TTL 180 dni — ten sam
 * wzorzec co „Poprawa miniatur" (`thumb-cls.*`).
 *
 * Naprawa Z-09 (`ANALIZA-ZASMIECONE.md`, audyt 07.10.2026): do tej pory cały cache
 * był jednym kluczem (`image-analysis-cache`) z limitem 5000 wpisów — konto z 2000
 * ofert (~12 000 zdjęć) się nie mieściło, eksmisja kasowała opłacone wyniki, a cały
 * obiekt był czytany i zapisywany przy każdej ofercie. Upstash przyjmuje najwyżej
 * 1 MB w jednym żądaniu, a nieudany zapis cache jest celowo cichy — po przekroczeniu
 * progu cache przestałby przybywać i powtórki znów by kosztowały.
 */
const ENTRY_PREFIX = "img-cls.";
const CACHE_TTL_SECONDS = 180 * 24 * 3600;
/** Stary, wspólny klucz — przenoszony jednorazowo do kluczy per zdjęcie, potem usuwany. */
const LEGACY_CACHE_KEY = "image-analysis-cache";
/** Paczka zapisu przy przenoszeniu (jedno żądanie pipeline Upstash — daleko od limitu 1 MB). */
const MIGRATION_CHUNK = 200;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Bezpieczna liczba z odpowiedzi API — brak pola nie może dać NaN w liczniku. */
function numberOr0(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// ---- Cache ------------------------------------------------------------------

/** Zapamiętany werdykt modelu — PRZED nałożeniem filtru czułości i kryteriów. */
interface CachedVerdict {
  verdict: PhotoAssessment["verdict"];
  categories: ViolationCategory[];
  confidence: number;
  evidence: string;
}

interface CacheShape {
  entries: Record<string, { c: CachedVerdict; t: number }>;
}

/**
 * Klucz wpisu cache.
 *
 * 🔴 CO WCHODZI I DLACZEGO:
 *  - `RULESET_VERSION` — inne reguły to inna ocena tego samego zdjęcia,
 *  - URL — identyfikuje plik (etap 3 zastąpi to skrótem TREŚCI, bo ten sam
 *    plik wgrany drugi raz dostaje od Allegro nowy adres i jest opłacany
 *    dwa razy),
 *  - model — różne modele oceniają inaczej,
 *  - KLASA POZYCJI — bo kategorie `MAIN_*` obowiązują wyłącznie miniaturkę.
 *
 * 🔴 CO ŚWIADOMIE NIE WCHODZI: czułość wykrywania i lista włączonych kryteriów.
 * Wcześniej wchodziły, przez co jedno zdjęcie miało do 192 kluczy (3 czułości
 * × 64 kombinacje kryteriów), a przestawienie suwaka w ustawieniach kasowało
 * cały cache i kazało kupić skan od nowa. Teraz model zawsze ocenia pełnym
 * zestawem kategorii, a ustawienia filtrują wynik lokalnie i za darmo.
 */
function cacheKeyFor(
  url: string,
  settings: AnalysisSettings,
  isMainPhoto: boolean,
): string {
  const model = resolveVisionModel(settings);
  const position = positionClassFor(isMainPhoto);
  return createHash("sha256")
    .update(`r${RULESET_VERSION}|${url}|${model}|${position}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Klucz cache trybu infografik. Osobny prefiks („i" zamiast „r"), bo werdykt
 * „brak infografiki" NIE znaczy „zgodne z pełnym regulaminem" — wyniki trybów
 * nie mogą się wzajemnie podmieniać. Bez klasy pozycji: tryb nie ma reguł
 * zależnych od miniaturki. Rozmiar zdjęcia w kluczu: werdykt z 512 px nie jest
 * werdyktem z oryginału.
 */
function infographicCacheKey(url: string, model: string): string {
  return createHash("sha256")
    .update(`i${INFOGRAPHIC_RULESET_VERSION}|${url}|${model}|${INFOGRAPHIC_IMAGE_PX}`)
    .digest("hex")
    .slice(0, 32);
}

/** Ten proces już przeniósł (albo sprawdził) stary cache — nie czytamy go przy każdej ofercie. */
let legacyMigrated = false;

type CacheEntry = CacheShape["entries"][string];

function isCacheEntry(v: unknown): v is CacheEntry {
  return !!v && typeof v === "object" && !!(v as CacheEntry).c && typeof (v as CacheEntry).c === "object";
}

/**
 * Jednorazowe przeniesienie starego wspólnego cache do kluczy per zdjęcie —
 * opłacone oceny nie przepadają. Pod blokadą (dwie instancje nie przenoszą naraz;
 * gdyby jednak — operacja jest idempotentna). Wpisów, które już istnieją pod
 * nowym kluczem, nie nadpisujemy. Stary klucz usuwamy dopiero po udanym zapisie.
 */
async function migrateLegacyCache(): Promise<void> {
  if (legacyMigrated) return;
  await withLock(LEGACY_CACHE_KEY, async () => {
    const legacy = await readJson<CacheShape>(LEGACY_CACHE_KEY);
    if (!legacy) return;
    const entries = Object.entries(legacy.entries ?? {}).filter(([, v]) => isCacheEntry(v));
    for (let i = 0; i < entries.length; i += MIGRATION_CHUNK) {
      const chunk = entries.slice(i, i + MIGRATION_CHUNK);
      const existing = await readJsonMany<unknown>(chunk.map(([k]) => ENTRY_PREFIX + k));
      await writeJsonMany(
        chunk.filter((_, j) => !existing[j]).map(([k, v]) => ({ key: ENTRY_PREFIX + k, value: v })),
        CACHE_TTL_SECONDS,
      );
    }
    await deleteKey(LEGACY_CACHE_KEY);
    console.log("[image-analysis] cache przeniesiony na klucze per zdjęcie", { wpisy: entries.length });
  });
  legacyMigrated = true;
}

/**
 * Wpisy cache dla podanych kluczy (tylko te — nie cały cache). Cache jest
 * optymalizacją: awaria odczytu = brak trafień, analiza działa dalej.
 */
async function readCache(keys: string[]): Promise<CacheShape> {
  let legacy: CacheShape["entries"] | null = null;
  try {
    await migrateLegacyCache();
  } catch (err) {
    console.error("[image-analysis] przeniesienie starego cache nie powiodło się — czytam go wprost", err);
    try {
      legacy = (await readJson<CacheShape>(LEGACY_CACHE_KEY))?.entries ?? null;
    } catch {
      legacy = null;
    }
  }
  const unique = Array.from(new Set(keys));
  const entries: CacheShape["entries"] = {};
  let found: unknown[] = unique.map(() => null);
  try {
    found = await readJsonMany<unknown>(unique.map((k) => ENTRY_PREFIX + k));
  } catch {
    // brak trafień — płacimy, ale działamy
  }
  unique.forEach((k, i) => {
    const v = isCacheEntry(found[i]) ? found[i] : legacy?.[k];
    if (isCacheEntry(v)) entries[k] = v;
  });
  return { entries };
}

/**
 * Zapis NOWYCH wyników — każdy pod własnym kluczem. Bez blokady i bez
 * read-modify-write: równoległe paczki piszą różne klucze, więc nie nadpisują
 * sobie wyników (to była pułapka wspólnego klucza — patrz historia w gicie).
 */
async function mergeIntoCache(freshEntries: CacheShape["entries"]): Promise<void> {
  await writeJsonMany(
    Object.entries(freshEntries).map(([k, v]) => ({ key: ENTRY_PREFIX + k, value: v })),
    CACHE_TTL_SECONDS,
  );
}

/**
 * Zapis JEDNEJ porcji wyników od razu po ocenie (audyt 10.11, M21). Wcześniej cały zapis szedł
 * po ostatnim zdjęciu oferty — funkcja ucięta na limicie czasu gubiła opłacone oceny i następne
 * podejście płaciło za nie drugi raz. Cache jest optymalizacją: brak zapisu nie wywraca analizy.
 */
async function saveVerdictsNow(entries: CacheShape["entries"]): Promise<void> {
  if (Object.keys(entries).length === 0) return;
  try {
    await mergeIntoCache(entries);
  } catch {
    // Cache jest optymalizacją — brak zapisu nie może wywrócić analizy.
  }
}

/**
 * Oceny w toku w TYM procesie, po kluczu cache (audyt 10.11, L36). Oferty analizowane równolegle
 * często mają to samo zdjęcie (ten sam plik w kilku ofertach) — bez tego każda płaciła za nie
 * osobno, bo żadna nie widziała jeszcze wpisu w cache. Drugi pytający czeka na wynik pierwszego.
 * Działa w obrębie jednej instancji funkcji (równoległe żądania zwykle na nią trafiają); między
 * instancjami podwójna opłata nadal jest możliwa.
 */
const inFlightVerdicts = new Map<string, Promise<CacheEntry>>();

/** Do testów: ile ocen jest teraz w toku w tym procesie. */
export function inFlightVerdictCount(): number {
  return inFlightVerdicts.size;
}

export const DEADLINE_SKIP_ERROR =
  "Nie podjęto oceny — limit czasu żądania. Ponów analizę tej oferty: zdjęcia już ocenione są zapamiętane i nie będą liczone drugi raz.";

/** Zdjęcie, którego nie zaczęto oceniać, bo skończył się czas żądania — „nie wiem", nigdy „czyste". */
function deadlineSkipped(
  url: string,
  position: number,
  isThumbnail: boolean,
  analysisMode?: AnalysisMode,
): AnalyzedImage {
  return {
    url,
    position,
    isThumbnail,
    verdict: "ANALYSIS_FAILED",
    reason: "Nie podjęto oceny (limit czasu żądania).",
    confidence: 0,
    error: DEADLINE_SKIP_ERROR,
    ...(analysisMode ? { analysisMode } : {}),
  };
}

// ---- Rozpoznawanie rodzaju awarii ------------------------------------------

/**
 * Rozpoznaje odmowę oceny zdjęcia. Część asortymentu (produkty erotyczne) może
 * podlegać polityce treści — wtedy model zwraca prozę odmowy zamiast JSON-a.
 *
 * ⚠️ Poprzednia wersja miała tu igłę `"polityk"`, która trafiała w zwyczajne
 * polskie słowo „polityka" w uzasadnieniu modelu i zamieniała poprawny werdykt
 * w błąd odmowy. Igły muszą być na tyle długie, żeby nie łapać zwykłej treści.
 */
export function looksLikeRefusal(text: string): boolean {
  const t = text.toLowerCase();
  return [
    "nie mogę ocenić",
    "nie moge ocenic",
    "nie mogę pomóc",
    "i can't help",
    "i cannot help",
    "i'm unable to",
    "i am unable to",
    "unable to assist",
    "acceptable use policy",
    "polityką treści",
    "polityka treści",
  ].some((needle) => t.includes(needle));
}

/**
 * Czy błąd Anthropic mówi, że nie dało się POBRAĆ albo ODCZYTAĆ zdjęcia.
 *
 * ⚠️ ROZWIĄZANIE TYMCZASOWE. Dziś obraz pobiera Anthropic (przekazujemy adres),
 * więc o niedostępnym pliku dowiadujemy się wyłącznie z treści komunikatu
 * błędu. Od etapu 3, gdy zdjęcia pobieramy sami, rozróżnienie będzie pewne
 * i te dopasowania po tekście znikną.
 */
export function looksLikeImageProblem(message: string): boolean {
  const t = message.toLowerCase();
  return [
    "could not fetch",
    "could not process image",
    "unable to download",
    "failed to download",
    "unsupported image",
    "invalid image",
    "image exceeds",
    "could not load image",
  ].some((needle) => t.includes(needle));
}

// ---- Wywołanie modelu -------------------------------------------------------

/**
 * Zużycie tokenów zebrane w jednym przebiegu — służy WYŁĄCZNIE do potwierdzenia,
 * że prompt caching faktycznie działa. Bez tego oszczędność jest niewidoczna
 * i nie da się jej odróżnić od jej braku.
 */
export interface TokenUsage {
  requests: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  /**
   * Ile razy Anthropic odpowiedziało 429 (limit zapytań) i trzeba było czekać.
   * Klient zakładki 04 zmniejsza po tym liczbę równoległych zapytań.
   */
  rateLimited?: number;
}

interface BatchItem {
  url: string;
  isMainPhoto: boolean;
}

/** Awaria, która dotyczy całej paczki — bez oceny dla żadnego zdjęcia. */
export class BatchFailure extends Error {
  constructor(
    message: string,
    /** `refusal` odróżniamy od zwykłej awarii, bo w paczce wielu zdjęć trzeba
     *  wtedy znaleźć JEDNO winne zdjęcie, zamiast oznaczać całą paczkę. */
    readonly kind: "failed" | "image_unavailable" | "refusal" | "truncated",
  ) {
    super(message);
  }
}

/**
 * Ocenia paczkę zdjęć jednym wywołaniem modelu.
 *
 * Kontrakt odpowiedzi waliduje `parseAssessments`. Gdy odpowiedź go łamie,
 * ponawiamy RAZ, dokładając do rozmowy konkretną korektę (`retryHint`).
 * Druga porażka kończy się `BatchFailure` — nigdy domyślnym „czyste".
 */
async function classifyBatch(
  items: BatchItem[],
  settings: AnalysisSettings,
  apiKey: string,
  usage: TokenUsage,
): Promise<PhotoAssessment[]> {
  const model = resolveVisionModel(settings);
  const isMainPhoto = items.map((i) => i.isMainPhoto);

  const baseContent: unknown[] = [];
  items.forEach((item) => {
    baseContent.push({ type: "image", source: { type: "url", url: item.url } });
  });
  baseContent.push({ type: "text", text: buildUserInstruction(isMainPhoto) });

  /** Rozmowa rośnie tylko przy ponowieniu kontraktu — dokładamy korektę. */
  const messages: Array<{ role: string; content: unknown }> = [
    { role: "user", content: baseContent },
  ];

  let lastContractError = "";

  for (let attempt = 0; attempt < CONTRACT_ATTEMPTS; attempt++) {
    const text = await callModel(model, messages, apiKey, usage, {
      /*
       * PROMPT CACHING. Prompt systemowy jest IDENTYCZNY dla każdego wywołania
       * w przebiegu — `buildSystemPrompt()` nie przyjmuje argumentów właśnie po
       * to, żeby nie dało się do niego wstawić niczego zmiennego. Pierwsze
       * żądanie zapisuje prefiks (1,25× stawki wejściowej), każde następne go
       * czyta (0,1×). Wpis żyje 5 minut i odświeża się przy trafieniu.
       * ⚠️ Gdy prompt nie osiągnie progu cache'owania danego modelu, Anthropic
       * po prostu NIE cache'uje — bez błędu. Widać to w logu `zużycie tokenów`.
       */
      system: [
        {
          type: "text",
          text: buildSystemPrompt(),
          cache_control: { type: "ephemeral" },
        },
      ],
      /*
       * Kontrakt to zwięzła tablica JSON — jeden obiekt na zdjęcie, uzasadnienie
       * ograniczone do jednego zdania. Niski limit jest tu barierką: bez niego
       * model potrafi napisać esej, za który płacimy stawką WYJŚCIOWĄ, pięć razy
       * wyższą od wejściowej. Poprzednio było 2048 „na wszelki wypadek".
       * ⚠️ Liczony od liczby WIADOMOŚCI (500 przy 1. próbie, 1000 przy
       * ponowieniu), nie od liczby zdjęć.
       */
      maxTokens: 250 * messages.length + 250,
      // Od 08.10 także pełny ruleset: Haiku 5.5 / Sonnet 5 / Sonnet 5.5 bez tego myślą płatnie.
      modelParams: thinkingParams(model),
    });

    if (looksLikeRefusal(text)) {
      throw new BatchFailure(
        "Model odmówił oceny (polityka treści). Wymaga ręcznej weryfikacji.",
        "refusal",
      );
    }

    const parsed = parseAssessments(text, isMainPhoto);
    if (parsed.ok) return parsed.assessments;

    lastContractError = `${parsed.code}: ${parsed.message}`;
    console.error("[image-analysis] odpowiedź niezgodna z kontraktem", {
      model,
      attempt: attempt + 1,
      code: parsed.code,
      message: parsed.message,
      textPreview: text.slice(0, 300),
    });

    if (attempt + 1 < CONTRACT_ATTEMPTS) {
      // Pokazujemy modelowi jego własną odpowiedź i mówimy, co jest nie tak.
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "user",
        content: `Twoja odpowiedź jest nieprawidłowa: ${parsed.message}\n${parsed.retryHint}\nOdpowiedz jeszcze raz, wyłącznie poprawną tablicą JSON.`,
      });
    }
  }

  throw new BatchFailure(
    `Model nie zwrócił odpowiedzi zgodnej z kontraktem (${lastContractError}).`,
    "failed",
  );
}

interface CallOptions {
  /** Pole `system` żądania — tekst albo tablica bloków (z `cache_control`). */
  system: unknown;
  maxTokens: number;
  /** Pola sterujące myśleniem (`thinkingParams` z config/models.ts); pominięte = domyślne zachowanie modelu. */
  modelParams?: Record<string, unknown>;
}

/** Jedno żądanie do Anthropic, z ponawianiem 429 / 5xx. Zwraca tekst odpowiedzi. */
export async function callModel(
  model: string,
  messages: Array<{ role: string; content: unknown }>,
  apiKey: string,
  usage: TokenUsage,
  opts: CallOptions,
): Promise<string> {
  const payload = {
    model,
    max_tokens: opts.maxTokens,
    ...(opts.modelParams ?? {}),
    system: opts.system,
    messages,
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
        signal: AbortSignal.timeout(ANTHROPIC_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut =
        (err as { name?: string })?.name === "TimeoutError" ||
        (err as { name?: string })?.name === "AbortError";
      if (attempt < MAX_RETRIES && !timedOut) {
        attempt++;
        await sleep(500 * attempt);
        continue;
      }
      throw new BatchFailure(
        timedOut
          ? `Brak odpowiedzi Anthropic API w ${ANTHROPIC_TIMEOUT_MS / 1000} s — zdjęcie bez oceny.`
          : "Błąd połączenia z Anthropic API przy analizie zdjęcia.",
        "failed",
      );
    }

    if (res.ok) {
      const data = await res.json();
      // Liczniki zbieramy PRZED parsowaniem: tokeny są zużyte (i płatne)
      // niezależnie od tego, czy odpowiedź da się odczytać.
      const u = data?.usage ?? {};
      usage.requests++;
      usage.cacheWriteTokens += numberOr0(u.cache_creation_input_tokens);
      usage.cacheReadTokens += numberOr0(u.cache_read_input_tokens);
      usage.uncachedInputTokens += numberOr0(u.input_tokens);
      usage.outputTokens += numberOr0(u.output_tokens);

      const parts: unknown[] = Array.isArray(data?.content) ? data.content : [];
      const stopReason = String(data?.stop_reason ?? "");

      if (stopReason === "refusal") {
        throw new BatchFailure(
          "Model odmówił oceny (polityka treści). Wymaga ręcznej weryfikacji.",
          "refusal",
        );
      }
      if (stopReason === "max_tokens") {
        throw new BatchFailure(
          "Odpowiedź modelu została obcięta (limit tokenów).",
          "truncated",
        );
      }

      return parts
        .filter(
          (p): p is { type: string; text: string } =>
            !!p &&
            typeof p === "object" &&
            (p as { type?: string }).type === "text" &&
            typeof (p as { text?: unknown }).text === "string",
        )
        .map((p) => p.text)
        .join("\n");
    }

    // 429 / 5xx — odczekaj (Retry-After, gdy jest) i ponów.
    if (res.status === 429) usage.rateLimited = (usage.rateLimited ?? 0) + 1;
    if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 30) * 1000
          : 800 * (attempt + 1);
      attempt++;
      await sleep(waitMs);
      continue;
    }

    let detail = res.statusText;
    try {
      const err = await res.json();
      detail =
        (err as { error?: { message?: string } })?.error?.message || detail;
    } catch {
      // zostaje statusText
    }
    if (isAnthropicAccountProblem(res.status, detail)) {
      throw new AnthropicError(
        `Anthropic odrzuca żądania tego klucza API (${res.status}): ${detail}. Analiza zatrzymana — popraw klucz w Ustawieniach (koło zębate) albo doładuj konto Anthropic.`,
        res.status >= 400 && res.status < 500 ? res.status : 400,
        "anthropic_account",
      );
    }
    throw new BatchFailure(
      `Błąd Anthropic API (${res.status}): ${detail}`,
      looksLikeImageProblem(detail) ? "image_unavailable" : "failed",
    );
  }
}

// ---- Tryb „tylko infografiki" ----------------------------------------------

/** Zdjęcie w paczce trybu infografik: adres oryginału i adres faktycznie wysłany. */
interface InfographicItem {
  url: string;
  sendUrl: string;
}

type ChunkOutcome =
  | { ok: true; assessment: PhotoAssessment }
  | { ok: false; failure: BatchFailure };

/**
 * Ocenia paczkę zdjęć JEDNYM wywołaniem: przed każdym obrazem podpis
 * „Zdjęcie N:", na końcu instrukcja z liczbą zdjęć. Odpowiedź waliduje
 * `parseInfographicAnswer`; odpowiedź niezgodna z kontraktem jest ponawiana
 * raz, z korektą — dokładnie jak w pełnym rulesecie.
 */
async function classifyInfographicBatch(
  items: InfographicItem[],
  model: string,
  apiKey: string,
  usage: TokenUsage,
): Promise<PhotoAssessment[]> {
  const content: unknown[] = [];
  items.forEach((item, i) => {
    content.push({ type: "text", text: infographicImageLabel(i) });
    content.push({ type: "image", source: { type: "url", url: item.sendUrl } });
  });
  content.push({ type: "text", text: buildInfographicUserInstruction(items.length) });

  const messages: Array<{ role: string; content: unknown }> = [
    { role: "user", content },
  ];
  let lastContractError = "";

  for (let attempt = 0; attempt < CONTRACT_ATTEMPTS; attempt++) {
    let text: string;
    try {
      text = await callModel(model, messages, apiKey, usage, {
        // Bez `cache_control`: prompt trybu (~600 tokenów) jest poniżej progu
        // cache'owania każdego modelu z listy, a leci raz na ofertę, nie raz
        // na zdjęcie — zapis do cache nie miałby czego oszczędzić.
        system: buildInfographicSystemPrompt(),
        maxTokens: infographicMaxTokens(items.length, attempt),
        modelParams: thinkingParams(model),
      });
    } catch (err) {
      /*
       * Obcięta odpowiedź → jedna powtórka z PODWOJONYM limitem (to samo
       * żądanie, bez korekty — odpowiedź nie była zła, tylko za długa).
       * Na żywym teście Sonnet 5 obciął odpowiedź dla 6 zdjęć przy starym
       * limicie; bez tego cała oferta szła jako „bez oceny".
       */
      if (
        err instanceof BatchFailure &&
        err.kind === "truncated" &&
        attempt + 1 < CONTRACT_ATTEMPTS
      ) {
        lastContractError = err.message;
        continue;
      }
      throw err;
    }

    if (looksLikeRefusal(text)) {
      throw new BatchFailure(
        "Model odmówił oceny (polityka treści). Wymaga ręcznej weryfikacji.",
        "refusal",
      );
    }

    const parsed = parseInfographicAnswer(text, items.length);
    if (parsed.ok) return parsed.assessments;

    lastContractError = `${parsed.code}: ${parsed.message}`;
    console.error("[image-analysis] infografiki: odpowiedź niezgodna z kontraktem", {
      model,
      attempt: attempt + 1,
      code: parsed.code,
      message: parsed.message,
      textPreview: text.slice(0, 300),
    });

    if (attempt + 1 < CONTRACT_ATTEMPTS) {
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "user",
        content: `Twoja odpowiedź jest nieprawidłowa: ${parsed.message}\n${parsed.retryHint}\nOdpowiedz jeszcze raz, wyłącznie poprawnym obiektem JSON.`,
      });
    }
  }

  throw new BatchFailure(
    `Model nie zwrócił odpowiedzi zgodnej z kontraktem (${lastContractError}).`,
    "failed",
  );
}

/**
 * Ocenia paczkę z dwoma wyjściami awaryjnymi, oba OGRANICZONE:
 *
 *  1. Zdjęcia nie dało się pobrać, a wysłaliśmy mniejszy wariant → jedna
 *     powtórka całej paczki z ORYGINAŁAMI. Chroni przed sytuacją, w której
 *     serwer Allegro przestałby oddawać warianty `/s512/`: analiza działa
 *     dalej, tylko drożej (i widać to w logu).
 *  2. Paczka wielu zdjęć padła przez JEDNO zdjęcie (odmowa modelu albo
 *     nieczytelny plik) → oceniamy zdjęcia pojedynczo, żeby winne dostało
 *     „bez oceny", a pozostałe normalny werdykt. Bez tego jedno zdjęcie
 *     produktu intymnego unieważniałoby ocenę całej galerii.
 *
 * Najgorszy przypadek dla paczki N zdjęć: 1 + 1 + N wywołań. Nigdy pętla.
 */
async function assessInfographicChunk(
  items: InfographicItem[],
  model: string,
  apiKey: string,
  usage: TokenUsage,
): Promise<ChunkOutcome[]> {
  try {
    const assessments = await classifyInfographicBatch(items, model, apiKey, usage);
    return assessments.map((assessment) => ({ ok: true, assessment }));
  } catch (err) {
    rethrowAccountProblem(err);
    const failure =
      err instanceof BatchFailure
        ? err
        : new BatchFailure(
            err instanceof Error ? err.message : "Nieznany błąd analizy.",
            "failed",
          );

    if (
      failure.kind === "image_unavailable" &&
      items.some((i) => i.sendUrl !== i.url)
    ) {
      console.warn("[image-analysis] infografiki: wariant 512 px niedostępny, ponawiam z oryginałami", {
        count: items.length,
        message: failure.message,
      });
      return assessInfographicChunk(
        items.map((i) => ({ url: i.url, sendUrl: i.url })),
        model,
        apiKey,
        usage,
      );
    }

    if (
      items.length > 1 &&
      (failure.kind === "image_unavailable" || failure.kind === "refusal")
    ) {
      const out: ChunkOutcome[] = [];
      for (const item of items) {
        out.push(...(await assessInfographicChunk([item], model, apiKey, usage)));
      }
      return out;
    }

    return items.map(() => ({ ok: false, failure }));
  }
}

/**
 * Analiza oferty w trybie „tylko infografiki". Zwraca wynik w tym samym
 * kształcie co pełny ruleset, więc trasa, UI, zaznaczanie i usuwanie działają
 * bez zmian. Infografika = `VIOLATION` z kategorią `INFOGRAPHIC`.
 */
async function analyzeInfographicImages(
  urls: string[],
  settings: AnalysisSettings,
  opts: AnalyzeOptions = {},
): Promise<AnalyzeBatchResult> {
  const apiKey = await resolveApiKey();
  const model = resolveVisionModel(settings);
  const cache = await readCache(urls.map((url) => infographicCacheKey(url, model)));
  const usage: TokenUsage = {
    requests: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
  };
  // Tryb ma jedną kategorię i nie podaje pewności liczbowej — filtr czułości
  // i kryteriów pełnego rulesetu go nie dotyczy.
  const noFilter = { sensitivity: "high" as const, enabledCategories: [] };

  const results: AnalyzedImage[] = new Array(urls.length);
  const pending: Array<InfographicItem & { index: number }> = [];
  let fromCache = 0;
  let analyzed = 0;
  let failures = 0;

  urls.forEach((url, index) => {
    const position = index + 1;
    const isThumbnail = position === 1;
    if (isThumbnail && settings.skipFirstImage) {
      results[index] = {
        url,
        position,
        isThumbnail,
        verdict: "CLEAN",
        reason: "Pominięto (miniatura).",
        confidence: 0,
        skipped: true,
        analysisMode: "infographic",
      };
      return;
    }
    const cached = cache.entries[infographicCacheKey(url, model)]?.c;
    if (cached) {
      fromCache++;
      results[index] = toAnalyzedImage(url, position, isThumbnail, cached, noFilter, "cache", "infographic");
      return;
    }
    pending.push({
      index,
      url,
      sendUrl: resizedAllegroImageUrl(url, INFOGRAPHIC_IMAGE_PX) ?? url,
    });
  });

  const chunks: Array<typeof pending> = [];
  for (let i = 0; i < pending.length; i += INFOGRAPHIC_IMAGES_PER_CALL) {
    chunks.push(pending.slice(i, i + INFOGRAPHIC_IMAGES_PER_CALL));
  }

  await runWithConcurrency(chunks, 2, async (chunk) => {
    // Po terminie nie zaczynamy nowego wywołania modelu — porcja wraca „bez oceny” (M21).
    if (opts.deadline !== undefined && Date.now() > opts.deadline) {
      for (const item of chunk) {
        failures++;
        results[item.index] = deadlineSkipped(item.url, item.index + 1, item.index === 0, "infographic");
      }
      return;
    }
    const outcomes = await assessInfographicChunk(chunk, model, apiKey, usage);
    const chunkEntries: CacheShape["entries"] = {};
    chunk.forEach((item, i) => {
      const position = item.index + 1;
      const isThumbnail = position === 1;
      const outcome = outcomes[i];
      if (outcome.ok) {
        analyzed++;
        const entry = {
          c: {
            verdict: outcome.assessment.verdict,
            categories: outcome.assessment.categories,
            confidence: outcome.assessment.confidence,
            evidence: outcome.assessment.evidence,
          },
          t: Date.now(),
        };
        chunkEntries[infographicCacheKey(item.url, model)] = entry;
        results[item.index] = toAnalyzedImage(item.url, position, isThumbnail, entry.c, noFilter, "ai", "infographic");
        return;
      }
      /*
       * 🔴 AWARIA NIE JEST OCENĄ — ta sama zasada co w pełnym rulesecie.
       * Zdjęcie bez oceny nie może zostać zaznaczone do usunięcia.
       */
      failures++;
      const isImageProblem = outcome.failure.kind === "image_unavailable";
      results[item.index] = {
        url: item.url,
        position,
        isThumbnail,
        verdict: isImageProblem ? "IMAGE_UNAVAILABLE" : "ANALYSIS_FAILED",
        reason: isImageProblem
          ? "Nie udało się pobrać ani odczytać zdjęcia."
          : "Nie udało się ocenić zdjęcia.",
        confidence: 0,
        error: outcome.failure.message,
        analysisMode: "infographic",
      };
    });
    // Zapis od razu po porcji, nie po całej ofercie (M21).
    await saveVerdictsNow(chunkEntries);
  });

  if (usage.requests > 0) {
    console.log("[image-analysis] zużycie tokenów", {
      mode: "infographic",
      model,
      ruleset: `i${INFOGRAPHIC_RULESET_VERSION}`,
      imagePx: INFOGRAPHIC_IMAGE_PX,
      images: pending.length,
      requests: usage.requests,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      uncachedInputTokens: usage.uncachedInputTokens,
      outputTokens: usage.outputTokens,
    });
  }

  return {
    images: results,
    fromCache,
    analyzed,
    failed: failures,
    rateLimited: usage.rateLimited ?? 0,
  };
}

// ---- Analiza oferty ---------------------------------------------------------

export interface AnalyzeOptions {
  /**
   * Chwila (`Date.now()`), po której nie zaczynamy NOWYCH wywołań modelu — reszta zdjęć wraca
   * jako „bez oceny” z jasnym powodem (audyt 10.11, M21). Wywołania już rozpoczęte kończą się
   * normalnie, więc termin musi zostawiać zapas pod `maxDuration` trasy.
   */
  deadline?: number;
}

export interface AnalyzeBatchResult {
  images: AnalyzedImage[];
  fromCache: number;
  analyzed: number;
  /** Zdjęcia BEZ oceny: ANALYSIS_FAILED + IMAGE_UNAVAILABLE. */
  failed: number;
  /** Odpowiedzi 429 z Anthropic w trakcie tej analizy (sygnał do zwolnienia). */
  rateLimited?: number;
}

/**
 * Analizuje listę zdjęć jednej oferty. Pozycja 1 = miniatura; przy
 * `skipFirstImage` miniatura jest pomijana (oznaczana jako `skipped`).
 */
export async function analyzeOfferImages(
  urls: string[],
  settings: AnalysisSettings,
  opts: AnalyzeOptions = {},
): Promise<AnalyzeBatchResult> {
  if (settings.mode === "infographic") {
    return analyzeInfographicImages(urls, settings, opts);
  }
  const apiKey = await resolveApiKey();
  const cache = await readCache(urls.map((url, index) => cacheKeyFor(url, settings, index === 0)));
  let fromCache = 0;
  let analyzed = 0;
  let failures = 0;

  const usage: TokenUsage = {
    requests: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
  };

  // Filtr wyświetlania — LOKALNY, nie wpływa na to, co liczy model.
  const enabled = enabledCategoriesFrom(
    settings.criteria as unknown as Record<string, boolean>,
  );
  const filter = {
    sensitivity: settings.sensitivity,
    enabledCategories: coversAllCategories(enabled) ? [] : enabled,
  };

  const results = await runWithConcurrency(
    urls,
    VISION_CONCURRENCY,
    async (url, index): Promise<AnalyzedImage> => {
      const position = index + 1;
      const isThumbnail = position === 1;

      if (isThumbnail && settings.skipFirstImage) {
        return {
          url,
          position,
          isThumbnail,
          verdict: "CLEAN",
          reason: "Pominięto (miniatura).",
          confidence: 0,
          skipped: true,
        };
      }

      const key = cacheKeyFor(url, settings, isThumbnail);
      const cached = cache.entries[key]?.c;

      if (cached) {
        fromCache++;
        return toAnalyzedImage(url, position, isThumbnail, cached, filter, "cache");
      }

      // Po terminie nie zaczynamy nowego wywołania modelu — zdjęcie wraca „bez oceny” (M21).
      if (opts.deadline !== undefined && Date.now() > opts.deadline) {
        failures++;
        return deadlineSkipped(url, position, isThumbnail);
      }

      try {
        // To samo zdjęcie oceniane właśnie przez inne żądanie (albo wcześniej w tej ofercie):
        // czekamy na tamten wynik zamiast płacić drugi raz (L36).
        let pending = inFlightVerdicts.get(key);
        const shared = pending !== undefined;
        if (!pending) {
          pending = (async (): Promise<CacheEntry> => {
            const [assessment] = await classifyBatch(
              [{ url, isMainPhoto: isThumbnail }],
              settings,
              apiKey,
              usage,
            );
            const fresh: CacheEntry = {
              c: {
                verdict: assessment.verdict,
                categories: assessment.categories,
                confidence: assessment.confidence,
                evidence: assessment.evidence,
              },
              t: Date.now(),
            };
            // Zapis od razu po ocenie, nie po całej ofercie (M21).
            await saveVerdictsNow({ [key]: fresh });
            return fresh;
          })();
          inFlightVerdicts.set(key, pending);
          const forget = () => {
            if (inFlightVerdicts.get(key) === pending) inFlightVerdicts.delete(key);
          };
          pending.then(forget, forget);
        }
        const entry = await pending;
        if (shared) fromCache++;
        else analyzed++;
        cache.entries[key] = entry; // reużycie w obrębie tego przebiegu
        return toAnalyzedImage(url, position, isThumbnail, entry.c, filter, shared ? "cache" : "ai");
      } catch (err) {
        rethrowAccountProblem(err);
        /*
         * 🔴 AWARIA NIE JEST OCENĄ. Zwracamy stan mówiący „nie wiem", nigdy
         * „czyste" ani „podejrzane". Zdjęcie bez oceny nie może zostać
         * zaznaczone do usunięcia i nie liczy się do żadnego licznika naruszeń.
         */
        failures++;
        const isImageProblem =
          err instanceof BatchFailure && err.kind === "image_unavailable";
        return {
          url,
          position,
          isThumbnail,
          verdict: isImageProblem ? "IMAGE_UNAVAILABLE" : "ANALYSIS_FAILED",
          reason: isImageProblem
            ? "Nie udało się pobrać ani odczytać zdjęcia."
            : "Nie udało się ocenić zdjęcia.",
          confidence: 0,
          error: err instanceof Error ? err.message : "Nieznany błąd analizy.",
        };
      }
    },
  );

  // Jedna linia na przebieg. `cacheReadTokens` rosnące wraz z liczbą zdjęć
  // znaczy, że prompt caching trafia; same `cacheWriteTokens` przy wielu
  // żądaniach = nie trafia (np. prompt poniżej progu modelu).
  if (usage.requests > 0) {
    console.log("[image-analysis] zużycie tokenów", {
      mode: "full",
      model: resolveVisionModel(settings),
      ruleset: RULESET_VERSION,
      requests: usage.requests,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      uncachedInputTokens: usage.uncachedInputTokens,
      outputTokens: usage.outputTokens,
    });
  }

  return {
    images: results,
    fromCache,
    analyzed,
    failed: failures,
    rateLimited: usage.rateLimited ?? 0,
  };
}

function toAnalyzedImage(
  url: string,
  position: number,
  isThumbnail: boolean,
  cached: CachedVerdict,
  filter: { sensitivity: AnalysisSettings["sensitivity"]; enabledCategories: ViolationCategory[] },
  source: "cache" | "ai",
  analysisMode: AnalysisMode = "full",
): AnalyzedImage {
  const filtered = applyDetectionFilter(
    {
      photoIndex: 0,
      verdict: cached.verdict,
      categories: cached.categories,
      confidence: cached.confidence,
      evidence: cached.evidence,
    },
    filter,
  );

  return {
    url,
    position,
    isThumbnail,
    verdict: filtered.verdict,
    categories: filtered.categories.length ? filtered.categories : undefined,
    reason: filtered.evidence,
    confidence: filtered.confidence,
    source,
    analysisMode,
  };
}

/**
 * Domyślne ustawienia analizy — wszystkie kategorie, średnia czułość.
 *
 * ⚠️ Zmiana względem ruleset v2: nie ma już kryterium „fotka telefonem".
 * Amatorski kadr nie łamie żadnej reguły Allegro, więc nie jest tym, co Allegro
 * mogłoby z oferty zdjąć — flagowanie go psuło precyzję i kosztowało czas
 * na weryfikację zdjęć, których nikt nie miał zamiaru usuwać.
 */
export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = {
  sensitivity: "medium",
  criteria: {
    infographic: true,
    marketingOverlay: true,
    sellerBranding: true,
    contactData: true,
    logistics: true,
    watermark: true,
    collage: true,
    mainPhotoRules: true,
    prohibited: true,
  },
  skipFirstImage: false,
  model: DEFAULT_VISION_MODEL_ID,
};
