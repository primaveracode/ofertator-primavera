/**
 * Analiza wizualna zdjęć ofert — WYWOŁYWANA WYŁĄCZNIE PO STRONIE SERWERA.
 *
 * Wykrywa zdjęcia „zaśmiecone": niekatalogowe (kolorowe/kolażowe/banerowe tło,
 * znaki wodne, aranżacje) oraz z NAŁOŻONYMI napisami po polsku. Kluczowe
 * rozróżnienie (nadruk na produkcie ≠ nakładka graficzna) jest wymuszane
 * w prompcie — patrz CORE_RULE.
 *
 * Obrazy przekazujemy do modelu przez URL (allegroimg.com jest publiczny), więc
 * nie pobieramy ich na serwer. Wyniki cache'ujemy po URL w trwałym magazynie
 * (Upstash/plik), bo te same zdjęcia powtarzają się w wielu ofertach — to
 * realna oszczędność kosztu i czasu przy analizie całego konta.
 */
import { createHash } from "node:crypto";

import {
  DEFAULT_VISION_MODEL_ID,
  isAllowedVisionModel,
} from "@/config/models";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import { runWithConcurrency } from "@/lib/concurrency";
import { readJson, withLock, writeJson } from "@/lib/storage";
import type {
  AnalysisSettings,
  AnalyzedImage,
  DetectionCriteria,
  DetectionSensitivity,
  ImageVerdict,
  RawImageClassification,
} from "@/types";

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

const CACHE_KEY = "image-analysis-cache";
/**
 * Wersja promptu/definicji zaśmiecenia. Podbicie unieważnia stare wpisy cache —
 * bez tego po zmianie definicji wracałyby oceny wg poprzednich reguł.
 *  1 — pierwotna definicja (białe tło + napisy po polsku),
 *  2 — tło nie jest kryterium; śmieci = plansze (dowolny język), logotypy,
 *      fotki telefonem, nakładki, kolaże, znaki wodne.
 */
