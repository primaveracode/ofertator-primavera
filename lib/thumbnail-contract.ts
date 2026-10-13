/**
 * Kontrakt klasyfikacji zdjęć galerii przez model — CZYSTY moduł (prompt,
 * walidacja odpowiedzi, klucz cache). Sieć jest w lib/thumbnail-classify.ts.
 *
 * Model dostaje galerię JEDNEJ oferty jednym wywołaniem (tytuł + zdjęcia
 * podpisane „Zdjęcie N:") i dla każdego zdjęcia zwraca 6 pól w jednym
 * krótkim kodzie, np. "P W 0 1 0 9". Kod zamiast słów, bo wyjście kosztuje
 * 5× więcej niż wejście (Haiku 4.5: $1/$5 za MTok).
 *
 * 🔴 KAŻDE ODSTĘPSTWO UNIEWAŻNIA CAŁĄ ODPOWIEDŹ — zła liczba zdjęć, obcy znak,
 * powtórzony numer. Przesunięcie kodów dałoby zdjęciom cudze oceny, a od nich
 * zależy, które zdjęcie trafi na miejsce miniatury. Ta sama zasada co
 * w lib/image-infographic.ts.
 *
 * Tło ocenia model tylko orientacyjnie — o RGB 255 rozstrzygają piksele
 * (lib/thumbnail-heuristics.ts), bo model nie odróżni 247 od 255.
 */

export type ImageType =
  | "packshot"
  | "swatch"
  | "lifestyle"
  | "model"
  | "infographic"
  | "packaging_only"
  /** Tył (albo bok) opakowania: skład, instrukcja, kod kreskowy — NIGDY miniatura (13.10). */
  | "back"
  | "other";

export type AiBackground = "white" | "transparent" | "dark" | "colored" | "scene";

/** Ocena jednego zdjęcia przez model (pola nazwane jak w zleceniu). */
export interface AiImageClass {
  type: ImageType;
  background: AiBackground;
  /** Napis, logo, ikony, ramka, znak wodny NAŁOŻONE na zdjęcie (nie nadruk na produkcie). */
  has_text_or_logo_overlay: boolean;
  /** Czy widać produkt z tytułu oferty; `null` = nie da się ocenić. */
  shows_offered_product: boolean | null;
  /** Kilka produktów albo kilka ujęć w kadrze. */
  multiple: boolean;
  /** Pewność oceny typu, 0–1. */
  confidence: number;
}

const TYPE_CODE: Record<string, ImageType> = {
  P: "packshot",
  S: "swatch",
  L: "lifestyle",
  M: "model",
  I: "infographic",
  O: "packaging_only",
  R: "back",
  X: "other",
};
const BG_CODE: Record<string, AiBackground> = {
  W: "white",
  T: "transparent",
  D: "dark",
  C: "colored",
  S: "scene",
};

/**
 * Wersja kontraktu — wchodzi do klucza cache (zmiana promptu = nowe oceny).
 * 2 (13.10): typ R = tył opakowania. W v1 model nie odróżniał przodu od tyłu —
 * tył saszetki (skład, kod kreskowy) wyszedł jako „samo opakowanie” i trafił na
 * miniaturę jako „gotowe do akceptacji”. Oceny v1 nie niosą tej informacji,
 * więc muszą zostać powtórzone.
 */
export const CLASSIFY_CONTRACT_VERSION = 2;

/** Najwięcej zdjęć w jednym wywołaniu (Allegro: do 16 zdjęć w ofercie). */
export const CLASSIFY_IMAGES_PER_CALL = 16;

