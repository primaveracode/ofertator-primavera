/**
 * Tryb „TYLKO INFOGRAFIKI" analizy zdjęć — CZYSTA LOGIKA.
 *
 * Bez sieci, bez AI, bez `node:*`. Moduł buduje prompt, waliduje odpowiedź
 * modelu, podaje adres zmniejszonego zdjęcia i szacuje koszt. Wywołanie API
 * mieszka w `lib/image-analysis.ts`.
 *
 * ===========================================================================
 * PO CO OSOBNY TRYB
 * ===========================================================================
 * Użytkownik chce płacić WYŁĄCZNIE za wyłapanie infografik — zdjęć produktu
 * z nałożonym tekstem obok albo na nim (plansze z cechami, hasła, ceny,
 * plakietki). To właśnie za nie Allegro zdejmuje oferty. Pełny ruleset v3
 * (`lib/image-ruleset.ts`, 12 kategorii) jest do tego kilkanaście razy za drogi.
 *
 * ⚠️ Płaci się za OBEJRZENIE zdjęcia, nie za jego zgłoszenie — model musi
 * zobaczyć każde zdjęcie, żeby wiedzieć, że jest czyste. Oszczędność bierze
 * się więc z czterech rzeczy naraz, a nie z „zgłaszania tylko śmieci":
 *   1. ZDJĘCIE 512 px zamiast oryginału. Serwer Allegro oddaje gotowe warianty
 *      (`/s512/` zamiast `/original/` w adresie — sprawdzone 2026-09-30 na
 *      żywych zdjęciach: 360/512/720/1024/1440 px, bez powiększania ponad
 *      oryginał). ~361 tokenów obrazu zamiast do 4784 na Sonnet 5.
 *   2. WSZYSTKIE ZDJĘCIA OFERTY W JEDNYM WYWOŁANIU (do 8) — prompt płacony
 *      raz na ofertę, nie raz na zdjęcie.
 *   3. BEZ MYŚLENIA MODELU (Sonnet 5 domyślnie myśli — tu jawnie wyłączone).
 *   4. ODPOWIEDŹ = JEDNA LITERA NA ZDJĘCIE (pod numerem zdjęcia).
 *      Uzasadnienie tylko dla zgłoszonych.
 *
 * Zmierzone na żywym modelu (30.09, 25 zdjęć z Allegro + 9 syntetycznych):
 * Sonnet 5 w tym trybie ~$1,1/1000 zdjęć wobec ~$6/1000 pełnego rulesetu
 * na tych samych zdjęciach. Szczegóły: docs/AUDIT.md sekcja 7.
 *
 * 🔴 Zasada domu nr 1 obowiązuje bez zmian: odpowiedź niezgodna z kontraktem
 * NIE staje się „czyste". Liczba ocen musi się zgadzać co do sztuki.
 */
import {
  estimateImageCost,
  resolutionTierFor,
  visualTokensFor,
} from "@/lib/image-cost";
import type { ParseResult, PhotoAssessment } from "@/lib/image-ruleset";
import type { AnalysisMode } from "@/types";

export type { AnalysisMode };

/** Tryb domyślny — tańszy i odpowiadający temu, za co Allegro zdejmuje oferty. */
export const DEFAULT_ANALYSIS_MODE: AnalysisMode = "infographic";

/**
 * Wersja reguł TRYBU. Wchodzi do klucza cache — podbicie unieważnia stare
 * werdykty tego trybu (i tylko jego; pełny ruleset ma własną wersję).
 */
export const INFOGRAPHIC_RULESET_VERSION = 2;

/*
 * HISTORIA:
 *  1 — pierwsza wersja (30.09): ciąg liter „CICN". Test na żywym modelu:
 *      Haiku 4.5 mylił liczbę liter w 4 z 5 paczek; oba modele zgłaszały
 *      tekst NADRUKOWANY na pudełku i grafiki bez żadnego napisu (wstawka
 *      z flakonem, ikony nut) jako infografikę.
 *  2 — oceny jako obiekt z numerami zdjęć, jawna reguła „tekst poza
 *      produktem i opakowaniem", wyjątki Allegro (logo marki, liczby
 *      z jednostkami) po stronie „C".
 */

