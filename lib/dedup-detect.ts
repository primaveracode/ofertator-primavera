/**
 * Wykrywanie zduplikowanych ofert Allegro — CZYSTA, DETERMINISTYCZNA LOGIKA.
 *
 * 🔴 ZERO wywołań sieciowych, ZERO modeli AI, ZERO importów z `lib/allegro.ts`.
 * Wejście: tablica ofert (dane już pobrane). Wyjście: RAPORT (dane, nie akcje).
 * Ten podział jest twardy — dzięki niemu moduł kompiluje się przez
 * `tests/tsconfig.json` i uruchamia czystym Nodem, bez atrap i bez kosztów.
 *
 * Duplikat = dwie lub więcej ofert na TEN SAM poprawny EAN, będące tym samym
 * POJEDYNCZYM produktem. Zestawy i komplety są chronione — patrz `detectSetSignals`.
 *
 * Moduł NIE wybiera oferty „do zachowania" i NIE proponuje, którą wygasić —
 * to robi osobno `lib/dedup-suggest.ts` (D-28, 21.10: podpowiedź na podstawie
 * sprzedaży, wizyt i obserwujących; zastąpiła D-7/D-12).
 */
import type {
  DedupOfferInput,
  DedupReport,
  DedupSkippedOffer,
  DuplicateGroup,
  DuplicateGroupStatus,
  DuplicateOffer,
  DuplicateOfferKind,
  EanSource,
  SetSignal,
  VariantDifference,
} from "@/types";

// ===================== NORMALIZACJA I WALIDACJA EAN =====================

/**
 * Długości akceptowanych kodów GTIN. Wszystkie używają tej samej cyfry
 * kontrolnej (mod 10), więc walidacja jest wspólna:
 *   8  = GTIN-8  (EAN-8)
 *   12 = GTIN-12 (UPC-A — trafia się przy produktach z USA)
 *   13 = GTIN-13 (EAN-13, najczęstszy)
 *   14 = GTIN-14 (opakowania zbiorcze)
 */
export const ACCEPTED_GTIN_LENGTHS = [8, 12, 13, 14];

/**
 * Sprawdza cyfrę kontrolną GTIN (mod 10). Idąc od PRAWEJ strony ładunku
 * (bez cyfry kontrolnej), wagi to naprzemiennie 3 i 1, zaczynając od 3.
 * Cyfra kontrolna = (10 − suma mod 10) mod 10.
 *
 * To jedyne zabezpieczenie przed zgrupowaniem ofert po literówce w kodzie —
 * a zgrupowanie po błędnym EAN-ie oznaczałoby wskazanie CUDZEGO produktu
 * jako duplikatu.
 */
export function gtinChecksumValid(digits: string): boolean {
  if (!/^\d+$/.test(digits) || digits.length < 8) return false;
  const payload = digits.slice(0, -1);
  const check = Number(digits[digits.length - 1]);
  let sum = 0;
  for (let i = payload.length - 1, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += Number(payload[i]) * weight;
  }
  return (10 - (sum % 10)) % 10 === check;
}

export interface EanNormalization {
  /**
   * Kanoniczny klucz do porównań: cyfry dopełnione zerami do 14 znaków.
   * Tak porównuje się GTIN-y zgodnie ze standardem — dzięki temu UPC-12
   * „036000291452" i jego 13-cyfrowy odpowiednik „0036000291452" trafiają
   * do tej samej grupy (to fizycznie ten sam produkt).
   */
  key: string | null;
  /** Postać do pokazania człowiekowi: same cyfry, bez dopełnienia. */
  ean: string | null;
  valid: boolean;
  /** Dlaczego odrzucono (komunikat po polsku, gotowy do raportu). */
  reason?: string;
}

/**
 * Normalizuje EAN: przycina odstępy, usuwa wszystko poza cyframi, sprawdza
 * długość i cyfrę kontrolną.
 *
 * Oferta bez POPRAWNEGO EAN-u jest z analizy POMIJANA — nigdy nie grupujemy
 * po pustej ani niepoprawnej wartości.
 */
export function normalizeEan(raw: string | null | undefined): EanNormalization {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { key: null, ean: null, valid: false, reason: "brak EAN-u w ofercie" };
  }
  const digits = text.replace(/\D/g, "");
  if (!digits) {
    return { key: null, ean: null, valid: false, reason: "EAN nie zawiera cyfr" };
  }
  if (!ACCEPTED_GTIN_LENGTHS.includes(digits.length)) {
    return {
      key: null,
      ean: digits,
      valid: false,
      reason: `nieprawidłowa długość EAN-u (${digits.length} cyfr — oczekiwano 8, 12, 13 lub 14)`,
    };
  }
  if (!gtinChecksumValid(digits)) {
    return {
      key: null,
      ean: digits,
      valid: false,
      reason: "błędna cyfra kontrolna EAN-u",
    };
  }
  // Same zera przechodzą cyfrę kontrolną (suma 0 → cyfra 0), ale to wypełniacz,
  // nie kod produktu — zgrupowałyby RÓŻNE produkty (audyt 30.10, pkt 2).
  if (/^0+$/.test(digits)) {
    return { key: null, ean: digits, valid: false, reason: "EAN z samych zer (wypełniacz, nie kod produktu)" };
  }
  return { key: digits.padStart(14, "0"), ean: digits, valid: true };
}

/** Czy ciąg cyfr jest poprawnym kodem GTIN (długość + cyfra kontrolna, nie same zera). */
function isValidGtin(digits: string): boolean {
  return ACCEPTED_GTIN_LENGTHS.includes(digits.length) && gtinChecksumValid(digits) && !/^0+$/.test(digits);
}

/**
 * Wyszukuje w tekście (np. w opisie oferty) POPRAWNE kody EAN.
 *
 * Świadomie NIE przesuwamy okna po długich ciągach cyfr. Cyfra kontrolna zgadza
 * się przypadkiem w co dziesiątym oknie, więc jeden numer telefonu albo długi
 * numer katalogowy „wyprodukowałby" kilka fałszywych EAN-ów — a to zapaliłoby
 * sygnał „wiele EAN-ów w opisie" i oznaczyło zwykłą ofertę jako zestaw.
 *
 * Sprawdzamy więc tylko:
 *  1. cały ciąg (obsługuje zapis z odstępami, np. „5 901234 123457"),
 *  2. jego fragmenty rozdzielone odstępami (dwa kody obok siebie).
 */
export function findEansInText(text: string | null | undefined): string[] {
  const found = new Set<string>();
  for (const match of String(text ?? "").matchAll(/\d[\d\s-]{6,}\d/g)) {
    const run = match[0];
    const whole = run.replace(/\D/g, "");
    if (isValidGtin(whole)) {
      found.add(whole);
      continue;
    }
    for (const chunk of run.split(/[\s-]+/)) {
      const digits = chunk.replace(/\D/g, "");
      if (isValidGtin(digits)) found.add(digits);
    }
  }
  return Array.from(found);
}

