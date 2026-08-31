/**
 * IMPORT PAR „ID OFERTY + TYTUŁ" Z PLIKU (zakładka „Optymalizacja tytułów").
 *
 * Różnica wobec `lib/parse-offer-ids.ts`: tam interesuje nas WYŁĄCZNIE lista ID
 * i wolno je zbierać z dowolnej komórki. Tu potrzebujemy PARY — a para wymaga
 * wiedzy, która kolumna jest którą. Dlatego import opiera się na **nagłówku**:
 * zgadywanie „po kształcie" (długa liczba = ID, długi tekst = tytuł) mogłoby
 * przypisać tytuł do złej oferty, a stąd już krok do nadpisania tytułu w CUDZEJ
 * ofercie. Gdy nagłówka nie ma albo nazwy są nieznane — odmawiamy importu
 * i mówimy, jakich nazw szukamy.
 *
 * Moduł jest CZYSTY (bez sieci i bez AI) poza jawnie oznaczonym czytnikiem
 * plików na końcu — dzięki temu logika rozpoznawania kolumn jest testowalna.
 */

/** Jedna zaimportowana para. */
export interface OfferTitleRow {
  id: string;
  title: string;
}

export interface ParsedTitleFile {
  rows: OfferTitleRow[];
  /** Wiersze pominięte wraz z powodem (numer wiersza liczony od 1). */
  skipped: Array<{ line: number; reason: string }>;
  /**
   * Ile ID przyszło w skróconym zapisie Excela (np. `1,23457E+10`).
   * Takiego numeru NIE da się odtworzyć, więc wiersz jest odrzucany.
   */
  scientific: number;
  /** Błąd blokujący cały import (brak nagłówka albo brak wymaganej kolumny). */
  error?: string;
  /** Rozpoznane nagłówki — pokazujemy je użytkownikowi do weryfikacji. */
  columns?: { id: string; title: string };
}

/**
 * Nazwy nagłówka kolumny z ID oferty, od NAJBARDZIEJ do najmniej jednoznacznych.
 *
 * Kolejność ma znaczenie: eksporty często mają obok siebie „Nr" (liczba
 * porządkowa wiersza) i „ID oferty" (prawdziwy numer). Bez rankingu można by
 * wziąć tę pierwszą i zaimportować numery 1, 2, 3… jako ID ofert.
 *
 * ⚠️ Świadomie NIE akceptujemy „sygnatura" ani „SKU" — to własne oznaczenie
 * sprzedawcy (`external.id` w API), a nie numer oferty Allegro.
 */
const ID_HEADERS: string[][] = [
  ["id oferty", "numer oferty", "nr oferty", "identyfikator oferty", "offer id", "id allegro", "allegro id", "id aukcji", "numer aukcji"],
  ["id", "oferta", "offer", "identyfikator", "aukcja"],
  ["numer", "nr", "number"],
];

/** Nazwy nagłówka kolumny z tytułem, również w kolejności jednoznaczności. */
const TITLE_HEADERS: string[][] = [
  ["tytul oferty", "nazwa oferty", "tytul", "title", "offer title", "offer name"],
  ["nazwa", "name"],
  ["produkt", "product", "opis krotki"],
];

/** Ile pierwszych wierszy przeszukujemy w poszukiwaniu nagłówka. */
const HEADER_SCAN_ROWS = 5;

/**
 * Nazwa nagłówka do porównań: bez ogonków, bez wielkości liter, bez podwójnych
 * spacji i bez znaków ozdobnych. „ID Oferty:" i „id oferty" to ta sama kolumna.
 */
