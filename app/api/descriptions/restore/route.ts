import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { listDescriptionBackups } from "@/lib/description-backup-store";
import { restoreOfferDescription } from "@/lib/offer-description";
import type {
  ApiErrorBody,
  DescriptionApplyResult,
  DescriptionBackupsResponse,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const ITEM_CONCURRENCY = 5;

/** GET /api/descriptions/restore?accountId= — lista kopii opisów (najnowsze pierwsze). */
export async function GET(req: NextRequest) {
  try {
    let accountId = req.nextUrl.searchParams.get("accountId") || undefined;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    const backups = await listDescriptionBackups(accountId);
    return NextResponse.json<DescriptionBackupsResponse>({ backups });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się pobrać kopii opisów." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/descriptions/restore — przywraca opisy z kopii zapisanych przed
 * ostatnią zmianą. Body: { accountId?, offerIds: string[] }.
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
  ).slice(0, 50);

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

    const results: DescriptionApplyResult[] = [];
    // Równolegle — każda oferta to osobny odczyt kopii i osobny PATCH.
    await runWithConcurrency(offerIds, ITEM_CONCURRENCY, async (offerId) => {
      try {
        const out = await restoreOfferDescription(accountId, offerId);
        results.push({
          offerId,
          status: "ok",
          sections: out.counts.sections,
          textItems: out.counts.textItems,
          imageItems: out.counts.imageItems,
          message: `Przywrócono opis (${out.counts.sections} sekcji).`,
        });
      } catch (err) {
        results.push({
          offerId,
          status: err instanceof AllegroError && err.code === "no_backup" ? "skipped" : "error",
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się przywrócić opisu.",
        });
      }
    });

    // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
    const order = new Map(offerIds.map((x, i) => [x, i]));
    results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

    return NextResponse.json({ results, dryRun: false });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przywracania opisów." },
      { status: 500 },
    );
  }
}
