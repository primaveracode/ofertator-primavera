/**
 * Magazyn indeksu „Zmiany zdjęć po EAN" — PO STRONIE SERWERA (Upstash / `.data/`).
 *
 * UKŁAD KLUCZY (kropki zamiast dwukropków — na Windowsie w trybie plikowym
 * dwukropek otwiera strumień NTFS):
 *   ean-idx.state.{konto}       stan synchronizacji (faza, kolejka, kursor zdarzeń, liczniki)
 *   ean-idx.b.{konto}.{k}       kubełek zwartych wierszy (k = 0…63) — do wyszukiwania
 *   ean-idx.o.{konto}.{oferta}  pełny rekord oferty z listą zdjęć
 *   ean-idx.lp.{konto}.{n}      strona listy ofert w trakcie przeglądu (sprzątana po porównaniu)
 *
 * Dlaczego kubełki, a nie jeden dokument: ~50 tys. ofert to kilka–kilkanaście MB,
 * a Upstash ma limit rozmiaru żądania (~1 MB). Ciężkie listy zdjęć leżą osobno,
 * bo wyszukiwanie ich nie potrzebuje — czyta się je tylko dla wybranego EAN-u.
 */
import { deleteKeys, readJson, readJsonMany, writeJson, writeJsonMany } from "@/lib/storage";
import {
  EAN_INDEX_BUCKETS,
  EAN_INDEX_VERSION,
  bucketOf,
  recordHash,
  toRow,
  type EanIndexRecord,
  type EanIndexRow,
  type ListingItem,
} from "@/lib/ean-index";

export type SyncPhase = "new" | "list" | "fetch" | "idle";

export interface EanIndexError {
  offerId: string;
  message: string;
  at: number;
}

export interface EanIndexState {
  v: number;
  accountId: string;
  phase: SyncPhase;
  /** Przegląd listy ofert: następny offset i liczba zapisanych stron. */
  listOffset: number;
  listPages: number;
  listTotal: number | null;
  /** Czy bieżący przegląd jest PEŁNĄ budową (pierwszą albo wymuszoną). */
  full: boolean;
  /** Oferty do pełnego odczytu. */
  queue: string[];
  /** Ile prób odczytu nie powiodło się per oferta (po 3 — wypada z kolejki). */
  failures: Record<string, number>;
  /** Kursor `GET /sale/offer-events` (ID ostatniego zdarzenia) i kiedy go czytano. */
  eventsCursor: string | null;
  eventsAt: number | null;
  /** Liczba wierszy w indeksie. */
  count: number;
  /** Wersje kubełków — pamięć wyszukiwania odświeża tylko zmienione. */
  bucketVer: number[];
  fullStartedAt: number | null;
  fullDoneAt: number | null;
  lastListAt: number | null;
  lastStepAt: number | null;
  lastRefreshAt: number | null;
  /** Ostatnie błędy (maks. 30) — do pokazania w UI. */
  errors: EanIndexError[];
}

const stateKey = (acc: string) => `ean-idx.state.${acc}`;
const bucketKey = (acc: string, k: number) => `ean-idx.b.${acc}.${k}`;
const recordKey = (acc: string, offerId: string) => `ean-idx.o.${acc}.${offerId}`;
const listPageKey = (acc: string, n: number) => `ean-idx.lp.${acc}.${n}`;

interface Bucket {
  rows: Record<string, EanIndexRow>;
}

export function emptyState(accountId: string): EanIndexState {
  return {
    v: EAN_INDEX_VERSION,
    accountId,
    phase: "new",
    listOffset: 0,
    listPages: 0,
    listTotal: null,
    full: true,
    queue: [],
    failures: {},
    eventsCursor: null,
    eventsAt: null,
    count: 0,
    bucketVer: new Array(EAN_INDEX_BUCKETS).fill(0),
    fullStartedAt: null,
    fullDoneAt: null,
    lastListAt: null,
    lastStepAt: null,
    lastRefreshAt: null,
    errors: [],
  };
}

/**
 * Stan konta. Inna wersja rekordu niż bieżąca = indeks do przebudowy
 * (stan zerowany; stare kubełki zostaną nadpisane przy budowie).
 */
export async function readIndexState(accountId: string): Promise<EanIndexState> {
  const s = await readJson<EanIndexState>(stateKey(accountId));
  if (!s || s.v !== EAN_INDEX_VERSION) return emptyState(accountId);
  return { ...emptyState(accountId), ...s };
}

