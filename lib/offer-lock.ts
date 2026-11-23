/**
 * Blokada zamkniętych ofert (06) — CZYSTA logika (bez sieci i magazynu).
 *
 * Zamknięte duble wracają (wznawianie Allegro `publication.republish` albo zewnętrzny
 * program IT). Zewnętrznych wywołań API zablokować się nie da, więc blokada to:
 *  1. rejestr zablokowanych ofert per konto (`OfferLockState`),
 *  2. strażnik, który czyta ich status i od razu zamyka (END) każdą, która wróciła,
 *  3. odmowa aktywacji zablokowanej oferty we wszystkich ścieżkach ofertatora,
 *  4. zdjęcie blokady wyłącznie świadomą decyzją człowieka (wpisanie słowa).
 *
 * Warstwa serwerowa: `lib/offer-lock-server.ts`.
 */
import { isPublishedStatus } from "@/lib/publication-outcome";

export type OfferLockSource = "dedup" | "manual" | "journal";
export type OfferLockReEndResult = "CONFIRMED" | "PENDING" | "FAILED";

export interface OfferLockEntry {
  /** Kiedy oferta trafiła do blokady (epoch ms). */
  lockedAt: number;
  /** „dedup” — zamknięta w 06; „manual” — wpisana ręcznie; „journal” — dodana z dziennika 06. */
  source: OfferLockSource;
  ean?: string;
  /** Tytuł (przycięty do `OFFER_LOCK_NAME_MAX` znaków). */
  name?: string;
  /** Ostatni odczyt statusu przez strażnika (epoch ms). */
  lastCheckedAt?: number;
  /** `publication.status` z ostatniego odczytu (`UNKNOWN` = Allegro nie oddało oferty). */
  lastStatus?: string;
  /** Ile razy oferta wróciła i strażnik zamykał ją ponownie. */
  reEnds?: number;
  lastReEndAt?: number;
  lastReEndResult?: OfferLockReEndResult;
}

export interface OfferLockState {
  version: 1;
  /** ID oferty → wpis. */
  offers: Record<string, OfferLockEntry>;
}

export type OfferLockEventKind =
  | "LOCK"
  | "UNLOCK"
  | "REACTIVATED"
  | "RE_END_CONFIRMED"
  | "RE_END_PENDING"
  | "RE_END_FAILED"
  | "BLOCKED_ACTIVATE";

export interface OfferLockEvent {
  at: number;
  accountId: string;
  /** Pusty przy zdarzeniu zbiorczym (`count` > 1). */
  offerId: string;
  kind: OfferLockEventKind;
  detail?: string;
  /** Zdarzenie zbiorcze: ilu ofert dotyczy (blokada / zdjęcie blokady wielu ofert naraz). */
  count?: number;
}

export interface OfferLockItem {
  offerId: string;
  ean?: string;
  name?: string;
}

/** Wpis z ID — do list w UI i w odpowiedziach tras. */
export type OfferLockRow = OfferLockEntry & { offerId: string };

export const OFFER_LOCK_NAME_MAX = 120;
/** Ile zdarzeń trzymamy (wszystkie konta razem). */
export const OFFER_LOCK_MAX_EVENTS = 500;
/** Słowo, które trzeba wpisać, żeby zdjąć blokadę. */
export const OFFER_LOCK_UNLOCK_CONFIRM = "ODBLOKUJ";
/** `lastStatus`, gdy Allegro nie oddało oferty w odpowiedzi (np. zarchiwizowana). */
export const OFFER_LOCK_UNKNOWN_STATUS = "UNKNOWN";
/** Pułap ofert na jedno żądanie blokady / zdjęcia blokady (powyżej — odmowa całego żądania). */
export const OFFER_LOCK_MAX_PER_REQUEST = 1000;
/** Do tylu ofert blokada / zdjęcie blokady / odmowa aktywacji zapisuje zdarzenie per oferta; powyżej jedno zbiorcze. */
export const OFFER_LOCK_EVENTS_PER_OFFER_MAX = 10;
/** Komunikat odmowy aktywacji zablokowanej oferty (03, 06). */
export const OFFER_LOCKED_MESSAGE =
  "Oferta jest zablokowana (06 — blokada zamkniętych ofert). Zdejmij blokadę w zakładce Duplikaty, jeśli naprawdę ma wrócić do sprzedaży.";

export function emptyLockState(): OfferLockState {
  return { version: 1, offers: {} };
}

