import { NextRequest, NextResponse } from "next/server";

import { searchByLine } from "@/lib/ean-index-search";
import { queryTokens } from "@/lib/ean-search";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/ean-index/search?q=Essence+Poutline&brand=
 * Linia produktów w indeksie wszystkich kont, pogrupowana po EAN. Tylko odczyt
 * magazynu (bez Allegro). Za dużo trafień → `truncated` z liczbą (zawęź frazę).
 */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 200);
  const brand = (req.nextUrl.searchParams.get("brand") ?? "").slice(0, 100);
  const tokens = queryTokens(q);
  if (tokens.length === 0 || tokens.join("").length < 3) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Wpisz co najmniej 3 znaki frazy (np. „Essence Poutline”).", code: "short_query" },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(await searchByLine(q, brand));
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się przeszukać indeksu." },
      { status: 500 },
    );
  }
}
