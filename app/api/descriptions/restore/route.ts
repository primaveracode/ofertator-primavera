import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { listDescriptionBackups } from "@/lib/description-backup-store";
import { mergeKeptBlocks, planBlockKeep } from "@/lib/description-restore-blocks";
import { restoreOfferDescription } from "@/lib/offer-description";
import type {
  ApiErrorBody,
  DescriptionApplyResponse,
  DescriptionApplyResult,
  DescriptionBackupsResponse,
  DescriptionRestoreItem,
  DescriptionRestoreRequest,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const ITEM_CONCURRENCY = 5;

/** Ile ofert wolno przywrócić w jednym żądaniu (UI dzieli na paczki). */
const MAX_ITEMS_PER_REQUEST = 10;

/** Budżet czasu pod `maxDuration` — oferty bez czasu: „nie podjęto próby". */
const TIME_BUDGET_MS = 250_000;

/** GET /api/descriptions/restore?accountId= — lista kopii opisów (najnowsze pierwsze). */
export async function GET(req: NextRequest) {
  try {
    let accountId = req.nextUrl.searchParams.get("accountId") || undefined;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    const backups = await listDescriptionBackups(accountId);
    return NextResponse.json<DescriptionBackupsResponse>({ backups });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się pobrać kopii opisów." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/descriptions/restore — przywraca opisy z kopii zapisanych przed
 * zmianą. Body: { accountId?, items: [{ offerId, backupTimestamp? }], dryRun }.
 *
 * ZABEZPIECZENIA (wcześniej trasa zapisywała od razu, ucinała do 50 ofert
 * i nie robiła kopii stanu sprzed przywrócenia):
 *  1. `dryRun` domyślny — podgląd (która kopia, z kiedy, ile się zmieni),
 *     zapis wyłącznie na jawne `dryRun: false`,
 *  2. kopia wskazana jawnie (`backupTimestamp` z podglądu),
 *  3. przed zapisem kopia BIEŻĄCEGO opisu (`before-restore`),
 *  4. odczyt potwierdzający po zapisie — inaczej „niepotwierdzone",
 *  5. powyżej `MAX_ITEMS_PER_REQUEST` odmowa całego żądania,
 *  6. budżet czasu — oferty bez czasu raportowane jako „nie podjęto próby".
 */
export async function POST(req: NextRequest) {
  let body: DescriptionRestoreRequest & { offerIds?: string[] };
  try {
    body = (await req.json()) as DescriptionRestoreRequest & { offerIds?: string[] };
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  // `offerIds` — dawny kształt żądania (stary klient). Działa wyłącznie jako
  // podgląd, bo dla niego `dryRun` też jest domyślnie włączony.
  const rawItems: DescriptionRestoreItem[] = Array.isArray(body?.items)
    ? body.items
    : (Array.isArray(body?.offerIds) ? body.offerIds : []).map((offerId) => ({ offerId }));
  const seen = new Set<string>();
  const items: DescriptionRestoreItem[] = [];
  for (const raw of rawItems) {
    const offerId = String(raw?.offerId ?? "").trim();
    if (!/^\d+$/.test(offerId) || seen.has(offerId)) continue;
    seen.add(offerId);
    items.push({
      offerId,
      backupTimestamp:
        typeof raw?.backupTimestamp === "number" ? raw.backupTimestamp : undefined,
      baseFingerprint:
        typeof raw?.baseFingerprint === "string" ? raw.baseFingerprint : undefined,
    });
  }

  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do przywrócenia." },
      { status: 400 },
    );
  }
  if (items.length > MAX_ITEMS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${items.length}, limit ${MAX_ITEMS_PER_REQUEST}) — wyślij je paczkami.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  const dryRun = body?.dryRun !== false;

  try {
    let accountId = body.accountId;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const results: DescriptionApplyResult[] = [];
    const deadline = Date.now() + TIME_BUDGET_MS;
    await runWithConcurrency(items, ITEM_CONCURRENCY, async (item) => {
      if (Date.now() > deadline) {
        results.push({
          offerId: item.offerId,
          status: "skipped",
          message: "Nie podjęto próby (limit czasu żądania) — ponów tę ofertę.",
        });
        return;
      }
      try {
        const out = await restoreOfferDescription({
          accountId,
          offerId: item.offerId,
          dryRun,
          backupTimestamp: item.backupTimestamp,
          baseFingerprint: item.baseFingerprint,
          // Bloki z 07 dodane po kopii zostają w opisie (audyt 10.12, W1).
          planBlocks: async (current, backup) => {
            const plan = await planBlockKeep(accountId, item.offerId, current, backup);
            return {
              target: mergeKeptBlocks(backup, plan.keep),
              keptBlocks: plan.keep.map((k) => k.name),
              blocked: plan.blocked,
            };
          },
        });
        const common = {
          offerId: item.offerId,
          sections: out.counts.sections,
          textItems: out.counts.textItems,
          imageItems: out.counts.imageItems,
          backupTimestamp: out.backupTimestamp,
          changedItems: out.changedItems,
        };
        if (out.kind === "same") {
          results.push({ ...common, status: "skipped", message: out.summary });
        } else if (out.kind === "dry-run") {
          results.push({ ...common, status: "dry-run", message: out.summary, baseFingerprint: out.currentFingerprint });
        } else {
          results.push({
            ...common,
            status: out.confirmed ? "ok" : "pending",
            message: out.confirmed ? `Przywrócono. ${out.summary}` : out.note,
          });
        }
      } catch (err) {
        const guard =
          err instanceof AllegroError &&
          (err.code === "no_backup" ||
            err.code === "unsupported_description" ||
            err.code === "description_stale" ||
            err.code === "block_ambiguous");
        results.push({
          offerId: item.offerId,
          status: guard ? "skipped" : "error",
          message:
            err instanceof AllegroError ? err.message : "Nie udało się przywrócić opisu.",
        });
      }
    });

    // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
    const order = new Map(items.map((x, i) => [x.offerId, i]));
    results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

    return NextResponse.json<DescriptionApplyResponse>({ results, dryRun });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przywracania opisów." },
      { status: 500 },
    );
  }
}
