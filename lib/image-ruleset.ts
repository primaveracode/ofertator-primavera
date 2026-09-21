/**
 * Wersjonowany zestaw reguł oceny zdjęć ofert — CZYSTA LOGIKA.
 *
 * Bez sieci, bez AI, bez `node:*`. Moduł buduje prompt i — przede wszystkim —
 * WALIDUJE odpowiedź modelu. Wywołanie API mieszka w `lib/image-analysis.ts`.
 *
 * ===========================================================================
 * CZEGO SZUKAMY (i czego NIE)
 * ===========================================================================
 * Funkcja oflagowuje WYŁĄCZNIE to, co Allegro mogłoby z oferty usunąć, oraz
 * infografiki. Nic poza tym. Jakość zdjęcia, oświetlenie, cienie, „ładność"
 * kadru — poza zakresem. Fałszywy alarm kosztuje podwójnie: kredyty i czas
 * człowieka na weryfikację.
 *
 * 🔴 W RAZIE WĄTPLIWOŚCI: `UNCERTAIN`, nigdy `VIOLATION`. Niepewne pozycje idą
 * na osobną listę do ręcznego przejrzenia i NIE liczą się jako naruszenia
 * w żadnym liczniku ani raporcie.
 */

/**
 * Wersja zestawu reguł. Wchodzi do klucza cache — podbicie unieważnia stare
 * werdykty, bo powstały według innych reguł.
 *
 * HISTORIA:
 *  1 — (dawne `PROMPT_VERSION`) białe tło + napisy po polsku. Błędna: flagowała
 *      poprawne zdjęcia produktowe na kolorowym tle.
 *  2 — (dawne `PROMPT_VERSION`) tło przestało być kryterium; śmieci = plansze
 *      w dowolnym języku, logotypy, fotki telefonem, nakładki, kolaże, znaki
 *      wodne. Kryterium „fotka telefonem" nie miało oparcia w regulaminie.
 *  3 — obecna: zamknięta lista 12 kategorii wywiedzionych WPROST z regulaminu
 *      Allegro, osobne, ostrzejsze reguły dla miniaturki, jawny stan
 *      „niepewne". Usunięte kryterium „fotka telefonem" (patrz wyżej).
 */
export const RULESET_VERSION = 3;

/**
 * Skąd wzięte są reguły. Zapisane w kodzie, bo zasady Allegro się zmieniają
 * i za pół roku nikt nie odtworzy, na czym opierała się ta lista.
 *
 * ⚠️ `verifiedIndirectly` — strona regulaminu zwraca 403 dla klienta
 * automatycznego, więc brzmienie Załącznika nr 2 pochodzi z indeksu
 * wyszukiwarki, a nie z oryginału. Artykuł pomocy o miniaturkach odczytano
 * bezpośrednio. **Przy najbliższej okazji potwierdzić u źródła.**
 */
export const RULESET_SOURCE = {
  verifiedAt: "2026-09-21",
  verifiedIndirectly: true,
  documents: [
    {
      title: "Załącznik nr 2 do Regulaminu Allegro",
      url: "https://allegro.pl/regulamin/zalacznik/2",
      direct: false,
      note: "HTTP 403 dla klienta automatycznego — treść z indeksu wyszukiwarki",
    },
    {
      title: "Allegro Pomoc — Czym są miniaturki i jak je stosować",
      url: "https://help.allegro.com/sell/pl/a/czym-sa-miniaturki-i-jak-je-stosowac-zgodnie-z-naszymi-zasadami-D7aze0AkDh7",
      direct: true,
    },
  ],
} as const;

// ---- Kategorie --------------------------------------------------------------

export type ViolationCategory =
  | "INFOGRAPHIC"
  | "PROMO_TEXT_BADGE"
  | "SELLER_BRANDING"
  | "CONTACT_DATA"
  | "EXTERNAL_LINK"
  | "LOGISTICS_INFO"
  | "THIRD_PARTY_WATERMARK"
  | "COLLAGE_UNRELATED"
  | "MISLEADING_GRAPHIC"
  | "MAIN_NOT_WHITE_BG"
  | "MAIN_HAS_TEXT_OR_GRAPHICS"
  | "PROHIBITED_CONTENT";

/** Czy kategoria dotyczy każdego zdjęcia, czy wyłącznie miniaturki (poz. 1). */
export type CategoryScope = "all" | "main";

