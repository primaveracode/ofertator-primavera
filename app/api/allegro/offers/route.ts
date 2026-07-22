import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  listOffersForAccount,
} from "@/lib/allegro";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/allegro/offers?accountId=&phrase=&status=&limit=&offset=
 * Lista ofert konta (domyślnie aktywnego) — do modala „Wybierz z listy".
 * Parametr `status` może wystąpić wielokrotnie (publication.status).
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const phrase = sp.get("phrase") || undefined;
  const statuses = sp.getAll("status").filter(Boolean);
  const limit = Number(sp.get("limit") ?? 100);
  const offset = Number(sp.get("offset") ?? 0);

  try {
    // Domyślne konto = aktywne (spójnie z resztą aplikacji).
    let accountId = sp.get("accountId") || undefined;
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

    const data = await listOffersForAccount(accountId, {
      phrase,
      statuses: statuses.length ? statuses : undefined,
      limit: Number.isFinite(limit) ? limit : 100,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas pobierania listy ofert." },
      { status: 500 },
    );
  }
}
