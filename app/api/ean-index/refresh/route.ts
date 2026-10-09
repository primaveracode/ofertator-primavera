import { NextRequest, NextResponse } from "next/server";

import { REFRESH_MAX_OFFERS, refreshOffers } from "@/lib/ean-index-search";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/ean-index/refresh  { refs: [{ accountId, offerId }] }
 * Czyta wskazane oferty NA ŻYWO z Allegro i poprawia indeks („Odśwież ten EAN").
 * Z Allegro wyłącznie odczyt. Powyżej limitu — odmowa całego żądania.
 */
export async function POST(req: NextRequest) {
  let body: { refs?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const refs = Array.isArray(body?.refs)
    ? (body.refs as unknown[])
        .map((r) => r as { accountId?: unknown; offerId?: unknown })
        .filter((r) => typeof r?.accountId === "string" && typeof r?.offerId === "string")
        .map((r) => ({ accountId: String(r.accountId), offerId: String(r.offerId) }))
    : [];
  if (refs.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak ofert do odświeżenia.", code: "no_offers" }, { status: 400 });
  }
  if (refs.length > REFRESH_MAX_OFFERS) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Za dużo ofert naraz (${refs.length}, limit ${REFRESH_MAX_OFFERS}).`, code: "too_many_offers" },
      { status: 400 },
    );
  }
  return NextResponse.json(await refreshOffers(refs));
}