/** ID oferty: same cyfry. Inne wartości → `null`. */
export function cleanOfferId(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  return /^\d+$/.test(s) ? s : null;
}

/** Unikalne, poprawne ID (kolejność wejścia) + odrzucone wartości. */
export function cleanOfferIds(raw: unknown): { ids: string[]; invalid: string[] } {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const ids: string[] = [];
  const invalid: string[] = [];
  for (const x of list) {
    const id = cleanOfferId(x);
    if (!id) {
      const s = String(x ?? "").trim();
      if (s) invalid.push(s);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return { ids, invalid };
}

export function trimLockName(name: unknown): string | undefined {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!s) return undefined;
  return s.length > OFFER_LOCK_NAME_MAX ? s.slice(0, OFFER_LOCK_NAME_MAX) : s;
}

export function cleanLockEan(ean: unknown): string | undefined {
  const s = String(ean ?? "").replace(/\D/g, "");
  return s ? s : undefined;
}

const SOURCES: OfferLockSource[] = ["dedup", "manual", "journal"];
const RESULTS: OfferLockReEndResult[] = ["CONFIRMED", "PENDING", "FAILED"];
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Stan z magazynu (albo nic) → poprawny stan. Wpisy z błędnym ID albo bez daty blokady odpadają. */
export function normalizeLockState(raw: unknown): OfferLockState {
  const offers = (raw as { offers?: unknown } | null)?.offers;
  const out = emptyLockState();
  if (!offers || typeof offers !== "object") return out;
  for (const [key, value] of Object.entries(offers as Record<string, unknown>)) {
    const id = cleanOfferId(key);
    const v = (value ?? {}) as Record<string, unknown>;
    const lockedAt = num(v.lockedAt);
    if (!id || lockedAt === undefined) continue;
    const entry: OfferLockEntry = {
      lockedAt,
      source: SOURCES.includes(v.source as OfferLockSource) ? (v.source as OfferLockSource) : "manual",
    };
    const ean = cleanLockEan(v.ean);
    if (ean) entry.ean = ean;
    const name = trimLockName(v.name);
    if (name) entry.name = name;
    if (num(v.lastCheckedAt) !== undefined) entry.lastCheckedAt = num(v.lastCheckedAt);
    if (typeof v.lastStatus === "string" && v.lastStatus) entry.lastStatus = v.lastStatus;
    if (num(v.reEnds) !== undefined) entry.reEnds = num(v.reEnds);
    if (num(v.lastReEndAt) !== undefined) entry.lastReEndAt = num(v.lastReEndAt);
    if (RESULTS.includes(v.lastReEndResult as OfferLockReEndResult)) {
      entry.lastReEndResult = v.lastReEndResult as OfferLockReEndResult;
    }
    out.offers[id] = entry;
  }
  return out;
}

/**
 * Dodaje oferty do blokady. Oferta już zablokowana zachowuje datę i źródło — uzupełnia się
 * tylko brakujący tytuł / EAN. Funkcja nie zmienia `state`.
 */
export function addLocks(
  state: OfferLockState,
  items: OfferLockItem[],
  source: OfferLockSource,
  now: number,
): { state: OfferLockState; added: string[]; already: string[]; invalid: string[] } {
  const offers = { ...state.offers };
  const added: string[] = [];
  const already: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = cleanOfferId(item?.offerId);
    if (!id) {
      const s = String(item?.offerId ?? "").trim();
      if (s) invalid.push(s);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const name = trimLockName(item.name);
    const ean = cleanLockEan(item.ean);
    const prev = offers[id];
    if (prev) {
      already.push(id);
      if ((!prev.name && name) || (!prev.ean && ean)) {
        offers[id] = { ...prev, ...(prev.name || !name ? {} : { name }), ...(prev.ean || !ean ? {} : { ean }) };
      }
      continue;
    }
    offers[id] = { lockedAt: now, source, ...(ean ? { ean } : {}), ...(name ? { name } : {}) };
    added.push(id);
  }
  return { state: { version: 1, offers }, added, already, invalid };
}

/** Zdejmuje blokadę. Funkcja nie zmienia `state`. */
export function removeLocks(
  state: OfferLockState,
  offerIds: string[],
): { state: OfferLockState; removed: string[]; missing: string[] } {
  const offers = { ...state.offers };
  const removed: string[] = [];
  const missing: string[] = [];
  for (const id of cleanOfferIds(offerIds).ids) {
    if (offers[id]) {
      delete offers[id];
      removed.push(id);
    } else missing.push(id);
  }
  return { state: { version: 1, offers }, removed, missing };
}

/** Podział listy na dozwolone i zablokowane (kolejność wejścia, bez powtórzeń). */
export function splitLocked(locked: Set<string>, offerIds: string[]): { allowed: string[]; blocked: string[] } {
  const allowed: string[] = [];
  const blocked: string[] = [];
  for (const id of cleanOfferIds(offerIds).ids) (locked.has(id) ? blocked : allowed).push(id);
  return { allowed, blocked };
}

/**
 * Które oferty strażnik sprawdza w tym przebiegu: najpierw nigdy nie sprawdzane (od najstarszej
 * blokady), potem te sprawdzane najdawniej. Przy pułapie każda oferta i tak dochodzi do kolejki.
 */
export function pickToCheck(state: OfferLockState, max: number, now: number): string[] {
  if (max <= 0) return [];
  const rows = Object.entries(state.offers).map(([id, e]) => ({
    id,
    never: e.lastCheckedAt === undefined,
    // Data z przyszłości (zegar innej maszyny) liczy się jak „teraz”, nie blokuje kolejki.
    checked: Math.min(e.lastCheckedAt ?? 0, now),
    lockedAt: e.lockedAt,
  }));
  rows.sort((a, b) => {
    if (a.never !== b.never) return a.never ? -1 : 1;
    if (a.never) return a.lockedAt - b.lockedAt || a.id.localeCompare(b.id);
    return a.checked - b.checked || a.id.localeCompare(b.id);
  });
  return rows.slice(0, max).map((r) => r.id);
}

export interface LockCheckUpdate {
  offerId: string;
  /** Odczytany status; `null` = Allegro nie oddało oferty (stan nieznany). */
  status: string | null;
  /** Tytuł z odczytu — uzupełnia wpis bez tytułu. */
  name?: string;
}

/** Zapisuje wynik odczytu. Oferty spoza blokady (np. zdjętej w trakcie przebiegu) są pomijane. */
export function applyChecks(state: OfferLockState, updates: LockCheckUpdate[], now: number): OfferLockState {
  const offers = { ...state.offers };
  for (const u of updates) {
    const prev = offers[u.offerId];
    if (!prev) continue;
    const name = prev.name ?? trimLockName(u.name);
    offers[u.offerId] = {
      ...prev,
      ...(name ? { name } : {}),
      lastCheckedAt: now,
      lastStatus: u.status ? u.status.toUpperCase() : OFFER_LOCK_UNKNOWN_STATUS,
    };
  }
  return { version: 1, offers };
}

export interface LockReEndUpdate {
  offerId: string;
  result: OfferLockReEndResult;
  /** Status z odczytu po zamknięciu; `null` = nie odczytano. */
  statusAfter: string | null;
}

/** Zapisuje ponowne zamknięcie (licznik, data, wynik). */
export function applyReEnds(state: OfferLockState, updates: LockReEndUpdate[], now: number): OfferLockState {
  const offers = { ...state.offers };
  for (const u of updates) {
    const prev = offers[u.offerId];
    if (!prev) continue;
    offers[u.offerId] = {
      ...prev,
      reEnds: (prev.reEnds ?? 0) + 1,
      lastReEndAt: now,
      lastReEndResult: u.result,
      lastCheckedAt: now,
      ...(u.statusAfter ? { lastStatus: u.statusAfter.toUpperCase() } : {}),
    };
  }
  return { version: 1, offers };
}

/**
 * Wynik ponownego zamknięcia jednej oferty. „Potwierdzone” WYŁĄCZNIE po odczycie, który pokazuje
 * ofertę poza sprzedażą; inaczej „w toku” (sprawdzi kolejny przebieg) albo „nieudane” (Allegro
 * odrzuciło polecenie dla tej oferty).
 */
export function classifyReEnd(input: {
  /** Status po zamknięciu; `null` = odczyt się nie udał / brak oferty w odpowiedzi. */
  statusAfter: string | null;
  /** Status zadania polecenia END dla tej oferty (`SUCCESS` / `FAIL` / inny / brak). */
  taskStatus?: string | null;
  taskMessage?: string;
  /** Polecenie END w ogóle się nie wykonało (wyjątek). */
  commandError?: string;
}): { result: OfferLockReEndResult; message: string } {
  const after = input.statusAfter ? input.statusAfter.toUpperCase() : null;
  if (after && !isPublishedStatus(after)) {
    return { result: "CONFIRMED", message: `Zamknięta ponownie — POTWIERDZONE odczytem (${after}).` };
  }
  if (input.taskStatus === "FAIL") {
    return {
      result: "FAILED",
      message: `Allegro odrzuciło zakończenie: ${input.taskMessage || "bez podanego powodu"}${after ? ` (status ${after})` : ""}.`,
    };
  }
  if (after) {
    return {
      result: "PENDING",
      message: `Polecenie END wysłane, ale oferta nadal ma status ${after} — strażnik sprawdzi ją w kolejnym przebiegu.`,
    };
  }
  return {
    result: "PENDING",
    message: `Polecenie END ${input.commandError ? `przerwane (${input.commandError})` : "wysłane"}, ale odczyt stanu się nie udał — stan nieznany, sprawdzi kolejny przebieg.`,
  };
}

/** Zdarzenia blokady / zdjęcia / odmowy dla listy ofert — powyżej progu jedno zbiorcze. */
export function lockEventsFor(
  kind: OfferLockEventKind,
  accountId: string,
  offerIds: string[],
  now: number,
  detail?: string,
): OfferLockEvent[] {
  if (offerIds.length === 0) return [];
  if (offerIds.length <= OFFER_LOCK_EVENTS_PER_OFFER_MAX) {
    return offerIds.map((offerId) => ({ at: now, accountId, offerId, kind, ...(detail ? { detail } : {}) }));
  }
  return [{ at: now, accountId, offerId: "", kind, count: offerIds.length, ...(detail ? { detail } : {}) }];
}

/** Zdarzenia, które przy braku miejsca wypadają jako ostatnie (powrót oferty, zamknięcie, odmowa aktywacji). */
export function isImportantLockEvent(e: OfferLockEvent): boolean {
  return e.kind !== "LOCK" && e.kind !== "UNLOCK";
}

/**
 * Łączy zdarzenia (najnowsze na początku). Ponad limit najpierw wypadają najstarsze blokady
 * i zdjęcia blokad — powroty ofert i ponowne zamknięcia dopiero wtedy, gdy same przekraczają limit.
 */
export function mergeLockEvents(
  newEvents: OfferLockEvent[],
  existing: OfferLockEvent[],
  max: number = OFFER_LOCK_MAX_EVENTS,
): OfferLockEvent[] {
  const all = [...newEvents, ...existing]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.at - a.e.at || a.i - b.i)
    .map((x) => x.e);
  if (all.length <= max) return all;
  const important = all.filter(isImportantLockEvent).length;
  let importantLeft = Math.min(important, max);
  let otherLeft = max - importantLeft;
  return all.filter((e) => (isImportantLockEvent(e) ? importantLeft-- > 0 : otherLeft-- > 0));
}

