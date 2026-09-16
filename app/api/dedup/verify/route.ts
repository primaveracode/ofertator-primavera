import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { verifyDuplicateOffers } from "@/lib/dedup-apply";
import type { ApiErrorBody, DedupVerifyRequest, OfferCloseState } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/dedup/verify
 * Sprawdza PONOWNIE stan ofert, których zakończenia nie udało się potwierdzić.
 *
 * 🔴 Trasa jest WYŁĄCZNIE CZYTAJĄCA. Nie wysyła polecenia END i nie ma prawa
 * go wysłać — dlatego nie ma tu `dryRun`. Domknięcie statusu „niepotwierdzone"
 * nie może wymagać drugiego ZAPISU: powtórka to powtórzone ryzyko, a użytkownik
 * potrzebuje odpowiedzi na pytanie „co się właściwie stało", nie kolejnej próby.
 *
 * Istnienie tej trasy jest warunkiem uczciwości modelu statusów: skoro stan
 * `CLOSE_REQUESTED` / `VERIFICATION_PENDING` nigdy nie udaje zamknięcia, musi
 * istnieć tania droga do jego rozstrzygnięcia.
 */
const VERIFIABLE_STATES: OfferCloseState[] = [
  "CLOSE_REQUESTED",
  "VERIFICATION_PENDING",
  "INCONSISTENT",
];

export async function POST(req: NextRequest) {
  let body: DedupVerifyRequest;
  try {
    body = (await req.json()) as DedupVerifyRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const items = (Array.isArray(body?.items) ? body.items : [])
    .map((item) => ({
      offerId: String(item?.offerId ?? "").trim(),
      // Nieznany stan traktujemy jak „nie wiadomo", nie jak sukces.
      state: (VERIFIABLE_STATES.includes(item?.state as OfferCloseState)
        ? item.state
        : "VERIFICATION_PENDING") as OfferCloseState,
      name: item?.name,
    }))
    .filter((item) => /^\d+$/.test(item.offerId));

  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ofert do sprawdzenia." },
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

    return NextResponse.json(await verifyDuplicateOffers({ accountId, items }));
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas sprawdzania stanu ofert." },
      { status: 500 },
    );
  }
}
