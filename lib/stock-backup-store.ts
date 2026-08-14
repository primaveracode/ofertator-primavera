/**
 * Kopie stanów magazynowych ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED „twardym wyłączeniem" (`hardEndOffers`), które ustawia stan
 * na `FIXED 0`. Bez tej kopii operacja jest NIEODWRACALNA: Allegro nie
 * przechowuje historii ilości, więc po pomyłce nie ma skąd wziąć poprzedniego
 * stanu. Wzorowane 1:1 na `lib/image-backup-store.ts`.
 *
 * 🔴 ZASADA NADRZĘDNA: zapis kopii NIE MOŻE zablokować wyłączania. Użytkownik
 * oczekuje, że funkcja zadziała „mimo wszego" — dlatego `saveStockBackup`
 * zwraca `false` zamiast rzucać wyjątkiem, a wołający idzie dalej i tylko
 * raportuje brak kopii.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { StockBackupEntry } from "@/types";

const STORE_KEY = "stock-backups";
/** Trzymamy ostatnie N wpisów — starsze wypadają. */
const MAX_ENTRIES = 5000;

interface BackupStore {
  entries: StockBackupEntry[];
}

async function readStore(): Promise<BackupStore> {
  const data = await readJson<BackupStore>(STORE_KEY);
  if (!data || !Array.isArray(data.entries)) return { entries: [] };
  return { entries: data.entries };
}

/**
 * Dopisuje kopie stanów (najnowsze na początku). Zwraca `false`, gdy zapis się
 * nie udał — patrz zasada nadrzędna w nagłówku pliku.
 */
export async function saveStockBackups(
  entries: StockBackupEntry[],
): Promise<boolean> {
  if (entries.length === 0) return true;
  try {
    await withLock(STORE_KEY, async () => {
      const store = await readStore();
      // Scalamy pod blokadą i po świeżym odczycie — równoległe wyłączanie dwóch
      // paczek nie może sobie nadpisać kopii (ta sama zasada co przy tokenach).
      const merged = [...entries, ...store.entries].slice(0, MAX_ENTRIES);
      await writeJson(STORE_KEY, { entries: merged });
    });
    return true;
  } catch {
    return false;
  }
}

/** Lista kopii (opcjonalnie dla jednego konta), najnowsze pierwsze. */
export async function listStockBackups(
  accountId?: string,
): Promise<StockBackupEntry[]> {
  const store = await readStore();
  return accountId
    ? store.entries.filter((e) => e.accountId === accountId)
    : store.entries;
}

/**
 * Najnowsze zapisane stany dla wskazanych ofert (mapa ID → ilość).
 * Oferty bez kopii po prostu nie trafiają do mapy — wołający raportuje je
 * jako „brak kopii", zamiast zgadywać ilość.
 */
export async function getLatestStockBackups(
  offerIds: string[],
  accountId: string,
): Promise<Map<string, number>> {
  const store = await readStore();
  const wanted = new Set(offerIds);
  const out = new Map<string, number>();
  // Wpisy są posortowane od najnowszych, więc pierwszy trafiony jest właściwy.
  for (const entry of store.entries) {
    if (entry.accountId !== accountId) continue;
    if (!wanted.has(entry.offerId) || out.has(entry.offerId)) continue;
    out.set(entry.offerId, entry.available);
  }
  return out;
}
