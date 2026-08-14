/**
 * Magazyn dla funkcji „Duplikaty ofert" — PO STRONIE SERWERA.
 *
 * Trzy niezależne rzeczy, wszystkie na `lib/storage.ts` (Upstash Redis na
 * produkcji, pliki `.data/` lokalnie), z `withLock` przy każdym zapisie
 * read-modify-write — dokładnie jak `lib/image-backup-store.ts`:
 *
 *  1. **Lista wyjątków** (`dedup-allowlist`) — ofert i EAN-ów, których nigdy
 *     nie wolno wygasić. Sprawdzana na serwerze, nie w UI.
 *  2. **Dziennik audytu** (`dedup-audit`) — każda decyzja ze znacznikiem czasu.
 *     Zapisy są KOMPAKTOWE (metadane), żeby jeden klucz nie rozrósł się ponad
 *     limit rozmiaru wartości w Redisie.
 *  3. **Zrzuty ofert** (`dedup-snapshot:{konto}:{oferta}`) — pełny JSON oferty
 *     PRZED zmianą, każdy pod własnym kluczem. Osobne klucze zamiast jednej
 *     wielkiej tablicy, bo opisy ofert bywają duże i przy kilkuset wpisach
 *     pojedyncza wartość przestałaby się mieścić.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { DedupAllowlist, DedupAuditEntry } from "@/types";

const ALLOWLIST_KEY = "dedup-allowlist";
const AUDIT_KEY = "dedup-audit";
const SNAPSHOT_PREFIX = "dedup-snapshot";

/** Trzymamy ostatnie N decyzji — starsze wypadają. */
const MAX_AUDIT_ENTRIES = 500;

// ---- Lista wyjątków ---------------------------------------------------------

function emptyAllowlist(): DedupAllowlist {
  return { offerIds: [], eans: [] };
}

export async function getDedupAllowlist(): Promise<DedupAllowlist> {
  const data = await readJson<DedupAllowlist>(ALLOWLIST_KEY);
  if (!data) return emptyAllowlist();
  return {
    offerIds: Array.isArray(data.offerIds) ? data.offerIds.map(String) : [],
    eans: Array.isArray(data.eans) ? data.eans.map(String) : [],
  };
}

/** Nadpisuje listę wyjątków (odsiewa puste i duplikaty). */
export async function setDedupAllowlist(
  list: DedupAllowlist,
): Promise<DedupAllowlist> {
  const clean: DedupAllowlist = {
    offerIds: Array.from(
      new Set((list.offerIds ?? []).map((s) => String(s).trim()).filter(Boolean)),
    ),
    // EAN-y trzymamy jako same cyfry — inaczej „5901234123457" i „590 1234 123457"
    // byłyby dwoma różnymi wpisami i jeden z nich nie chroniłby niczego.
    eans: Array.from(
      new Set(
        (list.eans ?? [])
          .map((s) => String(s).replace(/\D/g, ""))
          .filter(Boolean),
      ),
    ),
  };
  await withLock(ALLOWLIST_KEY, async () => {
    await writeJson(ALLOWLIST_KEY, clean);
  });
  return clean;
}

// ---- Dziennik audytu --------------------------------------------------------

interface AuditStore {
  entries: DedupAuditEntry[];
}

export async function listDedupAudit(
  accountId?: string,
): Promise<DedupAuditEntry[]> {
  const data = await readJson<AuditStore>(AUDIT_KEY);
  const entries = Array.isArray(data?.entries) ? data!.entries : [];
  return accountId ? entries.filter((e) => e.accountId === accountId) : entries;
}

/** Dopisuje wpisy do dziennika (najnowsze na początku). */
export async function appendDedupAudit(
  newEntries: DedupAuditEntry[],
): Promise<void> {
  if (newEntries.length === 0) return;
  await withLock(AUDIT_KEY, async () => {
    const data = await readJson<AuditStore>(AUDIT_KEY);
    const entries = Array.isArray(data?.entries) ? data!.entries : [];
    const merged = [...newEntries, ...entries].slice(0, MAX_AUDIT_ENTRIES);
    await writeJson(AUDIT_KEY, { entries: merged });
  });
}

// ---- Zrzuty ofert ----------------------------------------------------------

function snapshotKey(accountId: string, offerId: string): string {
  return `${SNAPSHOT_PREFIX}:${accountId}:${offerId}`;
}

/**
 * Zapisuje pełny zrzut oferty PRZED zmianą.
 *
 * Zwraca `true`/`false` zamiast rzucać: brak kopii nie może zablokować operacji
 * ani jej po cichu „udać". Wynik trafia do dziennika (`hasSnapshot`), więc
 * widać, przy której ofercie kopii nie ma.
 */
export async function saveDedupSnapshot(
  accountId: string,
  offerId: string,
  offer: unknown,
): Promise<boolean> {
  try {
    await writeJson(snapshotKey(accountId, offerId), {
      offerId,
      accountId,
      timestamp: Date.now(),
      offer,
    });
    return true;
  } catch {
    return false;
  }
}

export async function getDedupSnapshot(
  accountId: string,
  offerId: string,
): Promise<unknown | null> {
  return readJson<unknown>(snapshotKey(accountId, offerId));
}
