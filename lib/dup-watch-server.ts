/**
 * Checker dubli na żywo — WARSTWA SERWEROWA (Etap 3 audytu, `docs/DUPLICATES_AUDIT.md`).
 *
 * Krok: (1) przyrost indeksu 09 na każdym gotowym koncie (`syncAccountStep`: dziennik
 * zdarzeń ofert, przy starym kursorze tani przegląd listy), (2) grupy dubli z indeksu
 * — tylko gdy indeks się zmienił, (3) porównanie z zapamiętanym stanem → „Nowe duble”,
 * (4) świeży odczyt nowych ofert (data utworzenia, sygnatura).
 *
 * Z Allegro wyłącznie odczyt. Jeden krok naraz (`tryLock`) — kilka otwartych kart
 * i cron nie dublują pracy. Błąd jednego konta nie zatrzymuje pozostałych.
 */
import { getAllegroConfig } from "@/lib/allegro";
import { readCopyJournalIds } from "@/lib/copy-journal";
import { buildDupAudit, type OfferDetail } from "@/lib/dup-audit";
import { loadIndexRows, readOfferDetails } from "@/lib/dup-audit-server";
import {
  acknowledge,
  attachDetails,
  diffGroups,
  emptyWatchState,
  pendingCount,
  type DupWatchEvent,
  type DupWatchState,
} from "@/lib/dup-watch";
import { readIndexStates } from "@/lib/ean-index-store";
import { syncAccountStep } from "@/lib/ean-index-sync";
import { readJson, tryLock, withLock, writeJson } from "@/lib/storage";
import { listAccounts } from "@/lib/token-store";

const STATE_KEY = "dup-watch.state";
const TICK_LOCK = "dup-watch.tick";
/** Pułap świeżych odczytów nowych ofert na konto w jednym kroku (trasa szczegółów ma ten sam). */
const DETAILS_PER_ACCOUNT = 60;

export interface DupWatchStatus {
  pending: number;
  events: DupWatchEvent[];
  lastTickAt: number | null;
  /** Konto → komunikat błędu z ostatniego kroku (z nazwą konta). */
  accountErrors: Array<{ accountId: string; accountLabel: string; message: string }>;
  /** Krok trwa w innej karcie / w cronie — ten nie był wykonany. */
  busy?: boolean;
  /** Ile nowych zdarzeń dodał ten krok. */
  added?: number;
}

async function readState(): Promise<DupWatchState> {
  const s = await readJson<DupWatchState>(STATE_KEY);
  return s && s.v === 1 ? { ...emptyWatchState(), ...s } : emptyWatchState();
}

function toStatus(state: DupWatchState, labels: Map<string, string>, extra: Partial<DupWatchStatus> = {}): DupWatchStatus {
  return {
    pending: pendingCount(state),
    events: state.events,
    lastTickAt: state.lastTickAt,
    accountErrors: Object.entries(state.accountErrors).map(([accountId, message]) => ({
      accountId,
      accountLabel: labels.get(accountId) ?? accountId,
      message,
    })),
    ...extra,
  };
}

async function accountLabels(): Promise<Map<string, string>> {
  try {
    const accounts = await listAccounts(getAllegroConfig().env);
    return new Map(accounts.map((a) => [a.id, a.label]));
  } catch {
    return new Map();
  }
}

export async function getDupWatchStatus(): Promise<DupWatchStatus> {
  return toStatus(await readState(), await accountLabels());
}

export async function acknowledgeDupWatch(ids: string[] | "all"): Promise<DupWatchStatus> {
  const state = await withLock(STATE_KEY, async () => {
    const next = acknowledge(await readState(), ids);
    await writeJson(STATE_KEY, next);
    return next;
  });
  return toStatus(state, await accountLabels());
}

/**
 * Jeden krok checkera. `sync: false` = bez przyrostu indeksu (cron robi go sam
 * przed krokiem). Budżet dzielony między konta; czego nie zdąży — następny krok.
 */
