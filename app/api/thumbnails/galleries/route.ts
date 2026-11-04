import { NextRequest, NextResponse } from "next/server";

import { AllegroError } from "@/lib/allegro";
// Zakaz NIVEA (analysisExclusionFor) + zestawy (04.11) — lib/thumbnail-multipack.ts
import { thumbnailExclusionFor } from "@/lib/thumbnail-multipack";
import { runWithConcurrency } from "@/lib/concurrency";
import { isEroticaCategory, readOfferForThumbnails } from "@/lib/thumbnail-scan";
import type { ApiErrorBody, ThumbnailGalleriesResponse, ThumbnailGalleryItem } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Ofert na żądanie — klient dzieli dłuższe listy na paczki. */
const MAX_OFFERS_PER_REQUEST = 20;
const CONCURRENCY = 6;
/** Budżet czasu pod `maxDuration = 60`. */
const TIME_BUDGET_MS = 50_000;

/**
 * POST /api/thumbnails/galleries  { accountId, offerIds: string[] }
 * Pełne galerie ofert (własne zdjęcia w kolejności z Allegro, zdjęcia z karty
 * produktu, kategoria, Erotyka, EAN). Tylko odczyt.
 *
 * Powyżej limitu — odmowa CAŁEGO żądania (zasada domu nr 5), nie obcięcie.
 * Oferta, do której zabrakło czasu, wraca jako „nie podjęto próby".
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: unknown; offerIds?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano konta Allegro.", code: "no_account" },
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
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert.", code: "no_offers" },
      { status: 400 },
    );
  }
  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu: ${offerIds.length}. Limit to ${MAX_OFFERS_PER_REQUEST}.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  const startedAt = Date.now();
  const results = await runWithConcurrency(offerIds, CONCURRENCY, async (offerId): Promise<ThumbnailGalleryItem> => {
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      return { offerId, ok: false, notAttempted: true, error: "Nie podjęto próby (limit czasu żądania)." };
    }
    try {
      const data = await readOfferForThumbnails(accountId, offerId);
      const exclusion = thumbnailExclusionFor(data.title);
      if (exclusion) {
        // Zakaz NIVEA: nie zwracamy zdjęć — klient nie ma czego analizować.
        return { offerId, ok: true, excluded: exclusion.reason, title: data.title, status: data.status };
      }
      return {
        offerId,
        ok: true,
        title: data.title,
        status: data.status,
        images: data.images,
        catalogImages: data.catalogImages,
        usesCatalogImages: data.usesCatalogImages,
        categoryId: data.categoryId,
        erotica: await isEroticaCategory(accountId, data.categoryId),
        productId: data.productId,
        ean: data.ean,
      };
    } catch (err) {
      return {
        offerId,
        ok: false,
        error: err instanceof AllegroError || err instanceof Error ? err.message : "Nieznany błąd odczytu oferty.",
      };
    }
  });

  return NextResponse.json<ThumbnailGalleriesResponse>({ results });
}
