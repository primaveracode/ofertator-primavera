import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  changeOffersPublication,
  getConnectionStatus,
  hardEndOffers,
  restoreOfferQuantities,
} from "@/lib/allegro";
import { OFFER_LOCKED_MESSAGE } from "@/lib/offer-lock";
import { guardActivation } from "@/lib/offer-lock-server";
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

const VALID_ACTIONS: PublicationRequestAction[] = [
  "END",
  "ACTIVATE",
  "HARD_END",
  "RESTORE_STOCK",
];

/**
 * Dokleja do wyniku oferty odrzucone przez blokadę zamkniętych ofert (06): każda to błąd per
 * oferta z komunikatem blokady, wynik przestaje być „ok”. Nic z nich nie poszło do Allegro.
 */
function withBlocked(result: PublicationResult, blocked: string[]): PublicationResult {
  if (blocked.length === 0) return result;
  const note = `Pominięto zablokowane (06 — blokada zamkniętych ofert): ${blocked.length} — nie wysłano ich do Allegro.`;
  return {
    ...result,
    ok: false,
    requested: result.requested + blocked.length,
    failed: result.failed + blocked.length,
    errors: [
      ...blocked.map((offerId) => ({ offerId, message: OFFER_LOCKED_MESSAGE, code: "offer_locked" })),
      ...result.errors,
    ],
    offers: [
      ...(result.offers ?? []),
      ...blocked.map((offerId) => ({ offerId, status: "error" as const, message: OFFER_LOCKED_MESSAGE })),
    ],
    message: result.message ? `${result.message} ${note}` : note,
  };
}

/**
 * POST /api/allegro/publication
 * Body: { accountId?, offerIds: string[], action }. Konto domyślnie aktywne.
 *
 *  - `END`           — kończy publikację (odwracalne przez ACTIVATE),
 *  - `ACTIVATE`      — przywraca publikację (NIE dla ofert z blokady zamkniętych ofert 06 —
 *                      te są odrzucane per oferta, a gdy są nimi wszystkie: 409 `offer_locked`),
 *  - `HARD_END`      — kopia stanów + wyzerowanie stanu + END,
 *  - `RESTORE_STOCK` — przywraca stany magazynowe z kopii sprzed HARD_END.
 */
export async function POST(req: NextRequest) {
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

    /*
     * BLOKADA ZAMKNIĘTYCH OFERT (06): zablokowanej oferty nie wolno wznowić. Odmowa per oferta
     * (nie wysyłamy jej do Allegro); gdy zablokowane są wszystkie — odmowa całego żądania (409).
     * Awaria odczytu blokady = odmowa (bezpieczniej niż wznowić ofertę, która miała zostać zamknięta).
     */
    let sendIds = offerIds;
    let blocked: string[] = [];
    if (action === "ACTIVATE") {
      try {
        const g = await guardActivation(accountId, offerIds, {
          record: !dryRun,
          where: "03 Wyłączanie ofert — przywrócenie publikacji",
        });
        sendIds = g.allowed;
        blocked = g.blocked;
      } catch {
        return NextResponse.json<ApiErrorBody>(
          {
            error:
              "Nie udało się sprawdzić blokady zamkniętych ofert (06) — przywracanie wstrzymane, nic nie wysłano do Allegro. Spróbuj ponownie.",
            code: "offer_lock_unavailable",
          },
          { status: 503 },
        );
      }
      if (sendIds.length === 0) {
        return NextResponse.json<ApiErrorBody>(
          {
            error:
              blocked.length === 1
                ? OFFER_LOCKED_MESSAGE
                : `Wszystkie wskazane oferty (${blocked.length}) są zablokowane (06 — blokada zamkniętych ofert). Zdejmij blokadę w zakładce Duplikaty, jeśli naprawdę mają wrócić do sprzedaży. Nic nie wysłano do Allegro.`,
            code: "offer_locked",
          },
          { status: 409 },
        );
      }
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
      return NextResponse.json<PublicationResult>(
        withBlocked(
          {
            ok: true,
            action,
            requested: sendIds.length,
            success: 0,
            failed: 0,
            pending: 0,
            errors: [],
            dryRun: true,
            message: `Tryb próbny: ${sendIds.length} ofert do przetworzenia (${labels[action]}). Nic nie zostało zmienione w Allegro.`,
          },
          blocked,
        ),
      );
    }

    const result =
      action === "HARD_END"
        ? await hardEndOffers(accountId, sendIds)
        : action === "RESTORE_STOCK"
          ? await restoreOfferQuantities(accountId, sendIds)
          : await changeOffersPublication(accountId, sendIds, action);
    return NextResponse.json(withBlocked(result, blocked));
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
