/**
 * Odczyt kontrolny po poleceniach zakładki 03 „Wyłączanie ofert” (audyt 10.12.2026, K1).
 *
 * Do tej pory „Potwierdzone” w 03 znaczyło wyłącznie: zadanie polecenia Allegro miało
 * status SUCCESS. Nikt nie sprawdzał, czy oferta NAPRAWDĘ zmieniła status — a 06 wie z
 * produkcji, że Allegro potrafi zgłosić SUCCESS i zostawić ofertę aktywną. Zasada domu 1:
 * po zapisie odczytaj stan i porównaj; brak potwierdzenia = „niepotwierdzone”, nigdy „ok”.
 *
 * Ten moduł NIE zmienia funkcji chronionych (`runOfferCommand`, `changeOffersPublication`,
 * `hardEndOffers`) — dokłada odczyt do ich wyniku:
 *  - END / ACTIVATE: „ok” tylko, gdy odczyt pokazuje oczekiwany status (zakończona / aktywna).
 *    Oferta „bez potwierdzenia” (np. 5xx na PUT) może zostać potwierdzona odczytem — tak
 *    obiecywał komunikat „rozstrzygnie odczyt oferty”.
 *  - HARD_END: wyzerowanie potwierdza `stock.available === 0`, zakończenie — status.
 *  - RESTORE_STOCK (partia 2, K2): `stock.available` równe ilości z kopii (`expectedStock`).
 * Oferty z błędem (zadanie FAIL) zostają błędem. Czego nie zdążymy odczytać w budżecie —
 * „bez potwierdzenia”, nigdy sukces.
 */
import { allegroFetchForAccount, readAllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import type {
  PublicationErrorItem,
  PublicationOfferResult,
  PublicationRequestAction,
  PublicationResult,
} from "@/types";

/** Ile odczytów ofert naraz (jak skan 06 — bez proszenia się o 429). */
const READ_CONCURRENCY = 8;
/** Przerwy przed kolejnymi rundami odczytu (polecenia Allegro są asynchroniczne). */
const VERIFY_DELAYS_MS = [0, 2_000, 3_000, 5_000];
/** Limit czasu jednego odczytu oferty. */
const READ_TIMEOUT_MS = 15_000;

export interface OfferReadState {
  /** `publication.status` wielkimi literami (ACTIVE, ACTIVATING, ENDED, INACTIVE…). */
  status?: string;
  /** `stock.available`, gdy Allegro je podało. */
  available?: number;
  /** Powód nieudanego odczytu. */
  error?: string;
  /** Odczytu nie podjęto, bo skończył się budżet czasu. */
  notRead?: boolean;
}

/** Status oznaczający ofertę wystawioną (sprzedającą) — jak `isPublishedStatus` w `lib/allegro.ts`. */
export function isPublished(status: string | undefined): boolean {
  return status === "ACTIVE" || status === "ACTIVATING";
}

/** Jeden odczyt oferty. Nigdy nie rzuca. */
export async function readOfferState(accountId: string, offerId: string): Promise<OfferReadState> {
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET", cache: "no-store" },
      READ_TIMEOUT_MS,
    );
    if (!res.ok) return { error: await readAllegroError(res) };
    const data = (await res.json()) as { publication?: { status?: unknown }; stock?: { available?: unknown } };
    const status = String(data?.publication?.status ?? "").toUpperCase();
    const avail = Number(data?.stock?.available);
    return {
      status: status || undefined,
      available: Number.isFinite(avail) ? avail : undefined,
      error: status ? undefined : "oferta bez statusu publikacji",
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "błąd odczytu oferty" };
  }
}

/**
 * Odczytuje stan ofert w budżecie czasu. Oferty, dla których budżet się skończył, dostają
 * `notRead: true` (nigdy nie są zgadywane).
 */
export async function readOfferStates(
  accountId: string,
  offerIds: readonly string[],
  deadline: number,
): Promise<Map<string, OfferReadState>> {
  const out = new Map<string, OfferReadState>();
  await runWithConcurrency([...offerIds], READ_CONCURRENCY, async (id) => {
    if (Date.now() >= deadline) {
      out.set(id, { notRead: true });
      return;
    }
    out.set(id, await readOfferState(accountId, id));
  });
  return out;
}

