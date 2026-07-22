/**
 * Wyodrębnianie ID ofert Allegro z tekstu i plików — logika PO STRONIE KLIENTA.
 * Używane w sekcji „Wyłączanie ofert" (import z pliku + licznik).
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