// ===================== NORMALIZACJA TEKSTU I PODOBIEŃSTWO =====================

/**
 * Zdejmuje znaki łączące (U+0300–U+036F), które zostają po rozkładzie NFD —
 * ogonki, kreski i kropki polskich liter.
 *
 * Zapisane przez kody, NIE przez zakres w wyrażeniu regularnym, bo te znaki są
 * w edytorze NIEWIDZIALNE: `/[ ̀- ͯ]/` wygląda jak puste nawiasy i przy pierwszej
 * edycji pliku ktoś by je skasował, nie wiedząc, że tam były. Ta sama zasada,
 * co przy `THOUSAND_SEPARATORS` w `lib/parse-offer-ids.ts`.
 * (Nie używamy `\p{M}` — wymaga ES2018, a projekt celuje w ES2017.)
 */
const COMBINING_MARK_FROM = 0x0300;
const COMBINING_MARK_TO = 0x036f;

/**
 * Wyrażenie budowane Z KODÓW (patrz wyżej — znaki zakresu są niewidoczne).
 * Zastąpiło pętlę doklejającą znak po znaku: przy opisie ~5,6 kB to była jedna
 * z najdroższych operacji raportu (docs/PERFORMANCE_AUDIT.md, W2).
 */
const COMBINING_MARKS_RE = new RegExp(
  `[${String.fromCharCode(COMBINING_MARK_FROM)}-${String.fromCharCode(COMBINING_MARK_TO)}]+`,
  "g",
);

function stripCombiningMarks(value: string): string {
  return value.replace(COMBINING_MARKS_RE, "");
}

/**
 * Sprowadza tekst do postaci porównywalnej: małe litery, bez polskich znaków
 * diakrytycznych, bez znaków specjalnych, z rozdzieleniem liczby od jednostki
 * („50ml" → „50 ml"), żeby „50 ml" i „50ml" dawały te same tokeny.
 *
 * UWAGA: „ł" NIE rozkłada się przez NFD (to osobny znak Unicode), dlatego
 * podmieniamy je ręcznie. Bez tego „żel" i „zel" pasowały do siebie,
 * ale „miłość" i „milosc" już nie.
 */
function foldWith(value: string | null | undefined, extraAllowed: string): string {
  const keep = extraAllowed.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  return stripCombiningMarks(
    String(value ?? "")
      .toLowerCase()
      .replace(/ł/g, "l")
      .normalize("NFD"),
  )
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(new RegExp(`[^a-z0-9${keep}]+`, "g"), " ")
    .trim();
}

export function foldText(value: string | null | undefined): string {
  return foldWith(value, "");
}

/**
 * Jak `foldText`, ale ZACHOWUJE znak „+". Potrzebne wyłącznie do rozpoznania
 * układu „produkt + produkt" — zwykłe zwinięcie tekstu wycina „+" razem z resztą
 * znaków specjalnych, więc wzorzec nigdy by się nie dopasował.
 */
function foldTextWithPlus(value: string | null | undefined): string {
  return foldWith(value, "+");
}

/** Tokeny tytułu — unikalne, w postaci znormalizowanej. */
export function tokenize(value: string | null | undefined): string[] {
  const folded = foldText(value);
  if (!folded) return [];
  return Array.from(new Set(folded.split(" ").filter(Boolean)));
}

/** Podobieństwo zbiorów tokenów (Jaccard): |A ∩ B| / |A ∪ B|. */
export function jaccardTokens(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let intersection = 0;
  for (const token of a) if (setB.has(token)) intersection++;
  const union = a.length + b.length - intersection;
  return union === 0 ? 1 : intersection / union;
}

/** Odległość Levenshteina (dwa wiersze DP — wystarczy dla tytułów ofert). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[b.length];
}

/**
 * Podobieństwo tytułów (0–1) — bierzemy WIĘKSZĄ z dwóch miar:
 *  - Jaccard na zbiorach tokenów (odporny na kolejność słów),
 *  - Levenshtein na tokenach posortowanych alfabetycznie (odporny na literówki
 *    i końcówki fleksyjne, których Jaccard nie wybacza).
 * Jedna miara sama w sobie zaniża wynik dla oczywistych duplikatów: Jaccard
 * karze każde dodatkowe słowo, a Levenshtein — inną kolejność słów.
 */
export function titleSimilarity(a: string, b: string): number {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  if (tokensA.length === 0 && tokensB.length === 0) return 1;
  const jaccard = jaccardTokens(tokensA, tokensB);
  const sortedA = [...tokensA].sort().join(" ");
  const sortedB = [...tokensB].sort().join(" ");
  const maxLen = Math.max(sortedA.length, sortedB.length);
  const lev = maxLen === 0 ? 1 : 1 - levenshtein(sortedA, sortedB) / maxLen;
  return Math.max(jaccard, lev);
}

// ===================== TOKENY RÓŻNICUJĄCE WARIANT =====================

/**
 * 🔴 NAJGROŹNIEJSZA POMYŁKA W TEJ FUNKCJI: dwa WARIANTY tego samego produktu
 * (kolor, pojemność, odcień), którym sprzedawca wpisał WSPÓLNY EAN.
 *
 * Grupowanie po EAN-ie wrzuca je do jednej grupy, a próg podobieństwa tytułów
 * ich nie ratuje, bo `titleSimilarity` bierze WIĘKSZĄ z dwóch miar, a Levenshtein
 * na sklejonych tokenach jest zależny od DŁUGOŚCI tytułu. Tytuły Allegro mają
 * 75 znaków i są wypchane słowami kluczowymi, więc jednosłowna różnica ginie.
 * Zmierzone przed naprawą, przy progu 0,90:
 *
 *   „…OPI Infinite Shine BIG APPLE RED 15 ml" vs „…PINK 15 ml"   -> 0,9310
 *   „…Lancome …woda perfumowana 50 ml oryginal" vs „…100 ml …"   -> 0,9726
 *   „…Maybelline Color Sensational odcien 132 …" vs „…148 …"     -> 0,9655
 *
 * Wszystkie trzy wychodziły jako **czysty DUPLIKAT** z uzasadnieniem „zgodne
 * tytuły, brak sygnałów zestawu" — czyli z zachętą do zamknięcia.
 *
 * Dlatego detektor działa NIEZALEŻNIE od miary podobieństwa i jest celowo wąski:
 * patrzy wyłącznie na tokeny obecne w JEDNYM tytule, a nieobecne w drugim, i to
 * tylko takie, które wyglądają na znacznik wariantu. Różnica w zwykłym słowie
 * opisowym („oryginal") NIE zapala sygnału, więc czyste duplikaty zostają czyste.
 */

