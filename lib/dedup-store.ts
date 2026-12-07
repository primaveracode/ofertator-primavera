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

/**
 * Ile wpisów dziennika trzymamy. Gdy miejsca brakuje, pierwsze wypadają wpisy, które NICZEGO nie
 * zmieniły (tryb próbny, pominięcia, ponowne sprawdzenia) — zakończenia i przywrócenia zostają
 * najdłużej (audyt 10.11, M9: przy limicie 500 jeden przebieg 200 ofert wypychał starsze END).
 */
export const MAX_AUDIT_ENTRIES = 1000;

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

/** Lista wyjątków w postaci zapisu: bez pustych i duplikatów, EAN-y jako same cyfry. */
export function cleanAllowlist(list: Partial<DedupAllowlist> | null | undefined): DedupAllowlist {
  return {
    offerIds: Array.from(new Set((list?.offerIds ?? []).map((s) => String(s).trim()).filter(Boolean))),
    eans: Array.from(new Set((list?.eans ?? []).map((s) => String(s).replace(/\D/g, "")).filter(Boolean))),
  };
}

/**
 * Audyt 07.12 (D16): zmiany z jednej karty (dodane i usunięte względem listy, którą ta karta odczytała)
 * nakładane na listę AKTUALNĄ. Wcześniej zapis nadpisywał całość — druga karta kasowała wpis dodany
 * w pierwszej, a to lista ochronna (tych ofert i EAN-ów nigdy nie zamykamy).
 */
export function mergeAllowlist(current: DedupAllowlist, base: DedupAllowlist, next: DedupAllowlist): DedupAllowlist {
  const apply = (cur: string[], b: string[], n: string[]) => {
    const removed = new Set(b.filter((x) => !n.includes(x)));
    const added = n.filter((x) => !b.includes(x));
    return Array.from(new Set([...cur.filter((x) => !removed.has(x)), ...added]));
  };
  const c = cleanAllowlist(current);
  const bb = cleanAllowlist(base);
  const nn = cleanAllowlist(next);
  return { offerIds: apply(c.offerIds, bb.offerIds, nn.offerIds), eans: apply(c.eans, bb.eans, nn.eans) };
}

/** Zapisuje zmiany listy wyjątków względem `base` (odczytanej przez kartę) na liście aktualnej — pod blokadą. */
export async function mergeDedupAllowlist(base: DedupAllowlist, next: DedupAllowlist): Promise<DedupAllowlist> {
  let saved: DedupAllowlist = emptyAllowlist();
  await withLock(ALLOWLIST_KEY, async () => {
    const current = await getDedupAllowlist();
    saved = mergeAllowlist(current, base, next);
    await writeJson(ALLOWLIST_KEY, saved);
  });
  return saved;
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

/** Wpisy, które zmieniły stan oferty w Allegro — przy braku miejsca wypadają jako ostatnie. */
const changesOffer = (e: DedupAuditEntry) => e.decision === "END" || e.decision === "RESTORE";

/**
 * Łączy nowe wpisy z dotychczasowymi (najnowsze na początku) — czysta funkcja, eksport dla testów.
 *  1. Wpis WSTĘPNY (`preliminary`) znika, gdy przychodzi wpis końcowy tej samej oferty z tego samego
 *     przebiegu (to samo konto, oferta i znacznik czasu) — jedno zakończenie = jeden wpis.
 *  2. Ponad limit: najpierw wypadają najstarsze wpisy, które niczego nie zmieniły; zakończenia
 *     i przywrócenia dopiero wtedy, gdy same przekraczają limit.
 */
export function mergeAuditEntries(
  newEntries: DedupAuditEntry[],
  existing: DedupAuditEntry[],
  max: number = MAX_AUDIT_ENTRIES,
): DedupAuditEntry[] {
  const keyOf = (e: DedupAuditEntry) => `${e.accountId}|${e.offerId}|${e.timestamp}`;
  const finals = new Set(newEntries.filter((e) => !e.preliminary).map(keyOf));
  const all = [...newEntries, ...existing.filter((e) => !(e.preliminary && finals.has(keyOf(e))))];
  if (all.length <= max) return all;
  const important = all.filter(changesOffer).length;
  let importantLeft = Math.min(important, max);
  let otherLeft = max - importantLeft;
  return all.filter((e) => {
    if (changesOffer(e)) return importantLeft-- > 0;
    return otherLeft-- > 0;
  });
}

/** Dopisuje wpisy do dziennika (najnowsze na początku). */
export async function appendDedupAudit(
  newEntries: DedupAuditEntry[],
): Promise<void> {
  if (newEntries.length === 0) return;
  await withLock(AUDIT_KEY, async () => {
    const data = await readJson<AuditStore>(AUDIT_KEY);
    const entries = Array.isArray(data?.entries) ? data!.entries : [];
    await writeJson(AUDIT_KEY, { entries: mergeAuditEntries(newEntries, entries) });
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
