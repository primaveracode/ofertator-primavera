/**
 * Wyodrębnianie ID ofert Allegro z tekstu i plików — logika PO STRONIE KLIENTA.
 * Używane w sekcjach z polem „ID ofert" (import z pliku, wklejanie, licznik).
 *
 * ID oferty Allegro to długi ciąg cyfr (~10+), więc heurystyka szuka liczb
 * o długości ≥ 8, co odsiewa ceny/ilości/liczby porządkowe.
 */

const OFFER_ID_RE = /^\d{8,}$/;

/** Polska odmiana rzeczownika „oferta": 1 oferta / 2 oferty / 5 ofert. */
export function plOffers(n: number): string {
  if (n === 1) return "oferta";
  const d = n % 10;
  const h = n % 100;
  if (d >= 2 && d <= 4 && !(h >= 12 && h <= 14)) return "oferty";
  return "ofert";
}

/** Niepuste, przycięte, unikalne linie — do licznika i wysyłki. */
export function uniqueNonEmptyLines(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/\r\n?|\n/)) {
    const t = line.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function looksLikeOfferId(s: string): boolean {
  return OFFER_ID_RE.test(s.trim());
}

/** Dokleja nowe ID do istniejącej treści pola, pomijając duplikaty. */
export function appendIds(existing: string, newIds: string[]): string {
  const have = new Set(uniqueNonEmptyLines(existing));
  const merged = [...uniqueNonEmptyLines(existing)];
  for (const id of newIds) {
    const t = id.trim();
    if (t && !have.has(t)) {
      have.add(t);
      merged.push(t);
    }
  }
  return merged.join("\n");
}

// ---- Wklejanie z Excela / arkusza -------------------------------------------

export interface PastedIdsResult {
  /** Wykryte ID, bez duplikatów, w kolejności wklejenia. */
  ids: string[];
  /** Ile niepustych fragmentów pominięto (nagłówki, nazwy, ceny). */
  skipped: number;
  /**
   * Ile fragmentów wyglądało na liczbę skróconą przez Excela (1,23457E+10).
   * NIE próbujemy ich odtwarzać — z takiego zapisu nie da się odzyskać pełnego
   * numeru, a „prawie dobre" ID trafiłoby w cudzą ofertę.
   */
  scientific: number;
}

/**
 * Znaki, którymi arkusze rozdzielają tysiące. Zapisane przez `fromCharCode`,
 * bo twarda i wąska spacja są w edytorze NIEWIDZIALNE — a od nich zależy, czy
 * „12 345 678 901" zostanie rozpoznane jako jedno ID.
 */
const THOUSAND_SEPARATORS = [
  " ",
  String.fromCharCode(0x00a0), // twarda spacja (NBSP) — typowa w liczbach z Excela
  String.fromCharCode(0x202f), // wąska twarda spacja
  "'",
  String.fromCharCode(0x2019), // apostrof typograficzny (formatowanie szwajcarskie)
].join("");

/** Liczba z separatorem tysięcy: „12 345 678 901", „12,345,678,901". */
const GROUPED_NUMBER_RE = new RegExp(
  `^\\d{1,3}(?:[${THOUSAND_SEPARATORS},.]\\d{3})+$`,
);
const THOUSAND_SEP_RE = new RegExp(`[${THOUSAND_SEPARATORS}]`, "g");
/** Skrócony zapis Excela: „1,23457E+10". */
const SCIENTIFIC_RE = /^\d{1,3}(?:[.,]\d+)?[eE][+-]?\d+$/;
/**
 * Ten sam zapis, ale wyszukiwany GDZIEKOLWIEK w linii. Potrzebny, bo przecinek
 * jest u nas też separatorem komórek — „1,23457E+10" rozpadłoby się na „1"
 * i „23457E+10" i ostrzeżenie nigdy by nie zapaliło.
 */
const SCIENTIFIC_ANYWHERE_RE = /\d(?:[.,]\d+)?[eE][+-]?\d+/;
/** Ciąg cyfr o długości ID oferty. */
const LONG_DIGITS_RE = /\d{8,}/g;

/** Zdejmuje cudzysłowy z brzegów komórki (Excel opakowuje pola z przecinkiem). */
function unquote(value: string): string {
  return value
    .trim()
    .replace(/^["'„”]+/, "")
    .replace(/["'„”]+$/, "")
    .trim();
}

/**
 * Wyciąga ID ofert z tekstu ze schowka — tak, jak wychodzi z kolumny Excela,
 * Arkuszy Google albo z listy adresów ofert.
 *
 * Radzi sobie z: jedną kolumną, wieloma kolumnami (tabulatory), nagłówkiem,
 * separatorem tysięcy, cudzysłowami, kilkoma ID w jednej linii oraz pełnymi
 * adresami ofert (bierze OSTATNI długi ciąg cyfr, bo w URL-u Allegro ID stoi
 * na końcu).
 */
export function extractIdsFromPastedText(text: string): PastedIdsResult {
  const seen = new Set<string>();
  const ids: string[] = [];
  let skipped = 0;
  let scientific = 0;

  const add = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  for (const rawLine of String(text ?? "").split(/\r\n?|\n/)) {
    const line = unquote(rawLine);
    if (!line) continue;

    // Najczęstszy przypadek: cała linia to gotowe ID.
    if (OFFER_ID_RE.test(line)) {
      add(line);
      continue;
    }

    // Liczba z separatorem tysięcy — sprawdzamy PRZED podziałem na komórki,
    // inaczej przecinek rozerwałby „12,345,678,901" na kawałki.
    if (GROUPED_NUMBER_RE.test(line)) {
      const digits = line.replace(/\D/g, "");
      if (digits.length >= 8) {
        add(digits);
        continue;
      }
    }

    // Numer skrócony przez Excela — nie do odzyskania, więc tylko ostrzegamy.
    if (SCIENTIFIC_ANYWHERE_RE.test(line)) {
      scientific++;
      continue;
    }

    for (const rawCell of line.split(/[\t;,|]+/)) {
      const cell = unquote(rawCell);
      if (!cell) continue;

      const compact = cell.replace(THOUSAND_SEP_RE, "");

      if (OFFER_ID_RE.test(compact)) {
        add(compact);
        continue;
      }
      if (SCIENTIFIC_RE.test(compact)) {
        scientific++;
        continue;
      }

      // Adres oferty albo tekst z numerem w środku.
      const matches = compact.match(LONG_DIGITS_RE);
      if (matches && matches.length > 0) {
        add(matches[matches.length - 1]);
        continue;
      }
      skipped++;
    }
  }

  return { ids, skipped, scientific };
}

/** Wyodrębnia ID ofert z pliku (.csv/.txt/.xlsx/.xls). */
export async function extractIdsFromFile(file: File): Promise<string[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    return extractIdsFromSpreadsheet(file);
  }
  // .csv / .txt (i inne — traktujemy jako tekst rozdzielany)
  const text = await file.text();
  return extractIdsFromDelimitedText(text);
}

/** .xlsx/.xls przez SheetJS (ładowany dynamicznie, by nie obciążać bundla). */
async function extractIdsFromSpreadsheet(file: File): Promise<string[]> {
  const XLSX = await import("xlsx");
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const ids = new Set<string>();
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
      header: 1,
      defval: "",
    });
    collectIdsFromRows(rows, ids);
  }
  return Array.from(ids);
}

/** .csv/.txt z automatycznym wykryciem separatora i nagłówka. */
function extractIdsFromDelimitedText(text: string): string[] {
  const lines = text.split(/\r\n?|\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const sep = detectSeparator(lines);
  const rows = lines.map((l) => (sep ? l.split(sep) : [l]));
  const ids = new Set<string>();
  collectIdsFromRows(rows, ids);
  return Array.from(ids);
}

/** Wykrywa separator kolumn (tab / średnik / przecinek) po częstości w nagłówku. */
function detectSeparator(lines: string[]): string | null {
  const candidates = ["\t", ";", ","];
  let best: string | null = null;
  let bestCount = 0;
  const sample = lines.slice(0, 5);
  for (const c of candidates) {
    const count = sample.reduce((acc, l) => acc + (l.split(c).length - 1), 0);
    if (count > bestCount) {
      bestCount = count;
      best = c;
    }
  }
  return bestCount > 0 ? best : null;
}

/**
 * Zbiera ID z wierszy: jeśli pierwszy wiersz wygląda na nagłówek z kolumną ID
 * ("id"/"oferta"/"offer"), bierze ją; niezależnie skanuje wszystkie komórki
 * i dokłada każdą wartość wyglądającą jak ID (długa liczba).
 */
function collectIdsFromRows(rows: unknown[][], ids: Set<string>): void {
  if (rows.length === 0) return;

  const header = rows[0].map((c) => String(c ?? "").trim().toLowerCase());
  const looksLikeHeader = header.some((h) => h && !looksLikeOfferId(h));
  const idCol = header.findIndex((h) =>
    /\b(id|oferta|offer(\s*id)?)\b/.test(h),
  );
  const startRow = looksLikeHeader && idCol >= 0 ? 1 : 0;

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (idCol >= 0) {
      const v = String(row[idCol] ?? "").trim();
      if (looksLikeOfferId(v)) {
        ids.add(v);
        continue;
      }
    }
    for (const cell of row) {
      const v = String(cell ?? "").trim();
      if (looksLikeOfferId(v)) ids.add(v);
    }
  }
}
