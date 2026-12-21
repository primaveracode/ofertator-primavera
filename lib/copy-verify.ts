/**
 * Odczyt kontrolny nowych ofert po kopiowaniu w zakładce 02 (audyt 10.12.2026, W8).
 *
 * Do tej pory status kopii („aktywna”, „szkic”) pochodził wyłącznie z odpowiedzi POST-a
 * tworzącego ofertę albo z zadania polecenia aktywacji (SUCCESS). Nikt nie czytał nowej
 * oferty — a Allegro potrafi zgłosić sukces polecenia i zostawić ofertę nieaktywną (06, K1).
 * Zasada domu 1: po zapisie odczytaj stan; brak potwierdzenia = „niepotwierdzone”, nigdy „ok”.
 *
 * Moduł NIE zmienia `copyOffers` ani funkcji chronionych — dokłada odczyt do ich wyniku:
 *  - status kopii = `publication.status` z odczytu nowej oferty (prawda z Allegro),
 *  - zgłoszone „aktywna”, a odczyt pokazuje ofertę niewystawioną → ROZBIEŻNOŚĆ w ostrzeżeniu,
 *  - odczyt nieudany / niepodjęty w limicie czasu → status „UNKNOWN” (nie „aktywna”),
 *  - link do strony oferty tylko, gdy odczyt potwierdza ofertę wystawioną.
 * Oferta, która powstała, zostaje `ok: true` z numerem — odczyt nie może jej zgubić z raportu.
 */
import { isPublished, readOfferStates, type OfferReadState } from "@/lib/publication-verify";
import type { CopyOfferResultItem } from "@/types";

/** Przerwy przed kolejnymi rundami odczytu (aktywacja w Allegro jest asynchroniczna). */
const VERIFY_DELAYS_MS = [0, 2_000, 3_000];

/** Ostrzeżenie z `copyOffers`, gdy aktywacja nie zdążyła się potwierdzić — po odczycie „aktywna” jest nieaktualne. */
const ACTIVATION_PENDING_PREFIX = "Aktywacja zlecona, ale Allegro jeszcze jej nie potwierdziło";

export interface CopyVerificationSummary {
  /** Ile nowych ofert odczytano z powodzeniem. */
  read: number;
  /** Ile z nich odczyt potwierdził jako wystawione (ACTIVE). */
  active: number;
  /** Zgłoszone jako wystawione, a odczyt pokazuje ofertę niewystawioną. */
  mismatched: number;
  /** Odczyt nieudany albo niepodjęty (limit czasu). */
  unread: number;
}

function label(status: string): string {
  if (status === "ACTIVE") return "aktywna";
  if (status === "ACTIVATING") return "aktywuje się";
  if (status === "INACTIVE") return "szkic";
  if (status === "ENDED") return "zakończona";
  if (!status || status === "UNKNOWN") return "brak statusu";
  return status;
}

function whyUnread(read: OfferReadState | undefined): string {
  if (!read || read.notRead) return "nie zdążył się wykonać w limicie czasu";
  return `się nie udał (${read.error ?? "brak statusu"})`;
}

/** Czy pozycja raportu to oferta, która naprawdę powstała (jest co czytać). */
export function needsCopyRead(item: CopyOfferResultItem): boolean {
  return item.ok === true && Boolean(item.newOfferId);
}

/**
 * Nakłada odczyt nowej oferty na pozycję raportu (czysta funkcja — testowana bez sieci).
 * Zwraca nową pozycję i rodzaj wyniku do podsumowania.
 */