const PROMPT_VERSION = 2;
/** Limit wpisów w cache — starsze wypadają (FIFO), by nie puchł bez końca. */
const CACHE_MAX_ENTRIES = 5000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Bezpieczna liczba z odpowiedzi API — brak pola nie może dać NaN w liczniku. */
function numberOr0(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// ---- Prompt -----------------------------------------------------------------

/**
 * DWIE NAJWAŻNIEJSZE REGUŁY promptu:
 *  1. Profesjonalne zdjęcie produktowe jest OK niezależnie od tła — białe,
 *     kolorowe, gradientowe, studyjne czy aranżacyjne. Tło NIE jest kryterium.
 *  2. Tekst nadrukowany na produkcie/opakowaniu to część produktu, nie śmieć.
 * Zaśmieceniem jest materiał DOKLEJONY do galerii: plansze i infografiki
 * (w DOWOLNYM języku), logotypy, amatorskie fotki telefonem, nakładki
 * marketingowe, kolaże, znaki wodne.
 */
const CORE_RULE = `REGUŁA NR 1 — TŁO NIE JEST KRYTERIUM (stosuj ją przed każdą inną):
Profesjonalne zdjęcie produktowe jest ZAWSZE w porządku, niezależnie od tła.
Białe, szare, czarne, kolorowe, gradientowe, pastelowe, marmurowe tło, blat,
tkanina, delikatny cień, odbicie, studyjna aranżacja z rekwizytami, zdjęcie
lifestyle z modelem — to wszystko poprawne zdjęcia produktowe (klasyfikacja OK).
NIE oznaczaj zdjęcia tylko dlatego, że tło nie jest białe. Liczy się jakość
i charakter zdjęcia, nie kolor tła.

REGUŁA NR 2 — NADRUK NA PRODUKCIE TO NIE ŚMIEĆ:
Tekst nadrukowany NA SAMYM PRODUKCIE lub jego OPAKOWANIU jest naturalną częścią
produktu — nawet gdy jest go dużo i w dowolnym języku. Etykieta, nazwa marki na
butelce, skład, gramatura, opis na kartoniku, instrukcja na blistrze, kod EAN,
oznaczenia na urządzeniu — to NIE zaśmiecenie (klasyfikacja OK).
Nadruk na produkcie podlega perspektywie i krzywiznom opakowania, ma to samo
oświetlenie co produkt i mieści się w jego obrysie.

CO JEST ZAŚMIECENIEM — materiał DOKLEJONY do galerii zdjęć:

a) PLANSZA / INFOGRAFIKA z opisami cech produktu — NIEZALEŻNIE OD JĘZYKA.
   To najczęstszy przypadek. Rozpoznasz ją po: nagłówku u góry (np. „PRODUKT
   HIGHLIGHTS", „DIE PRODUKT-HIGHLIGHTS AUF EINEN BLICK", „CARACTERÍSTICAS DEL
   PRODUCTO", „PRODUCT FEATURES", „NAJWAŻNIEJSZE CECHY"), opisach rozmieszczonych
   wokół produktu, CIENKICH LINIACH PROWADZĄCYCH lub strzałkach łączących tekst
   z częściami produktu, powiększeniach w kółkach, ikonach i piktogramach.
   Język NIE MA ZNACZENIA — niemiecki, hiszpański, angielski, francuski, polski
   i każdy inny traktuj identycznie. Taka plansza to ZASMIECONE.

b) SAM LOGOTYP / grafika marki zamiast zdjęcia produktu — logo producenta, marki,
   sprzedawcy, sklepu lub vendora Allegro na pustym tle, bez produktu. Nawet
   ładne, wektorowe i czyste logo na białym tle to ZASMIECONE: to nie zdjęcie
   produktu. Dotyczy też logotypów firm zewnętrznych i banerów z nazwą sklepu.

c) ZDJĘCIE AMATORSKIE, ZROBIONE TELEFONEM — produkt sfotografowany „na szybko":
   widoczne wnętrze mieszkania, podłoga, dywan, łóżko, biurko z bałaganem, ręka
   trzymająca produkt, twarde światło z lampy błyskowej, żółty odcień żarówki,
   ostre cienie, krzywy kadr, przekrzywiony horyzont, rozmycie, szum, odbicie
   fotografującego, karton wysyłkowy. Kluczowa różnica: sesja studyjna ma
   równe, miękkie światło i celowy kadr; fotka telefonem wygląda przypadkowo.

d) NAKŁADKI MARKETINGOWE — tekst lub grafika doklejona w postprodukcji:
   ceny i promocje („PROMOCJA", „GRATIS", „-50%", „NOWOŚĆ", „TANIEJ", „RABAT",
   „OKAZJA"), logistyka („DARMOWA DOSTAWA", „WYSYŁKA 24H"), zachęty („SPRAWDŹ",
   „ZOBACZ TEŻ", „POLECAMY", „HIT", „BESTSELLER"), zapewnienia („ORYGINAŁ",
   „GWARANCJA", „NAJLEPSZA CENA"), odsyłacze („OPIS W AUKCJI", „PATRZ OPIS"),
   plakietki, wstążki, „wybuchy" cenowe, ramki i obwódki wokół zdjęcia.
   Rozpoznasz je po tym, że leżą POZA konturem produktu, są idealnie płaskie
   i mają inną czcionkę oraz perspektywę niż nadruk na opakowaniu.

e) KOLAŻ — kilka odrębnych kadrów, siatka zdjęć lub zestawienie „przed/po"
   w jednym pliku. Pojedynczy produkt pokazany raz, z dodatkowym powiększeniem
   detalu w tym samym kadrze, to jeszcze nie kolaż.

f) ZNAK WODNY — półprzezroczysty napis na całym zdjęciu, adres strony
   internetowej, numer telefonu, dane kontaktowe sprzedawcy.`;

const CRITERIA_LABELS: Record<keyof DetectionCriteria, string> = {
  infographic:
    "plansza / infografika z opisami cech produktu, liniami prowadzącymi lub strzałkami — W DOWOLNYM JĘZYKU (niemiecki, hiszpański, angielski, polski itd.)",
  marketingOverlay:
    "nakładki marketingowe: ceny, promocje, hasła sprzedażowe, plakietki, ramki",
  logo: "sam logotyp / grafika marki, producenta, sklepu lub sprzedawcy zamiast zdjęcia produktu",
  phonePhoto:
    "zdjęcie amatorskie, zrobione telefonem (wnętrze mieszkania, ręka, twarde światło, krzywy kadr, rozmycie)",
  collage: "kolaż, siatka kadrów lub zestawienie kilku zdjęć w jednym pliku",
  watermark: "znak wodny, adres strony internetowej, dane kontaktowe",
};

const SENSITIVITY_GUIDANCE: Record<DetectionSensitivity, string> = {
  low: `CZUŁOŚĆ: NISKA. Oznaczaj jako ZASMIECONE tylko przypadki bezdyskusyjne: pełna
plansza z opisami cech, samo logo bez produktu, jawny kolaż, duża nakładka z ceną,
wyraźny znak wodny, oczywista fotka telefonem we wnętrzu mieszkania. W razie
jakichkolwiek wątpliwości wybieraj OK.`,
  medium: `CZUŁOŚĆ: ŚREDNIA. Oznaczaj ZASMIECONE, gdy materiał jest wyraźnie doklejony do
galerii i widać to na pierwszy rzut oka. Przypadki graniczne oznaczaj jako
PODEJRZANE. Zachowaj równowagę między czystością galerii a ryzykiem usunięcia
dobrego zdjęcia produktowego.`,
  high: `CZUŁOŚĆ: WYSOKA. Bądź surowy dla plansz, logotypów, nakładek, kolaży i fotek
telefonem — nawet drobna infografika czy niewielki dopisek to ZASMIECONE.
Nadal jednak BEZWZGLĘDNIE stosuj REGUŁĘ NR 1 i NR 2: profesjonalne zdjęcie
produktowe na dowolnym tle jest OK, a nadruk na produkcie nie jest śmieciem.`,
};

function buildSystemPrompt(settings: AnalysisSettings): string {
  const active = (Object.keys(settings.criteria) as Array<keyof DetectionCriteria>)
    .filter((k) => settings.criteria[k])
    .map((k) => `- ${CRITERIA_LABELS[k]}`);

  return `Jesteś ekspertem od jakości zdjęć w ofertach Allegro. Oceniasz JEDNO zdjęcie
z galerii oferty i decydujesz, czy jest to prawidłowe zdjęcie produktowe, czy
materiał „zaśmiecający" galerię.

Twoim celem jest galeria złożona z samych zdjęć PRODUKTU. Wszystko, co jest
raczej materiałem informacyjno-reklamowym niż zdjęciem produktu, do galerii
nie należy — nawet jeśli jest starannie wykonane.

Zdjęcie jest ZASMIECONE, jeśli spełnia którykolwiek z aktywnych warunków:
${active.length ? active.join("\n") : "- (brak aktywnych kryteriów — klasyfikuj wszystko jako OK)"}

${CORE_RULE}

${SENSITIVITY_GUIDANCE[settings.sensitivity]}

WZORCOWE ZDJĘCIA (klasyfikacja OK):
- produkt na białym tle (klasyczny packshot),
- produkt na kolorowym, gradientowym lub fakturowym tle ze sesji studyjnej,
- produkt w profesjonalnej aranżacji, z rekwizytami, z modelem,
- produkt z opakowaniem, także gdy opakowanie jest gęsto zadrukowane,
- ujęcie detalu lub przekroju produktu bez doklejonych opisów.

Jeśli klasyfikacja NIE jest jednoznaczna — użyj PODEJRZANE (do ręcznej decyzji).
Nigdy nie zgaduj ZASMIECONE „na wszelki wypadek": ZASMIECONE oznacza, że zdjęcie
zostanie zaproponowane do usunięcia z oferty.

Odpowiadaj WYŁĄCZNIE obiektem JSON, bez komentarzy, bez bloków kodu, bez wstępu:
{
  "klasyfikacja": "OK" | "PODEJRZANE" | "ZASMIECONE",
  "profesjonalne_zdjecie": true|false,
  "infografika": true|false,
  "nalozony_tekst": true|false,
  "wykryty_tekst": "dosłownie odczytany doklejony tekst (w oryginalnym języku) lub pusty string",
  "logo_bez_produktu": true|false,
  "zdjecie_telefonem": true|false,
  "kolaz": true|false,
  "znak_wodny": true|false,
  "powod": "krótkie uzasadnienie po polsku (jedno zdanie)",
  "pewnosc": 0-100
}

Zasady wypełniania pól:
- "profesjonalne_zdjecie": true dla sesji studyjnej lub dobrego packshotu na
  DOWOLNYM tle; false dla fotki telefonem, planszy, logotypu i kolażu.
- "infografika": true, gdy zdjęcie zawiera opisy cech, linie prowadzące,
  strzałki z podpisami, ikony lub nagłówek plansz — w dowolnym języku.
- "nalozony_tekst": dotyczy WYŁĄCZNIE tekstu doklejonego w postprodukcji, NIE
  nadruku na produkcie ani opakowaniu. W "wykryty_tekst" podaj tylko tekst
  doklejony (zachowaj oryginalny język); nadruku z opakowania tam nie wpisuj.`;
}

// ---- Cache ------------------------------------------------------------------

interface CacheShape {
  entries: Record<string, { c: RawImageClassification; t: number }>;
}

function cacheKeyFor(url: string, settings: AnalysisSettings): string {
  // Klucz zależy od URL ORAZ od ustawień wpływających na decyzję modelu —
  // inna czułość / inny zestaw kryteriów to inny wynik dla tego samego pliku.
  const criteria = (Object.keys(settings.criteria) as Array<keyof DetectionCriteria>)
    .sort()
    .map((k) => `${k}:${settings.criteria[k] ? 1 : 0}`)
    .join(",");
  // Model wchodzi do klucza: różne modele mogą ocenić to samo zdjęcie inaczej.
  const model = resolveVisionModel(settings);
  return createHash("sha256")
    .update(`v${PROMPT_VERSION}|${url}|${settings.sensitivity}|${criteria}|${model}`)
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
    // Zostaw najnowsze wpisy (po znaczniku czasu).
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
 * Dlatego scalamy wpisy w sekcji krytycznej, tak jak pozostałe magazyny.
 */
async function mergeIntoCache(freshEntries: CacheShape["entries"]): Promise<void> {
  await withLock(CACHE_KEY, async () => {
    const current = await readCache();
    Object.assign(current.entries, freshEntries);
    await writeCache(current);
  });
}

// ---- Wywołanie modelu -------------------------------------------------------

/**
 * Rozpoznaje odmowę oceny zdjęcia. Część asortymentu (produkty erotyczne) może
 * podlegać polityce treści — wtedy model zwraca prozę odmowy zamiast JSON-a.
 * Taki przypadek MUSI trafić do UI jako błąd wymagający ręcznej oceny, nie jako
 * werdykt „PODEJRZANE".
 */
function looksLikeRefusal(text: string): boolean {
  const t = text.toLowerCase();
  return [
    "nie mogę",
    "nie moge",
    "i can't",
    "i cannot",
    "i'm unable",
    "i am unable",
    "unable to help",
    "unable to assist",
    "can't help with",
    "cannot help with",
    "nie jestem w stanie",
    "odmawiam",
    "acceptable use",
    "polityk",
  ].some((needle) => t.includes(needle));
}

/** Wyciąga obiekt JSON z odpowiedzi modelu (odporne na bloki kodu i prozę). */
function parseClassification(text: string): RawImageClassification | null {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const candidates: string[] = [cleaned];
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));

  for (const c of candidates) {
    try {
      const data = JSON.parse(c) as Record<string, unknown>;
      const raw = String(data.klasyfikacja ?? "").toUpperCase();
      const verdict: ImageVerdict =
        raw === "ZASMIECONE" || raw === "ZAŚMIECONE"
          ? "ZASMIECONE"
          : raw === "PODEJRZANE"
            ? "PODEJRZANE"
            : "OK";
      const pewnosc = Number(data.pewnosc);
      return {
        klasyfikacja: verdict,
        profesjonalne_zdjecie: Boolean(data.profesjonalne_zdjecie),
        infografika: Boolean(data.infografika),
        nalozony_tekst: Boolean(data.nalozony_tekst),
        wykryty_tekst: String(data.wykryty_tekst ?? ""),
        logo_bez_produktu: Boolean(data.logo_bez_produktu),
        zdjecie_telefonem: Boolean(data.zdjecie_telefonem),
        kolaz: Boolean(data.kolaz),
        znak_wodny: Boolean(data.znak_wodny),
        powod: String(data.powod ?? ""),
        pewnosc: Number.isFinite(pewnosc)
          ? Math.min(100, Math.max(0, Math.round(pewnosc)))
          : 50,
      };
    } catch {
      // spróbuj następnego kandydata
    }
  }
  return null;
}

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
}

