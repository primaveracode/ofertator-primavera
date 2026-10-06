/**
 * Eksport raportu „Poprawy miniatur" do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedna oferta. Wzorowane na lib/export-duplicates.ts.
 */
import { REPORT_HEADERS, reportRow, type ScanOffer } from "@/lib/thumbnail-report";

type Cell = string | number;

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value: Cell): string {
  const s = String(value ?? "");
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV z separatorem `;` i BOM — Excel PL otwiera go poprawnie. */
export function exportThumbnailsToCsv(offers: ScanOffer[], filename = "poprawa-miniatur.csv"): void {
  const lines = [REPORT_HEADERS.join(";"), ...offers.map((o) => reportRow(o).map(csvCell).join(";"))];
  triggerDownload(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" }), filename);
}

/** XLSX przez SheetJS (ładowany dynamicznie, by nie obciążać bundla). */
export async function exportThumbnailsToXlsx(offers: ScanOffer[], filename = "poprawa-miniatur.xlsx"): Promise<void> {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.aoa_to_sheet([REPORT_HEADERS as unknown as string[], ...offers.map(reportRow)]);
  ws["!cols"] = [
    { wch: 16 },
    { wch: 14 },
    { wch: 50 },
    { wch: 20 },
    { wch: 10 },
    { wch: 40 },
    { wch: 40 },
    { wch: 22 },
    { wch: 16 },
    { wch: 8 },
    { wch: 15 },
    { wch: 38 },
    { wch: 8 },
    { wch: 80 },
    { wch: 12 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Miniatury");
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  triggerDownload(
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    filename,
  );
}
