/**
 * Eksport raportu duplikatów do CSV i XLSX — PO STRONIE KLIENTA.
 * Jeden wiersz = jedna oferta w grupie, żeby w Excelu dało się sortować
 * i filtrować po EAN-ie. Wzorowane na `lib/export-cleanup.ts`.
 */
import { tableToCsv } from "@/lib/export-table";
import type { DuplicateGroup, DuplicateOffer } from "@/types";

const HEADERS = [
  "EAN",
  "Klucz grupy",
  "Status grupy",
  "ID oferty",
  "Nazwa",
  // D-32: rola po porównaniu par — pewny dubel (z literą produktu), niepewna, inny produkt.
  "Rola",
  "Produkt",
  "Dlaczego niepewna / inna",
  "Rodzaj",
  "Sygnały zestawu",
  "Podobieństwo tytułu (%)",
  "Cena",
  "Waluta",
  "Stan",
  "Sprzedaż 30 dni",
  "Data publikacji",
  "Obserwujący",
  "Wizyty",
  "Sygnatura",
  "Źródło EAN",
  // Osobna kolumna, a nie tylko fragment uzasadnienia: to jedyny sygnał, który
  // mówi „te oferty to RÓŻNE produkty", a w eksporcie czyta się go przed
  // podjęciem decyzji poza aplikacją.
  "Różnice wariantu",
  "Uzasadnienie grupy",
] as const;

type Cell = string | number;

const ROLE_LABEL: Record<DuplicateOffer["role"], string> = {
  duplicate: "dubel",
  unsure: "niepewna",
  distinct: "inny produkt",
};

function groupRows(group: DuplicateGroup): Cell[][] {
  return group.offers.map((o) => [
    group.ean,
    group.keyLabel ?? group.key,
    group.status,
    o.offerId,
    o.name,
    ROLE_LABEL[o.role] ?? "",
    o.cluster ?? "",
    o.roleReason ?? "",
    o.kind,
    o.setSignals.map((s) => s.label).join("; "),
    Math.round(o.titleSimilarity * 100),
    o.price ?? "",
    o.currency ?? "",
    o.stockAvailable ?? "",
    o.sold30d ?? "",
    o.startedAt ?? "",
    o.watchersCount ?? "",
    o.visitsCount ?? "",
    o.externalId ?? "",
    o.eanSource,
    (group.variantDifferences ?? []).map((v) => v.label).join("; "),
    group.reasons.join(" | "),
  ]);
}

export function toDuplicateRows(groups: DuplicateGroup[]): Cell[][] {
  return groups.flatMap(groupRows);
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
 * `-`, `@` nie wykona się w Excelu jako formuła (audyt 07.12, D11; wzór audytu 10.11, L2).
 */
export function duplicatesCsvText(groups: DuplicateGroup[]): string {
  return tableToCsv(HEADERS, toDuplicateRows(groups));
}

/** CSV z separatorem `;` i BOM — Excel PL otwiera go poprawnie. */
export function exportDuplicatesToCsv(
  groups: DuplicateGroup[],
  filename = "duplikaty-ofert.csv",
): void {
  const blob = new Blob(["﻿" + duplicatesCsvText(groups)], {
    type: "text/csv;charset=utf-8;",
  });
  triggerDownload(blob, filename);
}

/** XLSX przez SheetJS (ładowany dynamicznie, by nie obciążać bundla). */
export async function exportDuplicatesToXlsx(
  groups: DuplicateGroup[],
  filename = "duplikaty-ofert.xlsx",
): Promise<void> {
  const XLSX = await import("xlsx");
  const data = [HEADERS as unknown as string[], ...toDuplicateRows(groups)];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws["!cols"] = [
    { wch: 15 },
    { wch: 22 },
    { wch: 15 },
    { wch: 14 },
    { wch: 46 },
    { wch: 13 },
    { wch: 8 },
    { wch: 44 },
    { wch: 18 },
    { wch: 44 },
    { wch: 12 },
    { wch: 10 },
    { wch: 8 },
    { wch: 7 },
    { wch: 14 },
    { wch: 22 },
    { wch: 12 },
    { wch: 9 },
    { wch: 16 },
    { wch: 16 },
    // „Różnice wariantu" — szeroka, bo niesie pełne etykiety tokenów.
    { wch: 44 },
    { wch: 60 },
  ];
  // Szerokości muszą odpowiadać nagłówkom 1:1. Rozjazd po dołożeniu kolumny
  // przesuwa wszystkie kolejne i w Excelu wygląda jak zła kolumna danych.
  if (ws["!cols"]!.length !== HEADERS.length) {
    console.warn(
      `[export-duplicates] szerokości kolumn (${ws["!cols"]!.length}) nie zgadzają się z liczbą nagłówków (${HEADERS.length}).`,
    );
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Duplikaty");
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  triggerDownload(
    new Blob([buf], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
}