/** Klasyfikuje jedno zdjęcie (bez cache). */
async function classifyImage(
  url: string,
  settings: AnalysisSettings,
  apiKey: string,
  usage?: TokenUsage,
): Promise<RawImageClassification> {
  const payload = {
    model: resolveVisionModel(settings),
    // Zapas na wypadek, gdy model poprzedzi JSON krótkim rozumowaniem —
    // przy zbyt małym limicie odpowiedź bywa obcięta i JSON nie da się odczytać.
    max_tokens: 2048,
    // PROMPT CACHING. Prompt systemowy jest IDENTYCZNY dla każdego zdjęcia
    // w przebiegu (~6,6 tys. znaków), a bez cache'u płacimy za niego od nowa
    // przy KAŻDYM wywołaniu — przy 6 zdjęciach na ofertę to 6 razy ten sam
    // rachunek. Blok z `cache_control` sprawia, że pierwsze żądanie zapisuje
    // prefiks (1,25x stawki wejściowej), a każde następne go czyta (0,1x).
    // Wpis żyje 5 minut i odświeża się przy każdym trafieniu, więc dłuższy
    // przebieg utrzymuje go ciepłym sam z siebie.
    // ⚠️ Gdy prompt nie osiągnie progu cache'owania danego modelu, Anthropic
    // po prostu NIE cache'uje — żądanie działa normalnie, bez błędu. Dlatego
    // zmiana jest bezpieczna także dla tańszych modeli o wyższym progu.
    // ⚠️ Treść bloku musi być bajt w bajt identyczna, więc `buildSystemPrompt`
    // nie może zawierać niczego zmiennego (znacznika czasu, ID oferty, URL-a).
    system: [
      {
        type: "text",
        text: buildSystemPrompt(settings),
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "url", url } },
          {
            type: "text",
            text: "Oceń to zdjęcie oferty. Zwróć wyłącznie obiekt JSON w podanym formacie.",
          },
        ],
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
        "Błąd połączenia z Anthropic API przy analizie zdjęcia.",
        502,
        "network_error",
      );
    }

    if (res.ok) {
      const data = await res.json();
      if (usage) {
        // Liczniki zbieramy PRZED parsowaniem JSON-a: tokeny są zużyte (i płatne)
        // niezależnie od tego, czy odpowiedź da się odczytać.
        const u = data?.usage ?? {};
        usage.requests++;
        usage.cacheWriteTokens += numberOr0(u.cache_creation_input_tokens);
        usage.cacheReadTokens += numberOr0(u.cache_read_input_tokens);
        usage.uncachedInputTokens += numberOr0(u.input_tokens);
      }
      const parts: unknown[] = Array.isArray(data?.content) ? data.content : [];
      const blockTypes = parts.map(
        (p) => String((p as { type?: unknown })?.type ?? "?"),
      );
      const stopReason = String(data?.stop_reason ?? "");
      const text = parts
        .filter(
          (p): p is { type: string; text: string } =>
            !!p &&
            typeof p === "object" &&
            (p as { type?: string }).type === "text" &&
            typeof (p as { text?: unknown }).text === "string",
        )
        .map((p) => p.text)
        .join("\n");

      const parsed = parseClassification(text);
      if (parsed) return parsed;

      // Nie da się odczytać JSON-a — rozpoznaj DLACZEGO, żeby raport w UI mówił
      // prawdę zamiast udawać ocenę zdjęcia.
      console.error("[image-analysis] Brak poprawnego JSON-a od modelu", {
        url,
        model: payload.model,
        stopReason,
        blockTypes,
        textPreview: text.slice(0, 400),
      });

      if (stopReason === "refusal" || looksLikeRefusal(text)) {
        throw new AnthropicError(
          "Model odmówił oceny tego zdjęcia (polityka treści). Wymaga ręcznej weryfikacji.",
          422,
          "model_refusal",
        );
      }
      if (stopReason === "max_tokens") {
        throw new AnthropicError(
          "Odpowiedź modelu została obcięta (limit tokenów) — nie udało się odczytać oceny.",
          502,
          "truncated_output",
        );
      }
      throw new AnthropicError(
        text.trim()
          ? `Model nie zwrócił poprawnego JSON-a: „${text.slice(0, 120)}…"`
          : "Model nie zwrócił treści z klasyfikacją.",
        502,
        "bad_model_output",
      );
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
    throw new AnthropicError(
      `Błąd Anthropic API (${res.status}) przy analizie zdjęcia: ${detail}`,
      res.status,
      "anthropic_error",
    );
  }
}

