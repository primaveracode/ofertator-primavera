import { NextRequest, NextResponse } from "next/server";

import { acknowledgeDupWatch } from "@/lib/dup-watch-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/** Pułap zdarzeń w jednym żądaniu (lista trzyma najwyżej 500). */
const ACK_MAX = 500;

/**
 * POST /api/dup-watch/ack  { ids: string[] } | { all: true }
 * Oznacza „Nowe duble” jako przejrzane (tylko magazyn; ofert nie zmienia).
 */
export async function POST(req: NextRequest) {
  let body: { ids?: unknown; all?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const ids = Array.isArray(body?.ids) ? body.ids.map((x) => String(x ?? "")).filter(Boolean) : [];
  if (body?.all !== true && ids.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Podaj zdarzenia do oznaczenia." }, { status: 400 });
  }
  if (ids.length > ACK_MAX) {
    return NextResponse.json<ApiErrorBody>({ error: `Zbyt wiele zdarzeń (${ids.length}). Maksimum to ${ACK_MAX}.`, code: "too_many_offers" }, { status: 400 });
  }
  try {
    return NextResponse.json(await acknowledgeDupWatch(body?.all === true ? "all" : ids));
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się zapisać." },
      { status: 500 },
    );
  }
}