/** Podsumowanie konta do listy kont. */
export function summarizeLockState(state: OfferLockState): { locked: number; reEndsTotal: number; lastReEndAt?: number } {
  let reEndsTotal = 0;
  let lastReEndAt: number | undefined;
  const entries = Object.values(state.offers);
  for (const e of entries) {
    reEndsTotal += e.reEnds ?? 0;
    if (e.lastReEndAt !== undefined && (lastReEndAt === undefined || e.lastReEndAt > lastReEndAt)) lastReEndAt = e.lastReEndAt;
  }
  return { locked: entries.length, reEndsTotal, ...(lastReEndAt !== undefined ? { lastReEndAt } : {}) };
}

/** Wpisy od najnowszej blokady, opcjonalnie zawężone frazą (ID, EAN, tytuł; bez wielkości liter). */
export function listLockRows(state: OfferLockState, query?: string): OfferLockRow[] {
  const q = String(query ?? "").trim().toLowerCase();
  const rows = Object.entries(state.offers).map(([offerId, e]) => ({ offerId, ...e }));
  const filtered = q
    ? rows.filter(
        (r) => r.offerId.includes(q) || (r.ean ?? "").includes(q) || (r.name ?? "").toLowerCase().includes(q),
      )
    : rows;
  return filtered.sort((a, b) => b.lockedAt - a.lockedAt || a.offerId.localeCompare(b.offerId));
}

