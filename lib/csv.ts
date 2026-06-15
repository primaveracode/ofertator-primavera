export interface CsvRow {
  id: string;
  originalTitle: string;
  newTitle: string;
  charCount: number;
  status: string;
}

function escapeCsv(value: string): string {
  const v = value ?? "";
  if (/[";\n\r,]/.test(v)) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

/**
 * Buduje CSV rozdzielany średnikami (konwencja polskiego Excela)
 * z BOM-em UTF-8, żeby polskie znaki otwierały się poprawnie.
 */
export function toCsv(rows: CsvRow[]): string {
  const header = ["ID", "Tytuł stary", "Tytuł nowy", "Liczba znaków", "Status"];
  const lines = [header.join(";")];
  for (const r of rows) {
    lines.push(
      [
        escapeCsv(r.id),
        escapeCsv(r.originalTitle),
        escapeCsv(r.newTitle),
        String(r.charCount),
        escapeCsv(r.status),
      ].join(";"),
    );
  }
  return "﻿" + lines.join("\r\n");
}
