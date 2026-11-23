import { NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import {
  buildLockPreview,
  cleanOfferIds,
  OFFER_LOCK_MAX_PER_REQUEST,
  type OfferLockItem,
  type OfferLockSource,
} from "@/lib/offer-lock";
import {
  getLockedIds,
  lockOffers,
  readLockStatuses,
  runLockWatch,
  type OfferLockApplyResponse,
  type OfferLockPreviewResponse,
} from "@/lib/offer-lock-server";
import { plOffers } from "@/lib/parse-offer-ids";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
/** Odczyt do 1000 ofert, blokada, strażnik dla nich (czekanie na inny przebieg ≤ 30 s, END, odczyt kontrolny, wznawianie). */
export const maxDuration = 300;

const PREVIEW_READ_BUDGET_MS = 90_000;
const WATCH_BUDGET_MS = 90_000;
const WATCH_WAIT_MS = 30_000;

/**
 * POST /api/offer-lock/lock  { accountId?, offerIds: string[], items?: [{ offerId, name?, ean? }], source?, dryRun? }
 *
 * `dryRun !== false` (domyślnie) — TYLKO odczyt: które oferty są wystawione (zostaną zamknięte od
 * razu po zablokowaniu), które już poza sprzedażą, których stanu nie znamy, które już są w blokadzie.
 * `dryRun: false` — dopisuje oferty do blokady (`source`: „manual” albo „journal”) i od razu uruchamia
 * dla nich strażnika: wystawione zamyka (END), potwierdza odczytem i wyłącza im wznawianie Allegro.
 * Powyżej 1000 ofert odmowa CAŁEGO żądania (`too_many_offers`).
 */
export async function POST(req: Request) {
  let body: { accountId?: unknown; offerIds?: unknown; items?: unknown; source?: unknown; dryRun?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const dryRun = body?.dryRun !== false;
  const { ids } = cleanOfferIds(body?.offerIds);
  if (ids.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak prawidłowych ID ofert do zablokowania.", code: "no_offers" }, { status: 400 });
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
  const source: OfferLockSource = body?.source === "journal" ? "journal" : "manual";

  try {
    let accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? "";
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }

    if (dryRun) {
      const [read, locked] = await Promise.all([
        readLockStatuses(accountId, ids, Date.now() + PREVIEW_READ_BUDGET_MS),
        getLockedIds(accountId),
      ]);
      const p = buildLockPreview(ids, read.statuses, locked);
      const toLock = ids.length - p.alreadyLocked.length;
      return NextResponse.json<OfferLockPreviewResponse>({
        dryRun: true,
        accountId,
        requested: ids.length,
        ...p,
        ...(read.error ? { readError: read.error } : {}),
        message:
          `Tryb próbny: ${toLock} ${plOffers(toLock)} do zablokowania` +
          (p.active.length ? `, w tym ${p.active.length} wystawionych — zostaną zamknięte od razu` : "") +
          (p.alreadyLocked.length ? `; ${p.alreadyLocked.length} już w blokadzie` : "") +
          (p.unknown.length ? `; stanu ${p.unknown.length} nie udało się odczytać` : "") +
          ". Nic nie zostało zmienione.",
      });
    }

    const meta = new Map<string, OfferLockItem>();
    if (Array.isArray(body?.items)) {
      for (const it of body.items as Array<Partial<OfferLockItem>>) {
        const id = String(it?.offerId ?? "").trim();
        if (id) meta.set(id, { offerId: id, name: it?.name, ean: it?.ean });
      }
    }
    const lock = await lockOffers(accountId, ids.map((id) => meta.get(id) ?? { offerId: id }), source);
    const w = await runLockWatch({
      budgetMs: WATCH_BUDGET_MS,
      source: "manual",
      accountId,
      offerIds: ids,
      waitMs: WATCH_WAIT_MS,
    });
    const summary = w.run?.accounts[accountId];
    const reEnded = w.offers.filter((o) => o.action === "RE_ENDED");
    const confirmed = reEnded.filter((o) => o.result === "CONFIRMED").length;
    const notConfirmed = reEnded.length - confirmed;
    return NextResponse.json<OfferLockApplyResponse>({
      dryRun: false,
      accountId,
      added: lock.added,
      already: lock.already,
      watch: { busy: w.busy, offers: w.offers, ...(summary ? { summary } : {}) },
      message:
        `Zablokowano ${lock.added.length} ${plOffers(lock.added.length)}` +
        (lock.already.length ? ` (${lock.already.length} już było w blokadzie)` : "") +
        ". " +
        (w.busy
          ? "Strażnik właśnie sprawdzał oferty w innym przebiegu — wystawione zamknie przy najbliższym sprawdzeniu (albo użyj „Sprawdź teraz”)."
          : reEnded.length === 0
            ? "Żadna z nich nie była wystawiona."
            : `Wystawione: ${reEnded.length} — zamknięcie potwierdzone odczytem: ${confirmed}` +
              (notConfirmed ? `, NIEPOTWIERDZONE: ${notConfirmed} (strażnik sprawdzi je ponownie)` : "") +
              "."),
    });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się zablokować ofert: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