/**
 * Rdzenie nazw kolorów (PL + EN). Lista WŁASNA, celowo nieduża — ma łapać
 * warianty kolorystyczne, a nie każde słowo, które bywa kolorem.
 *
 * Świadomie NIE importujemy `COLOR_STEMS` z `lib/description-edit.ts`: tamten
 * moduł jest chroniony (ochrona wariantów przy edycji opisów), a jego lista
 * służy innemu celowi — maskowaniu fraz w treści, nie porównywaniu tytułów.
 */
/**
 * Polskie rdzenie nazw kolorów — Z GWIAZDKĄ W DOMYŚLE, bo odmiana zmienia
 * końcówkę („czerwony", „czerwona", „czerwonym"). Ta sama konwencja co
 * w słowniku zestawów (D-19).
 */
export const VARIANT_COLOR_STEMS_PL = [
  "bial", "czarn", "czerwon", "zielon", "niebiesk", "granatow", "zolt",
  "pomaranczow", "rozow", "fioletow", "brazow", "bezow", "szar", "srebrn",
  "zlot", "kremow", "turkusow", "bordow", "miedzian", "przezroczyst",
];

/**
 * Angielskie nazwy kolorów — dopasowanie DOKŁADNE, nie rdzeniowe.
 *
 * ⚠️ Rdzeń byłby tu szkodliwy: „red" zapalałoby się w „REDukcja", „rose"
 * w „ROSEmary", „teal" w „TEALight". To ta sama pułapka, którą w słowniku
 * zestawów rozwiązano zakazem gwiazdki przy „set".
 */
export const VARIANT_COLORS_EN = [
  "white", "black", "red", "green", "blue", "navy", "yellow", "orange", "pink",
  "purple", "violet", "brown", "beige", "grey", "gray", "silver", "gold",
  "ivory", "coral", "teal", "burgundy", "rose", "nude",
];

/**
 * Sama liczba — pojemność („50 ml"), numer odcienia („132"), rozmiar.
 *
 * Wystarczy sprawdzać liczby, bo `foldText` rozdziela cyfry od liter
 * („50ml" → „50 ml"), więc token nigdy nie miesza jednych z drugimi.
 */
const VARIANT_NUMBER_RE = /^\d{1,5}([.,]\d+)?$/;

export type VariantDifferenceKind = "measure" | "color";

function classifyVariantToken(token: string): VariantDifferenceKind | null {
  if (VARIANT_NUMBER_RE.test(token)) return "measure";
  if (VARIANT_COLORS_EN.includes(token)) return "color";
  if (VARIANT_COLOR_STEMS_PL.some((stem) => token.startsWith(stem))) return "color";
  return null;
}