/** Czy odczyt potwierdza akcję. `null` = odczyt nieudany / nie podjęty. */
export function readConfirms(
  action: PublicationRequestAction,
  read: OfferReadState | undefined,
  /** Tylko RESTORE_STOCK: ilość, którą ustawialiśmy. */
  expectedStock?: number,
): { confirmed: boolean | null; endConfirmed?: boolean | null } {
  if (!read || read.notRead || read.error || !read.status) return { confirmed: null, endConfirmed: null };
  if (action === "END") return { confirmed: !isPublished(read.status) };
  if (action === "ACTIVATE") return { confirmed: read.status === "ACTIVE" };
  if (action === "HARD_END") {
    return {
      confirmed: read.available === undefined ? null : read.available === 0,
      endConfirmed: !isPublished(read.status),
    };
  }
  if (action === "RESTORE_STOCK") {
    if (read.available === undefined || expectedStock === undefined) return { confirmed: null };
    return { confirmed: read.available === expectedStock };
  }
  return { confirmed: null };
}

function describe(read: OfferReadState | undefined): string {
  if (!read || read.notRead) return "nie zdążono odczytać oferty w limicie czasu";
  if (read.error) return `nie udało się odczytać oferty (${read.error})`;
  const parts = [`status ${read.status}`];
  if (read.available !== undefined) parts.push(`stan ${read.available}`);
  return parts.join(", ");
}

export interface VerificationSummary {
  /** Ile ofert odczytano z powodzeniem. */
  read: number;
  /** Ile ofert odczyt potwierdził. */
  confirmed: number;
  /** Allegro zgłosiło sukces, a odczyt pokazuje co innego. */
  mismatched: number;
  /** Odczyt nieudany albo nie podjęty (budżet czasu). */
  unread: number;
}

/**
 * Przelicza wynik END / ACTIVATE / HARD_END / RESTORE_STOCK z uwzględnieniem odczytu ofert.
 * Tryb próbny zwraca bez zmian.
 */
