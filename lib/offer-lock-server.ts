/**
 * Blokada zamkniętych ofert (06) — WARSTWA SERWEROWA. Logika: `lib/offer-lock.ts`.
 *
 * Magazyn:
 *  - `offer-lock.{konto}` — rejestr zablokowanych ofert konta (bez „:” — lokalnie klucz = nazwa pliku w `.data/`;
 *    zapisy pod `withLock("offer-lock.{konto}")`, blokady mają w magazynie osobną przestrzeń),
 *  - `offer-lock-events` — zdarzenia wszystkich kont (ostatnie 500, powroty ofert wypadają ostatnie),
 *  - `offer-lock-watch.state` — podsumowanie ostatniego pełnego przebiegu strażnika.
 *
 * Strażnik (`runLockWatch`): jeden przebieg naraz (`tryLock`), konto po koncie; czyta status
 * zablokowanych ofert paczkami po 50 (`GET /sale/offers?offer.id=…`, BEZ filtra statusu, żeby
 * Allegro oddało też zakończone), każdą wystawioną (ACTIVE / ACTIVATING) od razu zamyka (END),
 * potwierdza zamknięcie odczytem i wyłącza jej wznawianie Allegro. Błąd jednego konta nie
 * zatrzymuje pozostałych. Oferta nieobecna w odpowiedzi = stan nieznany — nic z nią nie robimy.
 */
