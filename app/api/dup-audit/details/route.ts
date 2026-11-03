import { NextRequest, NextResponse } from "next/server";

import { DETAILS_MAX_OFFERS, readOfferDetails } from "@/lib/dup-audit-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
/** Klient HTTP sam czeka po 429 (do ~30 s na próbę) — zapas ponad budżet odczytów. */
export const maxDuration = 120;

/** Po tym czasie nie zaczynamy kolejnych odczytów (reszta = „nie podjęto próby”). */
const READ_BUDGET_MS = 50_000;

/**
 * POST /api/dup-audit/details  { accountId, offerIds ≤ 60 }
 * Data utworzenia, status i sygnatura ofert z grup dubli — świeży odczyt
 * `GET /sale/product-offers/{id}`. TYLKO odczyt.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: unknown; offerIds?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const accountId = String(body?.accountId ?? "").trim();
  const offerIds = Array.from(
    new Set((Array.isArray(body?.offerIds) ? body.offerIds : []).map((i) => String(i ?? "").trim()).filter((i) => /^\d+$/.test(i))),
  );
  if (!accountId || offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Podaj konto i numery ofert." }, { status: 400 });
  }
  if (offerIds.length > DETAILS_MAX_OFFERS) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Zbyt wiele ofert w jednym żądaniu (${offerIds.length}). Maksimum to ${DETAILS_MAX_OFFERS}.`, code: "too_many_offers" },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(await readOfferDetails(accountId, offerIds, READ_BUDGET_MS));
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się odczytać ofert." },
      { status: 500 },
    );
  }
}
