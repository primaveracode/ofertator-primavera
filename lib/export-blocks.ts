/**
 * Eksport raportu operacji na blokach do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedna oferta. SheetJS ładujemy dynamicznie, żeby nie obciążać
 * bundla (ten sam wzorzec co `lib/export-cleanup.ts`).
 */
import type { BlockOperationResult, BlockLocateStrategy } from "@/types";

const HEADERS = [
  "ID oferty",
  "Nazwa oferty",
  "Wynik",
  "Jak odnaleziono blok",
  "Pozycja sekcji",
  "Komunikat",
] as const;

const RESULT_LABELS: Record<BlockOperationResult["result"], string> = {
  ok: "OK",
  pending: "NIEPOTWIERDZONE",
  "dry-run": "TRYB PRÓBNY",
  skipped: "POMINIĘTE",
  manual: "DO RĘCZNEJ DECYZJI",
  error: "BŁĄD",
};

const STRATEGY_LABELS: Record<BlockLocateStrategy, string> = {
  fingerprint: "dokładna treść",
  "fingerprint-multi": "dokładna treść (kilka kopii)",
  "image-anchor": "po zdjęciu (wariant zmodyfikowany)",
  "text-similar": "po podobieństwie tekstu",
  none: "nie odnaleziono",
};

function toRows(results: BlockOperationResult[]): string[][] {
  return results.map((r) => [
    r.offerId,
    r.offerName ?? "",
    RESULT_LABELS[r.result] ?? r.result,
    r.strategy ? (STRATEGY_LABELS[r.strategy] ?? r.strategy) : "",
    r.sectionIndex != null ? String(r.sectionIndex + 1) : "",
    r.message ?? "",
  ]);
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function csvCell(value: string): string {
  return /[";\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * CSV ze średnikiem i BOM-em — Excel w polskiej lokalizacji otwiera taki plik
 * bez kreatora importu i nie psuje polskich znaków.
 */
export function exportBlockReportCsv(
  results: BlockOperationResult[],
  filename = "raport-blokow.csv",
): void {
  const lines = [HEADERS.join(";"), ...toRows(results).map((r) => r.map(csvCell).join(";"))];
  download(
    new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" }),
    filename,
  );
}

export async function exportBlockReportXlsx(
  results: BlockOperationResult[],
  filename = "raport-blokow.xlsx",
): Promise<void> {
  const XLSX = await import("xlsx");
  const sheet = XLSX.utils.aoa_to_sheet([[...HEADERS], ...toRows(results)]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Raport");
  XLSX.writeFile(book, filename);
}