import {
  AllegroError,
  allegroFetchForAccount,
  changeOffersPublicationDetailed,
  getAllegroConfig,
  readAllegroError,
  setOffersRepublish,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { listDedupAudit } from "@/lib/dedup-store";
import {
  addLocks,
  applyChecks,
  applyReEnds,
  classifyReEnd,
  emptyLockState,
  journalCandidates,
  lockEventsFor,
  mergeLockEvents,
  normalizeLockState,
  pickToCheck,
  removeLocks,
  splitLocked,
  summarizeLockState,
  type LockCheckUpdate,
  type LockJournalCandidate,
  type LockPreviewOffer,
  type LockReEndUpdate,
  type OfferLockEvent,
  type OfferLockItem,
  type OfferLockReEndResult,
  type OfferLockRow,
  type OfferLockSource,
  type OfferLockState,
} from "@/lib/offer-lock";
import { isPublishedStatus } from "@/lib/publication-outcome";
import { readJson, tryLock, withLock, writeJson } from "@/lib/storage";
import { listAccounts } from "@/lib/token-store";

const EVENTS_KEY = "offer-lock-events";
const WATCH_KEY = "offer-lock-watch.state";
const WATCH_LOCK = "offer-lock-watch";
const lockKey = (accountId: string) => `offer-lock.${accountId}`;
const lockMutex = (accountId: string) => `offer-lock.${accountId}`;

/** Ile ID w jednym odczycie listy (adres z powtarzanym `offer.id` nie może być za długi). */
const READ_BATCH = 50;
/** Ile paczek odczytu leci naraz. */
const READ_CONCURRENCY = 3;
/** Limit czasu jednego odczytu listy. */
const READ_TIMEOUT_MS = 15_000;
/** Pułap ofert sprawdzanych na konto w jednym przebiegu (reszta — najdawniej sprawdzane — w kolejnym). */
export const LOCK_WATCH_MAX_PER_ACCOUNT = 2000;
/** Paczka polecenia END (limit Allegro na polecenie grupowe). */
const END_CHUNK = 1000;
/** Przerwy przed odczytami kontrolnymi po END (pierwszy zawsze, kolejne w budżecie). */
const VERIFY_DELAYS_MS = [1500, 2500, 4000, 6000];
/** Zapas budżetu na zamknięcie, odczyt kontrolny i zapis po odczytach statusu. */
const RESERVE_MS = 8_000;
/** Minimalny czas na wyłączenie wznawiania, nawet gdy budżet odczytów się skończył. */
const REPUBLISH_MIN_BUDGET_MS = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---- Rejestr ----------------------------------------------------------------

export async function getLockState(accountId: string): Promise<OfferLockState> {
  return normalizeLockState(await readJson<OfferLockState>(lockKey(accountId)));
}

export async function getLockedIds(accountId: string): Promise<Set<string>> {
  return new Set(Object.keys((await getLockState(accountId)).offers));
}

/**
 * Zmiana rejestru pod blokadą konta. `strict`: przy zajętej blokadzie błąd zamiast zapisu bez
 * niej — kolizja „odczytaj i nadpisz” zgubiłaby wpis blokady.
 */
async function mutateLockState<T>(
  accountId: string,
  fn: (state: OfferLockState) => { state: OfferLockState; out: T },
): Promise<T> {
  return withLock(
    lockMutex(accountId),
    async () => {
      const { state, out } = fn(await getLockState(accountId));
      await writeJson(lockKey(accountId), state);
      return out;
    },
    { strict: true },
  );
}

export async function listLockEvents(limit = 50, accountId?: string): Promise<OfferLockEvent[]> {
  const raw = await readJson<{ events?: OfferLockEvent[] }>(EVENTS_KEY);
  const events = Array.isArray(raw?.events) ? raw!.events : [];
  const filtered = accountId ? events.filter((e) => e.accountId === accountId) : events;
  return filtered.slice(0, Math.max(0, limit));
}

/** Dopisuje zdarzenia. Best-effort: nigdy nie rzuca (zdarzenie nie może przerwać operacji). */
export async function appendLockEvents(events: OfferLockEvent[]): Promise<boolean> {
  if (events.length === 0) return true;
  try {
    await withLock(
      EVENTS_KEY,
      async () => {
        const raw = await readJson<{ events?: OfferLockEvent[] }>(EVENTS_KEY);
        const existing = Array.isArray(raw?.events) ? raw!.events : [];
        await writeJson(EVENTS_KEY, { events: mergeLockEvents(events, existing) });
      },
      { strict: true },
    );
    return true;
  } catch (err) {
    console.error("[offer-lock] zdarzenia nie zapisały się", errMsg(err));
    return false;
  }
}

const SOURCE_LABEL: Record<OfferLockSource, string> = {
  dedup: "zamknięte w 06",
  manual: "dodane ręcznie",
  journal: "z dziennika 06",
};

/**
 * Dodaje oferty do blokady (`source`: „dedup” — zamknięcie w 06, „manual”, „journal”).
 * Rzuca przy awarii magazynu — wywołujący decyduje, co dalej.
 */
export async function lockOffers(
  accountId: string,
  items: OfferLockItem[],
  source: OfferLockSource,
): Promise<{ added: string[]; already: string[]; invalid: string[] }> {
  const now = Date.now();
  const out = await mutateLockState(accountId, (state) => {
    const r = addLocks(state, items, source, now);
    return { state: r.state, out: { added: r.added, already: r.already, invalid: r.invalid } };
  });
  await appendLockEvents(lockEventsFor("LOCK", accountId, out.added, now, SOURCE_LABEL[source]));
  return out;
}

/** Zdejmuje blokadę (świadoma decyzja człowieka — trasa wymaga wpisania słowa). Rzuca przy awarii magazynu. */
export async function unlockOffers(
  accountId: string,
  offerIds: string[],
): Promise<{ removed: string[]; missing: string[] }> {
  const now = Date.now();
  const out = await mutateLockState(accountId, (state) => {
    const r = removeLocks(state, offerIds);
    return { state: r.state, out: { removed: r.removed, missing: r.missing } };
  });
  await appendLockEvents(lockEventsFor("UNLOCK", accountId, out.removed, now, "zdjęte ręcznie"));
  return out;
}

/**
 * Strażnik aktywacji (03, 06): dzieli listę na dozwolone i zablokowane. Odczyt rejestru RZUCA
 * przy awarii magazynu — wywołujący odmawia wtedy aktywacji (bezpieczniej niż przepuścić).
 * `record: true` dopisuje zdarzenia odmowy (dla realnych prób, nie trybu próbnego).
 */
export async function guardActivation(
  accountId: string,
  offerIds: string[],
  opts: { record: boolean; where: string },
): Promise<{ allowed: string[]; blocked: string[] }> {
  const locked = await getLockedIds(accountId);
  const split = splitLocked(locked, offerIds);
  if (opts.record && split.blocked.length > 0) {
    await appendLockEvents(lockEventsFor("BLOCKED_ACTIVATE", accountId, split.blocked, Date.now(), opts.where));
    console.log("[offer-lock] odmowa aktywacji", JSON.stringify({ konto: accountId, gdzie: opts.where, oferty: split.blocked.slice(0, 50), ile: split.blocked.length }));
  }
  return split;
}

/** Oferty zamknięte wcześniej w 06 (dziennik decyzji), jeszcze niezablokowane. */
export async function listJournalCandidates(accountId: string): Promise<LockJournalCandidate[]> {
  const [entries, locked] = await Promise.all([listDedupAudit(accountId), getLockedIds(accountId)]);
  return journalCandidates(entries, { accountId, locked });
}

// ---- Odczyt statusów ----------------------------------------------------------

export interface LockStatusRead {
  /** ID → status (i tytuł) z odpowiedzi. */
  statuses: Map<string, { status: string; name?: string }>;
  /** ID z paczek, które Allegro oddało (obecne lub nie w odpowiedzi) — „sprawdzone”. */
  answered: Set<string>;
  /** ID z paczek nieodczytanych (błąd, brak czasu). */
  failed: string[];
  error?: string;
}

/**
 * Status ofert z listy (`GET /sale/offers?offer.id=…`, bez filtra statusu). Nigdy nie rzuca.
 * 401/403/brak konta przerywa odczyt konta (kolejne paczki nie mają sensu).
 */
export async function readLockStatuses(
  accountId: string,
  offerIds: string[],
  deadline: number,
): Promise<LockStatusRead> {
  const out: LockStatusRead = { statuses: new Map(), answered: new Set(), failed: [] };
  const batches: string[][] = [];
  for (let i = 0; i < offerIds.length; i += READ_BATCH) batches.push(offerIds.slice(i, i + READ_BATCH));
  let stop = false;
  await runWithConcurrency(batches, READ_CONCURRENCY, async (batch) => {
    // Brak czasu to nie błąd: oferty zostają najdawniej sprawdzonymi i idą pierwsze w kolejnym przebiegu.
    if (stop || Date.now() > deadline) {
      out.failed.push(...batch);
      return;
    }
    try {
      const params = new URLSearchParams();
      params.set("limit", String(batch.length));
      for (const id of batch) params.append("offer.id", id);
      const res = await allegroFetchForAccount(
        accountId,
        `/sale/offers?${params.toString()}`,
        { method: "GET", cache: "no-store" },
        READ_TIMEOUT_MS,
      );
      if (!res.ok) {
        out.failed.push(...batch);
        out.error = `HTTP ${res.status}: ${await readAllegroError(res)}`;
        if (res.status === 401 || res.status === 403 || res.status === 429) stop = true;
        return;
      }
      const data = (await res.json()) as { offers?: unknown };
      const rows = Array.isArray(data?.offers) ? (data.offers as unknown[]) : [];
      for (const row of rows) {
        const o = row as { id?: unknown; name?: unknown; publication?: { status?: unknown } };
        const id = String(o?.id ?? "").trim();
        const status = String(o?.publication?.status ?? "").trim().toUpperCase();
        if (!id || !status) continue;
        out.statuses.set(id, { status, ...(typeof o.name === "string" && o.name ? { name: o.name } : {}) });
      }
      for (const id of batch) out.answered.add(id);
    } catch (err) {
      out.failed.push(...batch);
      out.error = errMsg(err);
      // Brak konta / nieudane odświeżenie tokenu — kolejne paczki skończą się tak samo.
      if (err instanceof AllegroError) stop = true;
    }
  });
  return out;
}

// ---- Strażnik -----------------------------------------------------------------

export type LockWatchSource = "tab" | "cron" | "manual";

export interface LockWatchAccountSummary {
  label: string;
  /** Ile ofert konta jest zablokowanych. */
  locked: number;
  /** Ile odczytano w tym przebiegu (także „nieznane”). */
  checked: number;
  /** Allegro nie oddało oferty — stan nieznany, nic nie zrobiono. */
  unknown: number;
  /** Ile było wystawionych (wróciły). */
  active: number;
  reEnded: number;
  confirmed: number;
  pending: number;
  failed: number;
  /** Nie sprawdzone w tym przebiegu (pułap, budżet, błąd) — następny przebieg zaczyna od nich. */
  notChecked: number;
  republishOff?: { done: number; failed: number; notTried: number };
  error?: string;
}

export interface LockWatchState {
  lastRunAt: number | null;
  source: LockWatchSource | null;
  ms?: number;
  accounts: Record<string, LockWatchAccountSummary>;
}

export interface LockWatchOfferOutcome {
  accountId: string;
  offerId: string;
  /** Status przed działaniem strażnika; `null` = nieznany. */
  status: string | null;
  action: "NONE" | "UNKNOWN" | "NOT_CHECKED" | "NOT_LOCKED" | "RE_ENDED";
  result?: OfferLockReEndResult;
  statusAfter?: string | null;
  message?: string;
}

export interface LockWatchResult {
  /** Inny przebieg trwa — ten nie był wykonany. */
  busy: boolean;
  /** Stan ostatniego PEŁNEGO przebiegu (przebieg celowany go nie nadpisuje). */
  watch: LockWatchState;
  /** Podsumowanie tego przebiegu. */
  run?: LockWatchState;
  /** Wynik per oferta: przy przebiegu celowanym — każda wskazana; inaczej — tylko zamykane. */
  offers: LockWatchOfferOutcome[];
}

export interface LockWatchOptions {
  budgetMs: number;
  source: LockWatchSource;
  /** Tylko to konto. */
  accountId?: string;
  /** Tylko te oferty (wymaga `accountId`); przebieg „celowany” nie nadpisuje stanu strażnika. */
  offerIds?: string[];
  /** Ile czekać na zwolnienie blokady przebiegu, gdy inny trwa (domyślnie 0 = od razu `busy`). */
  waitMs?: number;
}

function emptyWatchState(): LockWatchState {
  return { lastRunAt: null, source: null, accounts: {} };
}

export async function getWatchState(): Promise<LockWatchState> {
  const raw = await readJson<LockWatchState>(WATCH_KEY);
  if (!raw || typeof raw !== "object") return emptyWatchState();
  return {
    lastRunAt: typeof raw.lastRunAt === "number" ? raw.lastRunAt : null,
    source: raw.source ?? null,
    ...(typeof raw.ms === "number" ? { ms: raw.ms } : {}),
    accounts: raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {},
  };
}

async function acquireWatchLock(ttlMs: number, waitMs: number): Promise<(() => Promise<void>) | null> {
  const until = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const release = await tryLock(WATCH_LOCK, ttlMs);
    if (release) return release;
    if (Date.now() + 2000 > until) return null;
    await sleep(2000);
  }
}