export function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // usuń znaki diakrytyczne
    .replace(/ł/gi, "l") // ł nie rozkłada się przez NFD
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Szuka kolumny wg listy rankingowej; zwraca indeks albo -1. */
function findColumn(header: string[], ranked: string[][]): number {
  for (const tier of ranked) {
    const idx = header.findIndex((h) => h && tier.includes(h));
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Czy komórka wygląda na ID oferty zapisane wykładniczo przez Excela
 * (np. `1,23457E+10`). Z takiego zapisu nie odtworzymy pełnego numeru,
 * a „prawie dobre" ID trafiłoby w CUDZĄ ofertę — dlatego odrzucamy.
 */
function looksScientific(raw: string): boolean {
  return /^\d(?:[.,]\d+)?e\+?\d+$/i.test(raw.trim());
}

/** Wyciąga ID oferty z komórki: same cyfry, min. 4 znaki. */
function readOfferId(raw: string): string | null {
  const t = raw.trim().replace(/\s| /g, "");
  if (!t) return null;
  // Pełny adres oferty — bierzemy OSTATNI długi ciąg cyfr (tak jak przy wklejaniu).
  const matches = t.match(/\d{4,}/g);
  if (!matches) return null;
  return matches[matches.length - 1];
}

/**
 * Rozpoznaje kolumny i wyciąga pary ID + tytuł z wierszy arkusza.
 * Wejście: tablica wierszy, każdy jako tablica komórek (jak z SheetJS `header: 1`).
 */
export function parseOfferTitleRows(rows: unknown[][]): ParsedTitleFile {
  const empty: ParsedTitleFile = { rows: [], skipped: [], scientific: 0 };
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ...empty, error: "Plik jest pusty." };
  }

  // Nagłówek szukamy w kilku pierwszych wierszach — eksporty często mają nad
  // tabelą wiersz z tytułem raportu albo datą.
  let headerIdx = -1;
  let idCol = -1;
  let titleCol = -1;
  let header: string[] = [];

  for (let i = 0; i < Math.min(HEADER_SCAN_ROWS, rows.length); i++) {
    const candidate = (rows[i] ?? []).map(normalizeHeader);
    const ci = findColumn(candidate, ID_HEADERS);
    const ct = findColumn(candidate, TITLE_HEADERS);
    if (ci >= 0 && ct >= 0 && ci !== ct) {
      headerIdx = i;
      idCol = ci;
      titleCol = ct;
      header = candidate;
      break;
    }
    // Zapamiętaj częściowe trafienie — posłuży do dokładniejszego komunikatu.
    if (headerIdx === -1 && (ci >= 0 || ct >= 0)) {
      header = candidate;
      idCol = ci;
      titleCol = ct;
    }
  }

  if (headerIdx === -1) {
    const missing: string[] = [];
    if (idCol < 0) {
      missing.push('z ID oferty (np. „ID oferty", „Numer oferty")');
    }
    if (titleCol < 0) {
      missing.push('z tytułem (np. „Tytuł", „Nazwa oferty")');
    }
    return {
      ...empty,
      error:
        missing.length === 2
          ? 'Nie znalazłem nagłówka z kolumnami ID oferty i tytułu. Pierwszy wiersz pliku musi nazywać kolumny — np. „ID oferty" i „Tytuł".'
          : `W nagłówku brakuje kolumny ${missing.join(" oraz ")}. Popraw nazwy w pierwszym wierszu pliku.`,
    };
  }

  const out: OfferTitleRow[] = [];
  const skipped: ParsedTitleFile["skipped"] = [];
  const seen = new Set<string>();
  let scientific = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rawId = String(row[idCol] ?? "").trim();
    const title = String(row[titleCol] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const lineNo = i + 1;

    if (!rawId && !title) continue; // puste wiersze pomijamy bez raportowania

    if (looksScientific(rawId)) {
      scientific++;
      skipped.push({
        line: lineNo,
        reason: `ID w skróconym zapisie Excela („${rawId}") — nie da się go odtworzyć`,
      });
      continue;
    }

    const id = readOfferId(rawId);
    if (!id) {
      skipped.push({ line: lineNo, reason: "brak poprawnego ID oferty" });
      continue;
    }
    if (!title) {
      skipped.push({ line: lineNo, reason: "brak tytułu" });
      continue;
    }
    if (seen.has(id)) {
      skipped.push({ line: lineNo, reason: `ID ${id} powtarza się w pliku` });
      continue;
    }
    seen.add(id);
    out.push({ id, title });
  }

  if (out.length === 0) {
    return {
      rows: [],
      skipped,
      scientific,
      columns: { id: header[idCol] ?? "", title: header[titleCol] ?? "" },
      error:
        scientific > 0
          ? "Wszystkie ID przyszły w skróconym zapisie Excela. Ustaw kolumnie format TEKSTOWY i wyeksportuj plik ponownie."
          : "Nagłówek rozpoznany, ale żaden wiersz nie ma jednocześnie poprawnego ID i tytułu.",
    };
  }

  return {
    rows: out,
    skipped,
    scientific,
    columns: { id: header[idCol] ?? "", title: header[titleCol] ?? "" },
  };
}

