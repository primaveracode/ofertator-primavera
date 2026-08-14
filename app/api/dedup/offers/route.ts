import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { fetchDedupOffers } from "@/lib/dedup-fetch";
import type { ApiErrorBody, DedupOffersRequest, DedupOffersResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Ile ofert wolno pobrać w jednym żądaniu.
 *
 * EAN wymaga jednego `GET /sale/product-offers/{id}` NA OFERTĘ (lista ofert
 * Allegro nie zawiera EAN-u), więc skan całego konta musi być dzielony na
 * porcje po stronie przeglądarki — inaczej rozbiłby się o `maxDuration`.
 * Przy 200 ofertach i współbieżności 6 jedna porcja to kilkanaście sekund.
 */
const MAX_IDS_PER_REQUEST = 200;

/**
 * POST /api/dedup/offers
 * Pobiera dane ofert wraz z EAN-em — operacja WYŁĄCZNIE CZYTAJĄCA.
 * Body: { accountId?, offerIds: string[], includeDescription? }.
 *
 * Nie grupuje i nie klasyfikuje: raport składa przeglądarka z czystego modułu
 * `lib/dedup-detect.ts`, dzięki czemu zmiana progów nie wymaga ponownego
 * pobierania danych z Allegro.
 */
export async function POST(req: NextRequest) {
  let body: DedupOffersRequest;
  try {
    body = (await req.json()) as DedupOffersRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerIds = Array.isArray(body?.offerIds) ? body.offerIds : [];
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do pobrania." },
      { status: 400 },
    );
  }
  if (offerIds.length > MAX_IDS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${offerIds.length}). Maksimum to ${MAX_IDS_PER_REQUEST} — podziel listę na porcje.`,
        code: "too_many_ids",
      },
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

    const data = await fetchDedupOffers({
      accountId,
      offerIds,
      includeDescription: body.includeDescription !== false,
    });
    return NextResponse.json<DedupOffersResponse>(data);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas pobierania danych ofert." },
      { status: 500 },
    );
  }
}
