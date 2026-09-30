import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  restoreOfferImagesFromBackup,
} from "@/lib/allegro";
import { listOfferImageBackups } from "@/lib/image-backup-store";
import type {
  ApiErrorBody,
  ImageBackupsResponse,
  RestoreImagesItem,
  RestoreImagesRequest,
  RestoreImagesResponse,
  RestoreImagesResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/*
 * Pułap ofert w jednym żądaniu i budżet czasu — te same zasady co przy
 * usuwaniu. Powyżej pułapu odmowa CAŁEGO żądania (klient paczkuje po 5).
 */
const MAX_OFFERS_PER_REQUEST = 10;
const TIME_BUDGET_MS = 200_000;

async function resolveAccountId(explicit?: string): Promise<string | undefined> {
  if (explicit) return explicit;
  const status = await getConnectionStatus();
  return status.activeId ?? undefined;
}

/**
 * GET /api/cleanup/backups?offerId=&accountId= — kopie zdjęć JEDNEJ oferty
 * (najnowsze pierwsze). Tylko odczyt; do diagnostyki i ręcznego ratunku.
 */
export async function GET(req: NextRequest) {
  const offerId = (req.nextUrl.searchParams.get("offerId") ?? "").trim();
  if (!/^\d+$/.test(offerId)) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Podaj numer oferty (offerId)." },
      { status: 400 },
    );
  }
  try {
    const accountId = await resolveAccountId(
      req.nextUrl.searchParams.get("accountId") || undefined,
    );
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }
    const backups = await listOfferImageBackups(offerId, accountId);
    return NextResponse.json<ImageBackupsResponse>({ backups });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się pobrać kopii zdjęć." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/cleanup/backups — przywraca zdjęcia z kopii.
 * Body: { accountId?, items: [{offerId, backupTimestamp?}], dryRun? }.
 *
 * 🔴 `dryRun !== false` — brak pola znaczy „tylko pokaż, co się stanie".
 * Wcześniej ta trasa zapisywała do Allegro od razu, bez podglądu, a klient
 * potrafił wysłać na nią WSZYSTKIE wczytane oferty z kopiami sprzed tygodni.
 *
 * `offerIds: string[]` (stary kształt) jest przyjmowany dla zgodności — też
 * w trybie próbnym, dopóki nie przyjdzie jawne `dryRun: false`.
 */
export async function POST(req: NextRequest) {
  let body: RestoreImagesRequest & { offerIds?: unknown };
  try {
    body = (await req.json()) as RestoreImagesRequest & { offerIds?: unknown };
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const rawItems: RestoreImagesItem[] = Array.isArray(body?.items)
    ? body.items
    : Array.isArray(body?.offerIds)
      ? (body.offerIds as unknown[]).map((id) => ({ offerId: String(id) }))
      : [];

  const seen = new Set<string>();
  const items: RestoreImagesItem[] = [];
  for (const raw of rawItems) {
    const offerId = String(raw?.offerId ?? "").trim();
    if (!/^\d+$/.test(offerId) || seen.has(offerId)) continue;
    seen.add(offerId);
    const ts = Number(raw?.backupTimestamp);
    items.push({
      offerId,
      backupTimestamp: Number.isFinite(ts) && ts > 0 ? ts : undefined,
    });
  }

  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do przywrócenia." },
      { status: 400 },
    );
  }
  if (items.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${items.length}, maksymalnie ${MAX_OFFERS_PER_REQUEST}). Nic nie zostało zmienione.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  const dryRun = body?.dryRun !== false;

  try {
    const accountId = await resolveAccountId(body.accountId);
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const results: RestoreImagesResult[] = [];
    const startedAt = Date.now();
    for (const item of items) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        results.push({
          offerId: item.offerId,
          status: "skipped",
          message:
            "Nie podjęto próby — wyczerpany limit czasu żądania. Uruchom przywracanie ponownie dla tej oferty.",
        });
        continue;
      }
      try {
        results.push(
          await restoreOfferImagesFromBackup({
            accountId,
            offerId: item.offerId,
            backupTimestamp: item.backupTimestamp,
            dryRun,
          }),
        );
      } catch (err) {
        results.push({
          offerId: item.offerId,
          status: "error",
          backupTimestamp: item.backupTimestamp,
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się przywrócić zdjęć.",
        });
      }
    }
    return NextResponse.json<RestoreImagesResponse>({ results, dryRun });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przywracania zdjęć." },
      { status: 500 },
    );
  }
}