/** Tokeny tytułu z licznościami (bez odduplikowania, w przeciwieństwie do `tokenize`). */
function countTokens(value: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of foldText(value).split(" ")) {
    if (token) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

const VARIANT_LABEL: Record<VariantDifferenceKind, string> = {
  measure: "różna WIELKOŚĆ / liczba w tytule",
  color: "różna NAZWA KOLORU w tytule",
};

/**
 * Zwraca tokeny, które odróżniają dwa tytuły w sposób typowy dla WARIANTU —
 * wyłącznie przy SPRZECZNOŚCI (D-29, 29.10).
 *
 * Porównujemy różnicę symetryczną zbiorów tokenów — token obecny po obu
 * stronach (np. „SPF 50" w obu tytułach) nie jest różnicą, choć jest liczbą.
 *
 * Sprzeczność = OBA tytuły mają własny znacznik tego samego rodzaju
 * („50" vs „100", „red" vs „pink"). Znacznik obecny tylko w jednym tytule
 * („Krem 50 ml" vs „Krem nawilżający") to inaczej napisany tytuł, a nie inny
 * wariant — przy tym samym EAN-ie użytkownik chce takie grupy jako czyste
 * duplikaty („jeżeli nie ma dodatkowych informacji, tylko tytuł trochę inny").
 */
export function findVariantDifferences(a: string, b: string): VariantDifference[] {
  // Liczności, nie zbiory (poprawka 04.11, audyt 30.10): „SPF 30 50 ml" vs „SPF 50 50 ml"
  // jako zbiory dawały {30, 50} ⊃ {50} — brak różnicy po stronie B i „czysty duplikat".
  // Drugie „50" po stronie B to własny znacznik, którego A nie ma.
  const tokensA = countTokens(a);
  const tokensB = countTokens(b);

  const unmatched = (from: Map<string, number>, other: Map<string, number>) => {
    const byKind: Record<VariantDifferenceKind, string[]> = { measure: [], color: [] };
    for (const [token, count] of from) {
      if (count <= (other.get(token) ?? 0)) continue;
      const kind = classifyVariantToken(token);
      if (kind) byKind[kind].push(token);
    }
    return byKind;
  };
  const onlyA = unmatched(tokensA, tokensB);
  const onlyB = unmatched(tokensB, tokensA);

  const out: VariantDifference[] = [];
  for (const kind of ["measure", "color"] as const) {
    if (onlyA[kind].length === 0 || onlyB[kind].length === 0) continue;
    for (const token of [...onlyA[kind], ...onlyB[kind]]) {
      out.push({ token, kind, label: `„${token}" — ${VARIANT_LABEL[kind]}` });
    }
  }
  return out;
}

// ===================== KLASYFIKACJA: ZESTAW CZY POJEDYNCZY PRODUKT =====================

/**
 * Słowa wskazujące na zestaw/komplet. Dopasowanie na tekście znormalizowanym
 * przez `foldText`, zawsze od granicy słowa.
 *
 * KONWENCJA: końcowa **gwiazdka = rdzeń** (dopasuj słowo zaczynające się tak
 * samo). Bez niej wpis musi zgadzać się w CAŁOŚCI.
 *
 * Gwiazdka jest tu konieczna, bo polska odmiana zmienia końcówki: „w KOMPLECIE",
 * „z ZESTAWEM", „dwa PAKIETY". Wypisywanie wszystkich form byłoby nie do
 * utrzymania, a przeoczona forma to zestaw wpuszczony do grupy „czystych
 * duplikatów" — najgroźniejszy rodzaj pomyłki w tej funkcji.
 *
 * ⚠️ „set" NIE ma gwiazdki celowo. Jako rdzeń zapalałby się w „SETting spray",
 * „SETka", „SETer" — a takich nazw w perfumerii jest pełno.
 */
export const DEFAULT_SET_WORDS = [
  "zestaw*", // zestaw, zestawy, zestawie, zestawem, zestawow
  "komplet*", // komplet, kompletu, komplety, kompletem
  "komplec*", // „w komplecie" — polski celownik zmienia rdzeń (t → c)
  "pakiet*", // pakiet, pakiety, pakietem
  "pakiec*", // „w pakiecie"
  "combo",
  "duopack",
  "duo pack",
  "twinpack",
  "tripack",
  "multipack",
  "bundle",
  "set", // BEZ gwiazdki — patrz ostrzeżenie wyżej
  "dwupak*",
  "trojpak*",
  "wielopak*",
  "2w1",
  "3w1",
  "4w1",
  "2 w 1",
  "3 w 1",
  // 04.11 (audyt 30.10, pkt 3): zestawy dotąd nierozpoznawane. „duo" bez gwiazdki —
  // nazwa kleju do rzęs DUO też zapali sygnał, ale to pomyłka w bezpieczną stronę
  // (grupa do weryfikacji, bez podpowiedzi zamknięcia).
  "duo",
  "coffret",
  "giftset",
  "gift set",
  "kpl",
  "z kosmetyczk*",
];

/**
 * Wzorce ilości i wielopaków (źródła wyrażeń regularnych, stosowane do tekstu
 * po `foldText`). Konfigurowalne, bo to najczęstsze źródło fałszywych alarmów:
 * „100 szt" bywa JEDNYM opakowaniem płatków, a nie zestawem stu produktów.
 * Fałszywy alarm kieruje ofertę do ręcznej weryfikacji — czyli myli się
 * w stronę bezpieczną.
 */
export const DEFAULT_QUANTITY_PATTERNS = [
  "\\b\\d+\\s*x\\s*\\d", // „2x50 ml", „2 x 50"
  "\\b\\d+\\s*x\\b", // „2x", „3 x"
  // „x2"… „x12" — wielopak. Nie „X 50" (nazwa produktu, audyt 30.10).
  "\\bx\\s*(?:[2-9]|1[0-2])\\b",
  "\\b\\d+\\s*szt\\b", // „3 szt"
  "\\bsztuk\\w*\\b",
  // „2 opakowania" — samo „opakowanie 50 ml" to jeden produkt (audyt 30.10).
  "\\b\\d+\\s*opak\\w*\\b",
  "\\bzgrzewk\\w*\\b",
  "\\bkarton\\w*\\b",
  // „2-pack", „3 pack" (myślnik znika przy zwijaniu tekstu).
  "\\b\\d+\\s*pack\\w*\\b",
  // Bez „palet*": w kosmetykach „paleta cieni" to jeden produkt (audyt 30.10).
];

/**
 * Słowa oznaczające dodatek/gratis. Świadomie BEZ samego „prezent" —
 * „idealny na prezent" to zwrot marketingowy obecny w połowie opisów
 * w perfumerii i zalałby raport fałszywymi zestawami.
 */
export const DEFAULT_BONUS_WORDS = ["gratis*", "bonus*", "w prezencie"];

/** Jednostki miary — używane do rozpoznania „produkt + produkt". */
const UNIT_GROUP = "(?:ml|l|g|kg|mg|szt|caps|kaps|tabl)";

/**
 * „Krem 50 ml + Serum 30 ml" — dwa produkty połączone plusem. Wymagamy
 * jednostki po OBU stronach plusa, bo samo „+" jest w kosmetykach częścią
 * nazw („Vitamin C + E", „Anti-Age+") i bez tego warunku zapalałoby się ciągle.
 */
const PLUS_TWO_PRODUCTS_RE = new RegExp(
  `\\d+\\s*${UNIT_GROUP}\\b[^+]*\\+[^+]*\\d+\\s*${UNIT_GROUP}\\b`,
);

/**
 * „Perfumy 100 ml + krem", „… + kosmetyczka" — dodatek po plusie BEZ gramatury.
 * Do D-29 takie oferty ratował próg podobieństwa tytułów; od kiedy inny tytuł nie
 * kieruje grupy do weryfikacji, dodatek musi rozpoznać słownik (przykład
 * użytkownika: „+ krem").
 *
 * Tylko w TYTULE: w opisach plus łączy składniki („kwas hialuronowy + witamina")
 * i zalałby raport fałszywymi zestawami. Wymagamy odstępu PRZED plusem i słowa
 * z co najmniej 3 liter PO nim, bo „Anti-Age+ krem" i „Vitamin C + E" to nazwy,
 * nie dodatki.
 */
// Przed „+" odstęp albo jednostka: „100ml+krem" po zwinięciu to „100 ml+krem" (audyt
// 30.10). Bez samej liczby przed plusem — „SPF 50+ krem" to filtr, nie dodatek.
const PLUS_EXTRA_WORD_RE = /(?:^|\s)(?:ml|l|g|kg|mg)?\+\s*([a-z]{3,})/;

export interface SetDetectionConfig {
  setWords: string[];
  /** Źródła wyrażeń regularnych; niepoprawne są pomijane, nie wywalają analizy. */
  quantityPatterns: string[];
  bonusWords: string[];
  /** Czy skanować także treść opisu (więcej trafień, ale i więcej szumu). */
  scanDescription: boolean;
  /** Od ilu różnych EAN-ów w opisie uznajemy to za sygnał zestawu. */
  descriptionEanSignalCount: number;
}

export interface DedupConfig {
  /** Poniżej tego progu tytuły uznajemy za rozjeżdżające się (0–1) — tylko informacja, nie status (D-29). */
  titleSimilarityThreshold: number;
  /**
   * Ile razy cena musi przewyższyć NAJTAŃSZĄ ofertę w grupie, by uznać ją za
   * odstającą (sygnał informacyjny — od D-29 nie zmienia statusu grupy).
   * Baza to minimum, nie mediana: w grupie „pojedynczy + zestaw"
   * mediana leży między nimi i sygnał nigdy by nie zapalił.
   */
  priceOutlierRatio: number;
  set: SetDetectionConfig;
}

export const DEFAULT_DEDUP_CONFIG: DedupConfig = {
  titleSimilarityThreshold: 0.9,
  priceOutlierRatio: 1.8,
  set: {
    setWords: DEFAULT_SET_WORDS,
    quantityPatterns: DEFAULT_QUANTITY_PATTERNS,
    bonusWords: DEFAULT_BONUS_WORDS,
    scanDescription: true,
    descriptionEanSignalCount: 2,
  },
};

/**
 * Buduje wyrażenie dla wpisu słownikowego. Końcowa gwiazdka oznacza rdzeń
 * (dowolna końcówka), jej brak — dopasowanie całego słowa.
 *
 * Gwiazdkę zdejmujemy PRZED zwinięciem tekstu, bo `foldText` zamieniłby ją
 * na odstęp i informacja o rdzeniu by przepadła.
 */
function wholeWordRegex(phrase: string): RegExp | null {
  const raw = String(phrase ?? "").trim();
  const isStem = raw.endsWith("*");
  const folded = foldText(isStem ? raw.slice(0, -1) : raw);
  if (!folded) return null;
  const escaped = folded.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(`(?:^|\\s)${escaped}${isStem ? "[a-z0-9]*" : ""}(?:\\s|$)`);
  } catch {
    return null;
  }
}

