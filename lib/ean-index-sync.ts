/**
 * Synchronizacja indeksu „Zmiany zdjęć po EAN" — WARSTWA SERWEROWA, TYLKO ODCZYT
 * z Allegro (zapisuje wyłącznie do własnego magazynu).
 *
 * Jeden KROK = tyle pracy, ile zmieści się w budżecie czasu; postęp jest
 * zapisywany, więc kolejny krok (z przeglądarki albo z crona) kontynuuje.
 * Fazy konta:
 *   new   → list   przegląd listy ofert (`GET /sale/offers`, po 1000) → porównanie z indeksem
 *   list  → fetch  pełny odczyt ofert z kolejki (`GET /sale/product-offers/{id}`, równolegle)
 *   fetch → idle   kolejka pusta
 *   idle           przyrost: zdarzenia `GET /sale/offer-events` (okno 24 h) + raz na dobę
 *                  rolowane odświeżenie najstarszych rekordów; kursor starszy niż ~23 h
 *                  = ponowny przegląd listy (zdarzenia mogły przepaść)
 *
 * Dlaczego tak: Allegro nie ma wyszukiwania ofert po EAN, zdarzenia żyją 24 h
 * i obejmują tylko oferty ACTIVE/ACTIVATING, a projekt jest na planie Vercel
 * Hobby (cron raz na dobę). Szczegóły: docs/EAN_PHOTO_UPDATE.md §2.3, §4.6.
 */
import {
  AllegroError,
  allegroFetchForAccount,
  getAllegroConfig,
  listOffersForAccount,
  readAllegroError,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  INDEXED_STATUSES,
  diffListing,
  extractIndexRecord,
  isIndexedStatus,
  mergeQueue,
  offersFromEvents,
  parseOfferEvents,
  pickStale,
  pickUncheckedRepublish,
  type EanIndexRecord,
  type ListingItem,
} from "@/lib/ean-index";
import {
  applyIndexChanges,
  clearListPages,
  readAccountRows,
  readIndexState,
  readListPages,
  writeIndexState,
  writeListPage,
  type EanIndexState,
} from "@/lib/ean-index-store";
import { tryLock } from "@/lib/storage";
import { listAccounts } from "@/lib/token-store";

/**
 * Równoległość pełnych odczytów. 12, a nie 6 jak w Duplikatach: budowa indeksu
 * to jedyne masowe zadanie, a limit Allegro (9000/min na aplikację) zostawia
 * duży zapas; 429 i tak jest ponawiane z `Retry-After`.
 */
export const EAN_SYNC_CONCURRENCY = 12;
/** Ile ofert czytamy w jednej porcji. */
const FETCH_BATCH = 48;
/**
 * Zmiany zapisujemy do magazynu HURTEM — co tyle ofert albo co tyle ms (i na
 * końcu kroku). Zapis po każdej porcji był główną przyczyną powolnej budowy
 * (09.10: ~100 zapytań do Upstash na 24 oferty).
 */
const FLUSH_EVERY_OFFERS = 400;
const FLUSH_EVERY_MS = 8_000;
const LIST_PAGE = 1000;
const EVENTS_PAGE = 1000;
/** Ile stron zdarzeń najwyżej w jednym kroku. */
const MAX_EVENT_PAGES = 50;
/** Kursor zdarzeń starszy niż to = zdarzenia mogły przepaść (Allegro trzyma 24 h). */
export const EVENTS_STALE_MS = 23 * 3600 * 1000;
/** Rolowane odświeżanie: raz na tyle, rekordy starsze niż REFRESH_MAX_AGE_MS, maks. REFRESH_LIMIT. */
const REFRESH_EVERY_MS = 20 * 3600 * 1000;
const REFRESH_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const REFRESH_LIMIT = 2500;
/** Po tylu nieudanych odczytach oferta wypada z kolejki (z wpisem błędu). */
const MAX_FAILURES = 3;

export interface SyncStepResult {
  accountId: string;
  busy: boolean;
  phase: EanIndexState["phase"];
  full: boolean;
  count: number;
  queue: number;
  listTotal: number | null;
  fullDoneAt: number | null;
  eventsAt: number | null;
  lastStepAt: number | null;
  /** Indeks jest zbudowany i nic nie czeka w kolejce. */
  done: boolean;
  fetched: number;
  removed: number;
  listed: number;
  events: number;
  failed: number;
  /** Ile ofert bez sprawdzonego wznawiania dopisano do kolejki (`checkRepublish`). */
  unchecked: number;
  message?: string;
}

