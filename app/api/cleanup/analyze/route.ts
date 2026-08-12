import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus, getOfferImages } from "@/lib/allegro";
import { AnthropicError } from "@/lib/anthropic";
import {
  analyzeOfferImages,
  DEFAULT_ANALYSIS_SETTINGS,
} from "@/lib/image-analysis";
import type {
  AnalyzeImagesRequest,
  AnalyzeImagesResponse,
  ApiErrorBody,
  OfferAnalysisResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert wolno przetworzyć w jednym żądaniu (UI woła po jednej — progres). */
const MAX_OFFERS_PER_REQUEST = 5;

/**
 * POST /api/cleanup/analyze
 * Pobiera zdjęcia wskazanych ofert i klasyfikuje je modelem wizualnym.
 * Body: { accountId?, offerIds: string[], settings }.
 */
export async function POST(req: NextRequest) {
  let body: AnalyzeImagesRequest;
  try {
    body = (await req.json()) as AnalyzeImagesRequest;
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
  ).slice(0, MAX_OFFERS_PER_REQUEST);

  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert do analizy." },
      { status: 400 },
    );
  }

  const settings = {
    ...DEFAULT_ANALYSIS_SETTINGS,
    ...(body?.settings ?? {}),
    criteria: {
      ...DEFAULT_ANALYSIS_SETTINGS.criteria,
      ...(body?.settings?.criteria ?? {}),
    },
  };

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

    const results: OfferAnalysisResult[] = [];
    let analyzedImages = 0;
    let cachedImages = 0;
    let failedImages = 0;

    for (const offerId of offerIds) {
      try {
        const info = await getOfferImages(accountId, offerId);

        // Zdjęcia z katalogu produktów są nieedytowalne — nie ma czego czyścić.
        if (info.usesCatalogImages) {
          results.push({
            offerId: info.offerId,
            name: info.name,
            status: info.status,
            thumbnail: info.catalogImages[0],
            imageCount: info.catalogImages.length,
            flaggedCount: 0,
            dirtyCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: true,
            error: "Zdjęcia z katalogu — brak możliwości edycji.",
          });
          continue;
        }

        if (info.images.length === 0) {
          results.push({
            offerId: info.offerId,
            name: info.name,
            status: info.status,
            imageCount: 0,
            flaggedCount: 0,
            dirtyCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: false,
            error: "Oferta nie ma zdjęć.",
          });
          continue;
        }

        const { images, analyzed, fromCache, failed } = await analyzeOfferImages(
          info.images,
          settings,
        );
        analyzedImages += analyzed;
        cachedImages += fromCache;
        failedImages += failed;

        // BLAD (awaria/odmowa) NIE jest werdyktem — nie liczymy go do oznaczonych.
        const flagged = images.filter(
          (i) =>
            !i.skipped &&
            (i.verdict === "ZASMIECONE" || i.verdict === "PODEJRZANE"),
        );
        const dirty = images.filter((i) => !i.skipped && i.verdict === "ZASMIECONE");
        const errored = images.filter((i) => i.verdict === "BLAD");

        results.push({
          offerId: info.offerId,
          name: info.name,
          status: info.status,
          thumbnail: info.images[0],
          imageCount: info.images.length,
          flaggedCount: flagged.length,
          dirtyCount: dirty.length,
          errorCount: errored.length,
          maxConfidence: flagged.reduce((m, i) => Math.max(m, i.confidence), 0),
          images,
          catalogOnly: false,
          // Zdjęcia z karty produktu — Allegro pokazuje je w ofercie obok
          // naszych, więc UI musi je pokazać, choć nie da się ich edytować.
          catalogImages: info.catalogImages,
          // Zdjęcia z treści opisu — osobne miejsce, osobna ścieżka podmiany.
          descriptionImages: info.descriptionImages,
          // Gdy ŻADNEGO zdjęcia nie udało się ocenić, powiedz to wprost —
          // inaczej „0 oznaczonych" wyglądałoby jak czysta oferta.
          error:
            errored.length === images.filter((i) => !i.skipped).length &&
            errored.length > 0
              ? `Nie udało się ocenić żadnego zdjęcia: ${errored[0].error ?? "błąd analizy"}`
              : undefined,
        });
      } catch (err) {
        // Jedna niedostępna oferta nie może przerwać całej analizy.
        results.push({
          offerId,
          name: "",
          imageCount: 0,
          flaggedCount: 0,
          dirtyCount: 0,
          maxConfidence: 0,
          images: [],
          catalogOnly: false,
          error:
            err instanceof AllegroError || err instanceof AnthropicError
              ? err.message
              : "Nie udało się przeanalizować oferty.",
        });
      }
    }

    return NextResponse.json<AnalyzeImagesResponse>({
      results,
      analyzedImages,
      cachedImages,
      failedImages,
    });
  } catch (err) {
    if (err instanceof AllegroError || err instanceof AnthropicError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas analizy zdjęć." },
      { status: 500 },
    );
  }
}
