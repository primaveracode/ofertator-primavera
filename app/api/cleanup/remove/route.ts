import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  getOfferImages,
  removeOfferImages,
} from "@/lib/allegro";
import type {
  ApiErrorBody,
  ImageRemovalResult,
  RemoveImagesRequest,
  RemoveImagesResponse,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/cleanup/remove
 * Usuwa wskazane zdjęcia z ofert (PATCH z pełną listą zdjęć do zachowania).
 * Body: { accountId?, targets: [{offerId, removeUrls}], dryRun, allowThumbnailRemoval }.
 *
 * `dryRun: true` NIE wysyła nic do Allegro — zwraca dokładny payload (listę
 * zdjęć, która zostałaby zapisana) do podglądu w UI. Brak `dryRun` w żądaniu
 * traktujemy jako dry-run (bezpieczna domyślna wartość).
 */
export async function POST(req: NextRequest) {
  let body: RemoveImagesRequest;
  try {
    body = (await req.json()) as RemoveImagesRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const targets = (Array.isArray(body?.targets) ? body.targets : [])
    .map((t) => ({
      offerId: String(t?.offerId ?? "").trim(),
      removeUrls: Array.isArray(t?.removeUrls)
        ? t.removeUrls.map((u) => String(u)).filter(Boolean)
        : [],
    }))
    .filter((t) => /^\d+$/.test(t.offerId) && t.removeUrls.length > 0);

  if (targets.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak zdjęć wskazanych do usunięcia." },
      { status: 400 },
    );
  }

  // Domyślnie dry-run: usuwamy tylko na wyraźne `dryRun: false`.
  const dryRun = body?.dryRun !== false;
  const allowThumbnailRemoval = body?.allowThumbnailRemoval === true;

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

    const results: ImageRemovalResult[] = [];

    for (const target of targets) {
      try {
        if (dryRun) {
          // Podgląd: policz payload dokładnie tak, jak zrobi to zapis.
          const info = await getOfferImages(accountId, target.offerId);
          if (info.usesCatalogImages) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message: "Zdjęcia z katalogu produktów — brak możliwości edycji.",
            });
            continue;
          }
          const toRemove = new Set(target.removeUrls);
          const kept = info.images.filter((u) => !toRemove.has(u));
          const removesThumbnail =
            info.images.length > 0 && toRemove.has(info.images[0]);

          if (kept.length === 0) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message:
                "Wszystkie zdjęcia oznaczone — wymagana ręczna weryfikacja (oferta musi zachować co najmniej jedno zdjęcie).",
            });
            continue;
          }
          if (removesThumbnail && !allowThumbnailRemoval) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message:
                "Zaznaczono miniaturę (pierwsze zdjęcie) — wymaga osobnego potwierdzenia.",
            });
            continue;
          }
          results.push({
            offerId: target.offerId,
            status: "dry-run",
            removed: info.images.length - kept.length,
            keptUrls: kept,
            message: `PATCH /sale/product-offers/${target.offerId} → images: ${kept.length} URL-i do zachowania.`,
          });
          continue;
        }

        const out = await removeOfferImages({
          accountId,
          offerId: target.offerId,
          removeUrls: target.removeUrls,
          allowThumbnailRemoval,
        });
        results.push({
          offerId: out.offerId,
          status: out.removed > 0 ? "ok" : "skipped",
          removed: out.removed,
          keptUrls: out.keptUrls,
          message:
            out.removed > 0
              ? undefined
              : "Nie znaleziono wskazanych zdjęć w ofercie — nic nie zmieniono.",
        });
      } catch (err) {
        // Błąd jednej oferty nie może zatrzymać pozostałych — raport per oferta.
        const isGuard =
          err instanceof AllegroError &&
          [
            "catalog_images",
            "thumbnail_protected",
            "would_remove_all",
            "no_images",
          ].includes(err.code);
        results.push({
          offerId: target.offerId,
          status: isGuard ? "skipped" : "error",
          removed: 0,
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się zmienić zdjęć oferty.",
        });
      }
    }

    return NextResponse.json<RemoveImagesResponse>({ results, dryRun });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas usuwania zdjęć." },
      { status: 500 },
    );
  }
}