/**
 * Domyślny model trybu: Haiku 5.5 (od 08.10.2026, decyzja użytkownika — koszt ma być jak najniższy).
 *
 * Pomiar 08.10 (43 zdjęcia z etykietami, nałożony napis jako wzorzec): Haiku 5.5 i Sonnet 5 wykryły
 * 6/6 infografik; fałszywe alarmy Haiku 5.5 — 3 na 29 czystych, Sonnet 5 — 1. Haiku 5.5 jest ok. 20×
 * tańszy. Fałszywy alarm = czyste zdjęcie zaznaczone do usunięcia (usunięcie i tak wymaga
 * potwierdzenia) — UI przypomina, żeby przejrzeć oznaczone. Sonnet 5 zostaje do wyboru.
 *
 * Historia (30.09, wtedy domyślny był Sonnet 5):
 * 🔴 NIE Haiku 4.5, choć jest o połowę tańszy (~$0,5/1000). Na żywym teście
 * (30.09) Haiku zgłaszał jako infografikę 4 z 16 CZYSTYCH zdjęć i 5 z 6 granicznych — głównie
 * napisy nadrukowane na pudełkach perfum („OLYMPEA", „Sweet Tooth") i logo
 * marki. W perfumerii prawie każde zdjęcie ma napis na opakowaniu, więc taki
 * model zaznaczałby do usunięcia dobre zdjęcia. Sonnet 5 na tym samym zbiorze:
 * 1 błędne zgłoszenie z 16 czystych, 7/7 infografik wykrytych.
 */
export const INFOGRAPHIC_DEFAULT_MODEL = "claude-haiku-5-5";

/** Warianty rozmiaru, które serwer Allegro faktycznie oddaje (sprawdzone). */
export const ALLEGRO_IMAGE_SIZES = [360, 512, 720, 1024, 1440] as const;

/**
 * Rozmiar zdjęcia wysyłanego do modelu. 512 px: na próbce z żywych ofert przy
 * tym rozmiarze czytelne było nawet kilkunastopikselowe logo sklepu w rogu,
 * a plansza z opisem cech jest elementem wielokrotnie większym.
 */
export const INFOGRAPHIC_IMAGE_PX = 512;

/**
 * Ile zdjęć w jednym wywołaniu. Galeria Allegro ma do 16 zdjęć, typowo ~6,
 * więc zwykle cała oferta mieści się w jednym wywołaniu. Powyżej 8 dzielimy,
 * żeby jedna nieczytelna odpowiedź nie unieważniała połowy galerii.
 */
export const INFOGRAPHIC_IMAGES_PER_CALL = 8;

/**
 * Adres tego samego zdjęcia w mniejszym wariancie albo `null`, gdy adresu nie
 * da się bezpiecznie przepisać (wtedy wysyłamy oryginał).
 *
 * Przepisujemy WYŁĄCZNIE adresy `https://*.allegroimg.com/{original|sNNN}/…`.
 * Host sprawdzany z kropką graniczną — `allegroimg.com.zly.net` nie przejdzie.
 */
export function resizedAllegroImageUrl(url: string, px: number): string | null {
  if (!(ALLEGRO_IMAGE_SIZES as readonly number[]).includes(px)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "allegroimg.com" && !host.endsWith(".allegroimg.com")) return null;

  const parts = parsed.pathname.split("/"); // ["", "original", "hash", ...]
  if (parts.length < 3 || !/^(original|s\d{2,4})$/.test(parts[1])) return null;
  parts[1] = `s${px}`;
  parsed.pathname = parts.join("/");
  return parsed.toString();
}

// ---- Prompt -----------------------------------------------------------------

/**
 * Prompt systemowy trybu. Stały co do bajtu (bez argumentów) — z tych samych
 * powodów co `buildSystemPrompt` w `lib/image-ruleset.ts`.
 *
 * 🔴 Najważniejsza granica: tekst NAŁOŻONY na zdjęcie (infografika) kontra
 * tekst będący częścią opakowania (etykieta perfum, skład). Pomylenie ich
 * w drugą stronę zgłaszałoby praktycznie każde zdjęcie z perfumerii.
 */
