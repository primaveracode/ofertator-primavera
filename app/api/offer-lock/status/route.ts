import { NextResponse } from "next/server";

import { listLockRows } from "@/lib/offer-lock";
import {
  getLockState,
  getWatchState,
  listLockAccounts,
  listLockEvents,
  type OfferLockStatusResponse,
} from "@/lib/offer-lock-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/** Pułap wpisów w jednej odpowiedzi (panel stronicuje u siebie, a szuka frazą `q` na serwerze). */
const MAX_ENTRIES = 500;
/** Ile ostatnich zdarzeń konta zwracamy. */
const EVENTS_LIMIT = 50;

/**
 * GET /api/offer-lock/status?accountId=&q=&limit=
 * Blokada zamkniętych ofert (06): konta z licznikami, wpisy wskazanego konta (od najnowszej
 * blokady, filtr `q` po ID / EAN / tytule), ostatnie zdarzenia konta i stan strażnika.
 * Tylko magazyn — bez Allegro.
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const accountId = sp.get("accountId")?.trim() || null;
  const q = sp.get("q") ?? "";
  const limitRaw = Number(sp.get("limit") ?? MAX_ENTRIES);
  const limit = Number.isFinite(limitRaw) ? Math.min(MAX_ENTRIES, Math.max(1, Math.floor(limitRaw))) : MAX_ENTRIES;
  try {
    const [accounts, watch, events, state] = await Promise.all([
      listLockAccounts(),
      getWatchState(),
      accountId ? listLockEvents(EVENTS_LIMIT, accountId) : listLockEvents(EVENTS_LIMIT),
      accountId ? getLockState(accountId) : Promise.resolve(null),
    ]);
    const rows = state ? listLockRows(state, q) : [];
    return NextResponse.json<OfferLockStatusResponse>({
      accounts,
      accountId,
      entries: rows.slice(0, limit),
      total: rows.length,
      locked: state ? Object.keys(state.offers).length : 0,
      events,
      watch,
    });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się odczytać blokady zamkniętych ofert: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