export async function writeIndexState(state: EanIndexState): Promise<void> {
  state.errors = state.errors.slice(-30);
  await writeJson(stateKey(state.accountId), state);
}

export async function readIndexStates(accountIds: string[]): Promise<EanIndexState[]> {
  const raw = await readJsonMany<EanIndexState>(accountIds.map(stateKey));
  return accountIds.map((id, i) => {
    const s = raw[i];
    return s && s.v === EAN_INDEX_VERSION ? { ...emptyState(id), ...s } : emptyState(id);
  });
}

// ---- Kubełki wierszy -------------------------------------------------------------

/** Wszystkie wiersze konta (mapa ID → wiersz). */
export async function readAccountRows(accountId: string): Promise<Map<string, EanIndexRow>> {
  const keys = Array.from({ length: EAN_INDEX_BUCKETS }, (_, k) => bucketKey(accountId, k));
  const out = new Map<string, EanIndexRow>();
  // Porcjami — jedna odpowiedź MGET nie powinna przekraczać limitu rozmiaru Upstash.
  for (let i = 0; i < keys.length; i += 16) {
    const part = await readJsonMany<Bucket>(keys.slice(i, i + 16));
    for (const b of part) {
      if (!b?.rows) continue;
      for (const [id, row] of Object.entries(b.rows)) out.set(id, row);
    }
  }
  return out;
}

/** Wybrane kubełki (do pamięci wyszukiwania). */
export async function readBuckets(
  accountId: string,
  ks: number[],
): Promise<Map<number, Record<string, EanIndexRow>>> {
  const out = new Map<number, Record<string, EanIndexRow>>();
  for (let i = 0; i < ks.length; i += 16) {
    const part = ks.slice(i, i + 16);
    const vals = await readJsonMany<Bucket>(part.map((k) => bucketKey(accountId, k)));
    part.forEach((k, j) => out.set(k, vals[j]?.rows ?? {}));
  }
  return out;
}

/** Upstash ma limit rozmiaru żądania (~1 MB) — zbiorcze zapisy dzielimy z zapasem. */
const MAX_WRITE_BYTES = 700_000;

async function writeChunked(entries: Array<{ key: string; value: unknown }>): Promise<void> {
  let part: Array<{ key: string; value: unknown }> = [];
  let size = 0;
  for (const e of entries) {
    const bytes = JSON.stringify(e.value).length + e.key.length;
    if (part.length > 0 && size + bytes > MAX_WRITE_BYTES) {
      await writeJsonMany(part);
      part = [];
      size = 0;
    }
    part.push(e);
    size += bytes;
  }
  if (part.length > 0) await writeJsonMany(part);
}

/**
 * Wprowadza zmiany do indeksu konta: nowe/zmienione rekordy i usunięcia.
 *
 * 🔴 WYMAGA, żeby wołający trzymał blokadę konta `ean-idx.sync.{konto}`
 * (synchronizacja i `patchIndex` w wyszukiwaniu ją biorą). Dlatego kubełki NIE
 * mają już własnych blokad: pierwsza wersja (09.10) brała blokadę i robiła
 * odczyt + zapis OSOBNO dla każdego kubełka po każdej porcji 24 ofert — ok. 100
 * zapytań do Upstash na porcję, coraz cięższych w miarę wzrostu kubełków; budowa
 * indeksu na produkcji szła przez to godzinami. Teraz: jeden zbiorczy odczyt
 * dotkniętych kubełków i jeden zbiorczy zapis (w porcjach pod limit rozmiaru).
 *
 * Stan (`bucketVer`, `count`) aktualizuje się w obiekcie `state` — zapisuje go wołający.
 */
