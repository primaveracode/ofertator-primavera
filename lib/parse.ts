import type { ParsedRow } from "@/types";

/**
 * Parsuje wklejony tekst w formacie:  ID <TAB> tytuł
 * Obsługuje też wklejenie z Excela/arkusza (kolumny rozdzielone TAB-em,
 * wiersze nową linią) oraz przypadki bez TAB-a (ID na początku linii).
 */
export function parseInput(raw: string): ParsedRow[] {
  const rows: ParsedRow[] = [];
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");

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
      // Brak TAB-a: spróbuj odczytać wiodące cyfry jako ID.
      const m = trimmed.match(/^(\d{4,})[\s.;,|–-]+(.+)$/);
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

    if (!title) return;
    rows.push({ id, originalTitle: title, lineNumber: index + 1 });
  });

  return rows;
}