function summary(state: EanIndexState, extra: Partial<SyncStepResult>): SyncStepResult {
  return {
    accountId: state.accountId,
    busy: false,
    phase: state.phase,
    full: state.full,
    count: state.count,
    queue: state.queue.length,
    listTotal: state.listTotal,
    fullDoneAt: state.fullDoneAt,
    eventsAt: state.eventsAt,
    lastStepAt: state.lastStepAt,
    done: state.phase === "idle" && state.queue.length === 0 && state.fullDoneAt !== null,
    fetched: 0,
    removed: 0,
    listed: 0,
    events: 0,
    failed: 0,
    unchecked: 0,
    ...extra,
  };
}

/**
 * Czyta zdarzenia od kursora do końca (albo do limitu stron / czasu).
 * Bez kursora zaczyna od najstarszego zdarzenia w oknie 24 h.
 */
async function readEvents(
  accountId: string,
  from: string | null,
  deadline: number,
): Promise<{ offerIds: string[]; lastId: string | null; count: number; complete: boolean }> {
  let cursor = from;
  const ids: string[] = [];
  let count = 0;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    if (Date.now() > deadline) return { offerIds: ids, lastId: cursor, count, complete: false };
    const params = new URLSearchParams({ limit: String(EVENTS_PAGE) });
    if (cursor) params.set("from", cursor);
    const res = await allegroFetchForAccount(accountId, `/sale/offer-events?${params.toString()}`, {
      method: "GET",
    });
    if (!res.ok) {
      throw new AllegroError(
        `Nie udało się pobrać zdarzeń ofert: ${await readAllegroError(res)}`,
        res.status,
        "offer_events_failed",
      );
    }
    const events = parseOfferEvents(await res.json());
    count += events.length;
    ids.push(...offersFromEvents(events));
    if (events.length > 0) cursor = events[events.length - 1].id;
    if (events.length < EVENTS_PAGE) return { offerIds: [...new Set(ids)], lastId: cursor, count, complete: true };
  }
  return { offerIds: [...new Set(ids)], lastId: cursor, count, complete: false };
}

type FetchOutcome =
  | { kind: "record"; record: EanIndexRecord }
  | { kind: "gone"; offerId: string }
  | { kind: "error"; offerId: string; message: string };

