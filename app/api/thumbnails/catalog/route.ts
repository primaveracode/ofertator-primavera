import { NextRequest, NextResponse } from "next/server";

import { AllegroError } from "@/lib/allegro";
// Zakaz NIVEA (analysisExclusionFor) + zestawy (04.11) — lib/thumbnail-multipack.ts
import { thumbnailExclusionFor } from "@/lib/thumbnail-multipack";
import { runWithConcurrency } from "@/lib/concurrency";
import { lookupCatalog, readOfferForThumbnails } from "@/lib/thumbnail-scan";
import type { ApiErrorBody, ThumbnailCatalogItem, ThumbnailCatalogResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Ofert na żądanie — klient dzieli dłuższe listy na paczki. */
const MAX_OFFERS_PER_REQUEST = 10;
/** Katalog Allegro ma osobny, niższy limit zapytań na użytkownika (429) — mała równoległość. */
const CONCURRENCY = 4;
/** Budżet czasu pod `maxDuration = 60`. */
const TIME_BUDGET_MS = 50_000;

/**
 * POST /api/thumbnails/catalog  { accountId, offerIds: string[] }
 * „Poprawa miniatur", ścieżka C: zdjęcia karty produktu Allegro dla ofert bez
 * packshotu. TYLKO ODCZYT (oferta + katalog), bez kosztów.
 *
 * Powyżej limitu — odmowa CAŁEGO żądania (zasada domu nr 5). Zakaz NIVEA
 * (zasada domu nr 11): oferta pominięta, bez zdjęć.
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
  const results = await runWithConcurrency(offerIds, CONCURRENCY, async (offerId): Promise<ThumbnailCatalogItem> => {
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      return { offerId, ok: false, notAttempted: true, error: "Nie podjęto próby (limit czasu żądania)." };
    }
    try {
      const data = await readOfferForThumbnails(accountId, offerId);
      const exclusion = thumbnailExclusionFor(data.title);
      if (exclusion) return { offerId, ok: true, excluded: exclusion.reason, title: data.title };
      const catalog = await lookupCatalog(accountId, data);
      return { offerId, ok: true, title: data.title, catalog };
    } catch (err) {
      return {
        offerId,
        ok: false,
        error: err instanceof AllegroError || err instanceof Error ? err.message : "Nieznany błąd odczytu katalogu.",
      };
    }
  });

  return NextResponse.json<ThumbnailCatalogResponse>({ results });
}
