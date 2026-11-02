import { NextResponse } from "next/server";

import { searchRepublishOffers } from "@/lib/republish-search";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Budżet odczytów na żywo pod `maxDuration = 60` (z zapasem na odpowiedź). */
const LIVE_BUDGET_MS = 40_000;

/**
 * GET /api/republish/search
 * Oferty z włączonym wznawianiem (`publication.republish`) na wszystkich kontach —
 * z indeksu ofert zakładki 09, z tytułem, statusem i liczbą sztuk odczytanymi na
 * żywo. TYLKO odczyt: niczego nie zmienia w Allegro ani w indeksie.
 */
export async function GET() {
  try {
    return NextResponse.json(await searchRepublishOffers(LIVE_BUDGET_MS));
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się przeszukać ofert." },
      { status: 500 },
    );
  }
}
