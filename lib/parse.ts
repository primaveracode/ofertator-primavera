import { normalizeTitle } from "@/lib/title";
import type { ParsedRow } from "@/types";

/** Wiersz z numerem oferty, ale bez tytułu — nie trafia do tabeli. */
export interface RowWithoutTitle {
  id: string;
  lineNumber: number;
}

/**
 * Parsuje wklejony tekst w formacie:  ID <TAB> tytuł
 * Obsługuje też wklejenie z Excela/arkusza (kolumny rozdzielone TAB-em,
 * wiersze nową linią) oraz przypadki bez TAB-a (ID na początku linii).
 */
export function parseInput(raw: string): ParsedRow[] {
  return parseInputReport(raw).rows;
}

/** Jak `parseInput`, ale oddaje też pominięte wiersze bez tytułu — znikały bez słowa (audyt 10.12, D5). */
export function parseInputReport(raw: string): {
  rows: ParsedRow[];
  withoutTitle: RowWithoutTitle[];
} {
  const rows: ParsedRow[] = [];
  const withoutTitle: RowWithoutTitle[] = [];
  const lines = normalizeTitle(raw).replace(/\r\n?/g, "\n").split("\n");

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let id = "";
    let title = "";

    if (line.includes("\t")) {
      // Format z Excela / "ID <TAB> tytuł". Pierwsza kolumna = ID,
      // reszta (ewentualne dalsze kolumny) sklejona w tytuł.
      const tabIdx = line.indexOf("\t");
      id = line.slice(0, tabIdx).trim();
      title = line
        .slice(tabIdx + 1)
        .replace(/\t/g, " ")
        .trim();
    } else {
      // Brak TAB-a: spróbuj odczytać wiodące cyfry jako ID. Co najmniej 9 cyfr
      // (numery ofert Allegro mają 10–11) — przy progu 4 wiersz „1000 ml krem…”
      // tracił początek tytułu i dostawał ID 1000 (audyt 10.11, L1).
      const m = trimmed.match(/^(\d{9,})[\s.;,|–-]+(.+)$/);
      if (m) {
        id = m[1];
        title = m[2].trim();
      } else {
        title = trimmed;
      }
    }

    // ID musi być samymi cyframi. Jeśli nie jest — całość traktujemy jako tytuł.
    if (id && !/^\d+$/.test(id)) {
      title = `${id} ${title}`.trim();
      id = "";
    }

    if (!title) {
      withoutTitle.push({ id, lineNumber: index + 1 });
      return;
    }
    rows.push({ id, originalTitle: title, lineNumber: index + 1 });
  });

  return { rows, withoutTitle };
}
