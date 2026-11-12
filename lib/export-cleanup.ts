/**
 * Eksport wyników analizy zdjęć do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedno zdjęcie (ID oferty, nazwa, URL, pozycja, klasyfikacja,
 * powód, pewność). SheetJS ładujemy dynamicznie, żeby nie obciążać bundla.
 */
import { neutralizeFormula } from "@/lib/csv";
import type { CleanupExportRow, OfferAnalysisResult } from "@/types";

export const HEADERS = [
  "ID oferty",
  "Nazwa",
  "URL zdjęcia",
  "Pozycja",
  "Werdykt",
  "Kategorie naruszenia",
  "Uzasadnienie",
  "Pewność (%)",
] as const;

/**
 * Werdykt po polsku.
 *
 * 🔴 Każdy stan ma WŁASNĄ nazwę. Arkusz trafia do człowieka, który filtruje po
 * tej kolumnie — gdyby „niepewne" albo „bez oceny" wpadły do jednego worka
 * z „zgodne", zdjęcia niesprawdzone zniknęłyby z pola widzenia.
 */
const VERDICT_LABEL: Record<string, string> = {
  CLEAN: "ZGODNE",
  VIOLATION: "NARUSZENIE",
  UNCERTAIN: "NIEPEWNE (do przejrzenia)",
  ANALYSIS_FAILED: "BEZ OCENY (analiza nieudana)",
  IMAGE_UNAVAILABLE: "BEZ OCENY (brak zdjęcia)",
};

/**
 * Tryb „tylko infografiki" sprawdza JEDNĄ rzecz. „ZGODNE" sugerowałoby zgodność
 * z całym regulaminem, a zdjęcie bez infografiki może mieć np. logo sklepu.
 */
const INFOGRAPHIC_VERDICT_LABEL: Record<string, string> = {
  ...VERDICT_LABEL,
  CLEAN: "BRAK INFOGRAFIKI",
  VIOLATION: "INFOGRAFIKA",
};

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
        // 🔴 `notChecked` PRZED „BRAK ZDJĘĆ": oferta, której nie udało się
        // sprawdzić, ma pustą listę zdjęć — bez tego awaria udawała wynik.
        verdict: offer.notChecked
          ? "NIE SPRAWDZONO"
          : offer.excluded
          ? "POMINIĘTE (zakaz analizy)"
          : offer.catalogOnly
            ? "ZDJĘCIA Z KATALOGU"
            : "BRAK ZDJĘĆ",
        categories: "",
        reason: offer.excluded ?? offer.error ?? "",
        confidence: 0,
      });
      continue;
    }
    for (const img of offer.images) {
      const labels =
        img.analysisMode === "infographic" ? INFOGRAPHIC_VERDICT_LABEL : VERDICT_LABEL;
      rows.push({
        offerId: offer.offerId,
        name: offer.name,
        imageUrl: img.url,
        position: img.position,
        /*
         * 🔴 `notAnalyzed` PRZED werdyktem: zdjęcie wczytane „bez analizy" ma
         * techniczny werdykt CLEAN, a eksport pisał przy nim „ZGODNE". Ten
         * arkusz ma zasilić zbiór złoty — niesprawdzone zdjęcie oznaczone jako
         * zgodne zatrułoby etykiety.
         */
        verdict: img.notAnalyzed
          ? "NIE ANALIZOWANO"
          : img.skipped
            ? "POMINIĘTE (miniatura)"
            : (labels[img.verdict] ?? img.verdict),
        categories: (img.categories ?? []).join(", "),
        // Werdykt usuniętego zdjęcia zostaje (przyda się do zbioru złotego),
        // ale arkusz nie może sugerować, że zdjęcie nadal jest w ofercie.
        reason: img.removedFromOffer
          ? `[USUNIĘTE Z OFERTY] ${img.error ?? img.reason}`
          : (img.error ?? img.reason),
        // Model zwraca 0–1; w arkuszu dajemy procenty, jak w nagłówku kolumny.
        // Bez oceny i w trybie infografik (brak liczbowej pewności) — 0.
        confidence:
          img.notAnalyzed || img.analysisMode === "infographic"
            ? 0
            : Math.round(img.confidence * 100),
      });
    }
  }
  return rows;
}

/** Szerokości kolumn XLSX — DOKŁADNIE tyle, ile nagłówków (test pilnuje). */
export const COLUMN_WIDTHS = [14, 40, 52, 9, 18, 30, 48, 12];

export function rowToArray(r: CleanupExportRow): (string | number)[] {
  return [
    r.offerId,
    r.name,
    r.imageUrl,
    r.position,
    r.verdict,
    r.categories,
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
  const s = neutralizeFormula(String(value ?? ""));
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
  ws["!cols"] = COLUMN_WIDTHS.map((wch) => ({ wch }));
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
