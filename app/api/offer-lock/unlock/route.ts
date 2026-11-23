import { NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import { cleanOfferIds, OFFER_LOCK_MAX_PER_REQUEST, OFFER_LOCK_UNLOCK_CONFIRM, splitLocked } from "@/lib/offer-lock";
import { getLockedIds, unlockOffers, type OfferUnlockResponse } from "@/lib/offer-lock-server";
import { plOffers } from "@/lib/parse-offer-ids";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/**
 * POST /api/offer-lock/unlock  { accountId?, offerIds: string[], confirm, dryRun }
 *
 * Zdjęcie blokady to ŚWIADOMA decyzja człowieka: wymaga `dryRun: false` ORAZ `confirm: "ODBLOKUJ"`.
 * Bez `dryRun: false` — podgląd (które są w blokadzie); z `dryRun: false` bez słowa — odmowa.
 * Oferty w Allegro nie zmienia (nie wznawia) — tylko zdejmuje je z rejestru i strażnika.
 */
export async function POST(req: Request) {
  let body: { accountId?: unknown; offerIds?: unknown; confirm?: unknown; dryRun?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const dryRun = body?.dryRun !== false;
  const { ids } = cleanOfferIds(body?.offerIds);
  if (ids.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak prawidłowych ID ofert.", code: "no_offers" }, { status: 400 });
  }
  if (ids.length > OFFER_LOCK_MAX_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Zbyt wiele ofert w jednym żądaniu (${ids.length}). Maksimum to ${OFFER_LOCK_MAX_PER_REQUEST} — podziel listę na mniejsze części.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }
  if (!dryRun && body?.confirm !== OFFER_LOCK_UNLOCK_CONFIRM) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Zdjęcie blokady wymaga wpisania słowa ${OFFER_LOCK_UNLOCK_CONFIRM}.`, code: "confirm_required" },
      { status: 400 },
    );
  }

  try {
    let accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? "";
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }

    if (dryRun) {
      const split = splitLocked(await getLockedIds(accountId), ids);
      return NextResponse.json<OfferUnlockResponse>({
        dryRun: true,
        accountId,
        removed: split.blocked,
        missing: split.allowed,
        message: `Tryb próbny: blokada zostałaby zdjęta z ${split.blocked.length} ${plOffers(split.blocked.length)}${
          split.allowed.length ? ` (${split.allowed.length} nie było w blokadzie)` : ""
        }. Nic nie zostało zmienione.`,
      });
    }

    const r = await unlockOffers(accountId, ids);
    console.log("[offer-lock] zdjęcie blokady", JSON.stringify({ konto: accountId, oferty: r.removed.slice(0, 50), ile: r.removed.length }));
    return NextResponse.json<OfferUnlockResponse>({
      dryRun: false,
      accountId,
      removed: r.removed,
      missing: r.missing,
      message: `Zdjęto blokadę z ${r.removed.length} ${plOffers(r.removed.length)}${
        r.missing.length ? ` (${r.missing.length} nie było w blokadzie)` : ""
      }. Oferty w Allegro nie zostały zmienione.`,
    });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się zdjąć blokady: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
