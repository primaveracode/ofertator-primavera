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
 * przywracał wtedy 0. Teraz zero nie nadpisuje realnego stanu.
 *
 * ZNACZNIK „PRZYWRÓCONO” (audyt 10.12.2026, K2): samo „zero nie nadpisuje” nie
 * odróżniało zera WYZEROWANEGO przez nas od zera po WYPRZEDANIU. Scenariusz:
 * stan 5 → HARD_END → „Przywróć stany” → sprzedaż do 0 → HARD_END → „Przywróć
 * stany” przywracało 5 sztuk towaru, którego nie ma. Teraz udane i potwierdzone
 * odczytem „Przywróć stany” zapisuje w kluczu oferty `restoredAt`; zero odczytane
 * PO takim znaczniku jest realne i trafia do kopii, a przywracanie bierze
 * NAJNOWSZĄ kopię oferty (także zero). Stary wspólny magazyn — jak dawniej
 * (najnowsza dodatnia), bo trzyma zera z błędu sprzed P1.8.
 */
import { readJson, readJsonMany, withLock, writeJsonMany } from "@/lib/storage";
import type { StockBackupEntry, StockRestorePreview } from "@/types";

const LEGACY_STORE_KEY = "stock-backups";
/** Ile kopii trzymamy na JEDNĄ ofertę (najnowsze). */
const MAX_ENTRIES_PER_OFFER = 5;
/** Czas życia kopii (sekundy) — klucz sam wygasa w Upstash. */
const RETENTION_S = 180 * 24 * 60 * 60;
/** Ile kluczy czytamy/zapisujemy jednym poleceniem. */
const IO_CHUNK = 500;

export interface BackupStore {
  entries: StockBackupEntry[];
  /** Kiedy ostatnio „Przywróć stany” ustawiło ilość z kopii (potwierdzone odczytem). */
  restoredAt?: number;
}

function offerKey(accountId: string, offerId: string): string {
  return `stock-backup.${accountId}.${offerId}`;
}

async function readOwn(
  accountId: string,
  offerIds: string[],
): Promise<Map<string, BackupStore>> {
  const out = new Map<string, BackupStore>();
  for (let i = 0; i < offerIds.length; i += IO_CHUNK) {
    const chunk = offerIds.slice(i, i + IO_CHUNK);
    const values = await readJsonMany<BackupStore>(chunk.map((id) => offerKey(accountId, id)));
    chunk.forEach((id, j) => {
      const entries = values[j]?.entries;
      if (Array.isArray(entries) && entries.length > 0) {
        const restoredAt = Number(values[j]?.restoredAt);
        out.set(id, { entries, ...(Number.isFinite(restoredAt) && restoredAt > 0 ? { restoredAt } : {}) });
      }
    });
  }
  return out;
}

/**
 * Czy zero odczytane teraz jest REALNYM stanem (do kopii), a nie stanem po naszym
 * wyzerowaniu. Realne, gdy oferta nie ma kopii albo po najnowszej kopii stany
 * przywrócono (znacznik). Czysta funkcja — testowana wprost.
 */
export function zeroIsReal(store: BackupStore | undefined): boolean {
  if (!store || store.entries.length === 0) return true;
  return store.restoredAt !== undefined && store.restoredAt >= store.entries[0].timestamp;
}

async function readLegacy(): Promise<StockBackupEntry[]> {
  const data = await readJson<BackupStore>(LEGACY_STORE_KEY);
  return data && Array.isArray(data.entries) ? data.entries : [];
}

/**
 * Dopisuje kopie stanów (najnowsze na początku listy każdej oferty). Zwraca
 * `false`, gdy zapis się nie udał — patrz zasada nadrzędna w nagłówku pliku.
 *
 * 🔴 Stan 0 NIE jest zapisywany, gdy oferta ma już kopię, a po niej nie było
 * „Przywróć stany”: to stan po poprzednim „twardym wyłączeniu", a nie realny
 * stan magazynu. Zapisany jako najnowszy sprawiał, że „Przywróć stany"
 * przywracało zero. Zero PO przywróceniu (znacznik) = wyprzedane — zapisujemy (K2).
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
          const prevStore = own.get(entry.offerId);
          if (entry.available <= 0 && !zeroIsReal(prevStore)) continue;
          const prev = prevStore?.entries ?? [];
          writes.push({
            key: offerKey(accountId, entry.offerId),
            value: {
              entries: [entry, ...prev].slice(0, MAX_ENTRIES_PER_OFFER),
              ...(prevStore?.restoredAt !== undefined ? { restoredAt: prevStore.restoredAt } : {}),
            },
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

/** Kopia, z której „Przywróć stany” weźmie ilość — z datą, do podglądu w dialogu. */
export interface StockBackupPick {
  available: number;
  /** Kiedy zapisano kopię (przed którym trwałym wyłączeniem). */
  timestamp: number;
  /** `offer` = kopia per oferta; `legacy` = stary wspólny magazyn (sprzed 19.10). */
  source: "offer" | "legacy";
}

