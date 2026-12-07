/**
 * Eksport raportu „Poprawy miniatur" do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedna oferta. Wzorowane na lib/export-duplicates.ts.
 */
import { tableToCsv } from "@/lib/export-table";
import { REPORT_HEADERS, reportRow, type ScanOffer } from "@/lib/thumbnail-report";

type Cell = string | number;

/**
 * Wynik publikacji oferty w tej sesji (etap 4) — dwie dodatkowe kolumny eksportu
 * (pakiet P3c). Brak wyniku = oferty nie publikowano w tej sesji.
 */
export type PublishInfo = (o: ScanOffer) => { status: string; message: string } | undefined;

const PUBLISH_HEADERS = ["Publikacja — status", "Publikacja — komunikat"] as const;

function headers(): string[] {
  return [...(REPORT_HEADERS as unknown as string[]), ...PUBLISH_HEADERS];
}

function row(o: ScanOffer, publish?: PublishInfo): Cell[] {
  const p = publish?.(o);
  return [...reportRow(o), p?.status ?? "", p?.message ?? ""];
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

/**
 * Treść CSV (bez BOM). Komórki przez wspólne `csvCell` — tytuł zaczynający się od `=`, `+`,
 * `-`, `@` nie wykona się w Excelu jako formuła (audyt 07.12, M7; wzór audytu 10.11, L2).
 */
export function thumbnailsCsvText(offers: ScanOffer[], publish?: PublishInfo): string {
  return tableToCsv(headers(), offers.map((o) => row(o, publish)));
}

/** CSV z separatorem `;` i BOM — Excel PL otwiera go poprawnie. */
export function exportThumbnailsToCsv(
  offers: ScanOffer[],
  publish?: PublishInfo,
  filename = "poprawa-miniatur.csv",
): void {
  triggerDownload(new Blob(["﻿" + thumbnailsCsvText(offers, publish)], { type: "text/csv;charset=utf-8;" }), filename);
}

/** XLSX przez SheetJS (ładowany dynamicznie, by nie obciążać bundla). */
export async function exportThumbnailsToXlsx(
  offers: ScanOffer[],
  publish?: PublishInfo,
  filename = "poprawa-miniatur.xlsx",
): Promise<void> {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.aoa_to_sheet([headers(), ...offers.map((o) => row(o, publish))]);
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