export function buildInfographicSystemPrompt(): string {
  return `Sprawdzasz zdjęcia z galerii ofert Allegro. Szukasz WYŁĄCZNIE infografik.

INFOGRAFIKA (litera I) = na zdjęcie NAŁOŻONO TEKST, który nie leży na produkcie ani na jego opakowaniu. Typowo:
- napisy, hasła albo wypunktowane cechy obok produktu — na tle, na panelu, na pasku,
- podpisy z liniami albo strzałkami wskazującymi części produktu,
- banery i plakietki z napisami: „-30%", „PROMOCJA", „GRATIS", „BESTSELLER", ceny,
- tabela albo lista parametrów wklejona w zdjęcie,
- pasek z informacją o wysyłce, oryginalności, fakturze,
- w DOWOLNYM języku, także jedna linijka tekstu.

TO NIE JEST infografika (litera C):
- tekst NADRUKOWANY na produkcie albo opakowaniu: etykieta, nazwa, skład, pojemność, także ikony z podpisami wydrukowane na pudełku — również gdy pudełko stoi obok produktu; taki napis leży na powierzchni opakowania i podąża za jego kształtem i perspektywą,
- samo logo albo sama nazwa marki producenta, nawet nałożone na zdjęcie albo na baner, jeśli nie ma innych napisów (np. baner z nazwą marki i modelką → C),
- same liczby z jednostkami przy produkcie, np. wymiary „12 cm", „100 ml",
- grafika BEZ napisów: ikony, kółka, ramki, wstawki, tło, kolaż zdjęć, modelka z produktem,
- tekst na ekranie urządzenia pokazanego na zdjęciu.

Nie oceniasz jakości, tła, kadru ani niczego innego.
JAK ROZSTRZYGAĆ: znajdź każdy napis na zdjęciu i sprawdź, czy leży NA produkcie albo opakowaniu. Jakikolwiek napis poza nimi (poza wyjątkami wyżej) → I. Cały tekst na produkcie lub opakowaniu albo brak tekstu → C. Nie da się ustalić → N. Nie zgaduj I — zdjęcie oznaczone I trafia na listę do usunięcia z oferty.

FORMAT ODPOWIEDZI — wyłącznie ten JSON, bez komentarzy i bez bloku kodu:
{"oceny":{"1":"C","2":"I","3":"C"},"uzasadnienia":{"2":"lista cech obok flakonu"}}
- "oceny": każdy numer zdjęcia od 1 do ostatniego dokładnie raz, wartość C, I albo N.
- "uzasadnienia": tylko dla I i N, najwyżej 8 słów po polsku: jaki napis i gdzie. Dla C nic nie wpisuj.`;
}

/** Podpis wstawiany przed każdym obrazem — numer, do którego odwołują się uzasadnienia. */
export function infographicImageLabel(index: number): string {
  return `Zdjęcie ${index + 1}:`;
}

/** Wiadomość użytkownika po obrazach — liczba zdjęć, bo jej zgodność sprawdzamy. */
export function buildInfographicUserInstruction(count: number): string {
  return `Oceniasz ${count} ${count === 1 ? "zdjęcie" : "zdjęć"} (Zdjęcie 1 … Zdjęcie ${count}). Pole "oceny" musi mieć klucze od 1 do ${count}, każdy dokładnie raz.`;
}

/**
 * Limit odpowiedzi. Kontrakt to kilka znaków plus krótkie uzasadnienia
 * zgłoszonych zdjęć; limit jest barierką przed esejem, a płacimy wyłącznie
 * za faktycznie wygenerowane tokeny. Przy ponowieniu kontraktu podwajamy.
 */
export function infographicMaxTokens(count: number, attempt = 0): number {
  // v1 miało 60 + 30/zdjęcie i Sonnet 5 obciął odpowiedź dla 6 zdjęć (240).
  const base = 120 + 40 * Math.max(1, count);
  return attempt > 0 ? base * 2 : base;
}

// ---- Walidacja odpowiedzi ---------------------------------------------------