/** Polska odmiana rzeczownika „tytuł": 1 tytuł / 2 tytuły / 5 tytułów. */
export function plTitles(n: number): string {
  if (n === 1) return "tytuł";
  const d = n % 10;
  const h = n % 100;
  if (d >= 2 && d <= 4 && !(h >= 12 && h <= 14)) return "tytuły";
  return "tytułów";
}

/** Polska odmiana rzeczownika „wiersz": 1 wiersz / 2 wiersze / 5 wierszy. */
export function plRows(n: number): string {
  if (n === 1) return "wiersz";
  const d = n % 10;
  const h = n % 100;
  if (d >= 2 && d <= 4 && !(h >= 12 && h <= 14)) return "wiersze";
  return "wierszy";
}

/**
 * Znajduje ID powtórzone w LIŚCIE PAR (np. po dołożeniu drugiego importu do
 * pola, w którym już coś było). Dwa wiersze na tę samą ofertę to przy zapisie
 * ciche nadpisanie — wygrywa ostatni — więc trzeba o tym powiedzieć.
 */
export function findDuplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const id of ids) {
    if (!id) continue;
    if (seen.has(id)) dups.add(id);
    else seen.add(id);
  }
  return Array.from(dups);
}

/** Zamienia pary na format wejściowy zakładki: `ID <TAB> tytuł` w linii. */
export function toIdTitleLines(rows: OfferTitleRow[]): string {
  return rows.map((r) => `${r.id}\t${r.title}`).join("\n");
}

// ---------------------------------------------------------------------------
// Czytnik plików (nie-czysta część — używa File API i SheetJS)
// ---------------------------------------------------------------------------

/** Wykrywa separator kolumn (tab / średnik / przecinek) po częstości. */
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

/** Rozbija linię CSV z uwzględnieniem cudzysłowów („a;b" nie dzieli się w środku). */
function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === sep && !inQuotes) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Wczytuje pary ID + tytuł z pliku `.xlsx/.xls/.csv/.txt`.
 * Rozpoznanie kolumn robi `parseOfferTitleRows` — tu tylko doprowadzamy
 * plik do postaci tablicy wierszy.
 */
export async function extractOfferTitlesFromFile(
  file: File,
): Promise<ParsedTitleFile> {
  const name = file.name.toLowerCase();

  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    // SheetJS ładowany dynamicznie, żeby nie obciążać bundla.
    const XLSX = await import("xlsx");
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    // Bierzemy PIERWSZY arkusz, w którym da się rozpoznać nagłówek — plik
    // z Allegro potrafi mieć obok danych arkusz z legendą.
    let lastError: ParsedTitleFile | null = null;
    for (const sheetName of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], {
        header: 1,
        defval: "",
        raw: false, // wartości jako tekst — chroni długie ID przed zaokrągleniem
      });
      const parsed = parseOfferTitleRows(rows);
      if (parsed.rows.length > 0) return parsed;
      lastError = parsed;
    }
    return (
      lastError ?? {
        rows: [],
        skipped: [],
        scientific: 0,
        error: "Plik nie ma żadnego arkusza z danymi.",
      }
    );
  }

  const text = await file.text();
  const lines = text.split(/\r\n?|\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { rows: [], skipped: [], scientific: 0, error: "Plik jest pusty." };
  }
  const sep = detectSeparator(lines);
  const rows = lines.map((l) => (sep ? splitCsvLine(l, sep) : [l]));
  return parseOfferTitleRows(rows);
}
