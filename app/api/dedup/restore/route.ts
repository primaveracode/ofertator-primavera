import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { restoreDuplicateOffers } from "@/lib/dedup-apply";
import type { ApiErrorBody, DedupRestoreResponse } from "@/types";

export const dynamic = "force-dynamic";
// 300 s: od D-29 przywracamy do 200 ofert naraz (odczyt → ACTIVATE → dwa odczyty).
export const maxDuration = 300;

/**
 * POST /api/dedup/restore — przywraca (ACTIVATE) oferty zakończone przez Duplikaty.
 * Body: { accountId?, offerIds: string[], dryRun }.
 *
 * `dryRun` DOMYŚLNY (`dryRun !== false`) — tryb próbny tylko czyta stan ofert.
 * Zapis: polecenie ACTIVATE → odczyt potwierdzający → wpis w dzienniku.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: string; offerIds?: string[]; dryRun?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const dryRun = body?.dryRun !== false;
  try {
    let accountId = body.accountId;
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? undefined;
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }
    const out = await restoreDuplicateOffers({
      accountId,
      offerIds: Array.isArray(body.offerIds) ? body.offerIds : [],
      dryRun,
    });
    return NextResponse.json<DedupRestoreResponse>(out);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>({ error: err.message, code: err.code }, { status: err.status });
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przywracania ofert." },
      { status: 500 },
    );
  }
}
