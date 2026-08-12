import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  restoreOfferImages,
} from "@/lib/allegro";
import { listImageBackups } from "@/lib/image-backup-store";
import type {
  ApiErrorBody,
  ImageBackupsResponse,
  ImageRemovalResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** GET /api/cleanup/backups?accountId= — lista kopii zdjęć (najnowsze pierwsze). */
export async function GET(req: NextRequest) {
  try {
    let accountId = req.nextUrl.searchParams.get("accountId") || undefined;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    const backups = await listImageBackups(accountId);
    return NextResponse.json<ImageBackupsResponse>({ backups });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się pobrać kopii zdjęć." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/cleanup/backups — przywraca zdjęcia z kopii.
 * Body: { accountId?, offerIds: string[] }.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: string; offerIds?: string[] };
  try {
    body = (await req.json()) as { accountId?: string; offerIds?: string[] };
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
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do przywrócenia." },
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

    const results: ImageRemovalResult[] = [];
    for (const offerId of offerIds) {
      try {
        const out = await restoreOfferImages(accountId, offerId);
        results.push({
          offerId,
          status: "ok",
          removed: 0,
          message: `Przywrócono ${out.restored} zdjęć.`,
        });
      } catch (err) {
        results.push({
          offerId,
          status: "error",
          removed: 0,
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się przywrócić zdjęć.",
        });
      }
    }
    return NextResponse.json({ results, dryRun: false });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przywracania zdjęć." },
      { status: 500 },
    );
  }
}