function blankSummary(label: string, locked: number): LockWatchAccountSummary {
  return { label, locked, checked: 0, unknown: 0, active: 0, reEnded: 0, confirmed: 0, pending: 0, failed: 0, notChecked: 0 };
}

/** Jedno konto: odczyt → zamknięcie wystawionych → odczyt kontrolny → wznawianie → zapis. */
async function watchAccount(
  accountId: string,
  label: string,
  state: OfferLockState,
  opts: { offerIds?: string[]; readDeadline: number; finalDeadline: number },
): Promise<{ summary: LockWatchAccountSummary; offers: LockWatchOfferOutcome[]; events: OfferLockEvent[] }> {
  const summary = blankSummary(label, Object.keys(state.offers).length);
  const outcomes = new Map<string, LockWatchOfferOutcome>();
  const events: OfferLockEvent[] = [];
  const now = () => Date.now();

  let ids: string[];
  if (opts.offerIds) {
    const split = splitLocked(new Set(Object.keys(state.offers)), opts.offerIds);
    for (const id of split.allowed) outcomes.set(id, { accountId, offerId: id, status: null, action: "NOT_LOCKED" });
    ids = split.blocked;
  } else {
    ids = pickToCheck(state, LOCK_WATCH_MAX_PER_ACCOUNT, now());
  }
  summary.notChecked = summary.locked - ids.length;
  if (ids.length === 0) return { summary, offers: [...outcomes.values()], events };

  // 1) Odczyt statusów.
  const read = await readLockStatuses(accountId, ids, opts.readDeadline);
  const checks: LockCheckUpdate[] = [];
  const active: string[] = [];
  for (const id of ids) {
    if (!read.answered.has(id)) {
      outcomes.set(id, {
        accountId,
        offerId: id,
        status: null,
        action: "NOT_CHECKED",
        message: read.error ? `Odczyt nieudany: ${read.error}` : "Nie zdążono odczytać w tym przebiegu — sprawdzi kolejny.",
      });
      continue;
    }
    const s = read.statuses.get(id);
    checks.push({ offerId: id, status: s?.status ?? null, name: s?.name });
    if (!s) {
      summary.unknown++;
      outcomes.set(id, { accountId, offerId: id, status: null, action: "UNKNOWN", message: "Allegro nie oddało oferty w odpowiedzi — stan nieznany, nic nie zrobiono." });
      continue;
    }
    if (isPublishedStatus(s.status)) active.push(id);
    else outcomes.set(id, { accountId, offerId: id, status: s.status, action: "NONE" });
  }
  summary.checked = checks.length;
  summary.notChecked += ids.length - checks.length;
  if (read.error) summary.error = read.error;
  summary.active = active.length;

  // 2) Zamknięcie wystawionych — jedno polecenie na konto (paczki po 1000).
  const reEnds: LockReEndUpdate[] = [];
  if (active.length > 0) {
    for (const id of active) {
      events.push({ at: now(), accountId, offerId: id, kind: "REACTIVATED", detail: `status ${read.statuses.get(id)?.status ?? "?"}` });
    }
    const tasks = new Map<string, { status?: string; message?: string }>();
    let commandError: string | undefined;
    for (let i = 0; i < active.length; i += END_CHUNK) {
      const chunk = active.slice(i, i + END_CHUNK);
      try {
        const r = await changeOffersPublicationDetailed(accountId, chunk, "END");
        for (const [id, t] of r.tasks) tasks.set(id, { status: t.status, message: t.message });
      } catch (err) {
        // Wyjątek polecenia = stan NIEZNANY (mogło dojść) — rozstrzyga odczyt.
        commandError = errMsg(err);
        console.error("[offer-lock] polecenie END przerwane błędem — stan ustalam odczytem", commandError);
      }
    }

    // 3) Odczyt kontrolny: pierwszy zawsze, kolejne w budżecie.
    const after = new Map<string, string | null>();
    let unclear = [...active];
    for (let i = 0; i < VERIFY_DELAYS_MS.length && unclear.length > 0; i++) {
      const wait = VERIFY_DELAYS_MS[i];
      if (i > 0 && now() + wait >= opts.finalDeadline) break;
      await sleep(wait);
      const v = await readLockStatuses(accountId, unclear, Number.POSITIVE_INFINITY);
      const still: string[] = [];
      for (const id of unclear) {
        const st = v.statuses.get(id)?.status ?? null;
        if (st !== null || !after.has(id)) after.set(id, st);
        if (st === null || isPublishedStatus(st)) still.push(id);
      }
      unclear = still;
    }

    // 4) Wynik per oferta — „potwierdzone” tylko z odczytu.
    for (const id of active) {
      const t = tasks.get(id);
      const statusAfter = after.get(id) ?? null;
      const c = classifyReEnd({ statusAfter, taskStatus: t?.status ?? null, taskMessage: t?.message, commandError });
      reEnds.push({ offerId: id, result: c.result, statusAfter });
      summary.reEnded++;
      if (c.result === "CONFIRMED") summary.confirmed++;
      else if (c.result === "PENDING") summary.pending++;
      else summary.failed++;
      outcomes.set(id, {
        accountId,
        offerId: id,
        status: read.statuses.get(id)?.status ?? null,
        action: "RE_ENDED",
        result: c.result,
        statusAfter,
        message: c.message,
      });
    }

    // 5) Wznawianie Allegro wyłączone na każdej zamykanej ofercie (best-effort).
    const rep = await setOffersRepublish(
      accountId,
      active,
      false,
      Math.max(REPUBLISH_MIN_BUDGET_MS, opts.finalDeadline - now()),
    );
    summary.republishOff = { done: rep.done.length, failed: rep.failed.length, notTried: rep.notTried.length };
    const repFailed = new Map(rep.failed.map((f) => [f.offerId, f.message]));
    const repNotTried = new Set(rep.notTried);
    for (const u of reEnds) {
      const o = outcomes.get(u.offerId)!;
      const repNote = repFailed.has(u.offerId)
        ? ` Wznawiania Allegro nie udało się wyłączyć: ${repFailed.get(u.offerId)}`
        : repNotTried.has(u.offerId)
          ? " Wyłączenia wznawiania Allegro nie podjęto (limit czasu)."
          : " Wznawianie Allegro wyłączone.";
      o.message = `${o.message ?? ""}${repNote}`;
      const kind = u.result === "CONFIRMED" ? "RE_END_CONFIRMED" : u.result === "PENDING" ? "RE_END_PENDING" : "RE_END_FAILED";
      events.push({ at: now(), accountId, offerId: u.offerId, kind, detail: o.message.trim() });
    }
  }

  // 6) Zapis do rejestru — pod blokadą konta, na NAJNOWSZYM stanie (blokady dodane w trakcie zostają).
  // Błąd zapisu nie gubi raportu ani zdarzeń (zamknięcie już poszło do Allegro).
  const at = now();
  try {
    await mutateLockState(accountId, (latest) => ({
      state: applyReEnds(applyChecks(latest, checks, at), reEnds, at),
      out: null,
    }));
  } catch (err) {
    summary.error = `${summary.error ? `${summary.error}; ` : ""}zapis rejestru blokady nie powiódł się (${errMsg(err)})`;
  }

  return { summary, offers: [...outcomes.values()], events };
}

