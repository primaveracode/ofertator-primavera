export interface CsvRow {
  id: string;
  originalTitle: string;
  newTitle: string;
  charCount: number;
  status: string;
}

/**
 * Tekst zaczynający się od `=`, `+`, `-`, `@`, tabulatora albo CR Excel wykonuje
 * jako formułę. Taką komórkę poprzedzamy apostrofem (audyt 10.11, L2). Zwykłe
 * liczby („-5”, „+48”) zostają bez zmian — to nie formuły.
 */
export function neutralizeFormula(value: string): string {
  if (!/^[=+\-@\t\r]/.test(value)) return value;
  if (/^[+-]?\d+([.,]\d+)?$/.test(value)) return value;
  return `'${value}`;
}

function escapeCsv(value: string): string {
  const v = neutralizeFormula(value ?? "");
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