export interface CategoryDefinition {
  code: ViolationCategory;
  scope: CategoryScope;
  /** Nazwa dla człowieka — pieczątka w UI i kolumna w eksporcie. */
  label: string;
  /** Opis dla modelu — jedno zwięzłe zdanie, trafia do promptu. */
  prompt: string;
}

/**
 * Zamknięta lista kategorii. Model NIE MA PRAWA zwrócić niczego spoza niej —
 * nieznany kod unieważnia całą odpowiedź (patrz `parseAssessments`).
 */
export const CATEGORY_DEFINITIONS: readonly CategoryDefinition[] = [
  {
    code: "INFOGRAPHIC",
    scope: "all",
    label: "Infografika",
    prompt:
      "nałożona warstwa marketingowa: bloki tekstu, hasła, wypunktowane cechy, ikony z podpisami, kolorowe panele z napisami, ramki i banery tekstowe — w DOWOLNYM języku",
  },
  {
    code: "PROMO_TEXT_BADGE",
    scope: "all",
    label: "Treść promocyjna",
    prompt:
      "treści promocyjne i reklamowe: PROMOCJA, GRATIS, HIT, NOWOŚĆ, -50%, ceny, plakietki rabatowe",
  },
  {
    code: "SELLER_BRANDING",
    scope: "all",
    label: "Logo sprzedawcy",
    prompt:
      "logo sklepu sprzedawcy, nazwa sklepu, znak wodny sprzedawcy — UWAGA: logo producenta/marki na samym produkcie lub opakowaniu jest DOZWOLONE",
  },
  {
    code: "CONTACT_DATA",
    scope: "all",
    label: "Dane kontaktowe",
    prompt:
      "numer telefonu, e-mail, adres, nazwy komunikatorów, godziny pracy",
  },
  {
    code: "EXTERNAL_LINK",
    scope: "all",
    label: "Odesłanie na zewnątrz",
    prompt:
      "adres strony WWW, domena, kod QR, odwołanie do zewnętrznego sklepu",
  },
  {
    code: "LOGISTICS_INFO",
    scope: "all",
    label: "Informacja logistyczna",
    prompt:
      "informacje o wysyłce, płatności, zwrotach lub gwarancji sprzedawcy umieszczone jako grafika albo tekst na zdjęciu",
  },
  {
    code: "THIRD_PARTY_WATERMARK",
    scope: "all",
    label: "Cudzy znak wodny",
    prompt:
      "znak wodny lub sygnatura innego podmiotu (ryzyko naruszenia praw autorskich)",
  },
  {
    code: "COLLAGE_UNRELATED",
    scope: "all",
    label: "Kolaż / nie ten towar",
    prompt:
      "kolaż lub zestawienie produktów, które nie są przedmiotem tej oferty; zdjęcie nie dotyczy oferowanego towaru",
  },
  {
    code: "MISLEADING_GRAPHIC",
    scope: "all",
    label: "Grafika myląca",
    prompt:
      "grafika przesłaniająca produkt albo wprowadzająca w błąd co do zawartości zestawu, rozmiaru lub ilości",
  },
  {
    code: "MAIN_NOT_WHITE_BG",
    scope: "main",
    label: "Miniaturka: tło nie jest białe",
    prompt:
      "tło inne niż białe i jednolite (RGB 255,255,255 lub bardzo bliskie)",
  },
  {
    code: "MAIN_HAS_TEXT_OR_GRAPHICS",
    scope: "main",
    label: "Miniaturka: napis lub grafika",
    prompt:
      "jakikolwiek napis, piktogram, strzałka, ramka, ozdobnik lub znak wodny — na miniaturce reguły są SUROWSZE niż w galerii",
  },
  {
    code: "PROHIBITED_CONTENT",
    scope: "all",
    label: "Treść zakazana",
    prompt:
      "treści zakazane regulaminem, m.in. intymne części ciała poza dozwolonymi wyjątkami kategorii",
  },
] as const;

const CATEGORY_BY_CODE = new Map<string, CategoryDefinition>(
  CATEGORY_DEFINITIONS.map((d) => [d.code, d]),
);

export function isViolationCategory(value: unknown): value is ViolationCategory {
  return typeof value === "string" && CATEGORY_BY_CODE.has(value);
}

