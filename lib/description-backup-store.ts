/**
 * Kopie oryginalnych opisów ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED każdym PATCH-em opisu, żeby dało się cofnąć masową zmianę
 * („Przywróć poprzednie opisy"). Przechowujemy cały obiekt `description`
 * (sekcje, itemy, obrazy), więc przywrócenie to zwykły PATCH zapisaną treścią.
 *
 * Osobny magazyn od kopii zdjęć (`lib/image-backup-store.ts`) — inny typ danych
 * i inny cykl życia; wspólny klucz mieszałby dwie niezależne funkcje.
 *
 * UKŁAD KLUCZY (od 2026-10-13, ten sam wzór co kopie zdjęć):
 *   description-backup.{accountId}.{offerId} — kopie JEDNEJ oferty, najnowsze pierwsze
 *   description-backups                      — STARY wspólny magazyn (tylko odczyt)
 *
 * Dlaczego osobny klucz na ofertę: stary magazyn trzymał 300 CAŁYCH opisów
 * w jednym kluczu. Każdy zapis czytał i zapisywał wszystkie (setki kB —
 * blisko limitu 1 MB żądania Upstash), a pod jedną wspólną blokadą zapisy
 * równoległe stały w kolejce, więc masowa edycja opisów szła wolno. Do tego
 * przebieg na ponad 300 ofertach wypychał kopie z TEGO SAMEGO przebiegu.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { DescriptionBackupEntry } from "@/types";

const LEGACY_STORE_KEY = "description-backups";
/** Ile kopii trzymamy na JEDNĄ ofertę (najnowsze). */
const MAX_ENTRIES_PER_OFFER = 5;
/** Po ilu dniach kopia wypada (liczone przy kolejnym zapisie tej oferty). */
const RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

interface BackupStore {
  entries: DescriptionBackupEntry[];
}

function offerKey(accountId: string, offerId: string): string {
  return `description-backup.${accountId}.${offerId}`;
}

async function readEntries(key: string): Promise<DescriptionBackupEntry[]> {
  const data = await readJson<BackupStore>(key);
  return data && Array.isArray(data.entries) ? data.entries : [];
}

/** Dopisuje kopię opisu oferty (najnowsze na początku). Rzuca przy nieudanym zapisie. */
export async function saveDescriptionBackup(
  entry: DescriptionBackupEntry,
): Promise<void> {
  const key = offerKey(entry.accountId, entry.offerId);
  await withLock(key, async () => {
    const now = Date.now();
    const entries = [entry, ...(await readEntries(key))]
      .filter((e) => now - e.timestamp <= RETENTION_MS)
      .slice(0, MAX_ENTRIES_PER_OFFER);
    // TTL = okres przechowywania (pakiet P5).
    await writeJson(key, { entries }, RETENTION_MS / 1000);
  });
}

/**
 * Lista kopii ze STAREGO wspólnego magazynu (opcjonalnie dla jednego konta).
 * Nowe kopie leżą pod kluczami per oferta — po nie sięga
 * `getLatestDescriptionBackup`. Ta funkcja służy wyłącznie trasie GET
 * (diagnostyka; UI z niej nie korzysta).
 */
export async function listDescriptionBackups(
  accountId?: string,
): Promise<DescriptionBackupEntry[]> {
  const entries = await readEntries(LEGACY_STORE_KEY);
  return accountId ? entries.filter((e) => e.accountId === accountId) : entries;
}

/**
 * Kopie opisu JEDNEJ oferty, najnowsze pierwsze (nowy klucz, a gdy pusty —
 * stary wspólny magazyn, czytany wyłącznie wtedy).
 */
export async function listOfferDescriptionBackups(
  offerId: string,
  accountId: string,
): Promise<DescriptionBackupEntry[]> {
  const own = await readEntries(offerKey(accountId, offerId));
  if (own.length > 0) return own;
  const legacy = await readEntries(LEGACY_STORE_KEY);
  return legacy.filter((e) => e.offerId === offerId && e.accountId === accountId);
}

/** Najnowsza kopia opisu danej oferty. */
export async function getLatestDescriptionBackup(
  offerId: string,
  accountId: string,
): Promise<DescriptionBackupEntry | null> {
  return (await listOfferDescriptionBackups(offerId, accountId))[0] ?? null;
}
