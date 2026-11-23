import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { DEDUP_MAX_PER_RUN, restoreDuplicateOffers } from "@/lib/dedup-apply";
import { cleanOfferIds, OFFER_LOCKED_MESSAGE } from "@/lib/offer-lock";
import { guardActivation } from "@/lib/offer-lock-server";
import type { ApiErrorBody, DedupRestoreItemResult, DedupRestoreResponse } from "@/types";

export const dynamic = "force-dynamic";
// 300 s: od D-29 przywracamy do 200 ofert naraz (odczyt → ACTIVATE → dwa odczyty).
export const maxDuration = 300;

/**
 * POST /api/dedup/restore — przywraca (ACTIVATE) oferty zakończone przez Duplikaty.
 * Body: { accountId?, offerIds: string[], dryRun }.
 *
 * `dryRun` DOMYŚLNY (`dryRun !== false`) — tryb próbny tylko czyta stan ofert.
 * Zapis: polecenie ACTIVATE → odczyt potwierdzający → wpis w dzienniku.
 *
 * Oferty z BLOKADY ZAMKNIĘTYCH OFERT (06) nie są wysyłane: wracają jako `RESTORE_FAILED`
 * z komunikatem blokady (bez wpisu RESTORE w dzienniku — to nie było przywrócenie).
 * Awaria odczytu blokady = odmowa całego przywracania (bezpieczniej niż wznowić zablokowaną).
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
    const requested = Array.isArray(body.offerIds) ? body.offerIds : [];
    // Pułap liczony od CAŁEGO żądania (z zablokowanymi) — powyżej odmowa całości, jak dotąd.
    if (cleanOfferIds(requested).ids.length > DEDUP_MAX_PER_RUN) {
      return NextResponse.json<ApiErrorBody>(
        {
          error: `Za dużo ofert naraz (${cleanOfferIds(requested).ids.length}, limit ${DEDUP_MAX_PER_RUN}) — przywracaj je paczkami.`,
          code: "too_many_offers",
        },
        { status: 400 },
      );
    }

    let allowed: string[];
    let blocked: string[];
    try {
      ({ allowed, blocked } = await guardActivation(accountId, requested, {
        record: !dryRun,
        where: "06 Duplikaty — przywrócenie zakończonych",
      }));
    } catch {
      return NextResponse.json<ApiErrorBody>(
        {
          error:
            "Nie udało się sprawdzić blokady zamkniętych ofert (06) — przywracanie wstrzymane, nic nie wysłano do Allegro. Spróbuj ponownie.",
          code: "offer_lock_unavailable",
        },
        { status: 503 },
      );
    }
    const refused: DedupRestoreItemResult[] = blocked.map((offerId) => ({
      offerId,
      status: "RESTORE_FAILED",
      message: `${OFFER_LOCKED_MESSAGE} Nic nie wysłano.`,
    }));

    // Wszystkie zablokowane: odpowiedź w tym samym kształcie, każda oferta z odmową.
    if (allowed.length === 0 && blocked.length > 0) {
      return NextResponse.json<DedupRestoreResponse>({ dryRun, results: refused });
    }

    const out = await restoreDuplicateOffers({ accountId, offerIds: allowed, dryRun });
    if (refused.length === 0) return NextResponse.json<DedupRestoreResponse>(out);
    // Kolejność jak w żądaniu.
    const order = new Map(requested.map((x, i) => [String(x).trim(), i]));
    const results = [...out.results, ...refused].sort(
      (x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0),
    );
    return NextResponse.json<DedupRestoreResponse>({ ...out, results });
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