/** Prompt systemowy — stały co do bajtu (bez argumentów). */
export function buildClassifySystemPrompt(): string {
  return `Oceniasz zdjęcia z galerii JEDNEJ oferty Allegro (kosmetyki, perfumy, akcesoria). Dostajesz tytuł oferty i zdjęcia podpisane „Zdjęcie N:".

Dla KAŻDEGO zdjęcia podaj kod z 6 pól oddzielonych spacją: TYP TŁO NAKŁADKA PRODUKT WIELE PEWNOŚĆ.

TYP — co jest główną treścią zdjęcia:
P = packshot: sam oferowany produkt widziany OD PRZODU (front z nazwą lub logo marki), ewentualnie z jego oryginalnym opakowaniem, bez ludzi i bez części ciała,
S = próbka lub efekt: kolor na ustach, skórze, dłoni, paznokciach, rozmaz, swatch — produktu nie ma albo jest w tle,
L = aranżacja / lifestyle: produkt w scenie, z rekwizytami, kwiatami, kompozycja na kolorowym tle,
M = osoba: modelka, model, twarz, dłoń trzymająca produkt,
I = infografika: plansza z napisami, cechami, ikonami, tabelą, wieloma podpisami,
O = samo opakowanie bez produktu (pudełko, kartonik) widziane OD PRZODU (front z nazwą lub logo),
R = TYŁ albo bok produktu lub opakowania: widać głównie skład, instrukcję, drobny tekst, kod kreskowy, tabelę — bez frontu z nazwą; użyj R także wtedy, gdy front tego samego produktu jest na innym zdjęciu galerii,
X = inne (samo logo, rysunek, zrzut ekranu).
TŁO: W = białe lub bardzo jasne jednolite, T = przezroczyste (szachownica), D = ciemne jednolite, C = kolorowe jednolite albo gradient, S = scena, otoczenie.
NAKŁADKA: 1 = na zdjęcie nałożono tekst, logo, ikonę, plakietkę, ramkę albo znak wodny POZA produktem i opakowaniem; 0 = brak, albo tekst jest tylko nadrukowany na produkcie lub opakowaniu (etykieta, nazwa, skład — to NIE jest nakładka).
PRODUKT: 1 = widać produkt z tytułu oferty (także właściwy wariant/kolor, o ile da się to ocenić), 0 = widać inny produkt albo produktu nie widać, ? = nie da się ocenić.
WIELE: 1 = kilka produktów albo kilka ujęć w jednym kadrze (kolaż); 0 = jeden produkt w jednym ujęciu (produkt z własnym opakowaniem to jeden produkt).
PEWNOŚĆ: cyfra 0–9 — jak pewny jest TYP (9 = całkowicie).

FORMAT ODPOWIEDZI — wyłącznie ten JSON, bez komentarzy i bez bloku kodu:
{"zdjecia":{"1":"P W 0 1 0 9","2":"S S 0 0 0 8"}}
Każdy numer zdjęcia od 1 do ostatniego dokładnie raz.`;
}

/** Podpis przed obrazem. */
export function classifyImageLabel(index: number): string {
  return `Zdjęcie ${index + 1}:`;
}

/** Wiadomość po obrazach: tytuł oferty i liczba zdjęć (jej zgodność sprawdzamy). */
export function buildClassifyUserInstruction(title: string, count: number): string {
  const safeTitle = title.replace(/\s+/g, " ").trim().slice(0, 200);
  return `Tytuł oferty: „${safeTitle}".\nOceniasz ${count} ${count === 1 ? "zdjęcie" : "zdjęć"} (Zdjęcie 1 … Zdjęcie ${count}). Pole "zdjecia" musi mieć klucze od 1 do ${count}, każdy dokładnie raz.`;
}

/**
 * Limit odpowiedzi: ~12 tokenów na kod + nawias. Barierka przed esejem —
 * płacimy wyłącznie za faktycznie wygenerowane tokeny. Przy ponowieniu ×2.
 */
export function classifyMaxTokens(count: number, attempt = 0): number {
  const base = 60 + 20 * Math.max(1, count);
  return attempt > 0 ? base * 2 : base;
}

export type ClassifyParseResult =
  | { ok: true; images: AiImageClass[] }
  | {
      ok: false;
      code: "not_json" | "not_object" | "wrong_count" | "bad_index" | "bad_code";
      message: string;
      retryHint: string;
    };

/** Obiekt JSON z odpowiedzi — odporny na blok kodu i prozę (bierze ostatni blok). */
function extractJsonObject(text: string): unknown | null {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const cleaned = text.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/i, "").trim();
  const candidates: string[] = [];
  if (fenced.length > 0) candidates.push(fenced[fenced.length - 1]);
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

const CODE_RE = /^([PSLMIORX])\s+([WTDCS])\s+([01])\s+([01?])\s+([01])\s+([0-9])$/;

/** Jeden kod → ocena albo `null`, gdy kod łamie format. */
export function parseImageCode(code: string): AiImageClass | null {
  const m = CODE_RE.exec(code.trim().toUpperCase().replace(/\s+/g, " "));
  if (!m) return null;
  return {
    type: TYPE_CODE[m[1]],
    background: BG_CODE[m[2]],
    has_text_or_logo_overlay: m[3] === "1",
    shows_offered_product: m[4] === "?" ? null : m[4] === "1",
    multiple: m[5] === "1",
    confidence: Number(m[6]) / 9,
  };
}

