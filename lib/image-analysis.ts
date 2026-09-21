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
} from "@/config/models";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import { runWithConcurrency } from "@/lib/concurrency";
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
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { AnalysisSettings, AnalyzedImage } from "@/types";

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
  return requested && isAllowedVisionModel(requested)
    ? requested
    : DEFAULT_VISION_MODEL;
}

const MAX_RETRIES = 3;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 529]);
/** Allegro/Anthropic lubią spokój — kilka równoległych zapytań, nie kilkadziesiąt. */
export const VISION_CONCURRENCY = 4;

/**
 * Ile zdjęć w jednym wywołaniu modelu.
 *
 * ⚠️ Zostaje na 1 do czasu pomiaru na zbiorze złotym (etap 4 planu). Kontrakt
 * odpowiedzi jest już tablicowy, więc podniesienie tej liczby to zmiana jednej
 * stałej — ale grupowanie może obniżyć trafność, a trafność jest ważniejsza od
 * kosztu. Nie podnoś tego bez przemiaru.
 */
export const IMAGES_PER_CALL = 1;

/**
 * Ile razy wolno poprosić model o poprawienie odpowiedzi niezgodnej z kontraktem.
 * Dwie próby łącznie — potem `ANALYSIS_FAILED`. Zgodnie ze zleceniem: „po drugim
 * niepowodzeniu → ANALYSIS_FAILED, nigdy domyślne »czyste«".
 */
const CONTRACT_ATTEMPTS = 2;

const CACHE_KEY = "image-analysis-cache";
/**
 * Limit wpisów w cache — starsze wypadają.
 *
 * 🔴 ZNANY PROBLEM (Z-09 w `ANALIZA-ZASMIECONE.md`): konto z 2000 ofert ma
 * ~12 000 zdjęć, czyli NIE MIEŚCI SIĘ tutaj, a eksmisja kasuje wyniki, za które
 * już zapłacono. Do tego cały cache jest jednym kluczem Redis, czytanym
 * i zapisywanym przy każdej ofercie. Naprawa (wpisy pod osobnymi kluczami)
 * jest w etapie 3 planu — tam, gdzie i tak przechodzimy na klucz po treści
 * obrazu zamiast po adresie.
 */
const CACHE_MAX_ENTRIES = 5000;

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

async function readCache(): Promise<CacheShape> {
  const data = await readJson<CacheShape>(CACHE_KEY);
  if (!data || typeof data.entries !== "object" || data.entries === null) {
    return { entries: {} };
  }
  return { entries: data.entries };
}

async function writeCache(cache: CacheShape): Promise<void> {
  const keys = Object.keys(cache.entries);
  if (keys.length > CACHE_MAX_ENTRIES) {
    const kept = keys
      .sort((a, b) => (cache.entries[b]?.t ?? 0) - (cache.entries[a]?.t ?? 0))
      .slice(0, CACHE_MAX_ENTRIES);
    const trimmed: CacheShape["entries"] = {};
    for (const k of kept) trimmed[k] = cache.entries[k];
    cache = { entries: trimmed };
  }
  await writeJson(CACHE_KEY, cache);
}

/**
 * Dopisuje NOWE wyniki do cache — pod blokadą i po ponownym odczycie.
 *
 * 🔴 DLACZEGO NIE WOLNO ZAPISAĆ WŁASNEJ MIGAWKI: UI wysyła oferty paczkami, więc
 * kilka wywołań analizy biegnie równolegle. Każde odczytało cache na starcie i
 * gdyby na końcu zapisało swoją (już nieaktualną) kopię, nadpisałoby wyniki
 * paczek, które skończyły w międzyczasie. Te wyniki poszłyby do modelu PONOWNIE
 * przy następnym przebiegu — czyli za pieniądze.
 *
 * To dokładnie ta sama pułapka „read-modify-write bez blokady", która przy
 * tokenach Allegro dawała trwały `invalid_grant` (patrz `lib/token-store.ts`).
 */
