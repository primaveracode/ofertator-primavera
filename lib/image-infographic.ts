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
 *   3. TANI MODEL domyślnie (Haiku 4.5) — pytanie „czy na zdjęcie nałożono
 *      tekst" nie wymaga Sonneta.
 *   4. ODPOWIEDŹ = JEDNA LITERA NA ZDJĘCIE. Uzasadnienie tylko dla zgłoszonych.
 *
 * 🔴 Zasada domu nr 1 obowiązuje bez zmian: odpowiedź niezgodna z kontraktem
 * NIE staje się „czyste". Liczba liter musi się zgadzać co do sztuki.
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
export const INFOGRAPHIC_RULESET_VERSION = 1;

/**
 * Domyślny model trybu. Haiku 4.5 jest 2× tańszy od Sonnet 5 w stawce
 * wejściowej, a przy 512 px oba płacą podobną liczbę tokenów za obraz.
 * ⚠️ Do potwierdzenia na próbce z realnego konta — jeśli Haiku myli nadruk
 * na opakowaniu z nałożonym tekstem, Sonnet 5 kosztuje tu wciąż ~$1/1000 zdjęć.
 */
export const INFOGRAPHIC_DEFAULT_MODEL = "claude-haiku-4-5-20251001";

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

INFOGRAFIKA (litera I) — zdjęcie produktu, na które NAŁOŻONO tekst albo grafikę z tekstem, np.:
- bloki tekstu, hasła lub wypunktowane cechy obok produktu albo na nim,
- ikony, strzałki lub linie prowadzące z podpisami,
- kolorowe panele, banery, ramki lub plakietki z napisami, także ceny, „-50%", „GRATIS",
- tabela albo lista parametrów wklejona w zdjęcie,
- w DOWOLNYM języku.

NIE JEST infografiką (litera C):
- tekst będący FIZYCZNĄ częścią produktu lub opakowania: etykieta, nazwa, skład, pojemność na butelce albo pudełku; taki napis leży w obrysie produktu i podlega jego perspektywie,
- samo logo marki na produkcie,
- zdjęcie bez nałożonego tekstu, na dowolnym tle, także aranżacyjne albo z modelem.

Nie oceniasz jakości, tła, kadru ani niczego innego.
Nie da się rozstrzygnąć, czy tekst jest nałożony, czy nadrukowany na opakowaniu? Litera N (niepewne). Nie zgaduj I — zdjęcie oznaczone I trafia na listę do usunięcia z oferty.

FORMAT ODPOWIEDZI — wyłącznie ten JSON, bez komentarzy i bez bloku kodu:
{"oceny":"CICN","uzasadnienia":{"2":"lista cech z ikonami obok butelki"}}
- "oceny": dokładnie jedna litera na każde zdjęcie, w kolejności: C, I albo N.
- "uzasadnienia": tylko dla zdjęć oznaczonych I albo N; klucz to numer zdjęcia (od 1), wartość to kilka słów po polsku, co widać. Dla C nic nie wpisuj.`;
}

/** Podpis wstawiany przed każdym obrazem — numer, do którego odwołują się uzasadnienia. */
export function infographicImageLabel(index: number): string {
  return `Zdjęcie ${index + 1}:`;
}

/** Wiadomość użytkownika po obrazach — liczba zdjęć, bo jej zgodność sprawdzamy. */
export function buildInfographicUserInstruction(count: number): string {
  return `Oceniasz ${count} ${count === 1 ? "zdjęcie" : "zdjęć"} (Zdjęcie 1 … Zdjęcie ${count}). Pole "oceny" musi mieć dokładnie ${count} ${count === 1 ? "literę" : "liter"}.`;
}

/**
 * Limit odpowiedzi. Kontrakt to kilka znaków plus krótkie uzasadnienia
 * zgłoszonych zdjęć; limit jest barierką przed esejem, a płacimy wyłącznie
 * za faktycznie wygenerowane tokeny. Przy ponowieniu kontraktu podwajamy.
 */
export function infographicMaxTokens(count: number, attempt = 0): number {
  const base = 60 + 30 * Math.max(1, count);
  return attempt > 0 ? base * 2 : base;
}

// ---- Walidacja odpowiedzi ---------------------------------------------------

/** Wyłuskuje obiekt JSON z odpowiedzi odpornie na bloki kodu i prozę. */
function extractJsonObject(text: string): unknown | null {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const candidates = [cleaned];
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
      retryHint: 'Odpowiedz obiektem {"oceny":"…","uzasadnienia":{…}}.',
    };
  }
  const row = data as Record<string, unknown>;

  if (typeof row.oceny !== "string") {
    return {
      ok: false,
      code: "bad_verdict",
      message: "Brak pola \"oceny\" z literami.",
      retryHint: `Pole "oceny" to napis z dokładnie ${count} literami C, I albo N.`,
    };
  }
  // Odstępy i przecinki między literami tolerujemy — nie zmieniają kolejności.
  const letters = row.oceny.replace(/[\s,;|]/g, "").toUpperCase();
  if (!/^[CIN]*$/.test(letters)) {
    return {
      ok: false,
      code: "bad_verdict",
      message: `Niedozwolone znaki w polu "oceny": „${row.oceny}".`,
      retryHint: "Używaj wyłącznie liter C, I i N.",
    };
  }
  if (letters.length !== count) {
    return {
      ok: false,
      code: "wrong_count",
      message: `Oczekiwano ${count} ocen, otrzymano ${letters.length}.`,
      retryHint: `Pole "oceny" musi mieć dokładnie ${count} liter — po jednej na każde zdjęcie.`,
    };
  }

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