export interface AnalyzeBatchResult {
  images: AnalyzedImage[];
  fromCache: number;
  analyzed: number;
  failed: number; // ile zdjęć nie udało się ocenić (BLAD)
}

/**
 * Analizuje listę zdjęć jednej oferty. Pozycja 1 = miniatura; przy
 * `skipFirstImage` miniatura jest pomijana (oznaczana jako `skipped`).
 * Wyniki są cache'owane po URL + ustawieniach.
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
  /**
   * Wyniki policzone W TYM przebiegu — trzymane osobno, bo na końcu scalamy je
   * ze ŚWIEŻYM odczytem cache, a nie zapisujemy własnej migawki (patrz
   * `mergeIntoCache`). `cache` służy tylko do odczytu i do reużycia wewnątrz
   * tego przebiegu (ta sama oferta może mieć powtórzone zdjęcie).
   */
  const freshEntries: CacheShape["entries"] = {};

  /** Zużycie tokenów w tym przebiegu — do potwierdzenia działania cache'u. */
  const usage: TokenUsage = {
    requests: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    uncachedInputTokens: 0,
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
          verdict: "OK",
          reason: "Pominięto (miniatura).",
          confidence: 0,
          skipped: true,
        };
      }

      const key = cacheKeyFor(url, settings);
      const cached = cache.entries[key]?.c;
      const raw = cached ?? null;

      if (raw) {
        fromCache++;
        return toAnalyzedImage(url, position, isThumbnail, raw);
      }

      try {
        const fresh = await classifyImage(url, settings, apiKey, usage);
        analyzed++;
        const entry = { c: fresh, t: Date.now() };
        cache.entries[key] = entry; // reużycie w obrębie tego przebiegu
        freshEntries[key] = entry; // do scalenia pod blokadą po zakończeniu
        return toAnalyzedImage(url, position, isThumbnail, fresh);
      } catch (err) {
        // WAŻNE: awaria analizy to NIE ocena zdjęcia. Zwracamy BLAD, żeby UI nie
        // pokazywał błędu jako „PODEJRZANE" i nie zawyżał liczby oznaczonych.
        failures++;
        return {
          url,
          position,
          isThumbnail,
          verdict: "BLAD",
          reason: "Nie udało się przeanalizować zdjęcia.",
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

  // Jedna linia na żądanie (nie na zdjęcie) — tyle wystarczy, żeby w logach
  // produkcyjnych sprawdzić, czy prompt caching trafia. `cacheReadTokens`
  // rosnące wraz z liczbą zdjęć = cache działa; same `cacheWriteTokens` przy
  // wielu zapytaniach = nie trafia (np. prompt poniżej progu modelu).
  if (usage.requests > 0) {
    console.log("[image-analysis] zużycie tokenów", {
      model: resolveVisionModel(settings),
      requests: usage.requests,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      uncachedInputTokens: usage.uncachedInputTokens,
    });
  }

  return { images: results, fromCache, analyzed, failed: failures };
}

function toAnalyzedImage(
  url: string,
  position: number,
  isThumbnail: boolean,
  raw: RawImageClassification,
): AnalyzedImage {
  return {
    url,
    position,
    isThumbnail,
    verdict: raw.klasyfikacja,
    reason: raw.powod,
    confidence: raw.pewnosc,
    professional: raw.profesjonalne_zdjecie,
    infographic: raw.infografika,
    overlayText: raw.nalozony_tekst,
    detectedText: raw.wykryty_tekst || undefined,
    logoOnly: raw.logo_bez_produktu,
    phonePhoto: raw.zdjecie_telefonem,
    collage: raw.kolaz,
    watermark: raw.znak_wodny,
  };
}

/** Domyślne ustawienia analizy (wszystkie kryteria, średnia czułość). */
export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = {
  sensitivity: "medium",
  criteria: {
    infographic: true,
    marketingOverlay: true,
    logo: true,
    phonePhoto: true,
    collage: true,
    watermark: true,
  },
  skipFirstImage: false,
  model: DEFAULT_VISION_MODEL_ID,
};