async function fetchOffer(accountId: string, offerId: string, now: number): Promise<FetchOutcome> {
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET" },
    );
    if (res.status === 404) return { kind: "gone", offerId };
    if (!res.ok) return { kind: "error", offerId, message: await readAllegroError(res) };
    return { kind: "record", record: extractIndexRecord(await res.json(), accountId, now) };
  } catch (err) {
    return { kind: "error", offerId, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Jeden krok synchronizacji konta. `restart` = wymuszona pełna przebudowa
 * (przegląd listy + ponowny odczyt WSZYSTKICH ofert; stare wiersze zostają do
 * czasu nadpisania, więc wyszukiwanie działa w trakcie).
 *
 * `checkRepublish` (zakładka „Oferty z wznawianiem"): dopisuje do kolejki oferty,
 * których wiersz nie ma jeszcze pola wznawiania (`rp`) — wiersze sprzed 02.11.2026.
 * Przeglądarka wysyła go TYLKO w pierwszym kroku przebiegu konta: oferta, której
 * odczyt padł 3 razy, wypada z kolejki i nie wraca w kółko w kolejnych krokach.
 */
export async function syncAccountStep(
  accountId: string,
  opts: { budgetMs: number; restart?: boolean; checkRepublish?: boolean; now?: () => number },
): Promise<SyncStepResult> {
  const clock = opts.now ?? Date.now;
  const started = clock();
  const deadline = started + opts.budgetMs;

  const release = await tryLock(`ean-idx.sync.${accountId}`, opts.budgetMs + 60_000);
  if (!release) {
    const state = await readIndexState(accountId);
    return summary(state, { busy: true, message: "Synchronizacja tego konta już trwa (inne okno albo cron)." });
  }

  const state = await readIndexState(accountId);
  const stats = { fetched: 0, removed: 0, listed: 0, events: 0, failed: 0, unchecked: 0 };
  let message: string | undefined;

  // Bufor zmian z fazy odczytu. 🔴 Stan (z przesuniętą kolejką) zapisujemy
  // WYŁĄCZNIE po zapisie bufora: gdyby funkcja padła w połowie, niezapisane
  // oferty zostaną w kolejce w magazynie i zostaną przeczytane ponownie.
  const pendingUp = new Map<string, EanIndexRecord>();
  const pendingRm = new Set<string>();
  let lastFlush = clock();
  // Pomiar czasu (log `[ean-index] krok`): ile zajmuje Allegro, a ile magazyn.
  const timing = { allegroMs: 0, storeMs: 0 };
  const flush = async () => {
    const t0 = Date.now();
    if (pendingUp.size > 0 || pendingRm.size > 0) {
      await applyIndexChanges(state, [...pendingUp.values()], [...pendingRm]);
      pendingUp.clear();
      pendingRm.clear();
    }
    await writeIndexState(state);
    timing.storeMs += Date.now() - t0;
    lastFlush = clock();
  };

  const startList = (full: boolean) => {
    state.phase = "list";
    state.full = full;
    state.listOffset = 0;
    state.listTotal = null;
    if (full) {
      state.fullStartedAt = clock();
      state.queue = [];
      state.failures = {};
    }
  };

  try {
    if (opts.restart) {
      await clearListPages(accountId, state.listPages);
      state.listPages = 0;
      startList(true);
      state.eventsCursor = null;
      state.eventsAt = null;
    } else if (state.phase === "new") {
      startList(true);
    }
    // Pełna budowa (faza „new" / pełny przegląd) i tak przeczyta każdą ofertę.
    if (opts.checkRepublish && !(state.phase === "list" && state.full)) {
      const unchecked = pickUncheckedRepublish((await readAccountRows(accountId)).values());
      stats.unchecked = unchecked.length;
      state.queue = mergeQueue(state.queue, unchecked);
      if (state.phase === "idle" && state.queue.length > 0) state.phase = "fetch";
    }

    let idleChecked = false;
    while (clock() < deadline) {
      // ---- Przegląd listy ofert ---------------------------------------------------
      if (state.phase === "list") {
        // Kursor zdarzeń ustawiamy PRZED przeglądem: zmiany w trakcie budowy
        // wyjdą potem w zdarzeniach, zamiast przepaść między listą a odczytem.
        if (state.listOffset === 0 && state.eventsCursor === null) {
          const ev = await readEvents(accountId, null, deadline);
          state.eventsCursor = ev.lastId ?? "";
          state.eventsAt = clock();
        }
        if (state.listOffset === 0 && state.listPages > 0) {
          await clearListPages(accountId, state.listPages);
          state.listPages = 0;
        }
        const page = await listOffersForAccount(accountId, {
          statuses: [...INDEXED_STATUSES],
          limit: LIST_PAGE,
          offset: state.listOffset,
        });
        const items: ListingItem[] = page.offers.map((o) => ({
          id: o.id,
          status: o.status,
          name: o.name,
          thumbnail: o.thumbnail ?? null,
          externalId: o.externalId ?? null,
        }));
        await writeListPage(accountId, state.listPages, items);
        state.listPages++;
        state.listOffset += page.offers.length;
        state.listTotal = page.totalCount;
        stats.listed += page.offers.length;

        // Koniec po `totalCount`, nie po „krótszej stronie" — gdyby Allegro
        // oddało stronę mniejszą niż `limit`, nie urwiemy przeglądu w połowie.
        const finished = page.offers.length === 0 || state.listOffset >= page.totalCount;
        // 🔴 Pusta strona PRZED `totalCount` = lista urwana, nie koniec konta. Z niepełnej
        // listy nie wolno wnioskować, że oferty zniknęły — usuwanie z indeksu czeka na
        // następny, kompletny przegląd (audyt 10.11, M11).
        const truncated = page.offers.length === 0 && state.listOffset < page.totalCount;
        if (finished) {
          const listing = await readListPages(accountId, state.listPages);
          const rows = await readAccountRows(accountId);
          const diff = diffListing(rows, listing);
          const toFetch = state.full
            ? [...new Set(listing.filter((i) => isIndexedStatus(i.status)).map((i) => i.id))]
            : diff.toFetch;
          const toRemove = truncated ? [] : diff.toRemove;
          if (truncated) {
            message = `Lista ofert z Allegro urwała się na ${state.listOffset} z ${page.totalCount} — nie usuwam ofert z indeksu do następnego przeglądu.`;
            console.warn("[ean-index] lista urwana przed końcem — bez usuwania z indeksu", {
              konto: accountId,
              odczytane: state.listOffset,
              wedlugAllegro: page.totalCount,
              pominieteUsuniecia: diff.toRemove.length,
            });
          }
          await applyIndexChanges(state, [], toRemove);
          stats.removed += toRemove.length;
          state.queue = mergeQueue(state.queue, toFetch);
          await clearListPages(accountId, state.listPages);
          state.listPages = 0;
          state.lastListAt = clock();
          state.phase = "fetch";
        }
        await writeIndexState(state);
        continue;
      }

      // ---- Pełny odczyt ofert z kolejki ----------------------------------------------
      if (state.phase === "fetch") {
        if (state.queue.length === 0) {
          await flush();
          state.phase = "idle";
          if (state.full) {
            state.full = false;
            state.fullDoneAt = clock();
          }
          continue;
        }
        const batch = state.queue.slice(0, FETCH_BATCH);
        const now = clock();
        const tA = Date.now();
        const outcomes = await runWithConcurrency(batch, EAN_SYNC_CONCURRENCY, (id) =>
          fetchOffer(accountId, id, now),
        );
        timing.allegroMs += Date.now() - tA;
        const upserts: EanIndexRecord[] = [];
        const removals: string[] = [];
        const retry: string[] = [];
        for (const o of outcomes) {
          if (o.kind === "record") {
            delete state.failures[o.record.id];
            if (isIndexedStatus(o.record.s)) {
              upserts.push(o.record);
              pendingUp.set(o.record.id, o.record);
              pendingRm.delete(o.record.id);
            } else {
              removals.push(o.record.id);
              pendingRm.add(o.record.id);
              pendingUp.delete(o.record.id);
            }
          } else if (o.kind === "gone") {
            delete state.failures[o.offerId];
            removals.push(o.offerId);
            pendingRm.add(o.offerId);
            pendingUp.delete(o.offerId);
          } else {
            const n = (state.failures[o.offerId] ?? 0) + 1;
            if (n >= MAX_FAILURES) {
              delete state.failures[o.offerId];
              state.errors.push({ offerId: o.offerId, message: o.message, at: clock() });
              stats.failed++;
            } else {
              state.failures[o.offerId] = n;
              retry.push(o.offerId);
            }
          }
        }
        stats.fetched += upserts.length;
        stats.removed += removals.length;
        state.queue = [...state.queue.slice(batch.length), ...retry];
        // Cała porcja padła (np. token, limit) — nie młócimy dalej w tym kroku.
        if (upserts.length === 0 && removals.length === 0 && retry.length === batch.length) {
          const firstError = outcomes.find(
            (o): o is Extract<FetchOutcome, { kind: "error" }> => o.kind === "error",
          );
          message = firstError ? `Odczyt ofert się nie udaje: ${firstError.message}` : undefined;
          break;
        }
        if (pendingUp.size + pendingRm.size >= FLUSH_EVERY_OFFERS || clock() - lastFlush > FLUSH_EVERY_MS) {
          await flush();
        }
        continue;
      }

      // ---- Przyrost (faza idle) -------------------------------------------------------
      if (idleChecked) break;
      idleChecked = true;
      const now = clock();
      if (state.eventsAt === null || now - state.eventsAt > EVENTS_STALE_MS || state.eventsCursor === null) {
        // Zdarzenia mogły przepaść — tani przegląd listy (bez ponownego odczytu wszystkiego).
        state.eventsCursor = null;
        startList(false);
        continue;
      }
      const ev = await readEvents(accountId, state.eventsCursor || null, deadline);
      stats.events += ev.count;
      state.eventsCursor = ev.lastId ?? state.eventsCursor;
      state.eventsAt = clock();
      state.queue = mergeQueue(state.queue, ev.offerIds);

      if (state.lastRefreshAt === null || now - state.lastRefreshAt > REFRESH_EVERY_MS) {
        const rows = await readAccountRows(accountId);
        state.queue = mergeQueue(state.queue, pickStale(rows.values(), now, REFRESH_MAX_AGE_MS, REFRESH_LIMIT));
        state.lastRefreshAt = now;
      }
      if (state.queue.length > 0) state.phase = "fetch";
    }
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
    state.errors.push({ offerId: "", message, at: clock() });
  } finally {
    state.lastStepAt = clock();
    try {
      // Bufor + stan. Gdy zapis bufora się nie uda, stanu NIE zapisujemy —
      // kolejka w magazynie zostaje sprzed kroku i te oferty przeczytamy ponownie.
      await flush();
    } catch (err) {
      message = `Nie udało się zapisać indeksu: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      await release();
    }
  }

  console.log(
    "[ean-index] krok",
    JSON.stringify({
      konto: accountId,
      faza: state.phase,
      odczytane: stats.fetched,
      usuniete: stats.removed,
      lista: stats.listed,
      zdarzenia: stats.events,
      wznawianieDoSprawdzenia: stats.unchecked,
      kolejka: state.queue.length,
      wIndeksie: state.count,
      ms: clock() - started,
      msAllegro: timing.allegroMs,
      msMagazyn: timing.storeMs,
      komunikat: message,
    }),
  );
  return summary(state, { ...stats, message });
}

/**
 * Krok dla WSZYSTKICH kont (cron). Każde konto dostaje równy udział w pozostałym
 * czasie; konto zajęte przez przeglądarkę jest pomijane.
 */
export async function syncAllAccounts(budgetMs: number): Promise<SyncStepResult[]> {
  const cfg = getAllegroConfig();
  const accounts = await listAccounts(cfg.env);
  const deadline = Date.now() + budgetMs;
  const results: SyncStepResult[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const left = deadline - Date.now();
    if (left < 5_000) break;
    const share = Math.max(5_000, Math.floor(left / (accounts.length - i)));
    results.push(await syncAccountStep(accounts[i].id, { budgetMs: share }));
  }
  return results;
}