function safeRegex(source: string): RegExp | null {
  try {
    return new RegExp(source);
  } catch {
    return null; // błędny wzorzec z konfiguracji nie może wywalić całej analizy
  }
}

/**
 * Słownik zestawów SKOMPILOWANY raz na konfigurację.
 *
 * Wcześniej `detectSetSignals` dla KAŻDEJ oferty i każdego wpisu od nowa zwijało
 * frazę i budowało `RegExp` — 33 kompilacje na ofertę, 88 % czasu raportu
 * (zmierzone: 1,12 z 1,28 s przy 5000 ofert, docs/PERFORMANCE_AUDIT.md W2).
 * Kolejność wpisów i pomijanie błędnych zostają bez zmian (`null` = wpis pominięty),
 * więc sygnały i ich kolejność są identyczne.
 *
 * Pamięć po OBIEKCIE konfiguracji (szybka ścieżka) i po TREŚCI (UI tworzy nowy
 * obiekt przy każdej zmianie suwaka, choć słownik się nie zmienił). Wyrażenia nie
 * mają flagi `g`, więc `exec` nie ma stanu i jedno wyrażenie można dzielić.
 */
interface CompiledSetDictionary {
  setWords: Array<RegExp | null>;
  quantityPatterns: Array<RegExp | null>;
  bonusWords: Array<RegExp | null>;
}

const compiledByObject = new WeakMap<SetDetectionConfig, CompiledSetDictionary>();
const compiledByContent = new Map<string, CompiledSetDictionary>();
const COMPILED_BY_CONTENT_LIMIT = 32;

function compileSetDictionary(config: SetDetectionConfig): CompiledSetDictionary {
  const cached = compiledByObject.get(config);
  if (cached) return cached;
  const key = JSON.stringify([config.setWords, config.quantityPatterns, config.bonusWords]);
  let compiled = compiledByContent.get(key);
  if (!compiled) {
    compiled = {
      setWords: config.setWords.map(wholeWordRegex),
      quantityPatterns: config.quantityPatterns.map(safeRegex),
      bonusWords: config.bonusWords.map(wholeWordRegex),
    };
    if (compiledByContent.size >= COMPILED_BY_CONTENT_LIMIT) {
      const oldest = compiledByContent.keys().next().value;
      if (oldest !== undefined) compiledByContent.delete(oldest);
    }
    compiledByContent.set(key, compiled);
  }
  compiledByObject.set(config, compiled);
  return compiled;
}

/**
 * Obie postacie zwiniętego tekstu z JEDNEGO przebiegu.
 *
 * `foldTextWithPlus` różni się od `foldText` wyłącznie zachowaniem „+": wszystko
 * inne jest już sprowadzone do `[a-z0-9+ ]`, więc ponowne zwinięcie ciągów spoza
 * `[a-z0-9]` do spacji daje dokładnie `foldText`. Opis (~5,6 kB) był dotąd zwijany
 * dwa razy — sprawdzone testem regresji (tests/dedup-regression.test.js).
 */
function foldBoth(value: string | null | undefined): { text: string; plusText: string } {
  const plusText = foldTextWithPlus(value);
  return { text: plusText.replace(/[^a-z0-9]+/g, " ").trim(), plusText };
}

const SOURCE_LABEL: Record<"title" | "description" | "data", string> = {
  title: "TYTULE",
  description: "OPISIE",
  data: "danych oferty",
};

/**
 * Wykrywa sygnały zestawu w tytule i (opcjonalnie) w opisie.
 *
 * Zgodnie z wymaganiem: KAŻDY sygnał tekstowy wystarcza, by uznać ofertę za
 * ZESTAW — a więc objąć ją ochroną. Każdy sygnał nosi informację, skąd
 * pochodzi, bo przy ręcznej decyzji przejrzystość sygnału jest ważniejsza
 * niż jego wyciszanie.
 */
export function detectSetSignals(
  offer: DedupOfferInput,
  config: SetDetectionConfig = DEFAULT_DEDUP_CONFIG.set,
): SetSignal[] {
  const signals: SetSignal[] = [];
  const dictionary = compileSetDictionary(config);
  const haystacks: Array<{
    source: "title" | "description";
    text: string;
    plusText: string;
  }> = [{ source: "title", ...foldBoth(offer.name) }];
  if (config.scanDescription && offer.descriptionText) {
    haystacks.push({ source: "description", ...foldBoth(offer.descriptionText) });
  }

  for (const { source, text, plusText } of haystacks) {
    if (!text) continue;
    const padded = ` ${text} `;

    for (const re of dictionary.setWords) {
      // Pokazujemy słowo ZNALEZIONE w ofercie, nie wpis ze słownika: „komplecie"
      // niesie więcej informacji niż „komplec*" i nie zmusza użytkownika do
      // domyślania się, dlaczego wpis pasował.
      const match = re?.exec(padded);
      if (match) {
        signals.push({
          kind: "word",
          source,
          label: `słowo »${match[0].trim()}« w ${SOURCE_LABEL[source]}`,
        });
      }
    }

    for (const re of dictionary.quantityPatterns) {
      const match = re?.exec(text);
      if (match) {
        signals.push({
          kind: "quantity",
          source,
          label: `wielopak/ilość »${match[0].trim()}« w ${SOURCE_LABEL[source]}`,
        });
      }
    }

    for (const re of dictionary.bonusWords) {
      const match = re?.exec(padded);
      if (match) {
        signals.push({
          kind: "bonus",
          source,
          label: `dodatek »${match[0].trim()}« w ${SOURCE_LABEL[source]}`,
        });
      }
    }

    const plus = PLUS_TWO_PRODUCTS_RE.exec(plusText);
    if (plus) {
      signals.push({
        kind: "bonus",
        source,
        label: `dwa produkty połączone znakiem »+« w ${SOURCE_LABEL[source]} (»${plus[0].trim()}«)`,
      });
    } else if (source === "title") {
      const extra = PLUS_EXTRA_WORD_RE.exec(plusText);
      if (extra) {
        signals.push({
          kind: "bonus",
          source,
          label: `dodatek po znaku »+« w ${SOURCE_LABEL[source]} (»+ ${extra[1]}«)`,
        });
      }
    }
  }

  // Przy wyłączonym skanie opisu opis nie daje sygnałów — także tego (audyt 30.10).
  const descriptionEans = config.scanDescription ? (offer.eansInDescription ?? []) : [];
  if (descriptionEans.length >= config.descriptionEanSignalCount) {
    signals.push({
      kind: "descriptionEans",
      source: "description",
      label: `${descriptionEans.length} różnych EAN-ów w opisie`,
    });
  }

  return signals;
}