/**
 * Wyłuskuje obiekt JSON z odpowiedzi odpornie na bloki kodu i prozę.
 *
 * ⚠️ Gdy odpowiedź ma KILKA bloków kodu, bierzemy OSTATNI. Na żywym modelu
 * zdarzyło się: blok z błędną liczbą ocen, zdanie „Czekaj, przeliczam…"
 * i drugi blok, poprawny. Ostatni blok to ostateczna odpowiedź modelu —
 * i tak przechodzi pełną walidację niżej, więc nie ma tu zgadywania.
 */
function extractJsonObject(text: string): unknown | null {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const candidates: string[] = [];
  if (fenced.length > 1) candidates.push(fenced[fenced.length - 1]);
  candidates.push(cleaned);
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // następny kandydat
    }
  }
  return null;
}

/**
 * Oceny z odpowiedzi jako ciąg liter w kolejności zdjęć albo komunikat błędu.
 *
 * Format docelowy (v2) to obiekt `{"1":"C","2":"I"}` — numer przy każdej
 * ocenie, bo ciąg liter Haiku 4.5 mylił w liczeniu. Ciąg liter („CIC")
 * nadal przyjmujemy, gdy ma DOKŁADNIE właściwą długość: kolejność jest wtedy
 * jednoznaczna, a odrzucenie poprawnej odpowiedzi kosztowałoby drugie wywołanie.
 */
function lettersFrom(
  raw: unknown,
  count: number,
): { ok: true; letters: string } | { ok: false; code: "bad_verdict" | "wrong_count" | "bad_index"; message: string; retryHint: string } {
  const hint = `Pole "oceny" to obiekt z kluczami od 1 do ${count} i wartościami C, I albo N.`;
  if (typeof raw === "string") {
    const letters = raw.replace(/[\s,;|]/g, "").toUpperCase();
    if (!/^[CIN]*$/.test(letters)) {
      return { ok: false, code: "bad_verdict", message: `Niedozwolone znaki w polu "oceny": „${raw}".`, retryHint: hint };
    }
    if (letters.length !== count) {
      return { ok: false, code: "wrong_count", message: `Oczekiwano ${count} ocen, otrzymano ${letters.length}.`, retryHint: hint };
    }
    return { ok: true, letters };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "bad_verdict", message: "Brak pola \"oceny\".", retryHint: hint };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length !== count) {
    return { ok: false, code: "wrong_count", message: `Oczekiwano ${count} ocen, otrzymano ${entries.length}.`, retryHint: hint };
  }
  const out: string[] = new Array(count);
  for (const [key, value] of entries) {
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > count || out[n - 1] !== undefined) {
      return { ok: false, code: "bad_index", message: `Nieprawidłowy lub powtórzony numer zdjęcia: „${key}".`, retryHint: hint };
    }
    const letter = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!/^[CIN]$/.test(letter)) {
      return { ok: false, code: "bad_verdict", message: `Niedozwolona ocena zdjęcia ${key}: „${String(value)}".`, retryHint: hint };
    }
    out[n - 1] = letter;
  }
  return { ok: true, letters: out.join("") };
}

const DEFAULT_EVIDENCE: Record<"I" | "N", string> = {
  I: "Infografika: produkt z nałożonym tekstem.",
  N: "Nie wiadomo, czy tekst jest nałożony, czy nadrukowany na opakowaniu.",
};

/**
 * Waliduje odpowiedź modelu dla paczki `count` zdjęć i zamienia ją na oceny
 * w tym samym kształcie co pełny ruleset (`PhotoAssessment`), dzięki czemu
 * reszta aplikacji — zaznaczanie, usuwanie, eksport — działa bez zmian.
 *
 * 🔴 KAŻDE ODSTĘPSTWO UNIEWAŻNIA CAŁĄ ODPOWIEDŹ. Za mało liter, obca litera,
 * numer uzasadnienia spoza zakresu — to wszystko znaczy, że model mógł
 * pomylić kolejność zdjęć, więc żadnej z ocen nie wolno ufać.
 */
