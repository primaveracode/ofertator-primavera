import { NextResponse } from "next/server";

import { runDupWatchTick } from "@/lib/dup-watch-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Budżet kroku pod `maxDuration` (przyrost indeksu, grupy, odczyt nowych ofert, zapis). */
const TICK_BUDGET_MS = 70_000;

/**
 * POST /api/dup-watch/tick
 * Krok checkera dubli na żywo — wołany co kilka minut przez otwartą kartę ofertatora
 * (`config/dup-watch.ts`). Jeden krok naraz: przy zajętej blokadzie zwraca stan z `busy`.
 * Z Allegro wyłącznie odczyt.
 */
export async function POST() {
  try {
    return NextResponse.json(await runDupWatchTick({ budgetMs: TICK_BUDGET_MS, sync: true, source: "tab" }));
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się sprawdzić dubli." },
      { status: 500 },
    );
  }
}
