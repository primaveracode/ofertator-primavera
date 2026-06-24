import { NextRequest, NextResponse } from "next/server";

import { AllegroError, copyOffer } from "@/lib/allegro";
import type { ApiErrorBody, CopyOfferFields, CopyOfferRequest } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const DEFAULT_FIELDS: CopyOfferFields = {
  images: false,
  description: false,
  parameters: false,
  delivery: false,
  returns: false,
  warranty: false,
  price: false,
  quantity: false,
};

/**
 * POST /api/allegro/copy
 * Kopiuje ofertę z jednego konta Allegro na drugie (wybrane pola).
 */
export async function POST(req: NextRequest) {
  let body: CopyOfferRequest;
  try {
    body = (await req.json()) as CopyOfferRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerId = (body?.offerId ?? "").toString().trim();
  const sourceAccountId = (body?.sourceAccountId ?? "").toString();
  const targetAccountId = (body?.targetAccountId ?? "").toString();

  if (!offerId || !sourceAccountId || !targetAccountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Podaj ID oferty oraz konto źródłowe i docelowe." },
      { status: 400 },
    );
  }
  if (sourceAccountId === targetAccountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Konto źródłowe i docelowe muszą być różne." },
      { status: 400 },
    );
  }

  try {
    const result = await copyOffer({
      offerId,
      sourceAccountId,
      targetAccountId,
      publish: Boolean(body?.publish),
      fields: { ...DEFAULT_FIELDS, ...(body?.fields ?? {}) },
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas kopiowania oferty." },
      { status: 500 },
    );
  }
}