/** Podgląd blokady: co strażnik zrobi z ofertą od razu po zablokowaniu. */
export interface LockPreviewOffer {
  offerId: string;
  name?: string;
  status?: string;
}

export interface LockPreview {
  /** Oferty wystawione (ACTIVE / ACTIVATING) — zostaną zamknięte od razu. */
  active: LockPreviewOffer[];
  /** Oferty poza sprzedażą (ENDED, INACTIVE…) — tylko trafią do blokady. */
  ended: LockPreviewOffer[];
  /** Allegro nie oddało oferty albo odczyt się nie udał. */
  unknown: LockPreviewOffer[];
  /** Już zablokowane (osobno — nie zmieniają się). */
  alreadyLocked: string[];
}

export function buildLockPreview(
  offerIds: string[],
  statuses: Map<string, { status: string; name?: string }>,
  locked: Set<string>,
): LockPreview {
  const out: LockPreview = { active: [], ended: [], unknown: [], alreadyLocked: [] };
  for (const id of offerIds) {
    if (locked.has(id)) {
      out.alreadyLocked.push(id);
      continue;
    }
    const s = statuses.get(id);
    if (!s || !s.status) {
      out.unknown.push({ offerId: id, ...(s?.name ? { name: s.name } : {}) });
      continue;
    }
    const row = { offerId: id, status: s.status, ...(s.name ? { name: s.name } : {}) };
    (isPublishedStatus(s.status) ? out.active : out.ended).push(row);
  }
  return out;
}

