import { NextResponse } from "next/server";

import { getWatchState, runLockWatch, type OfferLockTickResponse } from "@/lib/offer-lock-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
/**
 * Budżet odczytów 45 s + zamknięcie wróconych ofert (polecenie END z odpytywaniem do ~45 s)
 * + odczyt kontrolny + wyłączenie wznawiania — z zapasem pod 150 s.
 */
export const maxDuration = 150;

const TICK_BUDGET_MS = 45_000;
/** Bez `force` przebieg nie startuje, gdy poprzedni pełny był niedawno (kilka kart, jeden przebieg). */
const MIN_INTERVAL_MS = 9 * 60 * 1000;

/**
 * POST /api/offer-lock/tick  { force?: boolean }
 * Przebieg strażnika blokady zamkniętych ofert — co ~10 min z otwartej karty („tab”) albo
 * „Sprawdź teraz” (`force: true`, „manual”). Zamyka (END) każdą zablokowaną ofertę, która wróciła
 * do sprzedaży, potwierdza to odczytem i wyłącza jej wznawianie Allegro.
 * Bez `force` i < 9 min od ostatniego przebiegu: `{ skipped: true, watch }`; trwa inny: `busy`.
 */
export async function POST(req: Request) {
  let force = false;
  try {
    const body = (await req.json()) as { force?: unknown } | null;
    force = body?.force === true;
  } catch {
    // Puste ciało = zwykły przebieg z karty.
  }
  try {
    if (!force) {
      const watch = await getWatchState();
      if (watch.lastRunAt && Date.now() - watch.lastRunAt < MIN_INTERVAL_MS) {
        return NextResponse.json<OfferLockTickResponse>({ skipped: true, busy: false, watch, offers: [] });
      }
    }
    const r = await runLockWatch({ budgetMs: TICK_BUDGET_MS, source: force ? "manual" : "tab" });
    return NextResponse.json<OfferLockTickResponse>({ skipped: false, ...r });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Strażnik blokady nie zadziałał: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