/**
 * Przebieg strażnika. Jeden naraz: przy trwającym innym zwraca `busy` (po `waitMs` czekania).
 * Budżet dzielony między konta z blokadami; zamknięcie i odczyt kontrolny idą nawet po
 * wyczerpaniu budżetu odczytów (to sedno blokady), wznawianie — co najmniej 10 s.
 */
export async function runLockWatch(opts: LockWatchOptions): Promise<LockWatchResult> {
  const targeted = Array.isArray(opts.offerIds);
  const release = await acquireWatchLock(opts.budgetMs + 120_000, opts.waitMs ?? 0);
  if (!release) return { busy: true, watch: await getWatchState(), offers: [] };
  // Budżet liczony od zajęcia blokady (czekanie na inny przebieg go nie zjada).
  const started = Date.now();
  const deadline = started + opts.budgetMs;

  try {
    let labels = new Map<string, string>();
    let accountIds: string[] = [];
    try {
      const accounts = await listAccounts(getAllegroConfig().env);
      labels = new Map(accounts.map((a) => [a.id, a.label]));
      accountIds = accounts.map((a) => a.id);
    } catch (err) {
      console.error("[offer-lock] lista kont niedostępna", errMsg(err));
    }
    if (opts.accountId) accountIds = [opts.accountId];

    const run: LockWatchState = { lastRunAt: started, source: opts.source, accounts: {} };
    const offers: LockWatchOfferOutcome[] = [];
    const events: OfferLockEvent[] = [];

    // Konta z blokadami (stan czytany per konto; błąd magazynu jednego konta nie zatrzymuje reszty).
    const work: Array<{ accountId: string; state: OfferLockState }> = [];
    for (const accountId of accountIds) {
      try {
        const state = await getLockState(accountId);
        if (Object.keys(state.offers).length > 0 || targeted) work.push({ accountId, state });
      } catch (err) {
        run.accounts[accountId] = { ...blankSummary(labels.get(accountId) ?? accountId, 0), error: errMsg(err) };
      }
    }

    for (let i = 0; i < work.length; i++) {
      const { accountId, state } = work[i];
      const label = labels.get(accountId) ?? accountId;
      const share = Math.max(0, Math.floor((deadline - Date.now() - RESERVE_MS) / (work.length - i)));
      try {
        const r = await watchAccount(accountId, label, state, {
          offerIds: targeted ? opts.offerIds : undefined,
          readDeadline: targeted ? deadline : Date.now() + share,
          finalDeadline: deadline,
        });
        run.accounts[accountId] = r.summary;
        events.push(...r.events);
        offers.push(...(targeted ? r.offers : r.offers.filter((o) => o.action === "RE_ENDED")));
      } catch (err) {
        run.accounts[accountId] = {
          ...blankSummary(label, Object.keys(state.offers).length),
          notChecked: Object.keys(state.offers).length,
          error: errMsg(err),
        };
      }
    }
    run.ms = Date.now() - started;

    await appendLockEvents(events);
    let watch = await getWatchState().catch(() => emptyWatchState());
    if (!targeted) {
      try {
        await writeJson(WATCH_KEY, run);
        watch = run;
      } catch (err) {
        console.error("[offer-lock] stan strażnika nie zapisał się", errMsg(err));
      }
    }

    const reEnded = offers.filter((o) => o.action === "RE_ENDED");
    console.log(
      "[offer-lock] krok",
      JSON.stringify({
        zrodlo: opts.source,
        celowany: targeted,
        ms: run.ms,
        konta: Object.fromEntries(
          Object.values(run.accounts).map((a) => [
            a.label,
            { zablokowane: a.locked, sprawdzone: a.checked, nieznane: a.unknown, aktywne: a.active, zamkniete: a.reEnded, potwierdzone: a.confirmed, wToku: a.pending, nieudane: a.failed, niesprawdzone: a.notChecked, wznawianie: a.republishOff, blad: a.error },
          ]),
        ),
        ponownieZamkniete: reEnded.slice(0, 50).map((o) => ({ konto: labels.get(o.accountId) ?? o.accountId, oferta: o.offerId, wynik: o.result })),
      }),
    );
    return { busy: false, watch, run, offers };
  } finally {
    await release();
  }
}

