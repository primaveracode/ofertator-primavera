import { createHash, timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { syncAllAccounts } from "@/lib/ean-index-sync";
import { runLockWatch } from "@/lib/offer-lock-server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Budżet pod `maxDuration = 300` (z zapasem na zapis stanu): strażnik blokady + synchronizacja indeksu. */
const CRON_BUDGET_MS = 235_000;
/**
 * Strażnik blokady zamkniętych ofert (06) — idzie PIERWSZY: zamknięcie oferty, która wróciła do
 * sprzedaży, jest ważniejsze od indeksu, a jego polecenie END może przekroczyć budżet odczytów
 * (odpytywanie do ~45 s). Synchronizacja dostaje resztę wspólnego budżetu.
 */
const LOCK_WATCH_BUDGET_MS = 50_000;
/** Minimalny budżet synchronizacji, gdy strażnik zajął dużo czasu. */
const MIN_SYNC_BUDGET_MS = 60_000;

/**
 * GET /api/cron/ean-index — Vercel Cron (plan Hobby: raz na dobę, `vercel.json`).
 *
 * Ta trasa jest WYJĄTKIEM w bramce hasła (`proxy.ts` przepuszcza
 * `/api/cron/`), więc sama pilnuje dostępu: Vercel wysyła
 * `Authorization: Bearer <CRON_SECRET>`. Bez ustawionego `CRON_SECRET` trasa
 * odmawia zawsze — brak sekretu nie może znaczyć „otwarte".
 * Indeks: z Allegro wyłącznie odczyt. Strażnik blokady: zamyka (END) zablokowane oferty, które
 * wróciły do sprzedaży, i wyłącza im wznawianie Allegro (w nocy nie ma otwartych kart).
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET nie jest ustawiony." }, { status: 503 });
  }
  // Porównanie w stałym czasie (audyt 10.11, L26): skróty mają równą długość, więc czas nie zdradza sekretu.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Brak dostępu." }, { status: 401 });
  }
  const started = Date.now();

  // Strażnik blokady zamkniętych ofert. Best-effort: błąd strażnika nie psuje synchronizacji indeksu.
  let lockWatch:
    | { busy: boolean; accounts: Record<string, { label: string; checked: number; active: number; reEnded: number; confirmed: number; pending: number; failed: number; error?: string }> }
    | { error: string };
  try {
    const w = await runLockWatch({ budgetMs: LOCK_WATCH_BUDGET_MS, source: "cron" });
    lockWatch = {
      busy: w.busy,
      accounts: Object.fromEntries(
        Object.entries(w.run?.accounts ?? {}).map(([id, a]) => [
          id,
          { label: a.label, checked: a.checked, active: a.active, reEnded: a.reEnded, confirmed: a.confirmed, pending: a.pending, failed: a.failed, ...(a.error ? { error: a.error } : {}) },
        ]),
      ),
    };
  } catch (err) {
    lockWatch = { error: err instanceof Error ? err.message : String(err) };
    console.error("[offer-lock] cron: strażnik nie zadziałał", lockWatch.error);
  }

  const results = await syncAllAccounts(Math.max(MIN_SYNC_BUDGET_MS, CRON_BUDGET_MS - (Date.now() - started)));
  console.log("[ean-index] cron", JSON.stringify(results.map((r) => ({
    konto: r.accountId, faza: r.phase, wIndeksie: r.count, kolejka: r.queue,
    odczytane: r.fetched, usuniete: r.removed, zdarzenia: r.events, bledy: r.failed,
    zajete: r.busy, komunikat: r.message,
  }))));
  return NextResponse.json({ results, lockWatch });
}