export async function applyIndexChanges(
  state: EanIndexState,
  upserts: EanIndexRecord[],
  removals: string[],
): Promise<void> {
  if (upserts.length === 0 && removals.length === 0) return;
  const acc = state.accountId;
  const byBucket = new Map<number, { up: EanIndexRecord[]; rm: string[] }>();
  const slot = (k: number) => {
    let s = byBucket.get(k);
    if (!s) byBucket.set(k, (s = { up: [], rm: [] }));
    return s;
  };
  for (const r of upserts) slot(bucketOf(r.id)).up.push(r);
  for (const id of removals) slot(bucketOf(id)).rm.push(id);

  /*
   * Pakiet P5 (mniej operacji Upstash): najpierw czytamy dotknięte kubełki
   * i porównujemy odcisk treści (`h`). Rekord, którego treść się nie zmieniła,
   * NIE jest zapisywany (rolowane odświeżanie i zdarzenia ofert czytają tysiące
   * ofert bez zmian). Wiersz kubełka odświeżamy wtedy tylko, gdy jego `at` jest
   * starszy niż ROW_AT_REFRESH_MS — inaczej rolowane odświeżanie wybierałoby
   * w kółko te same „stare” oferty. Kubełek bez żadnej zmiany nie jest zapisywany.
   */
  const ks = [...byBucket.keys()];
  const current = await readBuckets(acc, ks);
  let delta = 0;
  const recordWrites: Array<{ key: string; value: EanIndexRecord }> = [];
  const writes: Array<{ key: string; value: Bucket }> = [];
  for (const k of ks) {
    const ch = byBucket.get(k)!;
    const rows = { ...(current.get(k) ?? {}) };
    let changed = false;
    for (const r of ch.up) {
      const prev = rows[r.id];
      const row = toRow(r);
      if (prev && prev.h === row.h) {
        if (r.at - prev.at < ROW_AT_REFRESH_MS) continue; // nic nowego
        rows[r.id] = { ...prev, at: r.at }; // tylko znacznik odczytu
        changed = true;
        continue;
      }
      if (!prev) delta++;
      rows[r.id] = row;
      recordWrites.push({ key: recordKey(acc, r.id), value: r });
      changed = true;
    }
    for (const id of ch.rm) {
      if (rows[id]) {
        delete rows[id];
        delta--;
        changed = true;
      }
    }
    if (!changed) continue;
    writes.push({ key: bucketKey(acc, k), value: { rows } });
    state.bucketVer[k] = (state.bucketVer[k] ?? 0) + 1;
  }

  // Pełne rekordy — osobne klucze (jeden rekord = jedna oferta).
  await writeChunked(recordWrites);
  await deleteKeys(removals.map((id) => recordKey(acc, id)));
  await writeChunked(writes);
  state.count = Math.max(0, state.count + delta);
}

/** Co ile najwyżej odświeżamy znacznik `at` niezmienionego wiersza (rolowane odświeżanie bierze > 7 dni). */
const ROW_AT_REFRESH_MS = 3 * 24 * 3600 * 1000;

/** Pełne rekordy wskazanych ofert (z listami zdjęć). */
export async function readIndexRecords(
  refs: Array<{ accountId: string; offerId: string }>,
): Promise<Array<EanIndexRecord | null>> {
  const out: Array<EanIndexRecord | null> = [];
  for (let i = 0; i < refs.length; i += 100) {
    const part = refs.slice(i, i + 100);
    out.push(...(await readJsonMany<EanIndexRecord>(part.map((r) => recordKey(r.accountId, r.offerId)))));
  }
  return out;
}

// ---- Strony listy ofert (przegląd w kilku krokach) -------------------------------------

export async function writeListPage(accountId: string, n: number, items: ListingItem[]): Promise<void> {
  await writeJson(listPageKey(accountId, n), { items });
}

export async function readListPages(accountId: string, pages: number): Promise<ListingItem[]> {
  const out: ListingItem[] = [];
  for (let i = 0; i < pages; i += 10) {
    const keys = Array.from({ length: Math.min(10, pages - i) }, (_, j) => listPageKey(accountId, i + j));
    const vals = await readJsonMany<{ items: ListingItem[] }>(keys);
    for (const v of vals) if (v?.items) out.push(...v.items);
  }
  return out;
}

/**
 * Usuwa CAŁY indeks konta (stan, kubełki, rekordy, strony listy) — po usunięciu
 * konta z aplikacji (pakiet P5). Wcześniej klucze zostawały w Upstash na zawsze.
 * Zwraca liczbę usuniętych kluczy (do logu).
 */
export async function deleteAccountIndex(accountId: string): Promise<number> {
  const state = await readJson<EanIndexState>(stateKey(accountId));
  const rows = await readAccountRows(accountId);
  const keys = [
    stateKey(accountId),
    ...Array.from({ length: EAN_INDEX_BUCKETS }, (_, k) => bucketKey(accountId, k)),
    ...[...rows.keys()].map((id) => recordKey(accountId, id)),
    ...Array.from({ length: state?.listPages ?? 0 }, (_, n) => listPageKey(accountId, n)),
  ];
  await deleteKeys(keys);
  return keys.length;
}

export async function clearListPages(accountId: string, pages: number): Promise<void> {
  await deleteKeys(Array.from({ length: pages }, (_, n) => listPageKey(accountId, n)));
}
