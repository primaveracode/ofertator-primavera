import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus, getOfferImages } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import type {
  ApiErrorBody,
  OfferImagesRequest,
  OfferImagesResponse,
  PublicationErrorItem,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Ile ofert na jedno żądanie (operacja jest darmowa, więc może być hurtem). */
const MAX_OFFERS_PER_REQUEST = 20;
/** Ile ofert z żądania czytamy naraz. */
const READ_CONCURRENCY = 8;

/**
 * POST /api/cleanup/images
 *
 * Zwraca zdjęcia wskazanych ofert BEZ analizy modelem — czyli **bez kosztu**.
 * Istnieje dlatego, że podmiana zdjęcia nie wymaga oceny galerii: żeby wymienić
 * zdjęcie produktu, który dostał nową sesję, nie ma sensu płacić za vision.
 *
 * Body: { accountId?, offerIds: string[] }.
 */
export async function POST(req: NextRequest) {
  let body: OfferImagesRequest;
  try {
    body = (await req.json()) as OfferImagesRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerIds = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((s) => String(s).trim())
        .filter((s) => /^\d+$/.test(s)),
    ),
  );

  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    // Ciche ucięcie wyglądało jak wczytanie wszystkich ofert (zasada domu nr 5).
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${offerIds.length}, limit ${MAX_OFFERS_PER_REQUEST}) — wyślij je paczkami.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert." },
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

    const offers: OfferImagesResponse["offers"] = [];
    const errors: PublicationErrorItem[] = [];

    // Oferty czytamy równolegle (wcześniej jedna po drugiej); kolejność przywracamy niżej.
    const account = accountId;
    await runWithConcurrency(offerIds, READ_CONCURRENCY, async (offerId) => {
      try {
        offers.push(await getOfferImages(account, offerId));
      } catch (err) {
        // Jedna niedostępna oferta nie może przerwać wczytywania pozostałych.
        errors.push({
          offerId,
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się pobrać zdjęć tej oferty.",
        });
      }
    });
    const order = new Map(offerIds.map((id, i) => [id, i]));
    offers.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

    return NextResponse.json<OfferImagesResponse>({ offers, errors });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas pobierania zdjęć ofert." },
      { status: 500 },
    );
  }
}
