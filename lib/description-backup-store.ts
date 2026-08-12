/**
 * Kopie oryginalnych opisów ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED każdym PATCH-em opisu, żeby dało się cofnąć masową zmianę
 * („Przywróć poprzednie opisy"). Przechowujemy cały obiekt `description`
 * (sekcje, itemy, obrazy), więc przywrócenie to zwykły PATCH zapisaną treścią.
 *
 * Osobny magazyn od kopii zdjęć (`lib/image-backup-store.ts`) — inny typ danych
 * i inny cykl życia; wspólny klucz mieszałby dwie niezależne funkcje.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { DescriptionBackupEntry } from "@/types";

const STORE_KEY = "description-backups";
/** Trzymamy ostatnie N kopii — starsze wypadają (opisy są większe od list URL-i). */
const MAX_ENTRIES = 300;

interface BackupStore {
  entries: DescriptionBackupEntry[];
}

async function readStore(): Promise<BackupStore> {
  const data = await readJson<BackupStore>(STORE_KEY);
  if (!data || !Array.isArray(data.entries)) return { entries: [] };
  return { entries: data.entries };
}

/** Dopisuje kopię opisu oferty (najnowsze na początku). */
export async function saveDescriptionBackup(
  entry: DescriptionBackupEntry,
): Promise<void> {
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    store.entries.unshift(entry);
    if (store.entries.length > MAX_ENTRIES) {
      store.entries = store.entries.slice(0, MAX_ENTRIES);
    }
    await writeJson(STORE_KEY, store);
  });
}

/** Lista kopii (opcjonalnie dla jednego konta), najnowsze pierwsze. */
export async function listDescriptionBackups(
  accountId?: string,
): Promise<DescriptionBackupEntry[]> {
  const store = await readStore();
  return accountId
    ? store.entries.filter((e) => e.accountId === accountId)
    : store.entries;
}

/** Najnowsza kopia opisu danej oferty (do przywrócenia). */
export async function getLatestDescriptionBackup(
  offerId: string,
  accountId: string,
): Promise<DescriptionBackupEntry | null> {
  const store = await readStore();
  return (
    store.entries.find(
      (e) => e.offerId === offerId && e.accountId === accountId,
    ) ?? null
  );
}
