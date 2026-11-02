/**
 * „Oferty z wznawianiem" — CZYSTA logika (bez sieci i magazynu). Testy:
 * `tests/republish-offers.test.js`.
 *
 * Źródło danych: indeks ofert z zakładki 09 (`lib/ean-index*.ts`). Pole wznawiania
 * (`publication.republish`) jest WYŁĄCZNIE w pełnej ofercie
 * (`GET /sale/product-offers/{id}`) — lista ofert go nie zwraca i nie filtruje po
 * nim (sprawdzone w dokumentacji 02.11.2026). Indeks i tak czyta każdą ofertę,
 * więc trzyma to pole w wierszu (`rp`). Tytuł, status i liczbę sztuk znalezionych
 * ofert trasa odświeża na żywo z listy ofert (`GET /sale/offers?offer.id=`).
 *
 * Funkcja TYLKO do odczytu — niczego nie zmienia w ofertach.
 */
import type { EanIndexRow } from "@/lib/ean-index";

/** Jedna znaleziona oferta (wiersz tabeli). */
export interface RepublishOffer {
  accountId: string;
  accountLabel: string;
  id: string;
  title: string;
  /** `publication.status` (ACTIVE, INACTIVE, ACTIVATING, ENDED…). */
  status: string;
  /** `stock.available`; `null` = nie udało się odczytać na żywo. */
  stock: number | null;
  /** Czy tytuł, status i liczbę sztuk odczytano teraz z Allegro (inaczej: z indeksu). */
  live: boolean;
}

/** Podsumowanie konta (licznik, pokrycie indeksu, błędy). */
export interface RepublishAccountSummary {
  accountId: string;
  label: string;
  /** Znalezione oferty z włączonym wznawianiem. */
  found: number;
  /** Wiersze konta w indeksie. */
  indexed: number;
  /** Wiersze bez sprawdzonego wznawiania (zapisane w indeksie przed 02.11.2026). */
  unchecked: number;
  /** Wiersze, dla których Allegro nie podało pola wznawiania (nie wiadomo). */
  unknown: number;
  /** Czy pierwsza budowa indeksu konta się zakończyła. */
  indexBuilt: boolean;
  /** Ile ofert (aktywne, aktywowane, szkice) konto ma teraz w Allegro; `null` = nie odczytano. */
  listTotal: number | null;
  /** Ile znalezionych ofert pokazano z indeksu, bo odczyt na żywo się nie udał / nie zdążył. */
  notLive: number;
  /** Błąd konta (np. wygasły token) — wyszukiwanie na pozostałych kontach idzie dalej. */
  error?: string;
}

export interface RepublishSearchResponse {
  accounts: RepublishAccountSummary[];
  offers: RepublishOffer[];
  /** Kiedy policzono wynik (epoch ms). */
  at: number;
}

/** Wynik przejrzenia wierszy indeksu jednego konta. */
export interface RepublishRowsScan {
  matches: EanIndexRow[];
  unchecked: number;
  unknown: number;
}

/**
 * Wiersze z włączonym wznawianiem. Tylko `rp === true` — brak pola (wiersz
 * niesprawdzony) ani `null` (Allegro nie podało) NIE są traktowane jako „wyłączone",
 * tylko liczone osobno, żeby UI mogło powiedzieć, że wynik jest niepełny.
 */
export function scanRepublishRows(rows: Iterable<EanIndexRow>): RepublishRowsScan {
  const matches: EanIndexRow[] = [];
  let unchecked = 0;
  let unknown = 0;
  for (const r of rows) {
    if (r.rp === true) matches.push(r);
    else if (r.rp === undefined) unchecked++;
    else if (r.rp === null) unknown++;
  }
  matches.sort((a, b) => a.id.localeCompare(b.id, "pl", { numeric: true }));
  return { matches, unchecked, unknown };
}

/** Dane z listy ofert (`GET /sale/offers`) potrzebne do wiersza tabeli. */
export interface LiveOfferData {
  title: string;
  status: string;
  stock: number | null;
}

/** Surowy wpis listy ofert → dane do tabeli (defensywnie). */
export function parseLiveOffer(raw: unknown): { id: string; data: LiveOfferData } | null {
  const o = raw as {
    id?: unknown;
    name?: unknown;
    publication?: { status?: unknown };
    stock?: { available?: unknown };
  };
  const id = String(o?.id ?? "").trim();
  if (!id) return null;
  const available = o?.stock?.available;
  return {
    id,
    data: {
      title: String(o?.name ?? "").trim(),
      status: String(o?.publication?.status ?? "").toUpperCase(),
      stock: typeof available === "number" && Number.isFinite(available) ? available : null,
    },
  };
}

/** Wiersz indeksu + (opcjonalnie) dane na żywo → wiersz tabeli. */
export function toRepublishOffer(
  row: EanIndexRow,
  account: { id: string; label: string },
  live: LiveOfferData | undefined,
): RepublishOffer {
  return {
    accountId: account.id,
    accountLabel: account.label,
    id: row.id,
    title: live?.title || row.t,
    status: live?.status || row.s,
    stock: live ? live.stock : null,
    live: !!live,
  };
}

// ---- Widok (sortowanie, filtr, liczniki) -------------------------------------------

export type SortDir = "asc" | "desc";

/**
 * Sortowanie po koncie (merchancie); w obrębie konta — po ID oferty rosnąco,
 * żeby kolejność była stała niezależnie od kierunku.
 */
export function sortByAccount(offers: readonly RepublishOffer[], dir: SortDir): RepublishOffer[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...offers].sort((a, b) => {
    const byAcc = a.accountLabel.localeCompare(b.accountLabel, "pl", { sensitivity: "base" });
    if (byAcc !== 0) return sign * byAcc;
    return a.id.localeCompare(b.id, "pl", { numeric: true });
  });
}

/** Filtr „pokaż tylko konto X"; pusty = wszystkie konta. */
export function filterByAccount(offers: readonly RepublishOffer[], accountId: string | null): RepublishOffer[] {
  if (!accountId) return [...offers];
  return offers.filter((o) => o.accountId === accountId);
}

/** Licznik znalezionych ofert per konto (konto bez ofert = 0). */
export function countByAccount(
  offers: readonly RepublishOffer[],
  accountIds: readonly string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of accountIds) out[id] = 0;
  for (const o of offers) out[o.accountId] = (out[o.accountId] ?? 0) + 1;
  return out;
}

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "aktywna",
  ACTIVATING: "aktywowana",
  INACTIVE: "szkic",
  ENDED: "zakończona",
};

/** Polski opis statusu oferty; nieznany status — bez zmian (małymi literami). */
export function statusLabel(status: string): string {
  const key = String(status ?? "").toUpperCase();
  return STATUS_LABEL[key] ?? (key ? key.toLowerCase() : "nieznany");
}