/**
 * Sygnały zestawu ZAPAMIĘTANE przy ofercie.
 *
 * Interfejs buduje raport od nowa po każdej porcji 200 ofert i po każdej zmianie
 * ustawień — dla 5000 ofert 25 przebudów, każda licząca sygnały WSZYSTKICH ofert od
 * początku (zmierzone 16,7 s CPU w trakcie skanu, docs/PERFORMANCE_AUDIT.md W1).
 * Sygnały zależą wyłącznie od oferty i słownika, a nie od progu podobieństwa ani
 * ceny, więc wystarczy policzyć je raz na parę (oferta, słownik).
 *
 * Klucz to OBIEKT oferty (`WeakMap` — wpis znika razem z ofertą, bez wycieku)
 * i skompilowany słownik (ten sam obiekt dla tej samej treści konfiguracji).
 * Zwracamy KOPIĘ tablicy: `buildDedupReport` dopisuje do niej sygnał ceny
 * odstającej, który zależy od grupy, a nie od oferty.
 *
 * ⚠️ Założenie: obiekt oferty nie jest modyfikowany po pobraniu (tak działa UI —
 * porcje dokładają NOWE obiekty, a filtrowanie tworzy nową tablicę tych samych).
 */
interface CachedSignals {
  dictionary: CompiledSetDictionary;
  scanDescription: boolean;
  descriptionEanSignalCount: number;
  signals: SetSignal[];
}
const signalsByOffer = new WeakMap<DedupOfferInput, CachedSignals>();

function setSignalsFor(offer: DedupOfferInput, config: SetDetectionConfig): SetSignal[] {
  const dictionary = compileSetDictionary(config);
  const hit = signalsByOffer.get(offer);
  if (
    hit &&
    hit.dictionary === dictionary &&
    hit.scanDescription === config.scanDescription &&
    hit.descriptionEanSignalCount === config.descriptionEanSignalCount
  ) {
    return [...hit.signals];
  }
  const signals = detectSetSignals(offer, config);
  signalsByOffer.set(offer, {
    dictionary,
    scanDescription: config.scanDescription,
    descriptionEanSignalCount: config.descriptionEanSignalCount,
    signals,
  });
  return [...signals];
}

/**
 * Wyniki porównań PAR TYTUŁÓW zapamiętane po samych tytułach.
 *
 * `titleSimilarity` i `findVariantDifferences` są czystymi funkcjami dwóch napisów,
 * a przy przebudowie raportu (kolejna porcja skanu, zmiana progu) te same pary
 * liczono od nowa — przy 10 000 ofert ~180 ms na każdą przebudowę.
 * Pamięć jest ograniczona: po przekroczeniu limitu czyścimy ją w całości
 * (prościej niż LRU, a przy kolejnej przebudowie i tak zapełnia się od nowa).
 */
const PAIR_CACHE_LIMIT = 100_000;
const similarityByPair = new Map<string, number>();
const variantsByPair = new Map<string, VariantDifference[]>();

function pairKey(a: string, b: string): string {
  return `${a}\u0000${b}`;
}

function cachedTitleSimilarity(a: string, b: string): number {
  const key = pairKey(a, b);
  let value = similarityByPair.get(key);
  if (value === undefined) {
    if (similarityByPair.size >= PAIR_CACHE_LIMIT) similarityByPair.clear();
    value = titleSimilarity(a, b);
    similarityByPair.set(key, value);
  }
  return value;
}

/** Zwraca tablicę TYLKO DO ODCZYTU (wspólną dla wszystkich wywołań tej pary). */
function cachedVariantDifferences(a: string, b: string): readonly VariantDifference[] {
  const key = pairKey(a, b);
  let value = variantsByPair.get(key);
  if (value === undefined) {
    if (variantsByPair.size >= PAIR_CACHE_LIMIT) variantsByPair.clear();
    value = findVariantDifferences(a, b);
    variantsByPair.set(key, value);
  }
  return value;
}

// ===================== SORTOWANIE GRUP =====================

/**
 * Kolejność wyświetlania grup duplikatów.
 *
 * `cleanFirst` jest domyślna: na górze grupy o statusie `DUPLIKAT`, czyli takie,
 * przy których nie ma NIC do rozważania — żadnego zestawu ani gratisu, żadnego
 * sprzecznego wariantu (D-29). To od nich praca idzie najszybciej. Grupy `DO_WERYFIKACJI`
 * (wymagające obejrzenia) czekają niżej.
 */
export type DuplicateSortOrder =
  | "cleanFirst"
  | "verifyFirst"
  | "mostOffers"
  | "priceSpread"
  | "name"
  | "ean";

/** Etykiety do selektora w UI — trzymane obok typu, żeby listy nie rozjechały się. */
export const DUPLICATE_SORT_ORDERS: {
  value: DuplicateSortOrder;
  label: string;
}[] = [
  { value: "cleanFirst", label: "Czyste duplikaty najpierw" },
  { value: "verifyFirst", label: "Do weryfikacji najpierw" },
  { value: "mostOffers", label: "Najwięcej ofert w grupie" },
  { value: "priceSpread", label: "Największy rozrzut cen" },
  { value: "name", label: "Nazwa produktu (A→Z)" },
  { value: "ean", label: "EAN rosnąco" },
];

/** Ile razy najdroższa oferta w grupie przewyższa najtańszą (1 = brak różnicy). */
function priceSpread(group: DuplicateGroup): number {
  const prices = group.offers
    .map((o) => o.price)
    .filter((p): p is number => typeof p === "number" && p > 0);
  if (prices.length < 2) return 0; // brak danych → na koniec listy
  return Math.max(...prices) / Math.min(...prices);
}

/** 0 = czysty duplikat, 1 = do weryfikacji. */
function cleanRank(group: DuplicateGroup): number {
  return group.status === "DUPLIKAT" ? 0 : 1;
}

/**
 * Sortuje grupy do wyświetlenia. Zwraca NOWĄ tablicę — raport zostaje nietknięty.
 *
 * Każdy porządek kończy się tym samym rozstrzygnięciem remisów (liczba ofert
 * malejąco, potem EAN), żeby kolejność była w pełni deterministyczna. Bez tego
 * lista przeskakiwałaby przy każdym przeliczeniu progów, a użytkownik czytający
 * ją z góry na dół gubiłby miejsce.
 */