export function categoryDefinition(
  code: ViolationCategory,
): CategoryDefinition {
  // Bezpieczne: typ gwarantuje obecność, a mapa jest budowana z tej samej listy.
  return CATEGORY_BY_CODE.get(code) as CategoryDefinition;
}

/** Czy kategoria wolno przypisać zdjęciu na tej pozycji. */
export function categoryAllowedAt(
  code: ViolationCategory,
  isMainPhoto: boolean,
): boolean {
  return categoryDefinition(code).scope === "all" || isMainPhoto;
}

// ---- Werdykt ----------------------------------------------------------------

export type PhotoVerdict = "CLEAN" | "VIOLATION" | "UNCERTAIN";

export interface PhotoAssessment {
  /** Pozycja W WYSŁANEJ PACZCE, liczona od zera — NIE pozycja w galerii oferty. */
  photoIndex: number;
  verdict: PhotoVerdict;
  /** Niepuste dokładnie wtedy, gdy `verdict === "VIOLATION"`. */
  categories: ViolationCategory[];
  /** 0–1. */
  confidence: number;
  /** Jedno krótkie zdanie: co konkretnie widać. */
  evidence: string;
}

// ---- Prompt -----------------------------------------------------------------

/**
 * Prompt systemowy. **Nie przyjmuje żadnych argumentów — i to jest celowe.**
 *
 * 🔴 DWA POWODY, DLA KTÓRYCH NIC TU NIE MOŻE BYĆ ZMIENNE:
 *
 * 1. PROMPT CACHING działa na dokładnym dopasowaniu prefiksu, bajt w bajt.
 *    Poprzednia wersja wstawiała do promptu czułość wykrywania i listę
 *    włączonych kryteriów, przez co jedno zdjęcie mogło mieć do 192 różnych
 *    kluczy cache (3 czułości × 64 kombinacje kryteriów). Zmiana suwaka
 *    w ustawieniach kasowała cały cache i kazała zapłacić za skan od nowa.
 *    Teraz model ZAWSZE ocenia pełnym zestawem kategorii, a czułość i wybór
 *    kryteriów filtrują WYNIK (`applyDetectionFilter`) — lokalnie i za darmo.
 *
 * 2. Pozycja zdjęcia (miniaturka czy galeria) jest zmienna, więc trafia do
 *    wiadomości UŻYTKOWNIKA, nigdy tutaj. Gdyby siedziała w prompcie
 *    systemowym, każda paczka miałaby inny prefiks i cache nie trafiałby nigdy.
 *
 * ⚠️ O DŁUGOŚCI. Zlecenie zakładało, że prompt trzeba mocno skrócić. Po
 * policzeniu: przy grupowaniu 6 zdjęć w jedno wywołanie i odczycie z cache
 * (0,1× stawki) prompt kosztuje ułamek grosza na zdjęcie — ~2 % rachunku.
 * Tokeny OBRAZÓW to ~95 %. Dlatego prompt jest optymalizowany pod TRAFNOŚĆ,
 * nie pod długość; skracanie go kosztem precyzji byłoby oszczędzaniem na
 * niewłaściwej pozycji. Lista „co NIE jest naruszeniem" zostaje w całości —
 * to ona pilnuje progu precyzji ≥ 0,95.
 */
