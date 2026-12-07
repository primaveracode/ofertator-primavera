/**
 * Wykrywanie zduplikowanych ofert Allegro — CZYSTA, DETERMINISTYCZNA LOGIKA.
 *
 * 🔴 ZERO wywołań sieciowych, ZERO modeli AI, ZERO importów z `lib/allegro.ts`.
 * Wejście: tablica ofert (dane już pobrane). Wyjście: RAPORT (dane, nie akcje).
 * Ten podział jest twardy — dzięki niemu moduł kompiluje się przez
 * `tests/tsconfig.json` i uruchamia czystym Nodem, bez atrap i bez kosztów.
 *
 * Duplikat = dwie lub więcej żywych ofert jednego konta, które są TYM SAMYM produktem:
 * ten sam poprawny EAN (albo, gdy go brak, ta sama karta produktu / sygnatura) i żadnej
 * sprzeczności między nimi — porównanie każdej PARY ofert (`compareOffers`, D-32 z 23.11).
 * Zestaw, tester, inna pojemność czy odcień pod tym samym kodem nie jest dublem pozostałych.
 *
 * Moduł NIE wybiera oferty „do zachowania" i NIE proponuje, którą wygasić —
 * to robi osobno `lib/dedup-suggest.ts` (D-28/D-30: sprzedaż, obserwujący, promowanie…).
 * Niepewne pary może rozstrzygnąć AI (`lib/dedup-ai.ts`) — tu wchodzi tylko gotowy wynik
 * (`DedupBuildOptions.pairOverrides`), sam moduł nie woła żadnego modelu.
 */
import type {
  DedupBasis,
  DedupOfferInput,
  DedupReport,
  DedupSkippedOffer,
  DuplicateCluster,
  DuplicateGroup,
  DuplicateGroupStatus,
  DuplicateOffer,
  DuplicateOfferKind,
  DuplicateOfferRole,
  DuplicatePairNote,
  EanSource,
  PairRelation,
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
  // „3 szt", ale nie „1 szt” (audyt 07.12, D10: jedna sztuka to nie wielopak — fałszywe „inny produkt”).
  "\\b([2-9]|\\d{2,})\\s*szt\\b",
  "\\bsztuk\\w*\\b",
  // „2 opakowania" — samo „opakowanie 50 ml" to jeden produkt (audyt 30.10).
  "\\b\\d+\\s*opak\\w*\\b",
  "\\bzgrzewk\\w*\\b",
  "\\bkarton\\w*\\b",
  // „2-pack", „3 pack" (myślnik znika przy zwijaniu tekstu).
  "\\b\\d+\\s*pack\\w*\\b",
  // Audyt 07.12 (D10): „3-pak” (myślnik znika przy zwijaniu), „2op.” / „2 op.” (nie „1 op.”).
  "\\b\\d+\\s*pak\\b",
  "\\b([2-9]|\\d{2,})\\s*op\\b",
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
  // „×2”, „2×50 ml” — znak mnożenia jak „x” (audyt 07.12, D10); bez tego znikał przy zwijaniu.
  const plusText = foldTextWithPlus(value == null ? value : String(value).replace(/×/g, "x"));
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
  return scanSetSignals(offer, config).signals;
}

interface SetScan {
  signals: SetSignal[];
  /** Znaczniki zestawu z OPISU jako wpisy słownika (bez słabych) — do porównania par (D-32). */
  descriptionKeys: string[];
}

/** Jeden przebieg po tytule i opisie: sygnały zestawu + znaczniki opisu do porównania par. */
function scanSetSignals(offer: DedupOfferInput, config: SetDetectionConfig): SetScan {
  const signals: SetSignal[] = [];
  const descriptionKeys: string[] = [];
  const entryKey = (entry: string | undefined) => foldText(String(entry ?? "").replace(/\*$/, ""));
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

    dictionary.setWords.forEach((re, i) => {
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
        if (source === "description") {
          const key = entryKey(config.setWords[i]);
          if (key && !WEAK_SET_WORDS.has(key)) descriptionKeys.push(key);
        }
      }
    });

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

    dictionary.bonusWords.forEach((re, i) => {
      const match = re?.exec(padded);
      if (match) {
        signals.push({
          kind: "bonus",
          source,
          label: `dodatek »${match[0].trim()}« w ${SOURCE_LABEL[source]}`,
        });
        if (source === "description") {
          const key = entryKey(config.bonusWords[i]);
          if (key) descriptionKeys.push(key);
        }
      }
    });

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
    descriptionKeys.push("kilka EAN-ów w opisie");
  }

  return { signals, descriptionKeys };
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
  scan: SetScan;
}
const signalsByOffer = new WeakMap<DedupOfferInput, CachedSignals>();

function setScanFor(offer: DedupOfferInput, config: SetDetectionConfig): SetScan {
  const dictionary = compileSetDictionary(config);
  const hit = signalsByOffer.get(offer);
  if (
    hit &&
    hit.dictionary === dictionary &&
    hit.scanDescription === config.scanDescription &&
    hit.descriptionEanSignalCount === config.descriptionEanSignalCount
  ) {
    return hit.scan;
  }
  const scan = scanSetSignals(offer, config);
  signalsByOffer.set(offer, {
    dictionary,
    scanDescription: config.scanDescription,
    descriptionEanSignalCount: config.descriptionEanSignalCount,
    scan,
  });
  return scan;
}

