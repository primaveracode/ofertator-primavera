import { NextRequest, NextResponse } from "next/server";

import { undoOfferPhotos, type UndoItemResult } from "@/lib/ean-photo-apply";
import { getOp, isValidOpId, recordUndo } from "@/lib/ean-photo-history";
import { APPLY_MAX_OFFERS } from "@/lib/ean-photo-publish";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TIME_BUDGET_MS = 250_000;

/**
 * POST /api/ean-photos/undo  { opId, dryRun, items: [{ accountId, offerId }] }
 * „Cofnij" z historii operacji (≤ 10 ofert na żądanie). `dryRun !== false` = nic nie zapisujemy.
 */
export async function POST(req: NextRequest) {
  let body: { opId?: unknown; dryRun?: unknown; items?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const dryRun = body?.dryRun !== false;
  if (!isValidOpId(body?.opId)) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak identyfikatora operacji.", code: "bad_op" }, { status: 400 });
  }
  const requested = Array.isArray(body?.items)
    ? (body.items as Array<Record<string, unknown>>)
        .filter((r) => typeof r?.accountId === "string" && typeof r?.offerId === "string")
        .map((r) => ({ accountId: String(r.accountId), offerId: String(r.offerId) }))
    : [];
  // Ta sama oferta podana dwa razy = jedno cofnięcie. Druga próba kończyła się „już cofnięte”
  // i w historii nadpisywała udane cofnięcie (audyt 10.12, D9).
  const refs = [...new Map(requested.map((r) => [`${r.accountId}:${r.offerId}`, r])).values()];
  if (refs.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak ofert do cofnięcia.", code: "no_offers" }, { status: 400 });
  }
  if (refs.length > APPLY_MAX_OFFERS) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Za dużo ofert naraz (${refs.length}, limit ${APPLY_MAX_OFFERS}).`, code: "too_many_offers" },
      { status: 400 },
    );
  }
  const op = await getOp(body.opId as string);
  if (!op) {
    return NextResponse.json<ApiErrorBody>({ error: "Nie znaleziono operacji w historii.", code: "no_op" }, { status: 404 });
  }
  const deadline = Date.now() + TIME_BUDGET_MS;
  const results: UndoItemResult[] = [];
  const timedOut = new Set<string>();
  for (const ref of refs) {
    if (Date.now() > deadline) {
      timedOut.add(`${ref.accountId}:${ref.offerId}`);
      results.push({ ...ref, undo: { status: "skipped", at: Date.now(), message: "Nie podjęto próby (limit czasu żądania)." } });
      continue;
    }
    results.push(await undoOfferPhotos(op, ref, dryRun));
  }
  if (!dryRun) {
    // Do historii tylko próby, które coś rozstrzygnęły (pominięte z limitu czasu — nie).
    try {
      await recordUndo(
        op.id,
        results.filter((r) => !timedOut.has(`${r.accountId}:${r.offerId}`)),
      );
    } catch (err) {
      // Cofnięcia już są w Allegro — awaria zapisu historii nie może zamienić ich wyniku w błąd 500
      // (audyt 10.11, M12; ten sam wzór co `historyError` w trasie zapisu).
      console.error("[ean-photos] nie udało się zapisać wyniku cofnięcia w historii", {
        op: op.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return NextResponse.json({
        dryRun,
        results,
        historyError: "Cofnięcie wykonano w Allegro, ale nie udało się zapisać jego wyniku w historii operacji.",
      });
    }
  }
  return NextResponse.json({ dryRun, results });
}
