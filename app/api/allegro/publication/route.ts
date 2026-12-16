import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  changeOffersPublication,
  getConnectionStatus,
  hardEndOffers,
  restoreOfferQuantities,
} from "@/lib/allegro";
import {
  listPublicationHistory,
  readPublicationOperation,
  recordPublicationOperation,
} from "@/lib/publication-history";
import { planActivate, readOfferStates, verifyPublicationResult } from "@/lib/publication-verify";
import { getStockBackupPicks, markStockRestored, planStockRestore } from "@/lib/stock-backup-store";
import type {
  ApiErrorBody,
  PublicationRequest,
  PublicationRequestAction,
  PublicationResult,
} from "@/types";

export const dynamic = "force-dynamic";
/**
 * 300 s (domyślny pułap platformy) zamiast 120 s. HARD_END wykonuje teraz trzy
 * etapy — kopia stanów, zerowanie, END — a każde polecenie grupowe ma własne
 * odpytywanie o status. Zapas czasu jest tu po to, żeby operacja DOKOŃCZYŁA się
 * w jednym żądaniu; wcześniej dwa etapy mieściły się w 120 s bez marginesu.
 */
export const maxDuration = 300;

/**
 * Górny pułap ofert na JEDNO żądanie. Wcześniej trasa nie miała żadnego —
 * jednym POST-em można było zakończyć dowolnie dużo ofert, mając za osłonę
 * wyłącznie dialog w przeglądarce. Pułap jest celowo wysoki (operacje masowe
 * MUSZĄ dalej działać), ale skończony: to zabezpieczenie przed pomyłką i przed
 * żądaniem wysłanym poza UI, nie limit codziennej pracy. Powyżej odmawiamy
 * CAŁEGO żądania — ciche obcięcie listy wyglądałoby jak pełne wykonanie.
 */
const MAX_OFFERS_PER_REQUEST = 2000;

/** Budżet całego żądania pod `maxDuration = 300` (z zapasem na zwrot raportu). */
const REQUEST_BUDGET_MS = 270_000;
/** Odczyt kontrolny po poleceniu: najwyżej tyle (mniej, gdy polecenie zjadło czas). */
const VERIFY_BUDGET_MS = 60_000;
/** Podgląd „Przywróć oferty” (tryb próbny, sam odczyt). */
const PREVIEW_BUDGET_MS = 45_000;

const VALID_ACTIONS: PublicationRequestAction[] = [
  "END",
  "ACTIVATE",
  "HARD_END",
  "RESTORE_STOCK",
];

/**
 * POST /api/allegro/publication
 * Body: { accountId?, offerIds: string[], action }. Konto domyślnie aktywne.
 *
 *  - `END`           — kończy publikację (odwracalne przez ACTIVATE),
 *  - `ACTIVATE`      — przywraca publikację,
 *  - `HARD_END`      — kopia stanów + wyzerowanie stanu + END,
 *  - `RESTORE_STOCK` — przywraca stany magazynowe z kopii sprzed HARD_END.
 */
