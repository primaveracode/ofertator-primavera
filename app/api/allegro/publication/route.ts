import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  changeOffersPublication,
  getConnectionStatus,
  hardEndOffers,
} from "@/lib/allegro";
import type {
  ApiErrorBody,
  PublicationRequest,
  PublicationRequestAction,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const VALID_ACTIONS: PublicationRequestAction[] = ["END", "ACTIVATE", "HARD_END"];

/**
 * POST /api/allegro/publication
 * Kończy (END) lub przywraca (ACTIVATE) publikację ofert na wybranym koncie
 * (domyślnie aktywnym). Body: { accountId?, offerIds: string[], action }.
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
      { error: "Nieprawidłowa akcja (oczekiwano END, ACTIVATE lub HARD_END)." },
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