export function buildSystemPrompt(): string {
  const all = CATEGORY_DEFINITIONS.filter((d) => d.scope === "all")
    .map((d) => `- ${d.code}: ${d.prompt}`)
    .join("\n");
  const main = CATEGORY_DEFINITIONS.filter((d) => d.scope === "main")
    .map((d) => `- ${d.code}: ${d.prompt}`)
    .join("\n");

  return `Oceniasz zdjęcia ofert Allegro pod kątem ZGODNOŚCI Z REGULAMINEM.

Twoim jedynym zadaniem jest wskazać zdjęcia, które Allegro mogłoby z oferty
usunąć, oraz infografiki. Nic poza tym.

REGUŁA ŹRÓDŁOWA (Załącznik nr 2 do Regulaminu Allegro):
Zdjęcia muszą dotyczyć wyłącznie oferowanego towaru. Dozwolone jest pokazanie
towaru w kontekście zastosowania lub aranżacji. Zdjęcia mogą prezentować
certyfikaty, technologie i proste elementy graficzne (np. strzałki).
ZABRONIONE SĄ NAPISY — poza wyjątkami: logo marki lub producenta, oznaczenia
kolorów i wzorów, liczby i jednostki, oznaczenie użycia AI. Oferta nie może
zawierać reklam, treści promocyjnych ani danych kontaktowych.

=== NARUSZENIA — KAŻDE ZDJĘCIE ===
${all}

=== NARUSZENIA — TYLKO ZDJĘCIE GŁÓWNE (miniaturka) ===
Miniaturka ma surowsze zasady niż reszta galerii. Stosuj te kategorie WYŁĄCZNIE
do zdjęcia, które oznaczono jako główne.
${main}

=== CO NIE JEST NARUSZENIEM — NIE FLAGUJ TEGO ===
- poprawny packshot na białym lub jednolitym tle,
- zdjęcie aranżacyjne albo lifestyle z produktem w użyciu; W GALERII TŁO MOŻE
  BYĆ DOWOLNE (kolorowe, gradient, marmur, tkanina, wnętrze, model),
- tekst będący FIZYCZNĄ CZĘŚCIĄ produktu lub opakowania: etykieta, skład,
  gramatura, tytuł książki, nadruk na koszulce, oznaczenia na tarczy zegarka.
  Taki napis podlega perspektywie i krzywiznom opakowania i mieści się
  w obrysie produktu,
- logo marki lub producenta NA produkcie albo opakowaniu,
- oznaczenia kolorów i wzorów oraz liczby i jednostki („500 ml", „XL", „3 szt."),
- certyfikaty, oznaczenia technologii, strzałka wskazująca detal, powiększenie
  fragmentu, przekrój,
- oznaczenie, że zdjęcie wygenerowano lub zmodyfikowano z użyciem AI,
- jakość zdjęcia, ostrość, oświetlenie, cienie, amatorski charakter kadru —
  TO NIE JEST PRZEDMIOTEM TEJ OCENY.

=== ROZSTRZYGANIE WĄTPLIWOŚCI ===
Nie jesteś pewien? Zwróć UNCERTAIN. Nigdy nie zgaduj VIOLATION „na wszelki
wypadek" — oznaczone zdjęcie trafia na listę do usunięcia z oferty.

=== FORMAT ODPOWIEDZI ===
Zwróć WYŁĄCZNIE tablicę JSON, bez komentarzy, bez bloków kodu, bez wstępu.
Dokładnie jeden obiekt na każde otrzymane zdjęcie, w tej samej kolejności:
[{"photo_index":0,"verdict":"CLEAN","categories":[],"confidence":0.0,"evidence":""}]

Zasady wypełniania:
- "verdict": dokładnie jedno z CLEAN, VIOLATION, UNCERTAIN.
- "categories": niepuste WTEDY I TYLKO WTEDY, gdy verdict to VIOLATION.
  Wyłącznie kody z list powyżej. Nie wymyślaj własnych.
- Kategorii MAIN_* używaj tylko dla zdjęcia oznaczonego jako główne.
- "confidence": liczba od 0 do 1.
- "evidence": jedno krótkie zdanie po polsku, co konkretnie widać.`;
}

/**
 * Wiadomość użytkownika towarzysząca paczce zdjęć. Tu — i tylko tu — trafia
 * informacja o pozycjach, bo jest zmienna i nie może zaburzać cache promptu.
 */
export function buildUserInstruction(isMainPhoto: boolean[]): string {
  const count = isMainPhoto.length;
  const mainIndex = isMainPhoto.findIndex(Boolean);
  const positionInfo =
    mainIndex >= 0
      ? `Zdjęcie o indeksie ${mainIndex} jest ZDJĘCIEM GŁÓWNYM (miniaturką) oferty — stosuj do niego także kategorie MAIN_*.`
      : "W tej paczce NIE MA zdjęcia głównego — kategorie MAIN_* są zabronione dla wszystkich tych zdjęć.";

  return `Otrzymujesz ${count} ${count === 1 ? "zdjęcie" : "zdjęć"} z jednej oferty, w kolejności.
${positionInfo}
Zwróć tablicę JSON z dokładnie ${count} obiektami, o indeksach od 0 do ${count - 1}.`;
}

// ---- Walidacja odpowiedzi ---------------------------------------------------

