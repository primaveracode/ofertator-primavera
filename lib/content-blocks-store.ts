/**
 * Magazyn modułu „Dodatkowe akapity" — PO STRONIE SERWERA.
 *
 * W tym projekcie nie ma bazy danych: trwałość daje `lib/storage.ts`
 * (Upstash Redis na produkcji, pliki `.data/` lokalnie), czyli klucz → dokument
 * JSON. Nie ma więc kluczy obcych, ograniczeń UNIQUE ani transakcji —
 * unikalność pary `(blockId, offerId)` wymuszamy w kodzie, w sekcji krytycznej
 * `withLock`, dokładnie jak `appendDedupAudit` w `lib/dedup-store.ts`.
 *
 * PODZIAŁ NA KLUCZE (lekkie razem, ciężkie osobno):
 *  1. `content-blocks`                     — biblioteka bloków (dziesiątki pozycji),
 *  2. `content-block-source:{blockId}`     — ORYGINAŁ pliku zdjęcia (base64),
 *  3. `block-applications:{blockId}`       — ewidencja zastosowań BEZ kopii opisów,
 *  4. `block-snapshot:{blockId}:{offerId}` — pełne kopie opisu przed i po,
 *  5. `block-jobs` + `block-job-items:{jobId}` — raporty operacji wsadowych.
 *
 * Punkty 3 i 4 są rozdzielone świadomie. Ewidencja 500 ofert to ~150 kB i mieści
 * się w jednym dokumencie; te same 500 ofert razem z opisami przed i po
 * przekroczyłoby rozsądny rozmiar pojedynczej wartości. Tę lekcję projekt
 * odrobił już przy `dedup-snapshot:` (komentarz w `lib/dedup-store.ts`).
 */
import { deleteKey, readJson, withLock, writeJson } from "@/lib/storage";
import type {
  BlockApplication,
  BlockApplicationStatus,
  BlockJob,
  BlockJobItem,
  BlockSnapshot,
  ContentBlock,
} from "@/types";

const BLOCKS_KEY = "content-blocks";
const SOURCE_PREFIX = "content-block-source";
const APPLICATIONS_PREFIX = "block-applications";
const SNAPSHOT_PREFIX = "block-snapshot";
const JOBS_KEY = "block-jobs";
const JOB_ITEMS_PREFIX = "block-job-items";

/** Ile bloków wolno trzymać w bibliotece (sufit zdrowego rozsądku). */
const MAX_BLOCKS = 200;
/** Ile raportów jobów pamiętamy — starsze wypadają. */
const MAX_JOBS = 100;

/**
 * Limit rozmiaru ORYGINAŁU zdjęcia trzymanego w magazynie.
 *
 * Plik leży jako base64 (czyli ~4/3 rozmiaru) w jednej wartości Redisa, a część
 * planów Upstash ogranicza rozmiar POJEDYNCZEGO ŻĄDANIA REST do 1 MB. 700 kB
 * pliku ≈ 935 kB base64 — mieści się z zapasem, a zdjęcie do opisu (połowa
 * szerokości, ~800 px) waży realnie 80–250 kB. Gdyby kiedyś zabrakło miejsca,
 * to jest jedyna stała do podniesienia.
 */
export const MAX_BLOCK_SOURCE_BYTES = 700_000;

/** Kopie opisów trzymamy 90 dni — wymóg z opisu zadania, sekcja „Niezawodność". */
export const SNAPSHOT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

// ---- Statusy ewidencji -------------------------------------------------------

/** Blok jest (albo powinien być) w ofercie. */
export function isActiveApplication(status: BlockApplicationStatus): boolean {
  return status === "APPLIED" || status === "PENDING";
}

/** Próba wycofania nie dała jednoznacznego wyniku — czeka na człowieka. */
export function isUnresolvedApplication(status: BlockApplicationStatus): boolean {
  return status === "ORPHANED" || status === "MANUAL_REVIEW";
}

/**
 * Czy istniejący wpis blokuje ponowne zastosowanie bloku do tej samej oferty.
 *
 * `ORPHANED` blokuje ŚWIADOMIE: „nie znaleźliśmy bloku" nie znaczy „bloku tam
 * nie ma" — znaczy „nie umiemy go rozpoznać". Ponowne wstawienie mogłoby
 * podwoić treść. Wyjściem jest jawna decyzja człowieka (`forgetApplication`),
 * a nie domyślne zachowanie automatu.
 */
