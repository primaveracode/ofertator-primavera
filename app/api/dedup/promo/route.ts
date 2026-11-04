import { NextRequest, NextResponse } from "next/server";

import { fetchPromotedOfferIds } from "@/lib/dedup-fetch";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Budżet przeglądania listy promowania pod `maxDuration` (z zapasem na 429). */
const PROMO_BUDGET_MS = 40_000;

/**
 * POST /api/dedup/promo  { accountId }
 * Oferty konta z aktywnym promowaniem (`GET /sale/offers/promo-options`) — kryterium
 * „która oferta zostaje” (D-30). TYLKO odczyt; błąd = `complete: false`, nie 5xx.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const accountId = String(body?.accountId ?? "").trim();
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
  }
  const result = await fetchPromotedOfferIds(accountId, PROMO_BUDGET_MS);
  console.log(
    "[dedup] promowanie",
    JSON.stringify({ konto: accountId, promowane: result.promoted.length, komplet: result.complete, blad: result.error }),
  );
  return NextResponse.json(result);
}