export type ParseFailureCode =
  | "not_json"
  | "not_array"
  | "wrong_count"
  | "bad_index"
  | "bad_verdict"
  | "unknown_category"
  | "categories_mismatch"
  | "main_category_misplaced";

export type ParseResult =
  | { ok: true; assessments: PhotoAssessment[] }
  | { ok: false; code: ParseFailureCode; message: string; retryHint: string };

/** Wyłuskuje tablicę JSON z odpowiedzi odpornie na bloki kodu i prozę. */
function extractJsonArray(text: string): unknown | null {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const candidates = [cleaned];
  const first = cleaned.indexOf("[");
  const last = cleaned.lastIndexOf("]");
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // spróbuj następnego kandydata
    }
  }
  return null;
}

/**
 * Waliduje odpowiedź modelu dla paczki zdjęć.
 *
 * 🔴 KAŻDE ODSTĘPSTWO OD KONTRAKTU UNIEWAŻNIA CAŁĄ ODPOWIEDŹ. Nie ratujemy
 * częściowych wyników, nie podstawiamy wartości domyślnych, nie zgadujemy.
 *
 * Poprzednia wersja robiła dokładnie odwrotnie: nierozpoznana klasyfikacja
 * cicho stawała się „OK", czyli „zdjęcie czyste". Awaria semantyczna udawała
 * wynik — a to najpoważniejszy błąd, jaki ta funkcja może popełnić, bo
 * zaśmiecone zdjęcie znika z raportu bez śladu. Odrzucona odpowiedź jest
 * ponawiana, a po drugiej porażce zdjęcie dostaje `ANALYSIS_FAILED`.
 *
 * @param isMainPhoto pozycje w paczce: `true` = zdjęcie główne oferty
 */