/**
 * Kopie do przywrócenia dla wskazanych ofert: z kopii per oferta NAJNOWSZY wpis
 * (zero też — zapisane zero jest realne, patrz `zeroIsReal`); ze starego
 * wspólnego magazynu najnowsza DODATNIA ilość, a gdy takiej nie ma — zero.
 * Oferty bez kopii nie trafiają do mapy — wołający raportuje je jako
 * „brak kopii", zamiast zgadywać ilość.
 *
 * Stary wspólny magazyn czytamy WYŁĄCZNIE, gdy którejś oferty brakuje
 * w kopiach per oferta (jeden odczyt na wywołanie).
 */
export async function getStockBackupPicks(
  offerIds: string[],
  accountId: string,
): Promise<Map<string, StockBackupPick>> {
  const out = new Map<string, StockBackupPick>();
  const own = await readOwn(accountId, offerIds);
  const missing: string[] = [];
  for (const id of offerIds) {
    const newest = own.get(id)?.entries[0];
    if (newest) out.set(id, { available: newest.available, timestamp: newest.timestamp, source: "offer" });
    else missing.push(id);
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
      const e = list.find((x) => x.available > 0) ?? list[0];
      if (e) out.set(id, { available: e.available, timestamp: e.timestamp, source: "legacy" });
    }
  }
  return out;
}

/** Stany do przywrócenia (mapa ID → ilość) — skrót `getStockBackupPicks`. */
export async function getLatestStockBackups(
  offerIds: string[],
  accountId: string,
): Promise<Map<string, number>> {
  const picks = await getStockBackupPicks(offerIds, accountId);
  return new Map(Array.from(picks, ([id, p]) => [id, p.available]));
}

/**
 * Znacznik „przywrócono” (K2) dla ofert, których ilość „Przywróć stany” ustawiło
 * i odczyt to potwierdził. Best-effort: nie rzuca; zwraca, ilu ofert znacznik
 * zapisano (`missing` = nie zapisano — wynik mówi to wprost). Oferty bez kopii
 * per oferta (np. tylko w starym magazynie) dostają klucz z tą kopią, żeby
 * znacznik miał się do czego odnieść.
 */
export async function markStockRestored(
  accountId: string,
  restored: ReadonlyArray<{ offerId: string; pick?: StockBackupPick }>,
  at: number = Date.now(),
): Promise<{ saved: number; missing: number }> {
  if (restored.length === 0) return { saved: 0, missing: 0 };
  try {
    let saved = 0;
    await withLock(`stock-backup.${accountId}`, async () => {
      const own = await readOwn(accountId, restored.map((r) => r.offerId));
      const writes: Array<{ key: string; value: BackupStore }> = [];
      for (const r of restored) {
        const prev = own.get(r.offerId);
        const entries =
          prev?.entries ??
          (r.pick ? [{ offerId: r.offerId, accountId, available: r.pick.available, timestamp: r.pick.timestamp }] : []);
        if (entries.length === 0) continue;
        writes.push({ key: offerKey(accountId, r.offerId), value: { entries, restoredAt: at } });
      }
      for (let i = 0; i < writes.length; i += IO_CHUNK) {
        await writeJsonMany(writes.slice(i, i + IO_CHUNK), RETENTION_S);
      }
      saved = writes.length;
    });
    return { saved, missing: restored.length - saved };
  } catch {
    return { saved: 0, missing: restored.length };
  }
}

/** Podgląd „Przywróć stany” z kopii (czysta funkcja — sam odczyt magazynu, zero zapisów do Allegro). */
export function planStockRestore(
  ids: readonly string[],
  picks: ReadonlyMap<string, StockBackupPick>,
): StockRestorePreview {
  const offers = ids.map((offerId) => {
    const p = picks.get(offerId);
    return p ? { offerId, available: p.available, backupAt: p.timestamp, source: p.source } : { offerId };
  });
  const dates = offers.flatMap((o) => (o.backupAt !== undefined ? [o.backupAt] : []));
  return {
    offers,
    withBackup: dates.length,
    withoutBackup: offers.length - dates.length,
    zeroBackups: offers.filter((o) => o.available === 0).length,
    ...(dates.length > 0 ? { oldestAt: Math.min(...dates), newestAt: Math.max(...dates) } : {}),
  };
}
