import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  changeOffersPublication,
  getConnectionStatus,
  hardEndOffers,
  restoreOfferQuantities,
} from "@/lib/allegro";
import type {
  ApiErrorBody,
  PublicationRequest,
  PublicationRequestAction,
} from "@/types";

export const dynamic = "force-dynamic";
/**
 * 300 s (domyślny pułap platformy) zamiast 120 s. HARD_END wykonuje teraz trzy
 * etapy — kopia stanów, zerowanie, END — a każde polecenie grupowe ma własne
 * odpytywanie o status. Zapas czasu jest tu po to, żeby operacja DOKOŃCZYŁA się
 * w jednym żądaniu; wcześniej dwa etapy mieściły się w 120 s bez marginesu.
 */
export const maxDuration = 300;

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
  const offerIds = Array.isArray(body?.offerIds) ? body.offerIds : [];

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

    const result =
      action === "HARD_END"
        ? await hardEndOffers(accountId, offerIds)
        : action === "RESTORE_STOCK"
          ? await restoreOfferQuantities(accountId, offerIds)
          : await changeOffersPublication(accountId, offerIds, action);
    return NextResponse.json(result);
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