// ---- Odpowiedzi tras (typy dla panelu) -------------------------------------------

export interface OfferLockAccountRow {
  accountId: string;
  label: string;
  locked: number;
  reEndsTotal: number;
  lastReEndAt?: number;
}

/** `GET /api/offer-lock/status`. */
export interface OfferLockStatusResponse {
  accounts: OfferLockAccountRow[];
  accountId: string | null;
  /** Wpisy konta od najnowszej blokady (po filtrze `q`), najwyżej `limit`. */
  entries: OfferLockRow[];
  /** Ile wpisów pasuje do filtra (całość, nie tylko zwrócone). */
  total: number;
  /** Ile ofert konta jest zablokowanych (bez filtra). */
  locked: number;
  events: OfferLockEvent[];
  watch: LockWatchState;
}

/** `POST /api/offer-lock/tick` — `skipped`: poprzedni pełny przebieg był < 9 min temu (bez `force`). */
export type OfferLockTickResponse = LockWatchResult & { skipped: boolean };

/** `POST /api/offer-lock/lock` w trybie próbnym. */
export interface OfferLockPreviewResponse {
  dryRun: true;
  accountId: string;
  requested: number;
  active: LockPreviewOffer[];
  ended: LockPreviewOffer[];
  unknown: LockPreviewOffer[];
  alreadyLocked: string[];
  readError?: string;
  message: string;
}