export function parseAssessments(
  text: string,
  isMainPhoto: boolean[],
): ParseResult {
  const expected = isMainPhoto.length;
  const data = extractJsonArray(text);

  if (data === null) {
    return {
      ok: false,
      code: "not_json",
      message: "Model nie zwrócił poprawnego JSON-a.",
      retryHint:
        "Odpowiedz WYŁĄCZNIE tablicą JSON, bez żadnego tekstu przed nią ani po niej.",
    };
  }
  if (!Array.isArray(data)) {
    return {
      ok: false,
      code: "not_array",
      message: "Oczekiwano tablicy JSON, otrzymano inny typ.",
      retryHint: `Odpowiedz tablicą JSON z dokładnie ${expected} obiektami.`,
    };
  }
  if (data.length !== expected) {
    return {
      ok: false,
      code: "wrong_count",
      message: `Oczekiwano ${expected} ocen, otrzymano ${data.length}.`,
      retryHint: `Zwróć dokładnie ${expected} obiektów — po jednym na każde zdjęcie.`,
    };
  }

  const assessments: PhotoAssessment[] = [];
  const seen = new Set<number>();

  for (const raw of data) {
    if (!raw || typeof raw !== "object") {
      return {
        ok: false,
        code: "not_array",
        message: "Element tablicy nie jest obiektem.",
        retryHint: "Każdy element tablicy musi być obiektem JSON.",
      };
    }
    const row = raw as Record<string, unknown>;

    // --- indeks ---
    const photoIndex = Number(row.photo_index);
    if (
      !Number.isInteger(photoIndex) ||
      photoIndex < 0 ||
      photoIndex >= expected ||
      seen.has(photoIndex)
    ) {
      return {
        ok: false,
        code: "bad_index",
        message: `Nieprawidłowy lub powtórzony photo_index: ${String(row.photo_index)}.`,
        retryHint: `Użyj każdego indeksu od 0 do ${expected - 1} dokładnie raz.`,
      };
    }
    seen.add(photoIndex);

    // --- werdykt ---
    const verdictRaw = String(row.verdict ?? "").toUpperCase();
    if (
      verdictRaw !== "CLEAN" &&
      verdictRaw !== "VIOLATION" &&
      verdictRaw !== "UNCERTAIN"
    ) {
      return {
        ok: false,
        code: "bad_verdict",
        message: `Nieznany werdykt: „${String(row.verdict)}".`,
        retryHint: "Pole verdict musi być jednym z: CLEAN, VIOLATION, UNCERTAIN.",
      };
    }
    const verdict = verdictRaw as PhotoVerdict;

    // --- kategorie ---
    const rawCategories = Array.isArray(row.categories) ? row.categories : [];
    const categories: ViolationCategory[] = [];
    for (const item of rawCategories) {
      if (!isViolationCategory(item)) {
        return {
          ok: false,
          code: "unknown_category",
          message: `Nieznana kategoria: „${String(item)}".`,
          retryHint:
            "Używaj wyłącznie kodów kategorii wymienionych w instrukcji. Nie twórz własnych.",
        };
      }
      if (!categoryAllowedAt(item, isMainPhoto[photoIndex] === true)) {
        return {
          ok: false,
          code: "main_category_misplaced",
          message: `Kategoria ${item} dotyczy wyłącznie zdjęcia głównego, a przypisano ją zdjęciu ${photoIndex}.`,
          retryHint:
            "Kategorii MAIN_* używaj tylko dla zdjęcia wskazanego jako główne.",
        };
      }
      if (!categories.includes(item)) categories.push(item);
    }

    // --- spójność: kategorie niepuste ⇔ VIOLATION ---
    if (verdict === "VIOLATION" && categories.length === 0) {
      return {
        ok: false,
        code: "categories_mismatch",
        message: `Werdykt VIOLATION bez podanej kategorii (zdjęcie ${photoIndex}).`,
        retryHint: "Przy VIOLATION podaj co najmniej jedną kategorię naruszenia.",
      };
    }
    if (verdict !== "VIOLATION" && categories.length > 0) {
      return {
        ok: false,
        code: "categories_mismatch",
        message: `Werdykt ${verdict} z niepustą listą kategorii (zdjęcie ${photoIndex}).`,
        retryHint:
          "Kategorie podawaj wyłącznie przy VIOLATION; przy CLEAN i UNCERTAIN zostaw pustą tablicę.",
      };
    }

    // --- pewność ---
    const confidenceRaw = Number(row.confidence);
    // Brak pewności nie może po cichu stać się „średnią" — przy niepoprawnej
    // wartości przyjmujemy 0, czyli „model nic nie deklaruje". Zero nie awansuje
    // zdjęcia do naruszenia przy żadnym progu czułości.
    const confidence = Number.isFinite(confidenceRaw)
      ? Math.min(1, Math.max(0, confidenceRaw))
      : 0;

    assessments.push({
      photoIndex,
      verdict,
      categories,
      confidence,
      evidence: typeof row.evidence === "string" ? row.evidence.trim() : "",
    });
  }

  assessments.sort((a, b) => a.photoIndex - b.photoIndex);
  return { ok: true, assessments };
}

// ---- Filtr wyświetlania (czułość + wybrane kryteria) -----------------------

export type DetectionSensitivity = "low" | "medium" | "high";

/**
 * Próg pewności, od którego naruszenie jest pokazywane JAKO naruszenie.
 * Poniżej progu werdykt spada do `UNCERTAIN` — czyli na listę do ręcznego
 * przejrzenia, a nie do usunięcia.
 */
export const SENSITIVITY_THRESHOLD: Record<DetectionSensitivity, number> = {
  low: 0.85,
  medium: 0.6,
  high: 0.3,
};

export interface DetectionFilter {
  sensitivity: DetectionSensitivity;
  /** Kategorie, którymi użytkownik jest zainteresowany. Pusty zbiór = wszystkie. */
  enabledCategories?: ViolationCategory[];
}

/**
 * Nakłada ustawienia użytkownika na werdykt modelu.
 *
 * 🔴 Filtr jest LOKALNY i DARMOWY — to właśnie dlatego czułość i lista kryteriów
 * nie wchodzą już do promptu ani do klucza cache. Przestawienie suwaka
 * przelicza istniejące wyniki zamiast kupować je od nowa.
 *
 * Filtr potrafi wyłącznie ZŁAGODZIĆ werdykt (VIOLATION → UNCERTAIN → CLEAN),
 * nigdy go nie zaostrza. Podniesienie czułości nie wyprodukuje naruszenia,
 * którego model nie zgłosił.
 */
