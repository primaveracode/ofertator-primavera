/**
 * Kopie oryginalnych list zdjęć ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED każdą modyfikacją zdjęć, żeby dało się cofnąć zmianę
 * („Przywróć poprzednie zdjęcia"). Allegro pozwala reużyć istniejące URL-e
 * allegroimg.com, więc przywrócenie to zwykły PATCH z zapisaną listą.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { ImageBackupEntry } from "@/types";

const STORE_KEY = "image-backups";
/** Trzymamy ostatnie N kopii — starsze wypadają. */
const MAX_ENTRIES = 500;

interface BackupStore {
  entries: ImageBackupEntry[];
}

async function readStore(): Promise<BackupStore> {
  const data = await readJson<BackupStore>(STORE_KEY);
  if (!data || !Array.isArray(data.entries)) return { entries: [] };
  return { entries: data.entries };
}

/** Dopisuje kopię listy zdjęć oferty (najnowsze na początku). */
export async function saveImageBackup(entry: ImageBackupEntry): Promise<void> {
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
export async function listImageBackups(
  accountId?: string,
): Promise<ImageBackupEntry[]> {
  const store = await readStore();
  return accountId
    ? store.entries.filter((e) => e.accountId === accountId)
    : store.entries;
}

/** Najnowsza kopia dla danej oferty (do przywrócenia). */
export async function getLatestImageBackup(
  offerId: string,
  accountId: string,
): Promise<ImageBackupEntry | null> {
  const store = await readStore();
  return (
    store.entries.find(
      (e) => e.offerId === offerId && e.accountId === accountId,
    ) ?? null
  );
}
