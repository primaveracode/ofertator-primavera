/**
 * Kopie list zdjęć ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED każdą modyfikacją zdjęć, żeby dało się cofnąć zmianę
 * („Przywróć poprzednie zdjęcia"). Allegro pozwala reużyć istniejące URL-e
 * allegroimg.com, więc przywrócenie to zwykły PATCH z listą adresów.
 *
 * UKŁAD KLUCZY (od 2026-09-30):
 *   image-backup.{accountId}.{offerId}  — kopie JEDNEJ oferty, najnowsze pierwsze
 *   image-backups                       — STARY wspólny magazyn (tylko odczyt)
 *
 * Dlaczego osobny klucz na ofertę: stary magazyn trzymał 500 wpisów ŁĄCZNIE
 * dla wszystkich kont i ofert, więc przebieg na ponad 500 ofertach wypychał
 * kopie z TEGO SAMEGO przebiegu — usunięcia nie dało się już cofnąć. Kropki
 * zamiast dwukropków, bo w trybie plikowym na Windowsie dwukropek w nazwie
 * pliku otwiera strumień NTFS zamiast tworzyć plik.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { ImageBackupEntry } from "@/types";

const LEGACY_STORE_KEY = "image-backups";
/** Ile kopii trzymamy na JEDNĄ ofertę (najnowsze). */
const MAX_ENTRIES_PER_OFFER = 10;
/** Po ilu dniach kopia wypada (liczone przy kolejnym zapisie tej oferty). */
const RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

interface BackupStore {
  entries: ImageBackupEntry[];
}

function offerKey(accountId: string, offerId: string): string {
  return `image-backup.${accountId}.${offerId}`;
}

async function readEntries(key: string): Promise<ImageBackupEntry[]> {
  const data = await readJson<BackupStore>(key);
  return data && Array.isArray(data.entries) ? data.entries : [];
}

/**
 * Dopisuje kopię listy zdjęć oferty (najnowsze na początku) i zwraca znacznik
 * kopii, pod którym „Przywróć" ją znajdzie.
 * Rzuca przy nieudanym zapisie — bez kopii zmiana zdjęć nie może ruszyć.
 *
 * Gdy NAJNOWSZA kopia ma dokładnie te same zdjęcia (w tej samej kolejności)
 * i ten sam powód, nowej NIE dopisujemy i zwracamy znacznik istniejącej.
 * Każde ponowienie operacji dopisywało identyczną kopię, a przy limicie
 * 10 kopii na ofertę właściwa (sprzed pierwszej zmiany) mogła wypaść.
 */
export async function saveImageBackup(entry: ImageBackupEntry): Promise<number> {
  const key = offerKey(entry.accountId, entry.offerId);
  return withLock(key, async () => {
    const now = Date.now();
    const existing = await readEntries(key);
    const latest = existing[0];
    if (
      latest &&
      latest.reason === entry.reason &&
      latest.images.length === entry.images.length &&
      latest.images.every((u, i) => u === entry.images[i]) &&
      now - latest.timestamp <= RETENTION_MS
    ) {
      return latest.timestamp;
    }
    const entries = [entry, ...existing]
      .filter((e) => now - e.timestamp <= RETENTION_MS)
      .slice(0, MAX_ENTRIES_PER_OFFER);
    // TTL = okres przechowywania (pakiet P5): klucz znika sam, gdy oferty nikt nie rusza.
    await writeJson(key, { entries }, RETENTION_MS / 1000);
    return entry.timestamp;
  });
}

/** Wszystkie kopie JEDNEJ oferty (nowy klucz + stary magazyn), najnowsze pierwsze. */
export async function listOfferImageBackups(
  offerId: string,
  accountId: string,
): Promise<ImageBackupEntry[]> {
  const own = await readEntries(offerKey(accountId, offerId));
  // Stary wspólny magazyn (jeden duży klucz) czytamy tylko, gdy oferta nie ma
  // jeszcze kopii per oferta (pakiet P5) — wcześniej przy KAŻDYM odczycie.
  if (own.length > 0) return own.sort((a, b) => b.timestamp - a.timestamp);
  return (await readEntries(LEGACY_STORE_KEY))
    .filter((e) => e.offerId === offerId && e.accountId === accountId)
    .sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Kopia do przywrócenia: wskazana znacznikiem czasu albo najnowsza.
 *
 * Kopie `before-restore` (stan tuż przed przywróceniem) są pomijane przy
 * wyborze „najnowszej" — inaczej drugie kliknięcie „Przywróć" cofałoby
 * przywrócenie zamiast być pustą operacją. Da się je wskazać wprost.
 */
export async function getImageBackup(
  offerId: string,
  accountId: string,
  timestamp?: number,
): Promise<ImageBackupEntry | null> {
  const all = await listOfferImageBackups(offerId, accountId);
  if (typeof timestamp === "number") {
    return all.find((e) => e.timestamp === timestamp) ?? null;
  }
  return all.find((e) => e.reason !== "before-restore") ?? null;
}

/** Najnowsza kopia dla danej oferty (zgodność wsteczna). */
export async function getLatestImageBackup(
  offerId: string,
  accountId: string,
): Promise<ImageBackupEntry | null> {
  return getImageBackup(offerId, accountId);
}