export async function verifyPublicationResult(
  accountId: string,
  result: PublicationResult,
  budgetMs: number,
  /** Do testów: własna funkcja odczytu i usypiania. */
  deps: {
    read?: (ids: readonly string[], deadline: number) => Promise<Map<string, OfferReadState>>;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<PublicationResult & { verification?: VerificationSummary }> {
  const action = result.action;
  if (result.dryRun || !result.offers || !["END", "ACTIVATE", "HARD_END", "RESTORE_STOCK"].includes(action)) return result;

  const read = deps.read ?? ((ids, deadline) => readOfferStates(accountId, ids, deadline));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + Math.max(0, budgetMs);

  // Czytamy oferty „ok” i „bez potwierdzenia”; błąd (FAIL) zostaje błędem.
  const toCheck = result.offers.filter((o) => o.status !== "error").map((o) => o.offerId);
  const expected = new Map(result.offers.map((o) => [o.offerId, o.expectedStock]));
  const reads = new Map<string, OfferReadState>();
  let pendingIds = toCheck;
  for (const wait of VERIFY_DELAYS_MS) {
    if (pendingIds.length === 0) break;
    if (wait > 0) {
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
    }
    const round = await read(pendingIds, deadline);
    const still: string[] = [];
    for (const id of pendingIds) {
      const r = round.get(id) ?? { notRead: true };
      // Nieudany odczyt nie nadpisuje wcześniejszego udanego.
      if (!(r.error || r.notRead) || !reads.has(id)) reads.set(id, r);
      const c = readConfirms(action, reads.get(id), expected.get(id));
      const fullyConfirmed = c.confirmed === true && (action !== "HARD_END" || c.endConfirmed === true);
      if (!fullyConfirmed) still.push(id);
    }
    pendingIds = still;
    if (Date.now() >= deadline) break;
  }

  const summary: VerificationSummary = { read: 0, confirmed: 0, mismatched: 0, unread: 0 };
  const offers: PublicationOfferResult[] = result.offers.map((o) => {
    if (o.status === "error") return o;
    const r = reads.get(o.offerId);
    const c = readConfirms(action, r, o.expectedStock);
    const want = action === "RESTORE_STOCK" && o.expectedStock !== undefined ? ` (oczekiwano stanu ${o.expectedStock})` : "";
    if (c.confirmed === null) {
      summary.unread++;
      return {
        ...o,
        status: "pending",
        ...(action === "HARD_END" ? { endConfirmed: false } : {}),
        message:
          `Bez potwierdzenia — ${describe(r)}.` +
          (o.status === "ok" ? " Allegro zgłosiło wykonanie, ale stanu oferty nie sprawdzono. Sprawdź ją w Allegro." : ""),
      };
    }
    summary.read++;
    if (c.confirmed) {
      summary.confirmed++;
      const end = action === "HARD_END" ? { endConfirmed: c.endConfirmed === true } : {};
      return { ...o, status: "ok", ...end, message: `Potwierdzone odczytem (${describe(r)}).` };
    }
    if (o.status === "ok") summary.mismatched++;
    return {
      ...o,
      status: "pending",
      ...(action === "HARD_END" ? { endConfirmed: c.endConfirmed === true } : {}),
      message:
        o.status === "ok"
          ? `ROZBIEŻNOŚĆ: Allegro zgłosiło wykonanie, a odczyt pokazuje ${describe(r)}${want}. Nie potwierdzam — sprawdź ofertę.`
          : `Bez potwierdzenia — odczyt pokazuje ${describe(r)}${want}.${o.message ? ` (${o.message})` : ""}`,
    };
  });

  const success = offers.filter((o) => o.status === "ok").length;
  const failed = offers.filter((o) => o.status === "error").length;
  const pending = offers.filter((o) => o.status === "pending").length;
  const errors: PublicationErrorItem[] = offers
    .filter((o) => o.status !== "ok")
    .map((o) => ({ offerId: o.offerId, message: o.message ?? "" }));
  if (summary.mismatched > 0) {
    errors.unshift({
      offerId: "",
      message: `${summary.mismatched} ofert: Allegro zgłosiło wykonanie, ale odczyt oferty temu przeczy — NIE potwierdzam.`,
    });
  }
  const ok = success === result.requested;
  const out: PublicationResult & { verification: VerificationSummary } = {
    ...result,
    ok,
    success,
    failed,
    pending,
    errors,
    offers,
    verification: summary,
    message: ok
      ? undefined
      : `Potwierdzone odczytem: ${success}/${result.requested}, błędy ${failed}${pending ? `, bez potwierdzenia ${pending}` : ""}.`,
  };
  if (action === "HARD_END") out.endUnconfirmed = offers.filter((o) => !o.endConfirmed).length;
  return out;
}

// ===================== PODGLĄD „PRZYWRÓĆ OFERTY” (tryb próbny) =====================

export interface ActivatePreviewOffer {
  offerId: string;
  status?: string;
  available?: number;
  error?: string;
  /** Co się stanie: do przywrócenia / już aktywna / nie wiadomo. */
  plan: "activate" | "already_active" | "unknown";
}

export interface ActivatePreview {
  offers: ActivatePreviewOffer[];
  toActivate: number;
  alreadyActive: number;
  unknown: number;
  /** Oferty do przywrócenia z zerowym stanem — po przywróceniu i tak nic się nie sprzeda. */
  zeroStock: number;
}

/** Plan przywrócenia z odczytu (czysta funkcja — testowana bez sieci). */
export function planActivate(ids: readonly string[], reads: ReadonlyMap<string, OfferReadState>): ActivatePreview {
  const offers: ActivatePreviewOffer[] = ids.map((offerId) => {
    const r = reads.get(offerId);
    if (!r || r.notRead || r.error || !r.status) {
      return { offerId, error: describe(r), plan: "unknown" };
    }
    return {
      offerId,
      status: r.status,
      available: r.available,
      plan: isPublished(r.status) ? "already_active" : "activate",
    };
  });
  return {
    offers,
    toActivate: offers.filter((o) => o.plan === "activate").length,
    alreadyActive: offers.filter((o) => o.plan === "already_active").length,
    unknown: offers.filter((o) => o.plan === "unknown").length,
    zeroStock: offers.filter((o) => o.plan === "activate" && o.available === 0).length,
  };
}
