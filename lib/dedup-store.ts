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
import type { DedupAllowlist, DedupAuditEntry, OfferCloseState } from "@/types";

const ALLOWLIST_KEY = "dedup-allowlist";
const AUDIT_KEY = "dedup-audit";
const SNAPSHOT_PREFIX = "dedup-snapshot";
/** Czas życia zrzutu oferty przed zamknięciem (pakiet P5): 90 dni. */
const SNAPSHOT_TTL_S = 90 * 24 * 60 * 60;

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

/**
 * Mapowanie wpisów sprzed wprowadzenia modelu 8 stanów.
 *
 * 🔴 Stare `result: "ok"` oznaczało DOKŁADNIE tyle, że polecenie END zostało
 * wysłane i nie było przypisanego do oferty błędu — stan oferty NIE BYŁ
 * sprawdzany. Uczciwym odpowiednikiem takiego wpisu jest więc
 * `CLOSE_REQUESTED` („wysłane, brak potwierdzenia"), a NIE `CLOSE_CONFIRMED`.
 * Przepisanie ich na „potwierdzone" utrwaliłoby to samo kłamstwo w dzienniku,
 * tyle że pod nową nazwą.
 *
 * Wpisy są oznaczane `legacy: true`, żeby UI mówił wprost, że pochodzą sprzed
 * weryfikacji. Rzeczywisty stan tych ofert domyka
 * `scripts/dedup-audit-recheck.mjs` (odczyt z Allegro, uruchamiany ręcznie).
 */
const LEGACY_RESULT_MAP: Record<string, OfferCloseState> = {
  ok: "CLOSE_REQUESTED",
  error: "CLOSE_FAILED",
  pending: "VERIFICATION_PENDING",
};

function migrateAuditEntry(entry: DedupAuditEntry): DedupAuditEntry {
  const raw = String(entry?.result ?? "");
  if (raw === "none") {
    return {
      ...entry,
      result: entry.decision === "DRY_RUN" ? "DETECTED" : "SKIPPED_BLOCKED",
      legacy: true,
    };
  }
  const mapped = LEGACY_RESULT_MAP[raw];
  return mapped ? { ...entry, result: mapped, legacy: true } : entry;
}

export async function listDedupAudit(
  accountId?: string,
): Promise<DedupAuditEntry[]> {
  const data = await readJson<AuditStore>(AUDIT_KEY);
  const entries = Array.isArray(data?.entries) ? data!.entries : [];
  const migrated = entries.map(migrateAuditEntry);
  return accountId ? migrated.filter((e) => e.accountId === accountId) : migrated;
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
    await writeJson(
      snapshotKey(accountId, offerId),
      { offerId, accountId, timestamp: Date.now(), offer },
      SNAPSHOT_TTL_S, // pakiet P5: zrzut do diagnozy, nie trzymamy go bez końca
    );
    return true;
  } catch {
    return false;
  }
}
