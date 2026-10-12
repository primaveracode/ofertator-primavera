import { NextRequest, NextResponse } from "next/server";

import { PREPARE_MAX_OFFERS, prepareOffers } from "@/lib/ean-photo-prepare";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/ean-photos/prepare  { refs: [{ accountId, offerId }] }
 * „Zmiana zdjęć po EAN", etap 3: świeży odczyt galerii, statusu i karty produktu
 * wskazanych ofert — podstawa podglądu „przed → po". Z Allegro WYŁĄCZNIE odczyt.
 * Powyżej limitu — odmowa całego żądania (klient dzieli listę na paczki).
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
    return NextResponse.json<ApiErrorBody>({ error: "Brak ofert do odczytu.", code: "no_offers" }, { status: 400 });
  }
  if (refs.length > PREPARE_MAX_OFFERS) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Za dużo ofert naraz (${refs.length}, limit ${PREPARE_MAX_OFFERS}).`, code: "too_many_offers" },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json({ offers: await prepareOffers(refs) });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się odczytać ofert: ${err instanceof Error ? err.message : String(err)}`, code: "prepare_failed" },
      { status: 500 },
    );
  }
}