export function sortDuplicateGroups(
  groups: DuplicateGroup[],
  order: DuplicateSortOrder = "cleanFirst",
): DuplicateGroup[] {
  const tieBreak = (a: DuplicateGroup, b: DuplicateGroup): number =>
    b.offers.length - a.offers.length || a.ean.localeCompare(b.ean);

  const comparators: Record<
    DuplicateSortOrder,
    (a: DuplicateGroup, b: DuplicateGroup) => number
  > = {
    cleanFirst: (a, b) => cleanRank(a) - cleanRank(b) || tieBreak(a, b),
    verifyFirst: (a, b) => cleanRank(b) - cleanRank(a) || tieBreak(a, b),
    mostOffers: tieBreak,
    priceSpread: (a, b) => priceSpread(b) - priceSpread(a) || tieBreak(a, b),
    name: (a, b) =>
      (a.offers[0]?.name ?? "").localeCompare(b.offers[0]?.name ?? "", "pl") ||
      tieBreak(a, b),
    ean: (a, b) => a.ean.localeCompare(b.ean),
  };

  // Nieznana wartość (np. stara wartość z pamięci przeglądarki) → domyślny porządek.
  const cmp = comparators[order] ?? comparators.cleanFirst;
  return [...groups].sort(cmp);
}

// ===================== GRUPOWANIE I RAPORT =====================

