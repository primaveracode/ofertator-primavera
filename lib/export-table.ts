/**
 * Wspólny eksport RAPORTU do CSV i XLSX — PO STRONIE KLIENTA.
 *
 * Raporty zapisu (opisy 05, zamykanie duplikatów 06, wyłączanie 03,
 * kopiowanie 02) to proste tabele: nagłówki + wiersze. Ten moduł zamienia je
 * na plik bez powielania tej samej logiki w każdej zakładce.
 * CSV: separator `;` i BOM — Excel PL otwiera go poprawnie.
 * XLSX: SheetJS ładowany dynamicznie, żeby nie obciążać bundla.
 */

import { neutralizeFormula } from "@/lib/csv";

export type TableCell = string | number;

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Komórka CSV: cudzysłowy podwajamy, pola z separatorem/nową linią opakowujemy. */
export function csvCell(value: TableCell): string {
  const s = neutralizeFormula(String(value ?? ""));
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Treść pliku CSV (bez BOM) — osobno, żeby dało się ją sprawdzić testem. */
export function tableToCsv(headers: readonly string[], rows: TableCell[][]): string {
  return [headers.map(csvCell).join(";"), ...rows.map((r) => r.map(csvCell).join(";"))].join("\r\n");
}

export function exportTableCsv(
  headers: readonly string[],
  rows: TableCell[][],
  filename: string,
): void {
  download(
    new Blob(["﻿" + tableToCsv(headers, rows)], { type: "text/csv;charset=utf-8;" }),
    filename,
  );
}

export async function exportTableXlsx(
  headers: readonly string[],
  rows: TableCell[][],
  filename: string,
  sheetName = "Raport",
): Promise<void> {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.aoa_to_sheet([headers as string[], ...rows]);
  // Szerokość kolumny z najdłuższej wartości (z rozsądnym sufitem).
  ws["!cols"] = headers.map((h, i) => ({
    wch: Math.min(
      60,
      Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? "").length)) + 2,
    ),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  download(
    new Blob([buf], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
}
