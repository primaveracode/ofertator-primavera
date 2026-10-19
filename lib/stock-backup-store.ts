/**
 * Kopie stanów magazynowych ofert — PO STRONIE SERWERA.
 *
 * Zapisywane PRZED „twardym wyłączeniem" (`hardEndOffers`), które ustawia stan
 * na `FIXED 0`. Bez tej kopii operacja jest NIEODWRACALNA: Allegro nie
 * przechowuje historii ilości, więc po pomyłce nie ma skąd wziąć poprzedniego
 * stanu. Wzorowane na `lib/image-backup-store.ts`.
 *
 * 🔴 ZASADA NADRZĘDNA: zapis kopii NIE MOŻE zablokować wyłączania. Użytkownik
 * oczekuje, że funkcja zadziała „mimo wszystko" — dlatego `saveStockBackups`
 * zwraca `false` zamiast rzucać wyjątkiem, a wołający idzie dalej i tylko
 * raportuje brak kopii.
 *
 * UKŁAD KLUCZY (od 2026-10-19, plan napraw P1.8):
 *   stock-backup.{accountId}.{offerId} — kopie JEDNEJ oferty, najnowsze pierwsze
 *                                        (5 ostatnich, 180 dni)
 *   stock-backups                      — STARY wspólny magazyn (tylko odczyt)
 *
 * Dlaczego: stary magazyn trzymał 5000 wpisów w JEDNYM kluczu — trzy HARD_END
 * po 2000 ofert wypychały kopie pierwszego przebiegu. Do tego powtórny
 * HARD_END zapisywał stan już WYZEROWANY jako najnowszy, a RESTORE_STOCK
 * przywracał wtedy 0. Teraz zero nie nadpisuje realnego stanu, a przywracanie
 * bierze najnowszą kopię z dodatnią ilością.
 */
import { readJson, readJsonMany, withLock, writeJsonMany } from "@/lib/storage";
import type { StockBackupEntry } from "@/types";

const LEGACY_STORE_KEY = "stock-backups";
/** Ile kopii trzymamy na JEDNĄ ofertę (najnowsze). */
const MAX_ENTRIES_PER_OFFER = 5;
/** Czas życia kopii (sekundy) — klucz sam wygasa w Upstash. */
const RETENTION_S = 180 * 24 * 60 * 60;
/** Ile kluczy czytamy/zapisujemy jednym poleceniem. */
const IO_CHUNK = 500;

interface BackupStore {
  entries: StockBackupEntry[];
}

function offerKey(accountId: string, offerId: string): string {
  return `stock-backup.${accountId}.${offerId}`;
}

async function readOwn(
  accountId: string,
  offerIds: string[],
): Promise<Map<string, StockBackupEntry[]>> {
  const out = new Map<string, StockBackupEntry[]>();
  for (let i = 0; i < offerIds.length; i += IO_CHUNK) {
    const chunk = offerIds.slice(i, i + IO_CHUNK);
    const values = await readJsonMany<BackupStore>(chunk.map((id) => offerKey(accountId, id)));
    chunk.forEach((id, j) => {
      const entries = values[j]?.entries;
      if (Array.isArray(entries) && entries.length > 0) out.set(id, entries);
    });
  }
  return out;
}

async function readLegacy(): Promise<StockBackupEntry[]> {
  const data = await readJson<BackupStore>(LEGACY_STORE_KEY);
  return data && Array.isArray(data.entries) ? data.entries : [];
}

/**
 * Dopisuje kopie stanów (najnowsze na początku listy każdej oferty). Zwraca
 * `false`, gdy zapis się nie udał — patrz zasada nadrzędna w nagłówku pliku.
 *
 * 🔴 Stan 0 NIE jest zapisywany, gdy oferta ma już jakąkolwiek kopię: to stan
 * po poprzednim „twardym wyłączeniu", a nie realny stan magazynu. Zapisany
 * jako najnowszy sprawiał, że „Przywróć stany" przywracało zero.
 */
export async function saveStockBackups(
  entries: StockBackupEntry[],
): Promise<boolean> {
  if (entries.length === 0) return true;
  try {
    const byAccount = new Map<string, StockBackupEntry[]>();
    for (const e of entries) {
      const list = byAccount.get(e.accountId);
      if (list) list.push(e);
      else byAccount.set(e.accountId, [e]);
    }
    for (const [accountId, list] of byAccount) {
      // Jedna blokada na paczkę (nie na ofertę) — równoległe wyłączanie dwóch
      // paczek tego samego konta nie nadpisze sobie kopii, a przy 2000 ofert
      // nie robimy 2000 blokad w Upstash.
      await withLock(`stock-backup.${accountId}`, async () => {
        const own = await readOwn(
          accountId,
          list.map((e) => e.offerId),
        );
        const writes: Array<{ key: string; value: BackupStore }> = [];
        for (const entry of list) {
          const prev = own.get(entry.offerId) ?? [];
          if (entry.available <= 0 && prev.length > 0) continue;
          writes.push({
            key: offerKey(accountId, entry.offerId),
            value: { entries: [entry, ...prev].slice(0, MAX_ENTRIES_PER_OFFER) },
          });
        }
        for (let i = 0; i < writes.length; i += IO_CHUNK) {
          await writeJsonMany(writes.slice(i, i + IO_CHUNK), RETENTION_S);
        }
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Stany do przywrócenia dla wskazanych ofert (mapa ID → ilość): najnowsza
 * kopia z DODATNIĄ ilością; gdy takiej nie ma, a jest kopia z zerem — 0.
 * Oferty bez kopii nie trafiają do mapy — wołający raportuje je jako
 * „brak kopii", zamiast zgadywać ilość.
 *
 * Stary wspólny magazyn czytamy WYŁĄCZNIE, gdy którejś oferty brakuje
 * w kopiach per oferta (jeden odczyt na wywołanie).
 */
export async function getLatestStockBackups(
  offerIds: string[],
  accountId: string,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const own = await readOwn(accountId, offerIds);
  const pick = (entries: StockBackupEntry[]): number | undefined => {
    const positive = entries.find((e) => e.available > 0);
    if (positive) return positive.available;
    return entries.length > 0 ? entries[0].available : undefined;
  };
  const missing: string[] = [];
  for (const id of offerIds) {
    const value = pick(own.get(id) ?? []);
    if (value === undefined) missing.push(id);
    else out.set(id, value);
  }
  if (missing.length > 0) {
    const legacy = await readLegacy();
    const wanted = new Set(missing);
    const grouped = new Map<string, StockBackupEntry[]>();
    // Wpisy są posortowane od najnowszych — kolejność w liście oferty też.
    for (const entry of legacy) {
      if (entry.accountId !== accountId || !wanted.has(entry.offerId)) continue;
      const list = grouped.get(entry.offerId);
      if (list) list.push(entry);
      else grouped.set(entry.offerId, [entry]);
    }
    for (const [id, list] of grouped) {
      const value = pick(list);
      if (value !== undefined) out.set(id, value);
    }
  }
  return out;
}
