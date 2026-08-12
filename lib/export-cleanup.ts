/**
 * Eksport wyników analizy zdjęć do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedno zdjęcie (ID oferty, nazwa, URL, pozycja, klasyfikacja,
 * powód, pewność). SheetJS ładujemy dynamicznie, żeby nie obciążać bundla.
 */
import type { CleanupExportRow, OfferAnalysisResult } from "@/types";

const HEADERS = [
  "ID oferty",
  "Nazwa",
  "URL zdjęcia",
  "Pozycja",
  "Klasyfikacja",
  "Powód",
  "Pewność (%)",
] as const;

/** Spłaszcza wyniki analizy do wierszy eksportu. */
export function toExportRows(
  results: OfferAnalysisResult[],
): CleanupExportRow[] {
  const rows: CleanupExportRow[] = [];
  for (const offer of results) {
    if (offer.images.length === 0) {
      // Oferta bez zdjęć / z katalogu — zachowaj ślad w eksporcie.
      rows.push({
        offerId: offer.offerId,
        name: offer.name,
        imageUrl: "",
        position: 0,
        verdict: offer.catalogOnly ? "ZDJĘCIA Z KATALOGU" : "BRAK ZDJĘĆ",
        reason: offer.error ?? "",
        confidence: 0,
      });
      continue;
    }
    for (const img of offer.images) {
      rows.push({
        offerId: offer.offerId,
        name: offer.name,
        imageUrl: img.url,
        position: img.position,
        verdict: img.skipped ? "POMINIĘTE (miniatura)" : img.verdict,
        reason: img.error ?? img.reason,
        confidence: img.confidence,
      });
    }
  }
  return rows;
}

function rowToArray(r: CleanupExportRow): (string | number)[] {
  return [
    r.offerId,
    r.name,
    r.imageUrl,
    r.position,
    r.verdict,
    r.reason,
    r.confidence,
  ];
}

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

function csvCell(value: string | number): string {
  const s = String(value ?? "");
  // Cudzysłowy podwajamy; pola z separatorem/nowa linia opakowujemy.
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV z separatorem `;` i BOM — Excel PL otwiera go poprawnie. */
export function exportRowsToCsv(
  rows: CleanupExportRow[],
  filename = "analiza-zdjec.csv",
): void {
  const lines = [
    HEADERS.join(";"),
    ...rows.map((r) => rowToArray(r).map(csvCell).join(";")),
  ];
  const blob = new Blob(["﻿" + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  triggerDownload(blob, filename);
}

/** XLSX przez SheetJS (ładowany dynamicznie). */
export async function exportRowsToXlsx(
  rows: CleanupExportRow[],
  filename = "analiza-zdjec.xlsx",
): Promise<void> {
  const XLSX = await import("xlsx");
  const data = [HEADERS as unknown as string[], ...rows.map(rowToArray)];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws["!cols"] = [
    { wch: 14 },
    { wch: 40 },
    { wch: 52 },
    { wch: 9 },
    { wch: 18 },
    { wch: 48 },
    { wch: 12 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Analiza zdjęć");
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  triggerDownload(
    new Blob([buf], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
}