export function applyCopyRead(
  item: CopyOfferResultItem,
  read: OfferReadState | undefined,
): { item: CopyOfferResultItem; outcome: "skipped" | "confirmed" | "mismatched" | "unread" } {
  if (!needsCopyRead(item)) return { item, outcome: "skipped" };
  const id = item.newOfferId as string;
  const reported = String(item.status ?? "").toUpperCase();

  if (!read || read.notRead || read.error || !read.status) {
    return {
      outcome: "unread",
      item: {
        ...item,
        status: "UNKNOWN",
        verified: false,
        editUrl: undefined,
        warnings: [
          ...item.warnings.filter((w) => !w.startsWith(ACTIVATION_PENDING_PREFIX)),
          `Oferta ${id} UTWORZONA, ale odczyt kontrolny ${whyUnread(read)} — Allegro zgłosiło: ${label(reported)}, ` +
            "stanu nie potwierdzono. Sprawdź ofertę w panelu Allegro.",
        ],
      },
    };
  }

  const actual = read.status;
  const warnings = item.warnings.filter((w) => !(actual === "ACTIVE" && w.startsWith(ACTIVATION_PENDING_PREFIX)));
  const reportedPublished = isPublished(reported);
  const mismatched = reportedPublished && !isPublished(actual);
  if (mismatched) {
    warnings.push(
      `ROZBIEŻNOŚĆ: Allegro zgłosiło „${label(reported)}”, a odczyt oferty ${id} pokazuje „${label(actual)}” — ` +
        "oferta NIE jest wystawiona. Aktywuj ją w zakładce „Wyłączanie ofert” albo w panelu Allegro.",
    );
  } else if (actual === "ACTIVATING" && reported !== "ACTIVATING") {
    warnings.push("Odczyt oferty: Allegro jeszcze ją aktywuje — sprawdź ją za chwilę.");
  } else if (actual !== reported && !(reportedPublished && actual === "ACTIVE")) {
    warnings.push(`Odczyt oferty pokazuje status „${label(actual)}” (Allegro zgłosiło: ${label(reported)}).`);
  }

  return {
    outcome: mismatched ? "mismatched" : "confirmed",
    item: {
      ...item,
      status: actual,
      verified: true,
      warnings,
      editUrl: isPublished(actual) ? `https://allegro.pl/oferta/${id}` : undefined,
    },
  };
}

/**
 * Odczytuje nowe oferty z raportu kopiowania (konto DOCELOWE) w budżecie czasu i nakłada
 * wynik na raport. Oferty zgłoszone jako wystawione czytamy ponownie, dopóki odczyt nie
 * pokaże ACTIVE albo nie skończą się rundy / budżet. Tryb próbny i pozycje bez nowej
 * oferty zostają bez zmian.
 */
export async function verifyCopyResults(
  targetAccountId: string,
  results: CopyOfferResultItem[],
  budgetMs: number,
  /** Do testów: własna funkcja odczytu i usypiania. */
  deps: {
    read?: (ids: readonly string[], deadline: number) => Promise<Map<string, OfferReadState>>;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ results: CopyOfferResultItem[]; verification: CopyVerificationSummary }> {
  const read = deps.read ?? ((ids, deadline) => readOfferStates(targetAccountId, ids, deadline));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + Math.max(0, budgetMs);

  const toRead = results.filter(needsCopyRead);
  const reportedOf = new Map(toRead.map((r) => [r.newOfferId as string, String(r.status ?? "").toUpperCase()]));
  const reads = new Map<string, OfferReadState>();
  let pending = toRead.map((r) => r.newOfferId as string);

  for (const wait of VERIFY_DELAYS_MS) {
    if (pending.length === 0) break;
    if (wait > 0) {
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
    }
    if (Date.now() >= deadline) break;
    const round = await read(pending, deadline);
    const still: string[] = [];
    for (const id of pending) {
      const r = round.get(id) ?? { notRead: true };
      // Nieudany odczyt nie nadpisuje wcześniejszego udanego.
      if (!(r.error || r.notRead) || !reads.has(id)) reads.set(id, r);
      const got = reads.get(id);
      const ok = Boolean(got?.status) && !got?.error && !got?.notRead;
      // Czekamy dalej tylko na odczyt nieudany albo na ofertę zgłoszoną jako wystawiona, która jeszcze nie jest ACTIVE.
      if (!ok || (isPublished(reportedOf.get(id)) && got?.status !== "ACTIVE")) still.push(id);
    }
    pending = still;
  }

  const verification: CopyVerificationSummary = { read: 0, active: 0, mismatched: 0, unread: 0 };
  const out = results.map((item) => {
    const { item: next, outcome } = applyCopyRead(item, item.newOfferId ? reads.get(item.newOfferId) : undefined);
    if (outcome === "unread") verification.unread++;
    if (outcome === "confirmed" || outcome === "mismatched") {
      verification.read++;
      if (next.status === "ACTIVE") verification.active++;
    }
    if (outcome === "mismatched") verification.mismatched++;
    return next;
  });
  return { results: out, verification };
}
