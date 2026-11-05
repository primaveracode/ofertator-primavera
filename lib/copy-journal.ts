/**
 * Dziennik ofert utworzonych w zakładce 02 (Kopiowanie) — źródło „ofertator”
 * w checkerze dubli (Etap 3 audytu, decyzja użytkownika 05.11).
 *
 * Zapis jest POMOCNICZY (best-effort): nie rzuca i nie blokuje kopiowania,
 * tylko raportuje wynik (`saved` / `missing`). Działa od wdrożenia — wstecz nie.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";

const KEY = "copy-journal";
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

export async function appendCopyJournal(entries: CopyJournalEntry[]): Promise<{ saved: number; missing: number }> {
  if (entries.length === 0) return { saved: 0, missing: 0 };
  try {
    await withLock(KEY, async () => {
      const journal = (await readJson<Journal>(KEY)) ?? { entries: [] };
      const all = [...journal.entries, ...entries];
      await writeJson(KEY, { entries: all.slice(Math.max(0, all.length - COPY_JOURNAL_MAX)) });
    });
    return { saved: entries.length, missing: 0 };
  } catch (err) {
    console.error("[copy-journal] zapis nieudany", err instanceof Error ? err.message : String(err));
    return { saved: 0, missing: entries.length };
  }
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
