import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getOffer } from "@/lib/allegro";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/allegro/offer/{offerId}
 * Pobiera ofertę z Allegro (np. do auto-pobrania aktualnego tytułu po ID).
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { offerId: string } },
) {
  try {
    const offer = await getOffer(params.offerId);
    return NextResponse.json(offer);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas pobierania oferty." },
      { status: 500 },
    );
  }
}