/** `POST /api/offer-lock/lock` z `dryRun: false`. */
export interface OfferLockApplyResponse {
  dryRun: false;
  accountId: string;
  added: string[];
  already: string[];
  /** Strażnik uruchomiony od razu dla tych ofert (`busy` — inny przebieg trwał). */
  watch: { busy: boolean; offers: LockWatchOfferOutcome[]; summary?: LockWatchAccountSummary };
  message: string;
}

/** `POST /api/offer-lock/unlock`. */
export interface OfferUnlockResponse {
  dryRun: boolean;
  accountId: string;
  /** Podgląd: zablokowane / niezablokowane; zapis: zdjęte / brak w blokadzie. */
  removed: string[];
  missing: string[];
  message: string;
}

/** `GET /api/offer-lock/journal-candidates`. */
export interface OfferLockCandidatesResponse {
  accountId: string;
  candidates: LockJournalCandidate[];
}

/** Podsumowanie wszystkich kont (lista w panelu). Błąd odczytu konta → zera. */
export async function listLockAccounts(): Promise<
  Array<{ accountId: string; label: string; locked: number; reEndsTotal: number; lastReEndAt?: number }>
> {
  const accounts = await listAccounts(getAllegroConfig().env);
  return Promise.all(
    accounts.map(async (a) => {
      try {
        return { accountId: a.id, label: a.label, ...summarizeLockState(await getLockState(a.id)) };
      } catch {
        return { accountId: a.id, label: a.label, ...summarizeLockState(emptyLockState()) };
      }
    }),
  );
}