function setSignalsFor(offer: DedupOfferInput, config: SetDetectionConfig): SetSignal[] {
  return [...setScanFor(offer, config).signals];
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
 * `cleanFirst` jest domyślna: na górze grupy `DUPLIKAT` (same pewne duble, nic do rozważania),
 * potem `DO_WERYFIKACJI`, na końcu `ROZNE` (ten sam kod, różne produkty — nic do zamknięcia).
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
  { value: "cleanFirst", label: "Pewne duble najpierw" },
  { value: "verifyFirst", label: "Do sprawdzenia najpierw" },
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

const CLEAN_RANK: Record<DuplicateGroupStatus, number> = { DUPLIKAT: 0, DO_WERYFIKACJI: 1, ROZNE: 2 };
const VERIFY_RANK: Record<DuplicateGroupStatus, number> = { DO_WERYFIKACJI: 0, DUPLIKAT: 1, ROZNE: 2 };

/**
 * Sortuje grupy do wyświetlenia. Zwraca NOWĄ tablicę — raport zostaje nietknięty.
 *
 * Każdy porządek kończy się tym samym rozstrzygnięciem remisów (liczba ofert
 * malejąco, potem klucz), żeby kolejność była w pełni deterministyczna.
 * Grupy `ROZNE` zawsze na końcu (poza sortowaniem po nazwie i kodzie).
 */
export function sortDuplicateGroups(
  groups: DuplicateGroup[],
  order: DuplicateSortOrder = "cleanFirst",
): DuplicateGroup[] {
  const tieBreak = (a: DuplicateGroup, b: DuplicateGroup): number =>
    b.offers.length - a.offers.length || a.key.localeCompare(b.key);
  const distinctLast = (a: DuplicateGroup, b: DuplicateGroup): number =>
    (a.status === "ROZNE" ? 1 : 0) - (b.status === "ROZNE" ? 1 : 0);

  const comparators: Record<
    DuplicateSortOrder,
    (a: DuplicateGroup, b: DuplicateGroup) => number
  > = {
    cleanFirst: (a, b) => CLEAN_RANK[a.status] - CLEAN_RANK[b.status] || tieBreak(a, b),
    verifyFirst: (a, b) => VERIFY_RANK[a.status] - VERIFY_RANK[b.status] || tieBreak(a, b),
    mostOffers: (a, b) => distinctLast(a, b) || tieBreak(a, b),
    priceSpread: (a, b) => distinctLast(a, b) || priceSpread(b) - priceSpread(a) || tieBreak(a, b),
    name: (a, b) =>
      (a.offers[0]?.name ?? "").localeCompare(b.offers[0]?.name ?? "", "pl") ||
      tieBreak(a, b),
    ean: (a, b) => (a.ean || a.key).localeCompare(b.ean || b.key) || a.key.localeCompare(b.key),
  };

  // Nieznana wartość (np. stara wartość z pamięci przeglądarki) → domyślny porządek.
  const cmp = comparators[order] ?? comparators.cleanFirst;
  return [...groups].sort(cmp);
}

// ===================== CECHY OFERTY DO PORÓWNANIA PAR (D-32) =====================

/**
 * 🔴 D-32 (23.11, przebudowa na prośbę użytkownika: „nie wyszukuje dokładnie, co jest duplikatem”).
 *
 * Dawniej grupa = wszystkie oferty jednego EAN-u, a JEDEN sygnał (zestaw w opisie, sprzeczny
 * wariant) kierował CAŁĄ grupę do weryfikacji bez podpowiedzi — prawdziwe duble obok zestawu
 * zostawały na koncie. Teraz porównujemy KAŻDĄ PARĘ ofert grupy i składamy klastry „ten sam
 * produkt”. Zestaw, tester albo inna pojemność pod tym samym kodem wypada z klastra (nie jest
 * dublem), a duble obok niego dostają podpowiedź. Różnica tylko w jednej z ofert (zestaw vs
 * pojedynczy) jest sprzecznością; TA SAMA cecha w obu ofertach (dwa identyczne zestawy, ten sam
 * szablon opisu) — nie.
 *
 * Trzy wyniki porównania pary:
 *  - SAME — ten sam produkt (inna kolejność słów, literówki, „50ml” = „50 ml” nie przeszkadzają),
 *  - UNSURE — nie wiadomo (kolor, gołe liczby, sygnał tylko w opisie, różne karty produktu…);
 *    może to rozstrzygnąć człowiek albo AI,
 *  - DIFFERENT (twarde) — na pewno inny produkt (inna pojemność z jednostką, inny odcień/SPF,
 *    zestaw/gratis/wielopak/tester tylko po jednej stronie, EDT vs EDP, różne EAN-y) —
 *    tego AI nie nadpisuje.
 */

/** Jednostki miary w tytule → wspólna postać (litry na ml, kilogramy na gramy). */
const MEASURE_UNITS: Record<string, { unit: string; factor: number }> = {
  ml: { unit: "ml", factor: 1 },
  l: { unit: "ml", factor: 1000 },
  g: { unit: "g", factor: 1 },
  gr: { unit: "g", factor: 1 },
  kg: { unit: "g", factor: 1000 },
  mg: { unit: "mg", factor: 1 },
  oz: { unit: "oz", factor: 1 },
  szt: { unit: "szt", factor: 1 },
  sztuk: { unit: "szt", factor: 1 },
  sztuki: { unit: "szt", factor: 1 },
  caps: { unit: "kaps", factor: 1 },
  kaps: { unit: "kaps", factor: 1 },
  kapsulek: { unit: "kaps", factor: 1 },
  kapsulki: { unit: "kaps", factor: 1 },
  tabl: { unit: "tabl", factor: 1 },
  tabletek: { unit: "tabl", factor: 1 },
  tabletki: { unit: "tabl", factor: 1 },
  cm: { unit: "cm", factor: 1 },
  mm: { unit: "mm", factor: 1 },
};

const MEASURE_UNIT_PATTERN = Object.keys(MEASURE_UNITS)
  .sort((a, b) => b.length - a.length)
  .join("|");

/** „50 ml”, „1,5 l”, „100ml” — liczba z jednostką (bez wyrażeń wstecznych: projekt celuje w ES2017). */
const MEASURE_RE = new RegExp(`(^|[^a-z0-9.])(\\d+(?:\\.\\d+)?)\\s*(${MEASURE_UNIT_PATTERN})(?![a-z])`, "g");

/** „SPF 50”, „odcień 132”, „nr 5” — numer z przedrostkiem, który oznacza wariant. */
const CODE_PREFIXES: Record<string, string> = {
  spf: "SPF",
  odcien: "odcień",
  odc: "odcień",
  kolor: "odcień",
  shade: "odcień",
  nr: "numer",
  no: "numer",
};
/** „50 SPF”, „30spf” — SPF zapisany ZA liczbą (audyt 07.12, D2: dotąd goła liczba obok „SPF 30” dawała „ten sam”). */
const CODE_POSTFIX_RE = /(^|[^a-z0-9])(\d{1,3})\s*spf(?![a-z])/g;
const CODE_RE = new RegExp(
  `(^|[^a-z0-9])(${Object.keys(CODE_PREFIXES).sort((a, b) => b.length - a.length).join("|")})\\s*\\.?\\s*(\\d{1,4})([a-z]?)(?![0-9])`,
  "g",
);

/** Stężenie perfum — EDT i EDP tego samego zapachu to różne produkty. */
const CONCENTRATIONS: Array<[RegExp, string]> = [
  [/ (edt|eau de toilette|woda toaletowa) /, "EDT"],
  [/ (edp|eau de parfum|woda perfumowana) /, "EDP"],
  [/ (edc|eau de cologne|woda kolonska) /, "EDC"],
  [/ (extrait|ekstrakt perfum[a-z]*) /, "ekstrakt"],
];

/**
 * Rodzaj egzemplarza — tester, miniatura, odlewka, wkład: inny towar niż pełne opakowanie,
 * nawet z tym samym EAN-em. Obecny tylko po jednej stronie = twarda różnica.
 */
export const TYPE_MARKER_WORDS = [
  "tester*",
  "miniatur*",
  "odlewk*",
  "dekant*",
  "probk*",
  "refill",
  "wklad*",
  "uzupelnien*",
];

/**
 * Słowa zestawu, które bywają częścią nazwy pojedynczego produktu („klej DUO”, „szampon 2w1”).
 * Gdy różnią oferty, wynik to „niepewne”, nie twarda różnica.
 */
const WEAK_SET_WORDS = new Set(["duo", "2w1", "3w1", "4w1", "2 w 1", "3 w 1", "kpl", "combo"]);

/** Tekst do szukania miar: małe litery, bez ogonków, przecinek dziesiętny → kropka. */
function measureText(value: string | null | undefined): string {
  return ` ${stripCombiningMarks(String(value ?? "").toLowerCase().replace(/ł/g, "l").normalize("NFD"))
    .replace(/(\d),(\d)/g, "$1.$2")} `;
}

function formatNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

interface OfferFeatures {
  /** Miary z jednostką: jednostka wspólna → wartości („ml” → {„50”}). */
  measures: Map<string, Set<string>>;
  /** Numery z przedrostkiem: rodzina → wartości („SPF” → {„50”}). */
  codes: Map<string, Set<string>>;
  /** Gołe liczby (bez jednostki i przedrostka), z licznościami. */
  bareNumbers: Map<string, number>;
  /**
   * Liczby z miar (zapis i wartość po przeliczeniu) i numerów z przedrostkiem, jako wartości liczbowe —
   * do porównania z gołymi liczbami drugiej oferty (audyt 07.12, D2).
   */
  qualifiedNumbers: Set<string>;
  /** Nazwy kolorów z licznościami. */
  colors: Map<string, number>;
  concentrations: Set<string>;
  typeMarkers: Set<string>;
  /** Znaczniki zestawu/dodatku/wielopaku w TYTULE (mocne). */
  setMarkers: Set<string>;
  /** Słabe znaczniki zestawu w tytule („duo”, „2w1”). */
  weakSetMarkers: Set<string>;
  /** Znaczniki zestawu w OPISIE (słowa zestawu, gratis, kilka EAN-ów). */
  descriptionMarkers: Set<string>;
  /** Klucz GTIN-14 poprawnego EAN-u albo null. */
  eanKey: string | null;
  productId: string | null;
  signature: string | null;
  multiCode: boolean;
  tokens: string[];
}

const typeMarkerRegexes = TYPE_MARKER_WORDS.map((w) => ({ word: w.replace(/\*$/, ""), re: wholeWordRegex(w) }));

/** Sygnatura do porównań: bez wielkości liter i odstępów, min. 3 znaki (jak indeks 09). */
export function signatureKey(ext: string | null | undefined): string | null {
  const s = String(ext ?? "").replace(/\s+/g, "").toLowerCase();
  return s.length >= 3 ? s : null;
}

function countMap(values: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of values) out.set(v, (out.get(v) ?? 0) + 1);
  return out;
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

function computeFeatures(offer: DedupOfferInput, config: DedupConfig, dictionary: CompiledSetDictionary): OfferFeatures {
  const title = offer.name ?? "";
  let rest = measureText(title);

  const measures = new Map<string, Set<string>>();
  const qualifiedNumbers = new Set<string>();
  rest = rest.replace(MEASURE_RE, (_m, pre: string, num: string, unitRaw: string) => {
    const unit = MEASURE_UNITS[unitRaw];
    if (unit) {
      addTo(measures, unit.unit, formatNumber(Number(num) * unit.factor));
      qualifiedNumbers.add(formatNumber(Number(num)));
      qualifiedNumbers.add(formatNumber(Number(num) * unit.factor));
    }
    return `${pre} `;
  });

  const codes = new Map<string, Set<string>>();
  rest = rest.replace(CODE_RE, (_m, pre: string, prefix: string, num: string, suffix: string) => {
    const family = CODE_PREFIXES[prefix];
    if (family) {
      addTo(codes, family, `${Number(num)}${suffix ?? ""}`);
      qualifiedNumbers.add(formatNumber(Number(num)));
    }
    return `${pre} `;
  });
  rest = rest.replace(CODE_POSTFIX_RE, (_m, pre: string, num: string) => {
    addTo(codes, "SPF", String(Number(num)));
    qualifiedNumbers.add(formatNumber(Number(num)));
    return `${pre} `;
  });

  const restTokens = foldText(rest).split(" ").filter(Boolean);
  const bareNumbers = countMap(restTokens.filter((t) => VARIANT_NUMBER_RE.test(t)));

  const titleFolded = foldBoth(title);
  const padded = ` ${titleFolded.text} `;
  const allTokens = titleFolded.text.split(" ").filter(Boolean);
  const colors = countMap(allTokens.filter((t) => classifyVariantToken(t) === "color"));

  const concentrations = new Set<string>();
  for (const [re, label] of CONCENTRATIONS) if (re.test(padded)) concentrations.add(label);
  // „Parfum” (bez „eau de”) to osobne stężenie (audyt 07.12, D10) — „Parfum” obok „EDT” to inny produkt.
  if (/ parfum /.test(padded.replace(/ eau de parfum /g, " "))) concentrations.add("parfum");

  const typeMarkers = new Set<string>();
  for (const { word, re } of typeMarkerRegexes) if (re?.test(padded)) typeMarkers.add(word);

  const setMarkers = new Set<string>();
  const weakSetMarkers = new Set<string>();
  config.set.setWords.forEach((entry, i) => {
    const re = dictionary.setWords[i];
    if (!re || !re.test(padded)) return;
    const key = foldText(entry.replace(/\*$/, ""));
    if (WEAK_SET_WORDS.has(key)) weakSetMarkers.add(key);
    else setMarkers.add(key);
  });
  config.set.bonusWords.forEach((entry, i) => {
    const re = dictionary.bonusWords[i];
    if (re && re.test(padded)) setMarkers.add(foldText(entry.replace(/\*$/, "")));
  });
  for (const re of dictionary.quantityPatterns) {
    const m = re?.exec(titleFolded.text);
    if (!m) continue;
    const text = m[0].trim();
    // „100 szt” to wielkość opakowania (płatki, waciki), nie wielopak — różnicę liczby sztuk
    // łapią miary (`szt`). Wielopak to małe liczby: „3 szt”, „2x”, „x2”.
    const pieces = /^(\d+)\s*szt/.exec(text);
    if (pieces && Number(pieces[1]) > 12) continue;
    // Słowo bez liczby („sztuki”, „karton”, „zgrzewka”) bywa opisem opakowania — znacznik słaby.
    if (/^[a-z]/.test(text)) weakSetMarkers.add(text);
    else setMarkers.add(text);
  }
  const plus = PLUS_TWO_PRODUCTS_RE.exec(titleFolded.plusText);
  if (plus) setMarkers.add("produkt + produkt");
  else {
    const extra = PLUS_EXTRA_WORD_RE.exec(titleFolded.plusText);
    if (extra) setMarkers.add(`+ ${extra[1]}`);
  }

  // Opis przeglądany raz — razem z sygnałami zestawu (ta sama pamięć podręczna).
  const descriptionMarkers = new Set<string>(config.set.scanDescription ? setScanFor(offer, config.set).descriptionKeys : []);

  const normalized = normalizeEan(offer.rawEan);
  return {
    measures,
    codes,
    bareNumbers,
    qualifiedNumbers,
    colors,
    concentrations,
    typeMarkers,
    setMarkers,
    weakSetMarkers,
    descriptionMarkers,
    eanKey: normalized.valid ? normalized.key : null,
    productId: toStringOrUndefined(offer.productId) ?? null,
    signature: signatureKey(offer.externalId),
    multiCode: (offer.eanValueCount ?? 0) > 1,
    tokens: allTokens,
  };
}

interface CachedFeatures {
  dictionary: CompiledSetDictionary;
  scanDescription: boolean;
  descriptionEanSignalCount: number;
  features: OfferFeatures;
}
const featuresByOffer = new WeakMap<DedupOfferInput, CachedFeatures>();

function featuresFor(offer: DedupOfferInput, config: DedupConfig): OfferFeatures {
  const dictionary = compileSetDictionary(config.set);
  const hit = featuresByOffer.get(offer);
  if (
    hit &&
    hit.dictionary === dictionary &&
    hit.scanDescription === config.set.scanDescription &&
    hit.descriptionEanSignalCount === config.set.descriptionEanSignalCount
  ) {
    return hit.features;
  }
  const features = computeFeatures(offer, config, dictionary);
  featuresByOffer.set(offer, {
    dictionary,
    scanDescription: config.set.scanDescription,
    descriptionEanSignalCount: config.set.descriptionEanSignalCount,
    features,
  });
  return features;
}

// ===================== PORÓWNANIE PARY =====================

export interface PairComparison {
  relation: PairRelation;
  /** Twarda różnica (DIFFERENT, którego AI nie nadpisuje). */
  hard: boolean;
  /** Czym oferty są powiązane; `null` = niczym (wtedy zawsze DIFFERENT). */
  link: DedupBasis | null;
  /** Powody po polsku (puste przy SAME). */
  reasons: string[];
  /** Czy różnica dotyczy wariantu (pojemność, odcień, kolor, liczby). */
  variant: boolean;
}

const fmtSet = (s: Set<string> | undefined) => (s && s.size ? Array.from(s).join(", ") : "—");

/** Sprzeczność wartości: każda strona ma własną wartość, której druga nie ma. */
function conflicting(a: Set<string> | undefined, b: Set<string> | undefined): boolean {
  if (!a || !b || a.size === 0 || b.size === 0) return false;
  let aOwn = false;
  let bOwn = false;
  for (const v of a) if (!b.has(v)) aOwn = true;
  for (const v of b) if (!a.has(v)) bOwn = true;
  return aOwn && bOwn;
}

function countConflict(a: Map<string, number>, b: Map<string, number>): { a: string[]; b: string[] } | null {
  const own = (x: Map<string, number>, y: Map<string, number>) => {
    const out: string[] = [];
    for (const [k, n] of x) if (n > (y.get(k) ?? 0)) out.push(k);
    return out;
  };
  const oa = own(a, b);
  const ob = own(b, a);
  return oa.length > 0 && ob.length > 0 ? { a: oa, b: ob } : null;
}

/** Wartość liczbowa gołej liczby z tytułu („05” → „5”, „1,5” → „1.5”). */
const numberValue = (t: string) => formatNumber(Number(t.replace(",", ".")));

/**
 * Audyt 07.12 (D2): liczby z różnych rodzin. Goła liczba jednej oferty, której druga nie ma w ŻADNEJ
 * postaci, przy mierze / numerze drugiej oferty, którego pierwsza nie ma w żadnej postaci — np.
 * „EDP 100” / „EDP 50 ml”. Wcześniej każda rodzina była porównywana osobno, więc taka para dawała „ten sam”.
 */
function mixedNumberConflict(fa: OfferFeatures, fb: OfferFeatures): { bare: string[]; qualified: string[] } | null {
  const all = (f: OfferFeatures) => new Set([...Array.from(f.bareNumbers.keys()).map(numberValue), ...f.qualifiedNumbers]);
  const allA = all(fa);
  const allB = all(fb);
  const check = (x: OfferFeatures, y: OfferFeatures, allX: Set<string>, allY: Set<string>) => {
    const bare = Array.from(x.bareNumbers.keys()).filter((t) => !allY.has(numberValue(t)));
    const qualified = Array.from(y.qualifiedNumbers).filter((v) => !allX.has(v));
    return bare.length > 0 && qualified.length > 0 ? { bare, qualified } : null;
  };
  return check(fa, fb, allA, allB) ?? check(fb, fa, allB, allA);
}

function setDiff(a: Set<string>, b: Set<string>): { onlyA: string[]; onlyB: string[] } {
  return {
    onlyA: Array.from(a).filter((x) => !b.has(x)),
    onlyB: Array.from(b).filter((x) => !a.has(x)),
  };
}

const MEASURE_LABEL: Record<string, string> = {
  ml: "pojemność",
  g: "gramatura",
  mg: "gramatura",
  oz: "pojemność",
  szt: "liczba sztuk",
  kaps: "liczba kapsułek",
  tabl: "liczba tabletek",
  cm: "rozmiar",
  mm: "rozmiar",
};

/**
 * Porównuje dwie oferty: czy to TEN SAM produkt. CZYSTA funkcja (bez sieci).
 * Ta sama funkcja ocenia raport w przeglądarce i przesłankę na serwerze przed END.
 */
export function compareOffers(
  a: DedupOfferInput,
  b: DedupOfferInput,
  config: DedupConfig = DEFAULT_DEDUP_CONFIG,
): PairComparison {
  const fa = featuresFor(a, config);
  const fb = featuresFor(b, config);
  const hardReasons: string[] = [];
  const unsureReasons: string[] = [];
  let variant = false;

  // --- Powiązanie --------------------------------------------------------------
  let link: DedupBasis | null = null;
  if (fa.eanKey && fb.eanKey) {
    if (fa.eanKey !== fb.eanKey) {
      return { relation: "DIFFERENT", hard: true, link: null, reasons: ["różne kody EAN"], variant: false };
    }
    link = "ean";
  } else if (fa.productId && fa.productId === fb.productId) {
    link = "product";
  } else if (fa.signature && fa.signature === fb.signature) {
    link = "signature";
  } else {
    return {
      relation: "DIFFERENT",
      hard: true,
      link: null,
      reasons: ["brak wspólnego EAN-u, karty produktu i sygnatury"],
      variant: false,
    };
  }

  // --- Twarde różnice -----------------------------------------------------------
  for (const [unit, va] of fa.measures) {
    const vb = fb.measures.get(unit);
    if (conflicting(va, vb)) {
      variant = true;
      hardReasons.push(`różna ${MEASURE_LABEL[unit] ?? "miara"}: ${fmtSet(va)} ${unit} / ${fmtSet(vb)} ${unit}`);
    }
  }
  for (const [family, va] of fa.codes) {
    const vb = fb.codes.get(family);
    if (conflicting(va, vb)) {
      variant = true;
      hardReasons.push(`różny ${family}: ${fmtSet(va)} / ${fmtSet(vb)}`);
    }
  }
  if (conflicting(fa.concentrations, fb.concentrations)) {
    variant = true;
    hardReasons.push(`różne stężenie: ${fmtSet(fa.concentrations)} / ${fmtSet(fb.concentrations)}`);
  }
  {
    const d = setDiff(fa.typeMarkers, fb.typeMarkers);
    if (d.onlyA.length || d.onlyB.length) {
      const text = `rodzaj egzemplarza: ${d.onlyA.join(", ") || "—"} / ${d.onlyB.join(", ") || "—"}`;
      if (fa.typeMarkers.size === 0 || fb.typeMarkers.size === 0) hardReasons.push(`${text} (tester/miniatura tylko w jednej ofercie)`);
      else unsureReasons.push(text);
    }
  }
  {
    const d = setDiff(fa.setMarkers, fb.setMarkers);
    if (d.onlyA.length || d.onlyB.length) {
      const quote = (xs: string[]) => (xs.length ? `»${xs.join("«, »")}«` : "—");
      if (fa.setMarkers.size === 0 || fb.setMarkers.size === 0) {
        hardReasons.push(`zestaw / dodatek / wielopak obok pojedynczego produktu: ${quote([...d.onlyA, ...d.onlyB])}`);
      } else {
        unsureReasons.push(`różne oznaczenia zestawu / dodatku: ${quote(d.onlyA)} / ${quote(d.onlyB)}`);
      }
    }
  }

  // --- Niepewne ---------------------------------------------------------------
  {
    const d = setDiff(fa.weakSetMarkers, fb.weakSetMarkers);
    if (d.onlyA.length || d.onlyB.length) {
      unsureReasons.push(`oznaczenie »${[...d.onlyA, ...d.onlyB].join("«, »")}« tylko w jednym tytule`);
    }
  }
  {
    const c = countConflict(fa.bareNumbers, fb.bareNumbers);
    if (c) {
      variant = true;
      unsureReasons.push(`różne liczby w tytułach: ${c.a.join(", ")} / ${c.b.join(", ")}`);
    } else {
      const m = mixedNumberConflict(fa, fb);
      if (m) {
        variant = true;
        unsureReasons.push(`różne liczby w tytułach: ${m.bare.join(", ")} (bez jednostki) / ${m.qualified.join(", ")} (miara albo numer)`);
      }
    }
  }
  {
    const c = countConflict(fa.colors, fb.colors);
    if (c) {
      variant = true;
      unsureReasons.push(`różne nazwy kolorów: ${c.a.join(", ")} / ${c.b.join(", ")}`);
    }
  }
  {
    const d = setDiff(fa.descriptionMarkers, fb.descriptionMarkers);
    if (d.onlyA.length || d.onlyB.length) {
      unsureReasons.push(`w opisie tylko jednej oferty: »${[...d.onlyA, ...d.onlyB].join("«, »")}«`);
    }
  }
  if (fa.multiCode || fb.multiCode) unsureReasons.push("oferta ma kilka kodów EAN / produktów");
  if (link === "ean" && fa.productId && fb.productId && fa.productId !== fb.productId) {
    unsureReasons.push("różne karty produktu Allegro przy tym samym EAN-ie");
  }
  if (link !== "ean") {
    const sim = cachedTitleSimilarity(a.name, b.name);
    if (sim < config.titleSimilarityThreshold) {
      unsureReasons.push(
        `brak wspólnego EAN-u — powiązane ${link === "product" ? "kartą produktu" : "sygnaturą"}, a tytuły różne (${Math.round(sim * 100)}%)`,
      );
    }
  }

  if (hardReasons.length > 0) {
    return { relation: "DIFFERENT", hard: true, link, reasons: [...hardReasons, ...unsureReasons], variant };
  }
  if (unsureReasons.length > 0) {
    return { relation: "UNSURE", hard: false, link, reasons: unsureReasons, variant };
  }
  return { relation: "SAME", hard: false, link, reasons: [], variant: false };
}

/** Klucz pary ofert niezależny od kolejności — do rozstrzygnięć AI. */
export function pairId(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Wyniki porównań par zapamiętane per obiekt oferty (raport przelicza się po każdej porcji). */
const comparisonByPair = new WeakMap<DedupOfferInput, Map<DedupOfferInput, { config: DedupConfig; result: PairComparison }>>();

function cachedCompare(a: DedupOfferInput, b: DedupOfferInput, config: DedupConfig): PairComparison {
  let inner = comparisonByPair.get(a);
  const hit = inner?.get(b);
  if (hit && hit.config === config) return hit.result;
  const result = compareOffers(a, b, config);
  if (!inner) comparisonByPair.set(a, (inner = new Map()));
  inner.set(b, { config, result });
  return result;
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

export interface DedupBuildOptions {
  /**
   * Rozstrzygnięcia AI dla par (klucz `pairId(a, b)`). Nadpisują wynik reguł SAME/UNSURE,
   * nigdy twardego DIFFERENT (inna pojemność, zestaw obok pojedynczego, różne EAN-y).
   */
  pairOverrides?: ReadonlyMap<string, "SAME" | "DIFFERENT">;
}

/** „oferta” / „oferty” / „ofert” — polska odmiana po liczbie. */
function offersWord(n: number): string {
  if (n === 1) return "oferta";
  const tens = n % 100;
  const ones = n % 10;
  return ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? "oferty" : "ofert";
}

const CLUSTER_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function clusterLetter(i: number): string {
  return i < CLUSTER_LETTERS.length ? CLUSTER_LETTERS[i] : `K${i + 1}`;
}

/** Najwięcej par pokazywanych przy jednej grupie (raport w przeglądarce, nie przy ogromnych kubełkach). */
const MAX_PAIR_NOTES = 40;

interface Bucket {
  key: string;
  basis: DedupBasis;
  label: string;
  ean: string;
  offers: DedupOfferInput[];
}

/**
 * Buduje raport duplikatów (D-32).
 *
 *  1. Tylko oferty żywe (ACTIVE/ACTIVATING, brak statusu nie wyklucza), każde ID raz.
 *  2. Kubełki: ten sam poprawny EAN (GTIN-14). Oferta BEZ poprawnego EAN-u dołącza do kubełka
 *     EAN-u, z którym łączy ją karta produktu albo sygnatura (tylko gdy wskazują jeden EAN);
 *     reszta takich ofert tworzy kubełki po karcie produktu, potem po sygnaturze.
 *     Dwie oferty z RÓŻNYMI poprawnymi EAN-ami nigdy nie trafiają do jednej grupy.
 *  3. W kubełku porównanie każdej pary (`compareOffers`, + rozstrzygnięcia AI).
 *  4. Klastry: oferta dołącza do klastra, gdy z KAŻDYM jego członkiem jest „ten sam produkt”;
 *     pasująca do dwóch różnych klastrów jest niepewna (nie wiadomo, którym produktem jest).
 *  5. Status: `DUPLIKAT` (są pewne duble, nic niepewnego), `DO_WERYFIKACJI`, `ROZNE`.
 *
 * Funkcja NIE wybiera oferty do zamknięcia — to `lib/dedup-suggest.ts`.
 */
export function buildDedupReport(
  offers: DedupOfferInput[],
  config: DedupConfig = DEFAULT_DEDUP_CONFIG,
  options: DedupBuildOptions = {},
): DedupReport {
  const skipped: DedupSkippedOffer[] = [];
  const eanSources: Record<EanSource, number> = {
    parameter: 0,
    legacyField: 0,
    productParameter: 0,
    productId: 0,
    none: 0,
  };

  let withValidEan = 0;
  let withoutEan = 0;
  let withInvalidEan = 0;
  let notActive = 0;
  const seen = new Set<string>();

  const eanBuckets = new Map<string, Bucket>();
  const noEan: Array<{ offer: DedupOfferInput; reason: string }> = [];

  for (const offer of offers) {
    // To samo ID drugi raz (np. dwie strony listy) — inaczej „oferta dubluje samą siebie”.
    if (offer.id && seen.has(offer.id)) continue;
    if (offer.id) seen.add(offer.id);

    // 🔴 Oferta NIEAKTYWNA nie jest duplikatem do wygaszenia — nie ma czego wygaszać.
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
      noEan.push({ offer, reason: normalized.reason ?? "brak poprawnego EAN-u" });
      continue;
    }

    withValidEan++;
    eanSources[source] = (eanSources[source] ?? 0) + 1;
    const key = normalized.key;
    const bucket = eanBuckets.get(key);
    if (bucket) bucket.offers.push(offer);
    else {
      eanBuckets.set(key, {
        key,
        basis: "ean",
        label: `EAN ${normalized.ean ?? key}`,
        ean: normalized.ean ?? "",
        offers: [offer],
      });
    }
  }

  // --- Oferty bez EAN-u: dołączenie do kubełka EAN-u po karcie produktu / sygnaturze -------
  // Tylko klucze powiązań (bez pełnych cech) — liczone dla wszystkich ofert z EAN-em,
  // więc muszą być tanie; i tylko wtedy, gdy jest co dołączać.
  const eanByProduct = new Map<string, Set<string>>();
  const eanBySignature = new Map<string, Set<string>>();
  if (noEan.length > 0) {
    for (const bucket of eanBuckets.values()) {
      for (const o of bucket.offers) {
        const pid = toStringOrUndefined(o.productId);
        const sig = signatureKey(o.externalId);
        if (pid) addTo(eanByProduct, pid, bucket.key);
        if (sig) addTo(eanBySignature, sig, bucket.key);
      }
    }
  }
  const leftovers: Array<{ offer: DedupOfferInput; reason: string }> = [];
  let linkedWithoutEan = 0;
  for (const item of noEan) {
    const pid = toStringOrUndefined(item.offer.productId);
    const sig = signatureKey(item.offer.externalId);
    const targets = new Set<string>([
      ...(pid ? Array.from(eanByProduct.get(pid) ?? []) : []),
      ...(sig ? Array.from(eanBySignature.get(sig) ?? []) : []),
    ]);
    if (targets.size === 1) {
      const target = eanBuckets.get(Array.from(targets)[0]);
      if (target) {
        target.offers.push(item.offer);
        linkedWithoutEan++;
        continue;
      }
    }
    leftovers.push(item);
  }

  // --- Pozostałe bez EAN-u: kubełki po karcie produktu, potem po sygnaturze -----------------
  const extraBuckets: Bucket[] = [];
  const byProduct = new Map<string, Array<{ offer: DedupOfferInput; reason: string }>>();
  for (const item of leftovers) {
    const pid = toStringOrUndefined(item.offer.productId);
    if (!pid) continue;
    const list = byProduct.get(pid);
    if (list) list.push(item);
    else byProduct.set(pid, [item]);
  }
  const placed = new Set<DedupOfferInput>();
  for (const [pid, items] of byProduct) {
    if (items.length < 2) continue;
    items.forEach((i) => placed.add(i.offer));
    linkedWithoutEan += items.length;
    extraBuckets.push({ key: `p:${pid}`, basis: "product", label: `karta produktu ${pid}`, ean: "", offers: items.map((i) => i.offer) });
  }
  const bySignature = new Map<string, Array<{ offer: DedupOfferInput; reason: string }>>();
  for (const item of leftovers) {
    if (placed.has(item.offer)) continue;
    const sig = signatureKey(item.offer.externalId);
    if (!sig) continue;
    const list = bySignature.get(sig);
    if (list) list.push(item);
    else bySignature.set(sig, [item]);
  }
  for (const [sig, items] of bySignature) {
    if (items.length < 2) continue;
    items.forEach((i) => placed.add(i.offer));
    linkedWithoutEan += items.length;
    extraBuckets.push({
      key: `s:${sig}`,
      basis: "signature",
      label: `sygnatura ${toStringOrUndefined(items[0].offer.externalId) ?? sig}`,
      ean: "",
      offers: items.map((i) => i.offer),
    });
  }
  for (const item of leftovers) {
    if (placed.has(item.offer)) continue;
    skipped.push({
      offerId: item.offer.id,
      name: item.offer.name,
      raw: toStringOrUndefined(item.offer.rawEan),
      reason: `${item.reason} — i brak innej oferty z tą samą kartą produktu albo sygnaturą`,
    });
  }

  const groups: DuplicateGroup[] = [];
  let duplicateOffers = 0;
  let surplus = 0;

  for (const bucket of [...eanBuckets.values(), ...extraBuckets]) {
    if (bucket.offers.length < 2) continue;
    const group = analyzeBucket(bucket, config, options);
    duplicateOffers += group.offers.length;
    for (const c of group.clusters) surplus += c.offerIds.length - 1;
    groups.push(group);
  }

  return {
    groups: sortDuplicateGroups(groups, "cleanFirst"),
    totalOffers: offers.length,
    withValidEan,
    withoutEan,
    withInvalidEan,
    notActive,
    duplicateOffers,
    surplus,
    linkedWithoutEan,
    eanSources,
    skipped,
  };
}

function analyzeBucket(bucket: Bucket, config: DedupConfig, options: DedupBuildOptions): DuplicateGroup {
  const list = bucket.offers;
  const n = list.length;

  // --- Porównania par (+ AI) ----------------------------------------------------------
  const rel: PairComparison[][] = Array.from({ length: n }, () => new Array<PairComparison>(n));
  const viaAi: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let r = cachedCompare(list[i], list[j], config);
      const override = options.pairOverrides?.get(pairId(list[i].id, list[j].id));
      if (override && !r.hard && r.link && override !== r.relation) {
        r = {
          ...r,
          relation: override,
          reasons:
            override === "SAME"
              ? [`AI: ten sam produkt (reguły: ${r.reasons.join("; ") || "brak uwag"})`]
              : [`AI: inny produkt${r.reasons.length ? ` (reguły: ${r.reasons.join("; ")})` : ""}`],
        };
        viaAi[i][j] = viaAi[j][i] = true;
      }
      rel[i][j] = r;
      rel[j][i] = r;
    }
  }

  // --- Klastry „ten sam produkt” --------------------------------------------------------
  // Najpierw oferty z najwiekszą liczbą twardych różnic — one wyznaczają odrębne produkty,
  // zanim „neutralne” oferty (bez znaczników) wybiorą, do którego pasują.
  const hardCount = list.map((_, i) => rel[i].filter((r, j) => j !== i && r?.relation === "DIFFERENT").length);
  const order = list.map((_, i) => i).sort((x, y) => hardCount[y] - hardCount[x] || x - y);
  const clusters: number[][] = [];
  const ambiguous = new Map<number, number[]>();
  for (const i of order) {
    const compatible = clusters
      .map((c, ci) => ({ c, ci }))
      .filter(({ c }) => c.every((j) => rel[i][j].relation === "SAME"));
    if (compatible.length === 0) clusters.push([i]);
    else if (compatible.length === 1) compatible[0].c.push(i);
    else ambiguous.set(i, compatible.map(({ ci }) => ci));
  }

  const realClusters = clusters.filter((c) => c.length >= 2);
  const clusterOf = new Map<number, number>();
  realClusters.forEach((c, ci) => c.forEach((i) => clusterOf.set(i, ci)));

  // --- Role ofert ---------------------------------------------------------------------
  const roles: DuplicateOfferRole[] = [];
  const roleReasons: Array<string | undefined> = [];
  for (let i = 0; i < n; i++) {
    if (clusterOf.has(i)) {
      roles.push("duplicate");
      roleReasons.push(undefined);
      continue;
    }
    if (ambiguous.has(i)) {
      const others = (ambiguous.get(i) ?? []).map((ci) => list[clusters[ci][0]].id);
      roles.push("unsure");
      roleReasons.push(
        `pasuje i do ${others.join(", i do ")}, a to różne produkty — nie wiadomo, którym jest (tytuł bez pojemności/odcienia?)`,
      );
      continue;
    }
    const unsureWith = list.map((_, j) => j).find((j) => j !== i && rel[i][j].relation === "UNSURE");
    if (unsureWith !== undefined) {
      roles.push("unsure");
      roleReasons.push(`czy to ten sam produkt co ${list[unsureWith].id}? ${rel[i][unsureWith].reasons.join("; ")}`);
      continue;
    }
    roles.push("distinct");
    const diffWith = list.map((_, j) => j).find((j) => j !== i && rel[i][j].relation === "DIFFERENT");
    roleReasons.push(
      diffWith !== undefined ? `inny produkt niż ${list[diffWith].id}: ${rel[i][diffWith].reasons.join("; ")}` : undefined,
    );
  }

  // --- Dane ofert (jak dawniej) ------------------------------------------------------------
  const prices = list
    .map((o) => toNumberOrUndefined(o.price))
    .filter((p): p is number => p !== undefined && p > 0);
  const minPrice = prices.length ? Math.min(...prices) : undefined;
  const similarities = list.map((o, i) => {
    let best = 0;
    list.forEach((other, j) => {
      if (i === j) return;
      best = Math.max(best, cachedTitleSimilarity(o.name, other.name));
    });
    return best;
  });

  const offersOut: DuplicateOffer[] = list.map((o, i) => {
    const signals = setSignalsFor(o, config.set);
    const price = toNumberOrUndefined(o.price);
    if (price !== undefined && minPrice !== undefined && price > minPrice * config.priceOutlierRatio) {
      signals.push({
        kind: "priceOutlier",
        source: "data",
        label: `cena ${(price / minPrice).toFixed(1)}× wyższa od najtańszej oferty w grupie`,
      });
    }
    const kind: DuplicateOfferKind = signals.some((s) => s.kind !== "priceOutlier") ? "ZESTAW" : "POJEDYNCZY_PRODUKT";
    const ean = normalizeEan(o.rawEan);
    const ci = clusterOf.get(i);
    return {
      offerId: o.id,
      name: o.name,
      status: toStringOrUndefined(o.status),
      kind,
      setSignals: signals,
      titleSimilarity: Number(similarities[i].toFixed(4)),
      ean: ean.valid ? (ean.ean ?? "") : "",
      eanSource: o.eanSource ?? "none",
      price,
      currency: toStringOrUndefined(o.currency),
      stockAvailable: toNumberOrUndefined(o.stockAvailable),
      sold30d: toNumberOrUndefined(o.sold30d),
      startedAt: toStringOrUndefined(o.startedAt),
      watchersCount: toNumberOrUndefined(o.watchersCount),
      visitsCount: toNumberOrUndefined(o.visitsCount),
      externalId: toStringOrUndefined(o.externalId),
      thumbnail: toStringOrUndefined(o.thumbnail),
      createdAt: toStringOrUndefined(o.createdAt),
      promoted: typeof o.promoted === "boolean" ? o.promoted : undefined,
      productId: toStringOrUndefined(o.productId),
      role: roles[i],
      cluster: ci !== undefined ? clusterLetter(ci) : undefined,
      roleReason: roleReasons[i],
    };
  });

  const clustersOut: DuplicateCluster[] = realClusters.map((c, ci) => ({
    id: clusterLetter(ci),
    offerIds: [...c].sort((x, y) => x - y).map((i) => list[i].id),
    viaAi: c.some((i) => c.some((j) => j !== i && viaAi[i][j])) || undefined,
  }));

  const pairs: DuplicatePairNote[] = [];
  for (let i = 0; i < n && pairs.length < MAX_PAIR_NOTES; i++) {
    for (let j = i + 1; j < n && pairs.length < MAX_PAIR_NOTES; j++) {
      const r = rel[i][j];
      if (r.relation === "SAME" && !viaAi[i][j]) continue;
      pairs.push({ a: list[i].id, b: list[j].id, relation: r.relation, reasons: r.reasons, source: viaAi[i][j] ? "ai" : "rules" });
    }
  }

  // --- Pola zgodności (CSV, nagłówki karty) -----------------------------------------------
  const variantDiffs: VariantDifference[] = [];
  const seenVariantTokens = new Set<string>();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (rel[i][j].relation === "SAME") continue;
      for (const diff of cachedVariantDifferences(list[i].name, list[j].name)) {
        if (seenVariantTokens.has(diff.token)) continue;
        seenVariantTokens.add(diff.token);
        variantDiffs.push(diff);
      }
    }
  }
  const unsureCount = roles.filter((r) => r === "unsure").length;
  const distinctCount = roles.filter((r) => r === "distinct").length;
  const status: DuplicateGroupStatus =
    unsureCount > 0 ? "DO_WERYFIKACJI" : realClusters.length > 0 ? "DUPLIKAT" : "ROZNE";
  const minTitleSimilarity = Math.min(...offersOut.map((o) => o.titleSimilarity));
  const titlesDiverge = minTitleSimilarity < config.titleSimilarityThreshold;
  const hasPriceOutlier = offersOut.some((o) => o.setSignals.some((s) => s.kind === "priceOutlier"));

  const reasons: string[] = [];
  for (const c of clustersOut) {
    reasons.push(
      `${c.id}: ${c.offerIds.length} ${offersWord(c.offerIds.length)} to ten sam produkt — pewny dubel` +
        `${c.viaAi ? " (rozstrzygnięte przez AI)" : ""}; zostaje jedna, resztę można zamknąć.`,
    );
  }
  // Klastry, między którymi reguły nie widzą twardej różnicy, mogą być jednym produktem —
  // podpowiedź zostawi po jednej ofercie z każdego (bezpiecznie), ale warto to sprawdzić.
  for (let x = 0; x < realClusters.length; x++) {
    for (let y = x + 1; y < realClusters.length; y++) {
      const allHard = realClusters[x].every((i) => realClusters[y].every((j) => rel[i][j].relation === "DIFFERENT"));
      if (!allHard) {
        reasons.push(
          `${clusterLetter(x)} i ${clusterLetter(y)} mogą być tym samym produktem (reguły nie widzą twardej różnicy) — ` +
            "zostanie po jednej ofercie z każdego; sprawdź ręcznie albo oceną AI.",
        );
      }
    }
  }
  if (distinctCount > 0) {
    reasons.push(
      `${distinctCount === 1 ? "Jedna oferta to" : `${distinctCount} ${offersWord(distinctCount)} to`} INNY produkt pod tym samym kodem ` +
        "(zestaw, tester, inna pojemność lub odcień) — nie jest dublem i nie jest podpowiadana do zamknięcia.",
    );
  }
  if (unsureCount > 0) {
    reasons.push(
      `${unsureCount === 1 ? "Jedna oferta jest NIEPEWNA" : `${unsureCount} ${offersWord(unsureCount)} — NIEPEWNE`}: ` +
        "nie wiadomo, czy to ten sam produkt. Sprawdź ręcznie albo oceną AI.",
    );
  }
  const multiCodeIds = list.filter((o) => (o.eanValueCount ?? 0) > 1).map((o) => o.id);
  if (multiCodeIds.length > 0) {
    reasons.push(
      `${multiCodeIds.length === 1 ? `Oferta ${multiCodeIds[0]} ma` : `Oferty ${multiCodeIds.join(", ")} mają`} ` +
        "WIĘCEJ NIŻ JEDEN kod EAN (zestaw lub wielopak?) — nie jest pewnym dublem.",
    );
  }
  if (status === "ROZNE") {
    reasons.push("Ten sam kod, ale każda oferta to inny produkt — nic do zamknięcia.");
  }
  if (bucket.basis !== "ean") {
    reasons.push(`Oferty bez poprawnego EAN-u — połączone ${bucket.basis === "product" ? "kartą produktu Allegro" : "sygnaturą"}.`);
  } else if (list.some((o) => !normalizeEan(o.rawEan).valid)) {
    reasons.push("Część ofert nie ma poprawnego EAN-u — dołączona po karcie produktu albo sygnaturze.");
  }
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

  return {
    key: bucket.key,
    ean: bucket.ean,
    basis: bucket.basis,
    keyLabel: bucket.label,
    offers: offersOut,
    status,
    clusters: clustersOut,
    pairs,
    hasSet: offersOut.some((o) => o.kind === "ZESTAW"),
    titlesDiverge,
    variantMismatch: list.some((_, i) => list.some((__, j) => j !== i && rel[i][j].variant)),
    variantDifferences: variantDiffs,
    ambiguousEan: list.some((o) => (o.eanValueCount ?? 0) > 1),
    minTitleSimilarity: Number(minTitleSimilarity.toFixed(4)),
    reasons,
  };
}