/** Ocena → kod (do cache: 11 znaków zamiast obiektu). */
export function encodeImageClass(c: AiImageClass): string {
  const typeCode = Object.keys(TYPE_CODE).find((k) => TYPE_CODE[k] === c.type) ?? "X";
  const bgCode = Object.keys(BG_CODE).find((k) => BG_CODE[k] === c.background) ?? "S";
  const shows = c.shows_offered_product === null ? "?" : c.shows_offered_product ? "1" : "0";
  const conf = Math.max(0, Math.min(9, Math.round(c.confidence * 9)));
  return `${typeCode} ${bgCode} ${c.has_text_or_logo_overlay ? 1 : 0} ${shows} ${c.multiple ? 1 : 0} ${conf}`;
}

/**
 * Waliduje odpowiedź dla galerii `count` zdjęć. Każde odstępstwo = błąd
 * całej odpowiedzi (patrz nagłówek pliku).
 */
export function parseClassifyAnswer(text: string, count: number): ClassifyParseResult {
  const hint = `Pole "zdjecia" to obiekt z kluczami od 1 do ${count}; każda wartość to 6 pól, np. "P W 0 1 0 9".`;
  const data = extractJsonObject(text);
  if (data === null) {
    return {
      ok: false,
      code: "not_json",
      message: "Model nie zwrócił poprawnego JSON-a.",
      retryHint: "Odpowiedz WYŁĄCZNIE obiektem JSON w podanym formacie.",
    };
  }
  const raw = (data as { zdjecia?: unknown })?.zdjecia;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "not_object", message: 'Brak obiektu "zdjecia".', retryHint: hint };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length !== count) {
    return {
      ok: false,
      code: "wrong_count",
      message: `Oczekiwano ${count} ocen, otrzymano ${entries.length}.`,
      retryHint: hint,
    };
  }
  const out: AiImageClass[] = new Array(count);
  for (const [key, value] of entries) {
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > count || out[n - 1] !== undefined) {
      return {
        ok: false,
        code: "bad_index",
        message: `Nieprawidłowy lub powtórzony numer zdjęcia: „${key}".`,
        retryHint: hint,
      };
    }
    const parsed = typeof value === "string" ? parseImageCode(value) : null;
    if (!parsed) {
      return {
        ok: false,
        code: "bad_code",
        message: `Nieprawidłowy kod zdjęcia ${key}: „${String(value)}".`,
        retryHint: hint,
      };
    }
    out[n - 1] = parsed;
  }
  return { ok: true, images: out };
}

/** Tytuł do klucza cache: bez wielkości liter i zbędnych spacji. */
export function normalizeTitleForCache(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Tekst, z którego liczymy klucz cache oceny zdjęcia (SHA-256 liczy serwer).
 *
 * Klucz = treść zdjęcia (pHash) + TYTUŁ oferty + model + wersja kontraktu.
 * Tytuł jest w kluczu, bo pole `shows_offered_product` od niego zależy:
 * konturówki 03 i 04 mogą mieć prawie ten sam pHash, a odpowiedź „to ten
 * produkt" dla jednej oferty nie jest prawdziwa dla drugiej. Kopie tej samej
 * oferty na różnych kontach (ten sam tytuł, te same zdjęcia, inne adresy)
 * trafiają w cache — i to jest główny zysk przy 50 tys. ofert.
 * Bez pHash (zdjęcia nie dało się odczytać w przeglądarce) kluczem jest adres.
 */
export function classifyCacheSource(opts: {
  phash: string | null | undefined;
  url: string;
  title: string;
  model: string;
}): string {
  const content = opts.phash && /^[0-9a-f]{16}$/.test(opts.phash) ? `h:${opts.phash}` : `u:${opts.url}`;
  return `c${CLASSIFY_CONTRACT_VERSION}|${content}|${normalizeTitleForCache(opts.title)}|${opts.model}`;
}

/** Polskie etykiety typów (UI, eksport). */
export const IMAGE_TYPE_LABEL: Record<ImageType, string> = {
  packshot: "packshot",
  swatch: "próbka / efekt",
  lifestyle: "aranżacja",
  model: "osoba",
  infographic: "infografika",
  packaging_only: "samo opakowanie",
  back: "tył opakowania",
  other: "inne",
};