export async function runDupWatchTick(opts: { budgetMs: number; sync: boolean; source: "tab" | "cron" }): Promise<DupWatchStatus> {
  const started = Date.now();
  const deadline = started + opts.budgetMs;
  const release = await tryLock(TICK_LOCK, opts.budgetMs + 60_000);
  if (!release) return { ...(await getDupWatchStatus()), busy: true };

  try {
    const accounts = await listAccounts(getAllegroConfig().env);
    const labels = new Map(accounts.map((a) => [a.id, a.label]));
    const errors: Record<string, string> = {};
    const synced: Record<string, number> = {};

    // (1) Przyrost indeksu — konta z gotowym indeksem, poza pełną przebudową (ta należy
    // do zakładki 09 i crona). Faza „fetch” po zdarzeniach to zwykły przyrost — idzie.
    if (opts.sync) {
      const states = await readIndexStates(accounts.map((a) => a.id));
      const targets = accounts.filter((_, i) => states[i].fullDoneAt !== null && !states[i].full);
      for (let i = 0; i < targets.length; i++) {
        const left = deadline - Date.now() - 15_000; // zapas na grupy, odczyt nowych ofert i zapis
        if (left < 3_000) break;
        const acc = targets[i];
        try {
          const r = await syncAccountStep(acc.id, { budgetMs: Math.floor(left / (targets.length - i)) });
          synced[acc.label] = r.events + r.fetched;
          if (r.message && !r.busy) errors[acc.id] = r.message;
        } catch (err) {
          errors[acc.id] = err instanceof Error ? err.message : String(err);
        }
      }
    }

    // (2) Grupy — tylko gdy indeks się zmienił (albo konto jeszcze bez punktu startu).
    const { rows, coverage, fingerprint } = await loadIndexRows();
    for (const c of coverage) if (c.error) errors[c.accountId] = c.error;
    const ready = new Set(coverage.filter((c) => c.built && !c.error).map((c) => c.accountId));
    const prev = await readState();
    const needsBaseline = [...ready].some((id) => !prev.baselined.includes(id));
    let added: DupWatchEvent[] = [];
    let next: DupWatchState = { ...prev, lastTickAt: Date.now(), accountErrors: errors };

    if (fingerprint !== prev.indexFingerprint || needsBaseline) {
      const groups = buildDupAudit(rows).groups;
      const diff = diffGroups(prev, groups, Date.now(), await readCopyJournalIds(), ready);
      added = diff.added;

      // (4) Daty utworzenia i sygnatury nowych dubli (best-effort, w budżecie).
      if (added.length > 0) {
        const byAccount = new Map<string, Set<string>>();
        for (const e of added) {
          const set = byAccount.get(e.accountId) ?? new Set<string>();
          for (const o of e.offers) if (set.size < DETAILS_PER_ACCOUNT) set.add(o.id);
          byAccount.set(e.accountId, set);
        }
        const details = new Map<string, OfferDetail>();
        for (const [accountId, ids] of byAccount) {
          const left = deadline - Date.now() - 3_000;
          if (left < 2_000) break;
          const r = await readOfferDetails(accountId, [...ids], left);
          for (const d of r.details) details.set(d.id, d);
        }
        const enriched = new Map(attachDetails(added, details).map((e) => [e.id, e]));
        added = added.map((e) => enriched.get(e.id) ?? e);
        diff.state.events = diff.state.events.map((e) => enriched.get(e.id) ?? e);
      }
      next = { ...diff.state, indexFingerprint: fingerprint, lastTickAt: Date.now(), accountErrors: errors };
    }

    // Zapis pod blokadą stanu: przejrzenia zrobione w trakcie kroku nie mogą przepaść.
    const saved = await withLock(STATE_KEY, async () => {
      const latest = await readState();
      const ackedNow = new Set(latest.events.filter((e) => e.acknowledged).map((e) => e.id));
      const merged = { ...next, events: next.events.map((e) => (ackedNow.has(e.id) ? { ...e, acknowledged: true } : e)) };
      await writeJson(STATE_KEY, merged);
      return merged;
    });

    console.log(
      "[dup-watch] krok",
      JSON.stringify({
        zrodlo: opts.source,
        ms: Date.now() - started,
        przyrost: synced,
        przeliczono: fingerprint !== prev.indexFingerprint || needsBaseline,
        nowe: added.map((e) => ({ konto: e.accountLabel, rodzaj: e.kind, nowe: e.newOfferIds, zrodlo: e.source })),
        oczekujace: pendingCount(saved),
        bledy: Object.fromEntries(Object.entries(errors).map(([id, m]) => [labels.get(id) ?? id, m])),
      }),
    );
    return toStatus(saved, labels, { added: added.length });
  } finally {
    await release();
  }
}
