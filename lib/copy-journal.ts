/**
 * Dziennik ofert utworzonych w zakładce 02 (Kopiowanie) — źródło „ofertator”
 * w checkerze dubli (Etap 3 audytu, decyzja użytkownika 05.11).
 *
 * Zapis jest POMOCNICZY (best-effort): nie rzuca i nie blokuje kopiowania,
 * tylko raportuje wynik (`saved` / `missing`). Działa od wdrożenia — wstecz nie.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";

const KEY = "copy-journal";
/** Ile pisarz dziennika czeka na blokadę przy jednym zapisie (domyślne 8 s to za długo pod koniec żądania). */
const WRITER_LOCK_WAIT_MS = 3_000;
/** Pułap wpisów — najstarsze wypadają pierwsze. */
export const COPY_JOURNAL_MAX = 20_000;

export interface CopyJournalEntry {
  /** Numer nowej oferty. */
  id: string;
  /** Oferta źródłowa i konta. */
  from: string;
  sourceAccountId: string;
  targetAccountId: string;
  at: number;
}

interface Journal {
  entries: CopyJournalEntry[];
}

export async function appendCopyJournal(
  entries: CopyJournalEntry[],
  opts: { waitMs?: number } = {},
): Promise<{ saved: number; missing: number }> {
  if (entries.length === 0) return { saved: 0, missing: 0 };
  try {
    // `strict`: bez blokady NIE zapisujemy — „odczytaj i nadpisz" poza blokadą
    // kasowało wpis dopisany w tym czasie przez drugie żądanie (audyt L35).
    await withLock(
      KEY,
      async () => {
        const journal = (await readJson<Journal>(KEY)) ?? { entries: [] };
        const all = [...journal.entries, ...entries];
        await writeJson(KEY, { entries: all.slice(Math.max(0, all.length - COPY_JOURNAL_MAX)) });
      },
      { strict: true, waitMs: opts.waitMs },
    );
    return { saved: entries.length, missing: 0 };
  } catch (err) {
    console.error("[copy-journal] zapis nieudany", err instanceof Error ? err.message : String(err));
    return { saved: 0, missing: entries.length };
  }
}

/**
 * Pisarz dziennika na czas JEDNEGO żądania kopiowania (audyt H2): każdą utworzoną
 * ofertę zapisuje od razu, a nie po całej paczce — żądanie ucięte na limicie czasu
 * nie zostawia już utworzonych ofert bez śladu. Zapisy idą jeden po drugim (wpisy,
 * które przyszły w trakcie zapisu, lecą następnym razem), nieudany wraca do kolejki
 * i jest ponawiany przy kolejnym wpisie oraz w `finish()`.
 */
export function createCopyJournalWriter(base: { sourceAccountId: string; targetAccountId: string }) {
  let pending: CopyJournalEntry[] = [];
  let saved = 0;
  let chain: Promise<void> = Promise.resolve();
  const flush = async () => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    // Krótkie czekanie na blokadę: zapis jest pomocniczy, a `finish()` nie może dołożyć
    // kilkunastu sekund do żądania bliskiego limitu czasu trasy (nieudany wpis i tak wraca do kolejki).
    const out = await appendCopyJournal(batch, { waitMs: WRITER_LOCK_WAIT_MS });
    if (out.missing > 0) pending = [...batch, ...pending];
    else saved += batch.length;
  };
  return {
    /** Dopisuje utworzoną ofertę; nie rzuca i nie czeka na zapis. */
    add(newOfferId: string, sourceOfferId: string): void {
      pending.push({ id: String(newOfferId), from: sourceOfferId, ...base, at: Date.now() });
      chain = chain.then(flush, flush);
    },
    /** Czeka na zapisy w toku, ponawia zaległe i podaje wynik do pola `journal`. */
    async finish(): Promise<{ saved: number; missing: number }> {
      await chain;
      await flush();
      return { saved, missing: pending.length };
    },
  };
}

/** Numery ofert utworzonych w ofertatorze (pusty zbiór przy błędzie odczytu). */
export async function readCopyJournalIds(): Promise<Set<string>> {
  try {
    const journal = await readJson<Journal>(KEY);
    return new Set((journal?.entries ?? []).map((e) => e.id));
  } catch {
    return new Set();
  }
}