function toNumberOrUndefined(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function toStringOrUndefined(value: string | null | undefined): string | undefined {
  const text = String(value ?? "").trim();
  return text ? text : undefined;
}

/**
 * Buduje raport duplikatów.
 *
 * Kolejność działań:
 *  1. normalizacja EAN — oferty bez poprawnego kodu POMIJAMY (z uzasadnieniem),
 *  2. grupowanie po kanonicznym kluczu GTIN, tylko grupy ≥ 2 oferty,
 *  3. klasyfikacja każdej oferty (POJEDYNCZY_PRODUKT / ZESTAW),
 *  4. podobieństwo tytułów wewnątrz grupy (najniższa para),
 *  5. cena odstająca względem najtańszej oferty w grupie,
 *  6. status grupy + uzasadnienia,
 *  7. sortowanie — domyślnie CZYSTE DUPLIKATY NA GÓRZE (`sortDuplicateGroups`).
 *
 * Funkcja NIE typuje oferty do wygaszenia — to decyzja człowieka (D-7).
 */
/**
 * Statusy publikacji, w których oferta LICZY SIĘ jako żywy duplikat.
 * `ACTIVATING` wchodzi tu celowo: oferta właśnie się publikuje, więc za chwilę
 * będzie konkurować z pozostałymi.
 */
const LIVE_PUBLICATION_STATUSES = new Set(["ACTIVE", "ACTIVATING"]);

/**
 * Czy oferta jest na tyle „żywa", by być duplikatem.
 *
 * ⚠️ BRAK statusu = NIE wykluczamy. Wykluczanie przy braku danych ukryłoby
 * realne duplikaty, a to gorszy błąd niż pokazanie jednej oferty za dużo.
 */
export function isLiveOffer(status: string | undefined | null): boolean {
  const s = String(status ?? "").trim().toUpperCase();
  if (!s) return true;
  return LIVE_PUBLICATION_STATUSES.has(s);
}

export function buildDedupReport(
  offers: DedupOfferInput[],
  config: DedupConfig = DEFAULT_DEDUP_CONFIG,
): DedupReport {
  const skipped: DedupSkippedOffer[] = [];
  const eanSources: Record<EanSource, number> = {
    parameter: 0,
    legacyField: 0,
    productParameter: 0,
    productId: 0,
    none: 0,
  };

  interface Candidate {
    input: DedupOfferInput;
    key: string;
    ean: string;
  }
  const buckets = new Map<string, Candidate[]>();
  let withValidEan = 0;
  let withoutEan = 0;
  let withInvalidEan = 0;
  let notActive = 0;

  for (const offer of offers) {
    // 🔴 Oferta NIEAKTYWNA nie jest duplikatem do wygaszenia — nie ma czego
    // wygaszać. Wcześniej takie oferty nadal tworzyły grupy: skan z listy ID
    // pobiera ofertę po numerze, a to zwraca ją w DOWOLNYM statusie, więc raz
    // wygaszone duplikaty wracały do raportu i wyglądały jak „te same duplikaty
    // znowu do usunięcia". Pomijamy je z uzasadnieniem — nigdy po cichu.
    if (!isLiveOffer(offer.status)) {
      notActive++;
      skipped.push({
        offerId: offer.id,
        name: offer.name,
        raw: toStringOrUndefined(offer.rawEan),
        reason: `oferta nie jest aktywna (status: ${String(offer.status).toUpperCase()}) — pominięta`,
      });
      continue;
    }

    const source: EanSource = offer.eanSource ?? "none";
    const normalized = normalizeEan(offer.rawEan);

    if (!normalized.valid || !normalized.key) {
      const hadSomething = Boolean(String(offer.rawEan ?? "").trim());
      if (hadSomething) withInvalidEan++;
      else withoutEan++;
      eanSources.none++;
      skipped.push({
        offerId: offer.id,
        name: offer.name,
        raw: toStringOrUndefined(offer.rawEan),
        reason: normalized.reason ?? "brak poprawnego EAN-u",
      });
      continue;
    }

    withValidEan++;
    eanSources[source] = (eanSources[source] ?? 0) + 1;
    const list = buckets.get(normalized.key);
    const candidate: Candidate = {
      input: offer,
      key: normalized.key,
      ean: normalized.ean ?? "",
    };
    if (list) list.push(candidate);
    else buckets.set(normalized.key, [candidate]);
  }

  const groups: DuplicateGroup[] = [];
  let duplicateOffers = 0;

  for (const [key, candidates] of buckets) {
    if (candidates.length < 2) continue;
    duplicateOffers += candidates.length;

    const prices = candidates
      .map((c) => toNumberOrUndefined(c.input.price))
      .filter((p): p is number => p !== undefined && p > 0);
    const minPrice = prices.length ? Math.min(...prices) : undefined;

    // Podobieństwo tytułu do NAJLEPIEJ pasującej innej oferty w grupie
    // („czy ta oferta ma w grupie bliźniaka?").
    //
    // Świadomie NIE bierzemy tu minimum. W grupie {A, A, B} minimum dałoby
    // wszystkim trzem ofertom tę samą niską wartość i nie dałoby się wskazać,
    // KTÓRA oferta odstaje — a to jest jedyna informacja, po którą użytkownik
    // sięga w tej kolumnie.
    const similarities = candidates.map((c, i) => {
      let best = 0;
      candidates.forEach((other, j) => {
        if (i === j) return;
        best = Math.max(best, cachedTitleSimilarity(c.input.name, other.input.name));
      });
      return best;
    });

    const offersOut: DuplicateOffer[] = candidates.map((c, i) => {
      const signals = setSignalsFor(c.input, config.set);
      const price = toNumberOrUndefined(c.input.price);

      // Cena odstająca to sygnał POMOCNICZY: podnosi status grupy do
      // „DO_WERYFIKACJI", ale sama NIE czyni z oferty zestawu. Powód: wysoka
      // cena ma wiele niewinnych wytłumaczeń (marża, inne opakowanie), a flaga
      // ZESTAW pociąga za sobą twardą konsekwencję po stronie serwera.
      if (
        price !== undefined &&
        minPrice !== undefined &&
        price > minPrice * config.priceOutlierRatio
      ) {
        signals.push({
          kind: "priceOutlier",
          source: "data",
          label: `cena ${(price / minPrice).toFixed(1)}× wyższa od najtańszej oferty w grupie`,
        });
      }

      const kind: DuplicateOfferKind = signals.some((s) => s.kind !== "priceOutlier")
        ? "ZESTAW"
        : "POJEDYNCZY_PRODUKT";

      return {
        offerId: c.input.id,
        name: c.input.name,
        status: toStringOrUndefined(c.input.status),
        kind,
        setSignals: signals,
        titleSimilarity: Number(similarities[i].toFixed(4)),
        ean: c.ean,
        eanSource: c.input.eanSource ?? "none",
        price,
        currency: toStringOrUndefined(c.input.currency),
        stockAvailable: toNumberOrUndefined(c.input.stockAvailable),
        sold30d: toNumberOrUndefined(c.input.sold30d),
        startedAt: toStringOrUndefined(c.input.startedAt),
        watchersCount: toNumberOrUndefined(c.input.watchersCount),
        visitsCount: toNumberOrUndefined(c.input.visitsCount),
        externalId: toStringOrUndefined(c.input.externalId),
        thumbnail: toStringOrUndefined(c.input.thumbnail),
        createdAt: toStringOrUndefined(c.input.createdAt),
        promoted: typeof c.input.promoted === "boolean" ? c.input.promoted : undefined,
      };
    });

    // 🔴 TOKENY RÓŻNICUJĄCE WARIANT — bariera niezależna od progu podobieństwa.
    // Wystarczy JEDNA para ofert różniąca się znacznikiem wariantu, żeby cała
    // grupa poszła do weryfikacji: jeśli w grupie siedzą dwa różne warianty,
    // to żadnej z tych ofert nie wolno zamknąć „w ciemno".
    const variantDiffs: VariantDifference[] = [];
    const seenVariantTokens = new Set<string>();
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        for (const diff of cachedVariantDifferences(
          candidates[i].input.name,
          candidates[j].input.name,
        )) {
          if (seenVariantTokens.has(diff.token)) continue;
          seenVariantTokens.add(diff.token);
          variantDiffs.push(diff);
        }
      }
    }
    const variantMismatch = variantDiffs.length > 0;

    // Oferta z KILKOMA kodami EAN: grupowanie po pierwszym z nich jest domysłem,
    // więc grupa nie może wyjść jako czysty duplikat.
    const ambiguousEan = candidates.some((c) => (c.input.eanValueCount ?? 0) > 1);

    const hasSet = offersOut.some((o) => o.kind === "ZESTAW");
    // Najsłabiej dopasowana oferta w grupie — od D-29 tylko informacja w uzasadnieniu.
    const minTitleSimilarity = Math.min(...offersOut.map((o) => o.titleSimilarity));
    const titlesDiverge = minTitleSimilarity < config.titleSimilarityThreshold;
    const hasPriceOutlier = offersOut.some((o) =>
      o.setSignals.some((s) => s.kind === "priceOutlier"),
    );

    // 🔴 D-29 (29.10): do weryfikacji kierują WYŁĄCZNIE dodatkowe informacje —
    // zestaw/gratis/„+ produkt" (hasSet), sprzeczny wariant i niejednoznaczny EAN.
    // Inaczej napisany tytuł i różnica ceny są tylko INFORMACJĄ: przy tym samym
    // EAN-ie to ten sam produkt (prośba użytkownika: „jeżeli nie ma dodatkowych
    // informacji typu »+ krem«, »gratis«, tylko tytuł trochę inny — flaguj jako
    // czysty duplikat").
    const status: DuplicateGroupStatus =
      hasSet || variantMismatch || ambiguousEan ? "DO_WERYFIKACJI" : "DUPLIKAT";

    const reasons: string[] = [];
    if (hasSet) {
      const setOffers = offersOut.filter((o) => o.kind === "ZESTAW");
      reasons.push(
        `W grupie jest ${setOffers.length === 1 ? "oferta" : `${setOffers.length} ofert`} rozpoznana jako ZESTAW/komplet — cała grupa wymaga ręcznej weryfikacji, żadna z tych ofert nie jest kandydatem do wygaszenia.`,
      );
    }
    if (ambiguousEan) {
      reasons.push(
        "Któraś oferta w grupie ma WIĘCEJ NIŻ JEDEN kod EAN — zgrupowano po pierwszym z nich, " +
          "co jest tylko domysłem. Sprawdź, czy to na pewno ten sam produkt.",
      );
    }
    if (variantMismatch) {
      reasons.push(
        "🔴 Oferty w grupie różnią się znacznikiem WARIANTU: " +
          `${variantDiffs.map((v) => v.label).join("; ")}. ` +
          "Ten sam EAN przy różnych wariantach to zwykle pomyłka sprzedawcy w kodzie, " +
          "a nie duplikat — zamknięcie jednej z tych ofert usunęłoby osobny produkt ze sprzedaży.",
      );
    }
    if (status === "DUPLIKAT") {
      reasons.push(
        `${offersOut.length} oferty na ten sam EAN, brak sygnałów zestawu/gratisu i sprzecznego wariantu — duplikat tego samego produktu.`,
      );
    }
    // Informacje bez wpływu na status (D-29).
    if (titlesDiverge) {
      reasons.push(
        `Tytuły różnią się (najniższe podobieństwo ${(minTitleSimilarity * 100).toFixed(0)}%) — sama różnica tytułów nie blokuje.`,
      );
    }
    if (hasPriceOutlier) {
      reasons.push(
        `Ceny w grupie znacznie się różnią (powyżej ${config.priceOutlierRatio.toFixed(1)}× najtańszej) — sama różnica ceny nie blokuje.`,
      );
    }

    groups.push({
      key,
      ean: offersOut[0].ean,
      offers: offersOut,
      status,
      hasSet,
      titlesDiverge,
      variantMismatch,
      variantDifferences: variantDiffs,
      ambiguousEan,
      minTitleSimilarity: Number(minTitleSimilarity.toFixed(4)),
      reasons,
    });
  }

  return {
    // Domyślnie CZYSTE DUPLIKATY NA GÓRZE — to grupy, przy których nie ma nic
    // do rozważania (brak zestawu, gratisu i sprzecznego wariantu), więc
    // od nich najszybciej się pracuje. Grupy „do weryfikacji" czekają niżej.
    groups: sortDuplicateGroups(groups, "cleanFirst"),
    totalOffers: offers.length,
    withValidEan,
    withoutEan,
    withInvalidEan,
    notActive,
    duplicateOffers,
    eanSources,
    skipped,
  };
}