export function parseInfographicAnswer(text: string, count: number): ParseResult {
  const data = extractJsonObject(text);
  if (data === null) {
    return {
      ok: false,
      code: "not_json",
      message: "Model nie zwrócił poprawnego JSON-a.",
      retryHint: "Odpowiedz WYŁĄCZNIE obiektem JSON w podanym formacie.",
    };
  }
  if (typeof data !== "object" || Array.isArray(data)) {
    return {
      ok: false,
      code: "not_array",
      message: "Oczekiwano obiektu JSON z polem \"oceny\".",
      retryHint: 'Odpowiedz obiektem {"oceny":{"1":"C",…},"uzasadnienia":{…}}.',
    };
  }
  const row = data as Record<string, unknown>;

  const parsedLetters = lettersFrom(row.oceny, count);
  if (!parsedLetters.ok) return parsedLetters;
  const letters = parsedLetters.letters;

  const evidence = new Map<number, string>();
  const rawEvidence = row.uzasadnienia;
  if (rawEvidence !== undefined && rawEvidence !== null) {
    if (typeof rawEvidence !== "object" || Array.isArray(rawEvidence)) {
      return {
        ok: false,
        code: "not_array",
        message: "Pole \"uzasadnienia\" nie jest obiektem.",
        retryHint: 'Pole "uzasadnienia" to obiekt {"numer zdjęcia":"opis"}.',
      };
    }
    for (const [key, value] of Object.entries(rawEvidence as Record<string, unknown>)) {
      const n = Number(key);
      if (!Number.isInteger(n) || n < 1 || n > count) {
        return {
          ok: false,
          code: "bad_index",
          message: `Uzasadnienie dla nieistniejącego zdjęcia: „${key}".`,
          retryHint: `Numery zdjęć to 1–${count}.`,
        };
      }
      if (typeof value === "string" && value.trim()) {
        evidence.set(n - 1, value.trim().slice(0, 200));
      }
    }
  }

  const assessments: PhotoAssessment[] = [...letters].map((letter, photoIndex) => {
    if (letter === "I") {
      return {
        photoIndex,
        verdict: "VIOLATION",
        categories: ["INFOGRAPHIC"],
        confidence: 1,
        evidence: evidence.get(photoIndex) ?? DEFAULT_EVIDENCE.I,
      };
    }
    if (letter === "N") {
      return {
        photoIndex,
        verdict: "UNCERTAIN",
        categories: [],
        confidence: 0.5,
        evidence: evidence.get(photoIndex) ?? DEFAULT_EVIDENCE.N,
      };
    }
    return { photoIndex, verdict: "CLEAN", categories: [], confidence: 1, evidence: "" };
  });

  return { ok: true, assessments };
}

// ---- Koszt ------------------------------------------------------------------

/**
 * Szacunek tokenów promptu z jego długości. 2,5 znaku na token to celowo
 * NIEKORZYSTNE założenie dla polskiego tekstu (nowy tokenizer Sonnet 5 daje
 * więcej tokenów) — szacunek nie może być optymistyczny.
 */
export function infographicPromptTokensEstimate(): number {
  return Math.ceil(buildInfographicSystemPrompt().length / 2.5) + 60;
}

/**
 * Szacowany koszt 1000 zdjęć w trybie infografik (USD).
 *
 * Założenia — wszystkie w stronę DROŻSZĄ:
 *  - każde zdjęcie ma pełne 512×512 (oryginały bywają mniejsze, wtedy taniej),
 *  - prompt dzielony na 4 zdjęcia (typowa oferta ma ~6),
 *  - prompt płacony jak ZAPIS do cache (1,25×), choć poniżej progu cache'owania
 *    płaci się 1×,
 *  - 25 tokenów odpowiedzi na zdjęcie (zwykle mniej: litera + czasem krótki opis).
 */
export function estimateInfographicUsdPer1k(modelId: string): number {
  const promptPerImage = infographicPromptTokensEstimate() / 4;
  const cost = estimateImageCost({
    modelId,
    widthPx: INFOGRAPHIC_IMAGE_PX,
    heightPx: INFOGRAPHIC_IMAGE_PX,
    promptTokens: promptPerImage,
    promptCached: false,
    outputTokens: 25,
  });
  return cost.totalUsd * 1000;
}

/** Tokeny obrazu 512 px na danym modelu — do komunikatów i logu. */
export function infographicVisualTokens(modelId: string): number {
  return visualTokensFor(
    INFOGRAPHIC_IMAGE_PX,
    INFOGRAPHIC_IMAGE_PX,
    resolutionTierFor(modelId),
  ).tokens;
}