export function blocksReapply(status: BlockApplicationStatus): boolean {
  return isActiveApplication(status) || isUnresolvedApplication(status);
}

// ---- Identyfikatory ----------------------------------------------------------

function makeId(prefix: string): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${stamp}${rand}`;
}

export const newBlockId = () => makeId("blk");
export const newJobId = () => makeId("job");

// ---- Biblioteka bloków -------------------------------------------------------

interface BlocksStore {
  blocks: ContentBlock[];
}

async function readBlocks(): Promise<ContentBlock[]> {
  const data = await readJson<BlocksStore>(BLOCKS_KEY);
  return Array.isArray(data?.blocks) ? data!.blocks : [];
}

/**
 * Bloki jednego konta, najnowsze pierwsze.
 *
 * 🔴 IZOLACJA KONT jest tutaj, przy ODCZYCIE — nie w UI. Blok konta A nie ma
 * prawa pojawić się w żadnym widoku ani jobie konta B.
 */
export async function listBlocks(
  accountId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<ContentBlock[]> {
  const blocks = await readBlocks();
  return blocks
    .filter((b) => b.accountId === accountId)
    .filter((b) => (opts.includeArchived ? true : !b.archivedAt))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Pojedynczy blok — zwraca `null` także wtedy, gdy należy do innego konta. */
export async function getBlock(
  blockId: string,
  accountId: string,
): Promise<ContentBlock | null> {
  const blocks = await readBlocks();
  const found = blocks.find((b) => b.id === blockId);
  return found && found.accountId === accountId ? found : null;
}

/** Zapisuje blok (nowy albo istniejący) i zwraca zapisaną postać. */
export async function saveBlock(block: ContentBlock): Promise<ContentBlock> {
  return withLock(BLOCKS_KEY, async () => {
    const blocks = await readBlocks();
    const index = blocks.findIndex((b) => b.id === block.id);
    if (index >= 0) {
      // Konta nie da się podmienić przez podanie cudzego id.
      if (blocks[index].accountId !== block.accountId) {
        throw new Error("Blok należy do innego konta.");
      }
      blocks[index] = block;
    } else {
      if (blocks.length >= MAX_BLOCKS) {
        throw new Error(
          `Biblioteka ma już ${MAX_BLOCKS} bloków — zarchiwizuj nieużywane przed dodaniem kolejnego.`,
        );
      }
      blocks.unshift(block);
    }
    await writeJson(BLOCKS_KEY, { blocks });
    return block;
  });
}

/** Archiwizuje blok (nie kasuje — ewidencja zastosowań musi przeżyć). */
export async function archiveBlock(
  blockId: string,
  accountId: string,
): Promise<ContentBlock | null> {
  return withLock(BLOCKS_KEY, async () => {
    const blocks = await readBlocks();
    const index = blocks.findIndex(
      (b) => b.id === blockId && b.accountId === accountId,
    );
    if (index < 0) return null;
    blocks[index] = { ...blocks[index], archivedAt: Date.now() };
    await writeJson(BLOCKS_KEY, { blocks });
    return blocks[index];
  });
}

// ---- Oryginał zdjęcia --------------------------------------------------------

export interface BlockImageSource {
  blockId: string;
  /** Zawartość pliku w base64 (bez prefiksu `data:`). */
  data: string;
  contentType: string;
  name: string;
  bytes: number;
  timestamp: number;
}

function sourceKey(blockId: string): string {
  return `${SOURCE_PREFIX}:${blockId}`;
}

/**
 * Zapisuje ORYGINAŁ pliku zdjęcia.
 *
 * Po co, skoro mamy już adres w Allegro: `POST /sale/images` zwraca `expiresAt`,
 * które znaczy dosłownie „skasujemy ten plik, jeśli nie użyjesz go w ofercie".
 * Blok potrafi leżeć w bibliotece tygodniami, zanim ktoś go zastosuje, więc bez
 * oryginału pierwszy job mógłby trafić na adres, którego już nie ma.
 */
export async function saveBlockSource(source: BlockImageSource): Promise<void> {
  await writeJson(sourceKey(source.blockId), source);
}

export async function getBlockSource(
  blockId: string,
): Promise<BlockImageSource | null> {
  return readJson<BlockImageSource>(sourceKey(blockId));
}

export async function deleteBlockSource(blockId: string): Promise<void> {
  await deleteKey(sourceKey(blockId));
}

// ---- Ewidencja zastosowań ----------------------------------------------------

interface ApplicationsStore {
  items: BlockApplication[];
}

function applicationsKey(blockId: string): string {
  return `${APPLICATIONS_PREFIX}:${blockId}`;
}

async function readApplications(blockId: string): Promise<BlockApplication[]> {
  const data = await readJson<ApplicationsStore>(applicationsKey(blockId));
  return Array.isArray(data?.items) ? data!.items : [];
}

/** Zastosowania bloku (z filtrem konta — izolacja wymuszana przy odczycie). */
export async function listApplications(
  blockId: string,
  accountId: string,
): Promise<BlockApplication[]> {
  const items = await readApplications(blockId);
  return items.filter((i) => i.accountId === accountId);
}

export async function getApplication(
  blockId: string,
  offerId: string,
  accountId: string,
): Promise<BlockApplication | null> {
  const items = await readApplications(blockId);
  return (
    items.find(
      (i) => i.offerId === offerId && i.accountId === accountId,
    ) ?? null
  );
}

/**
 * Dopisuje albo nadpisuje wpisy ewidencji. Klucz naturalny: `(blockId, offerId)`.
 *
 * Całość idzie pod `withLock`, bo klient wysyła paczki równolegle — bez blokady
 * dwie paczki nadpisałyby sobie nawzajem migawkę listy i część zastosowań
 * zniknęłaby z ewidencji. To dokładnie ta pułapka „read-modify-write bez
 * blokady", która przy tokenach Allegro dawała `invalid_grant`.
 */
export async function upsertApplications(
  blockId: string,
  entries: BlockApplication[],
): Promise<void> {
  if (entries.length === 0) return;
  await withLock(applicationsKey(blockId), async () => {
    const items = await readApplications(blockId);
    const byOffer = new Map(items.map((i) => [i.offerId, i]));
    for (const entry of entries) byOffer.set(entry.offerId, entry);
    await writeJson(applicationsKey(blockId), {
      items: Array.from(byOffer.values()),
    });
  });
}

/**
 * Usuwa wpis z ewidencji (bez tykania oferty) wraz z jego kopiami opisu.
 * Jedyne wyjście z zapętlenia, gdy blok jest w ewidencji, ale w ofercie go nie
 * ma — decyzja należy do człowieka, nie do automatu.
 */
export async function forgetApplication(
  blockId: string,
  offerId: string,
  accountId: string,
): Promise<boolean> {
  const removed = await withLock(applicationsKey(blockId), async () => {
    const items = await readApplications(blockId);
    const next = items.filter(
      (i) => !(i.offerId === offerId && i.accountId === accountId),
    );
    if (next.length === items.length) return false;
    await writeJson(applicationsKey(blockId), { items: next });
    return true;
  });
  if (removed) await deleteKey(snapshotKey(blockId, offerId));
  return removed;
}

export interface ApplicationCounts {
  active: number;
  unresolved: number;
  removed: number;
  failed: number;
  /** Zastosowania z fingerprintem innym niż bieżąca treść bloku („rozjazd"). */
  stale: number;
}

/**
 * Podsumowanie zastosowań bloku — do pieczątki „aktywny w N ofertach" i do
 * ostrzeżenia o rozjeździe treści po edycji bloku.
 */
export async function countApplications(
  blockId: string,
  accountId: string,
  currentFingerprint?: string,
): Promise<ApplicationCounts> {
  const items = await listApplications(blockId, accountId);
  const counts: ApplicationCounts = {
    active: 0,
    unresolved: 0,
    removed: 0,
    failed: 0,
    stale: 0,
  };
  for (const item of items) {
    if (isActiveApplication(item.status)) counts.active++;
    else if (isUnresolvedApplication(item.status)) counts.unresolved++;
    else if (item.status === "REMOVED") counts.removed++;
    else if (item.status === "FAILED") counts.failed++;

    if (
      currentFingerprint &&
      isActiveApplication(item.status) &&
      item.sectionFingerprint !== currentFingerprint
    ) {
      counts.stale++;
    }
  }
  return counts;
}

// ---- Kopie opisów ------------------------------------------------------------

function snapshotKey(blockId: string, offerId: string): string {
  return `${SNAPSHOT_PREFIX}:${blockId}:${offerId}`;
}

/**
 * Zapisuje kopie opisu przed i po zmianie.
 *
 * Zwraca `true`/`false` zamiast rzucać — brak kopii nie może zablokować
 * operacji ani jej po cichu „udać". Wynik trafia do ewidencji (`hasSnapshot`),
 * więc widać, przy której ofercie kopii nie ma. Ta sama zasada, co przy
 * `saveDedupSnapshot` i kopii stanów magazynowych przed HARD_END.
 */
export async function saveBlockSnapshot(
  snapshot: BlockSnapshot,
): Promise<boolean> {
  try {
    await writeJson(snapshotKey(snapshot.blockId, snapshot.offerId), snapshot);
    return true;
  } catch {
    return false;
  }
}

export async function getBlockSnapshot(
  blockId: string,
  offerId: string,
  accountId: string,
): Promise<BlockSnapshot | null> {
  const snapshot = await readJson<BlockSnapshot>(snapshotKey(blockId, offerId));
  return snapshot && snapshot.accountId === accountId ? snapshot : null;
}

/**
 * Kasuje kopie starsze niż 90 dni.
 *
 * `lib/storage.ts` nie udostępnia przeglądania kluczy, więc listę kandydatów
 * bierzemy z EWIDENCJI (ona zna `blockId`, `offerId` i znacznik czasu) —
 * i przy okazji zdejmujemy z wpisów `hasSnapshot`, żeby UI nie obiecywał
 * podglądu kopii, której już nie ma.
 */
export async function pruneOldSnapshots(blockId: string): Promise<number> {
  const cutoff = Date.now() - SNAPSHOT_RETENTION_MS;
  const items = await readApplications(blockId);
  const stale = items.filter(
    (i) => i.hasSnapshot && (i.removedAt ?? i.appliedAt ?? 0) > 0 &&
      (i.removedAt ?? i.appliedAt ?? 0) < cutoff,
  );
  if (stale.length === 0) return 0;

  for (const item of stale) {
    await deleteKey(snapshotKey(blockId, item.offerId));
  }
  await upsertApplications(
    blockId,
    stale.map((i) => ({ ...i, hasSnapshot: false })),
  );
  return stale.length;
}

// ---- Raporty operacji wsadowych ----------------------------------------------

interface JobsStore {
  jobs: BlockJob[];
}

function jobItemsKey(jobId: string): string {
  return `${JOB_ITEMS_PREFIX}:${jobId}`;
}

export async function listJobs(accountId: string): Promise<BlockJob[]> {
  const data = await readJson<JobsStore>(JOBS_KEY);
  const jobs = Array.isArray(data?.jobs) ? data!.jobs : [];
  return jobs.filter((j) => j.accountId === accountId);
}

/** Dopisuje albo aktualizuje raport joba (najnowsze pierwsze). */
export async function saveJob(job: BlockJob): Promise<void> {
  await withLock(JOBS_KEY, async () => {
    const data = await readJson<JobsStore>(JOBS_KEY);
    const jobs = Array.isArray(data?.jobs) ? data!.jobs : [];
    const index = jobs.findIndex((j) => j.id === job.id);
    if (index >= 0) jobs[index] = job;
    else jobs.unshift(job);
    await writeJson(JOBS_KEY, { jobs: jobs.slice(0, MAX_JOBS) });
  });
}

/** Dokłada pozycje do raportu joba (klient wysyła paczkami, więc dokładamy). */
export async function appendJobItems(
  jobId: string,
  newItems: BlockJobItem[],
): Promise<void> {
  if (newItems.length === 0) return;
  await withLock(jobItemsKey(jobId), async () => {
    const data = await readJson<{ items: BlockJobItem[] }>(jobItemsKey(jobId));
    const items = Array.isArray(data?.items) ? data!.items : [];
    const byOffer = new Map(items.map((i) => [i.offerId, i]));
    for (const item of newItems) byOffer.set(item.offerId, item);
    await writeJson(jobItemsKey(jobId), {
      items: Array.from(byOffer.values()),
    });
  });
}

export async function getJobItems(jobId: string): Promise<BlockJobItem[]> {
  const data = await readJson<{ items: BlockJobItem[] }>(jobItemsKey(jobId));
  return Array.isArray(data?.items) ? data!.items : [];
}