// ---- Dziennik 06 → kandydaci do blokady ------------------------------------

/** Wpis dziennika 06 (`DedupAuditEntry`) — tylko pola potrzebne tutaj. */
export interface LockJournalEntry {
  timestamp: number;
  accountId: string;
  offerId: string;
  name?: string;
  ean?: string;
  decision: string;
  result: string;
  preliminary?: boolean;
  legacy?: boolean;
}

export interface LockJournalCandidate {
  accountId: string;
  offerId: string;
  name?: string;
  ean?: string;
  /** Kiedy 06 potwierdziło zamknięcie (najnowsze potwierdzone END). */
  closedAt: number;
}

/**
 * Oferty zamknięte wcześniej w 06: jest wpis END z wynikiem CLOSE_CONFIRMED (końcowy, nie wstępny
 * i nie sprzed odczytu kontrolnego — `legacy`), a PÓŹNIEJ nie było przywrócenia (RESTORE, dowolny
 * wynik — ktoś świadomie chciał ofertę z powrotem). Oferty już zablokowane pomija.
 */
export function journalCandidates(
  entries: LockJournalEntry[],
  opts: { accountId?: string; locked?: Set<string> } = {},
): LockJournalCandidate[] {
  interface Acc {
    accountId: string;
    offerId: string;
    closedAt?: number;
    restoredAt?: number;
    name?: string;
    nameAt: number;
    ean?: string;
    eanAt: number;
  }
  const byKey = new Map<string, Acc>();
  for (const e of entries) {
    if (!e || e.preliminary) continue;
    if (opts.accountId && e.accountId !== opts.accountId) continue;
    const offerId = cleanOfferId(e.offerId);
    if (!offerId) continue;
    const key = `${e.accountId}|${offerId}`;
    const acc = byKey.get(key) ?? { accountId: e.accountId, offerId, nameAt: -1, eanAt: -1 };
    const ts = Number(e.timestamp) || 0;
    if (e.decision === "END" && e.result === "CLOSE_CONFIRMED" && !e.legacy) {
      if (acc.closedAt === undefined || ts > acc.closedAt) acc.closedAt = ts;
    }
    if (e.decision === "RESTORE") {
      if (acc.restoredAt === undefined || ts > acc.restoredAt) acc.restoredAt = ts;
    }
    const name = trimLockName(e.name);
    if (name && ts > acc.nameAt) {
      acc.name = name;
      acc.nameAt = ts;
    }
    const ean = cleanLockEan(e.ean);
    if (ean && ts > acc.eanAt) {
      acc.ean = ean;
      acc.eanAt = ts;
    }
    byKey.set(key, acc);
  }
  const out: LockJournalCandidate[] = [];
  for (const a of byKey.values()) {
    if (a.closedAt === undefined) continue;
    if (a.restoredAt !== undefined && a.restoredAt >= a.closedAt) continue;
    if (opts.locked?.has(a.offerId)) continue;
    out.push({
      accountId: a.accountId,
      offerId: a.offerId,
      closedAt: a.closedAt,
      ...(a.name ? { name: a.name } : {}),
      ...(a.ean ? { ean: a.ean } : {}),
    });
  }
  return out.sort((x, y) => y.closedAt - x.closedAt || x.offerId.localeCompare(y.offerId));
}