async function mergeIntoCache(freshEntries: CacheShape["entries"]): Promise<void> {
  await withLock(CACHE_KEY, async () => {
    const current = await readCache();
    Object.assign(current.entries, freshEntries);
    await writeCache(current);
  });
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
function looksLikeRefusal(text: string): boolean {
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
function looksLikeImageProblem(message: string): boolean {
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
interface TokenUsage {
  requests: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
}

interface BatchItem {
  url: string;
  isMainPhoto: boolean;
}

/** Awaria, która dotyczy całej paczki — bez oceny dla żadnego zdjęcia. */
class BatchFailure extends Error {
  constructor(
    message: string,
    readonly kind: "failed" | "image_unavailable",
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
    const text = await callModel(model, messages, apiKey, usage);

    if (looksLikeRefusal(text)) {
      throw new BatchFailure(
        "Model odmówił oceny (polityka treści). Wymaga ręcznej weryfikacji.",
        "failed",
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

/** Jedno żądanie do Anthropic, z ponawianiem 429 / 5xx. Zwraca tekst odpowiedzi. */
async function callModel(
  model: string,
  messages: Array<{ role: string; content: unknown }>,
  apiKey: string,
  usage: TokenUsage,
): Promise<string> {
  const payload = {
    model,
    /*
     * Kontrakt to zwięzła tablica JSON — jeden obiekt na zdjęcie, uzasadnienie
     * ograniczone do jednego zdania. 250 tokenów na zdjęcie z zapasem starcza,
     * a niski limit jest tu barierką: bez niego model potrafi napisać esej,
     * za który płacimy stawką WYJŚCIOWĄ, pięć razy wyższą od wejściowej.
     * Poprzednio było 2048 „na wszelki wypadek".
     */
    max_tokens: 250 * messages.length + 250,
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
      });
    } catch {
      if (attempt < MAX_RETRIES) {
        attempt++;
        await sleep(500 * attempt);
        continue;
      }
      throw new BatchFailure(
        "Błąd połączenia z Anthropic API przy analizie zdjęcia.",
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
          "failed",
        );
      }
      if (stopReason === "max_tokens") {
        throw new BatchFailure(
          "Odpowiedź modelu została obcięta (limit tokenów).",
          "failed",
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
    throw new BatchFailure(
      `Błąd Anthropic API (${res.status}): ${detail}`,
      looksLikeImageProblem(detail) ? "image_unavailable" : "failed",
    );
  }
}

// ---- Analiza oferty ---------------------------------------------------------

export interface AnalyzeBatchResult {
  images: AnalyzedImage[];
  fromCache: number;
  analyzed: number;
  /** Zdjęcia BEZ oceny: ANALYSIS_FAILED + IMAGE_UNAVAILABLE. */
  failed: number;
}

/**
 * Analizuje listę zdjęć jednej oferty. Pozycja 1 = miniatura; przy
 * `skipFirstImage` miniatura jest pomijana (oznaczana jako `skipped`).
 */
export async function analyzeOfferImages(
  urls: string[],
  settings: AnalysisSettings,
): Promise<AnalyzeBatchResult> {
  const apiKey = await resolveApiKey();
  const cache = await readCache();
  let fromCache = 0;
  let analyzed = 0;
  let failures = 0;

  const freshEntries: CacheShape["entries"] = {};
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

      try {
        const [assessment] = await classifyBatch(
          [{ url, isMainPhoto: isThumbnail }],
          settings,
          apiKey,
          usage,
        );
        analyzed++;
        const entry = {
          c: {
            verdict: assessment.verdict,
            categories: assessment.categories,
            confidence: assessment.confidence,
            evidence: assessment.evidence,
          },
          t: Date.now(),
        };
        cache.entries[key] = entry; // reużycie w obrębie tego przebiegu
        freshEntries[key] = entry; // do scalenia pod blokadą po zakończeniu
        return toAnalyzedImage(url, position, isThumbnail, entry.c, filter, "ai");
      } catch (err) {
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

  if (Object.keys(freshEntries).length > 0) {
    try {
      await mergeIntoCache(freshEntries);
    } catch {
      // Cache jest optymalizacją — brak zapisu nie może wywrócić analizy.
    }
  }

  // Jedna linia na przebieg. `cacheReadTokens` rosnące wraz z liczbą zdjęć
  // znaczy, że prompt caching trafia; same `cacheWriteTokens` przy wielu
  // żądaniach = nie trafia (np. prompt poniżej progu modelu).
  if (usage.requests > 0) {
    console.log("[image-analysis] zużycie tokenów", {
      model: resolveVisionModel(settings),
      ruleset: RULESET_VERSION,
      requests: usage.requests,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      uncachedInputTokens: usage.uncachedInputTokens,
      outputTokens: usage.outputTokens,
    });
  }

  return { images: results, fromCache, analyzed, failed: failures };
}

function toAnalyzedImage(
  url: string,
  position: number,
  isThumbnail: boolean,
  cached: CachedVerdict,
  filter: { sensitivity: AnalysisSettings["sensitivity"]; enabledCategories: ViolationCategory[] },
  source: "cache" | "ai",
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