export function applyDetectionFilter(
  assessment: PhotoAssessment,
  filter: DetectionFilter,
): PhotoAssessment {
  if (assessment.verdict !== "VIOLATION") return assessment;

  const enabled = filter.enabledCategories;
  const categories =
    enabled && enabled.length > 0
      ? assessment.categories.filter((cat) => enabled.includes(cat))
      : assessment.categories;

  // Użytkownik wyłączył wszystkie kategorie, które tu wystąpiły — zdjęcie go
  // nie interesuje. To nie jest „czyste" w sensie regulaminu, ale w sensie
  // jego bieżącego pytania — tak.
  if (categories.length === 0) {
    return { ...assessment, verdict: "CLEAN", categories: [] };
  }

  if (assessment.confidence < SENSITIVITY_THRESHOLD[filter.sensitivity]) {
    return { ...assessment, verdict: "UNCERTAIN", categories: [] };
  }

  return { ...assessment, categories };
}

/**
 * Klasa pozycji zdjęcia na potrzeby klucza cache.
 *
 * 🔴 DLACZEGO TO MUSI BYĆ W KLUCZU. Kategorie MAIN_* zależą od POZYCJI, więc
 * ten sam plik użyty jako miniaturka w jednej ofercie i jako czwarte zdjęcie
 * w innej ma prawo dostać RÓŻNE werdykty. Klucz bez pozycji podałby werdykt
 * tej oferty, która trafiła do analizy pierwsza.
 *
 * Rozróżniamy tylko dwie klasy, nie numer pozycji: zdjęcia z galerii mają
 * identyczne reguły niezależnie od tego, czy stoją na trzecim czy na piątym
 * miejscu, a rozdzielanie ich kasowałoby trafienia w cache bez powodu.
 */
export type PositionClass = "main" | "gallery";

export function positionClassFor(isMainPhoto: boolean): PositionClass {
  return isMainPhoto ? "main" : "gallery";
}

// ---- Mapowanie pól interfejsu na kategorie ---------------------------------

/**
 * Które kategorie kryje pod sobą jeden przełącznik w panelu ustawień.
 *
 * Kategorii jest 12, a przełączników 9 — kilka kategorii naturalnie chodzi
 * w parach i rozbijanie ich dałoby użytkownikowi wybór bez znaczenia
 * (nikt nie chce ścigać numeru telefonu na zdjęciu, ale już adresu strony nie).
 */
export const CRITERIA_TO_CATEGORIES: Record<string, ViolationCategory[]> = {
  infographic: ["INFOGRAPHIC"],
  marketingOverlay: ["PROMO_TEXT_BADGE"],
  sellerBranding: ["SELLER_BRANDING"],
  contactData: ["CONTACT_DATA", "EXTERNAL_LINK"],
  logistics: ["LOGISTICS_INFO"],
  watermark: ["THIRD_PARTY_WATERMARK"],
  collage: ["COLLAGE_UNRELATED", "MISLEADING_GRAPHIC"],
  mainPhotoRules: ["MAIN_NOT_WHITE_BG", "MAIN_HAS_TEXT_OR_GRAPHICS"],
  prohibited: ["PROHIBITED_CONTENT"],
};

/**
 * Zamienia zaznaczone przełączniki na listę kategorii do pokazania.
 *
 * ⚠️ Gdy użytkownik odznaczy WSZYSTKO, zwracamy listę jednoelementową
 * z wartością niemożliwą do wystąpienia zamiast pustej — pusta lista znaczy
 * w `applyDetectionFilter` „wszystkie włączone", więc odznaczenie wszystkiego
 * pokazałoby wszystko. Dokładnie odwrotnie, niż chciał użytkownik.
 */
export function enabledCategoriesFrom(
  criteria: Record<string, boolean>,
): ViolationCategory[] {
  const out: ViolationCategory[] = [];
  for (const [key, categories] of Object.entries(CRITERIA_TO_CATEGORIES)) {
    if (criteria[key]) out.push(...categories);
  }
  if (out.length === 0) {
    // Żadna prawdziwa kategoria się z tym nie zrówna, więc filtr wypuści zero
    // naruszeń — czyli to, o co użytkownik poprosił.
    return ["__NIC__" as ViolationCategory];
  }
  return out;
}

/** Czy lista kategorii pokrywa cały ruleset (wtedy filtrowanie jest zbędne). */
export function coversAllCategories(categories: ViolationCategory[]): boolean {
  return CATEGORY_DEFINITIONS.every((d) => categories.includes(d.code));
}