export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  let body: PublicationRequest;
  try {
    body = (await req.json()) as PublicationRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const action = body?.action;
  // Tylko cyfry i bez powtórzeń — walidacja na granicy trasy, tak jak w
  // /api/allegro/save i /api/descriptions/apply.
  const offerIds = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((id) => String(id ?? "").trim())
        .filter((id) => /^\d+$/.test(id)),
    ),
  );
  /**
   * TRYB PRÓBNY JEST DOMYŚLNY — realna zmiana publikacji wymaga jawnego
   * `dryRun: false`. To ta sama konwencja co w /api/cleanup/remove
   * i /api/descriptions/apply: brak pola, `null` czy literówka znaczą
   * „nic nie zmieniaj". UI wysyła `dryRun: false` świadomie, po potwierdzeniu
   * w dialogu.
   */
  const dryRun = body?.dryRun !== false;

  if (!action || !VALID_ACTIONS.includes(action)) {
    return NextResponse.json<ApiErrorBody>(
      {
        error:
          "Nieprawidłowa akcja (oczekiwano END, ACTIVATE, HARD_END lub RESTORE_STOCK).",
      },
      { status: 400 },
    );
  }
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do przetworzenia." },
      { status: 400 },
    );
  }
  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Zbyt wiele ofert w jednym żądaniu (${offerIds.length}). Maksimum to ${MAX_OFFERS_PER_REQUEST} — podziel operację na mniejsze części.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  try {
    let accountId = body.accountId;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    if (dryRun) {
      // Nic nie wysyłamy do Allegro. Raport ma ten sam kształt co realny wynik,
      // żeby UI nie musiał obsługiwać drugiego formatu odpowiedzi.
      const labels: Record<PublicationRequestAction, string> = {
        END: "zakończenie publikacji",
        ACTIVATE: "przywrócenie publikacji",
        HARD_END: "kopia stanów + wyzerowanie stanu + zakończenie publikacji",
        RESTORE_STOCK: "przywrócenie stanów magazynowych z kopii",
      };
      // „Przywróć oferty” (W2, audyt 10.12): tryb próbny czyta stan ofert i mówi, co naprawdę
      // zostanie przywrócone — sam odczyt, zero zapisów.
      const preview =
        action === "ACTIVATE"
          ? planActivate(offerIds, await readOfferStates(accountId, offerIds, Date.now() + PREVIEW_BUDGET_MS))
          : undefined;
      // „Przywróć stany” (K2, audyt 10.12): ilość i data kopii każdej oferty — sam odczyt magazynu kopii.
      const stockPreview =
        action === "RESTORE_STOCK"
          ? planStockRestore(offerIds, await getStockBackupPicks(offerIds, accountId))
          : undefined;
      return NextResponse.json<PublicationResult>({
        ok: true,
        action,
        requested: offerIds.length,
        success: 0,
        failed: 0,
        pending: 0,
        errors: [],
        dryRun: true,
        ...(preview ? { preview } : {}),
        ...(stockPreview ? { stockPreview } : {}),
        message: preview
          ? `Tryb próbny: do przywrócenia ${preview.toActivate}, już aktywne ${preview.alreadyActive}, nie udało się sprawdzić ${preview.unknown}. Nic nie zostało zmienione w Allegro.`
          : stockPreview
            ? `Tryb próbny: z kopią ${stockPreview.withBackup}, bez kopii ${stockPreview.withoutBackup}, kopia z zerem ${stockPreview.zeroBackups}. Nic nie zostało zmienione w Allegro.`
            : `Tryb próbny: ${offerIds.length} ofert do przetworzenia (${labels[action]}). Nic nie zostało zmienione w Allegro.`,
      });
    }

    const result =
      action === "HARD_END"
        ? await hardEndOffers(accountId, offerIds)
        : action === "RESTORE_STOCK"
          ? await restoreOfferQuantities(accountId, offerIds)
          : await changeOffersPublication(accountId, offerIds, action);
    // 🔴 Odczyt kontrolny (K1, audyt 10.12): „ok” tylko wtedy, gdy oferta naprawdę ma oczekiwany
    // stan. Sam status zadania Allegro nie wystarcza (zasada domu 1).
    const remaining = REQUEST_BUDGET_MS - (Date.now() - startedAt);
    const verified = await verifyPublicationResult(
      accountId,
      result,
      Math.max(5_000, Math.min(VERIFY_BUDGET_MS, remaining)),
    );
    // Znacznik „przywrócono” (K2) tylko dla ofert, których ilość potwierdził odczyt: zero
    // odczytane przy następnym trwałym wyłączeniu będzie wtedy realne (wyprzedane), nie nasze.
    // Pomocniczy — nie blokuje wyniku, raportuje { saved, missing }.
    let stockMark: { saved: number; missing: number } | undefined;
    if (action === "RESTORE_STOCK") {
      const restored = (verified.offers ?? [])
        .filter((o) => o.status === "ok" && o.expectedStock !== undefined)
        .map((o) => ({
          offerId: o.offerId,
          pick:
            o.backupAt !== undefined
              ? { available: o.expectedStock as number, timestamp: o.backupAt, source: "offer" as const }
              : undefined,
        }));
      stockMark = await markStockRestored(accountId, restored);
      if (stockMark.missing > 0) {
        console.warn(`[publication] RESTORE_STOCK konto ${accountId}: znacznik „przywrócono” niezapisany dla ${stockMark.missing} ofert`);
      }
    }
    // Historia operacji (W3) — pomocnicza, nie blokuje wyniku.
    const history = await recordPublicationOperation(accountId, verified);
    return NextResponse.json({ ...verified, ...(stockMark ? { stockMark } : {}), history: { saved: history.saved } });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas zmiany publikacji ofert." },
      { status: 500 },
    );
  }
}

/**
 * GET /api/allegro/publication?accountId=…[&id=…] — historia operacji zakładki 03
 * (bez `id`: ostatnie operacje konta; z `id`: wynik per oferta jednej operacji). Sam odczyt magazynu.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  let accountId = url.searchParams.get("accountId") ?? "";
  try {
    const status = await getConnectionStatus();
    if (!accountId) accountId = status.activeId ?? "";
    // Tylko konto faktycznie podłączone — `accountId` z adresu trafia do klucza magazynu.
    if (accountId && !status.accounts.some((a) => a.id === accountId)) {
      return NextResponse.json<ApiErrorBody>({ error: "Nieznane konto Allegro.", code: "no_account" }, { status: 400 });
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }
    const id = url.searchParams.get("id");
    if (id) {
      const op = await readPublicationOperation(accountId, id);
      if (!op) return NextResponse.json<ApiErrorBody>({ error: "Nie ma takiej operacji (mogła wygasnąć)." }, { status: 404 });
      return NextResponse.json({ operation: op });
    }
    return NextResponse.json({ entries: await listPublicationHistory(accountId) });
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nie udało się odczytać historii operacji." }, { status: 500 });
  }
}
