import { createHash, timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { syncAllAccounts } from "@/lib/ean-index-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Budżet pod `maxDuration = 300` (z zapasem na zapis stanu). */
const CRON_BUDGET_MS = 235_000;

/**
 * GET /api/cron/ean-index — Vercel Cron (plan Hobby: raz na dobę, `vercel.json`).
 *
 * Ta trasa jest WYJĄTKIEM w bramce hasła (`proxy.ts` przepuszcza
 * `/api/cron/`), więc sama pilnuje dostępu: Vercel wysyła
 * `Authorization: Bearer <CRON_SECRET>`. Bez ustawionego `CRON_SECRET` trasa
 * odmawia zawsze — brak sekretu nie może znaczyć „otwarte".
 * Z Allegro wyłącznie odczyt; zapis tylko do indeksu. (Strażnik blokady zamkniętych
 * ofert 06 usunięty 03.12.2026 na prośbę użytkownika — cron niczego w Allegro nie zmienia.)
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
  const results = await syncAllAccounts(CRON_BUDGET_MS);
  console.log("[ean-index] cron", JSON.stringify(results.map((r) => ({
    konto: r.accountId, faza: r.phase, wIndeksie: r.count, kolejka: r.queue,
    odczytane: r.fetched, usuniete: r.removed, zdarzenia: r.events, bledy: r.failed,
    zajete: r.busy, komunikat: r.message,
  }))));
  return NextResponse.json({ results });
}
