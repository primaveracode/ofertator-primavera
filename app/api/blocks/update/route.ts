import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { validateBlockDraft } from "@/lib/content-blocks";
import { ensureBlockImage, updateBlockInOffer } from "@/lib/content-blocks-apply";
import {
  getBlock,
  isActiveApplication,
  listApplications,
  saveBlock,
} from "@/lib/content-blocks-store";
import type {
  ApiErrorBody,
  BlockOperationResponse,
  BlockOperationResult,
  BlockUpdateRequest,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz. */
const OFFER_CONCURRENCY = 4;
const MAX_OFFERS_PER_REQUEST = 10;
const TIME_BUDGET_MS = 250_000;

/**
 * POST /api/blocks/update — „job aktualizujący” bloku (D-12, 21.10).
 *
 * Po edycji bloku, który już wisi w ofertach, podmienia w opisie tych ofert
 * starą wersję sekcji na aktualną (`updateBlockInOffer`). Bez `offerIds` bierze
 * kolejną paczkę ofert z „rozjechanym” wpisem (inny odcisk niż bieżący blok).
 *
 * ZABEZPIECZENIA jak w `apply`/`remove`: `dryRun` domyślny, ≤ 10 ofert
 * (powyżej odmowa CAŁEGO żądania), blok tylko z tego konta, budżet czasu
 * („nie podjęto próby”), błąd jednej oferty nie zatrzymuje pozostałych.
 * Zdjęcie bloku jest przed zapisem wgrywane ponownie, gdy Allegro je skasowało.
 */
export async function POST(req: NextRequest) {
  let body: BlockUpdateRequest;
  try {
    body = (await req.json()) as BlockUpdateRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const blockId = String(body?.blockId ?? "").trim();
  if (!blockId) {
    return NextResponse.json<ApiErrorBody>({ error: "Nie wskazano bloku." }, { status: 400 });
  }
  const requested = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((id) => String(id ?? "").trim())
        .filter((id) => /^\d+$/.test(id)),
    ),
  );
  if (requested.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Jedno żądanie obsługuje najwyżej ${MAX_OFFERS_PER_REQUEST} ofert (przysłano ${requested.length}). Podziel listę na mniejsze paczki.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }
  const dryRun = body?.dryRun !== false;

  try {
    let accountId = String(body?.accountId ?? "").trim();
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? "";
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    let block = await getBlock(blockId, accountId);
    if (!block) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie znaleziono bloku na tym koncie.", code: "no_block" },
        { status: 404 },
      );
    }
    if (block.archivedAt) {
      return NextResponse.json<ApiErrorBody>(
        {
          error: "Blok jest zarchiwizowany — przywróć go, zanim zaktualizujesz oferty.",
          code: "block_archived",
        },
        { status: 400 },
      );
    }
    const problems = validateBlockDraft(block, { requireImageUrl: true });
    if (problems.length > 0) {
      return NextResponse.json<ApiErrorBody>(
        { error: problems.slice(0, 3).join(" • "), code: "invalid_block" },
        { status: 400 },
      );
    }

    let offerIds = requested;
    let remaining = 0;
    if (offerIds.length === 0) {
      const stale = (await listApplications(blockId, accountId)).filter(
        (a) => isActiveApplication(a.status) && a.sectionFingerprint !== block!.fingerprint,
      );
      offerIds = stale.slice(0, MAX_OFFERS_PER_REQUEST).map((a) => a.offerId);
      remaining = Math.max(0, stale.length - offerIds.length);
      if (offerIds.length === 0) {
        return NextResponse.json<BlockOperationResponse>({
          results: [],
          dryRun,
          blockId,
          warnings: ["Wszystkie oferty z tym blokiem mają już jego aktualną wersję."],
        });
      }
    }

    const warnings: string[] = [];
    if (!dryRun) {
      const ensured = await ensureBlockImage(accountId, block);
      if (ensured.reuploaded) {
        block = await saveBlock(ensured.block);
        if (ensured.warning) warnings.push(ensured.warning);
      }
    }

    const current = block;
    const results: BlockOperationResult[] = [];
    const startedAt = Date.now();
    await runWithConcurrency(offerIds, OFFER_CONCURRENCY, async (offerId) => {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        results.push({
          offerId,
          result: "skipped",
          warnings: [],
          message: "Nie podjęto próby — wyczerpany limit czasu żądania. Uruchom aktualizację ponownie.",
        });
        return;
      }
      try {
        results.push(await updateBlockInOffer({ accountId, block: current, offerId, dryRun }));
      } catch (err) {
        results.push({
          offerId,
          result: "error",
          warnings: [],
          message: err instanceof AllegroError ? err.message : "Nie udało się zaktualizować bloku w tej ofercie.",
        });
      }
    });

    const order = new Map(offerIds.map((x, i) => [x, i]));
    results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));
    if (remaining > 0) {
      warnings.push(`Zostało jeszcze ${remaining} ofert z poprzednią wersją bloku — uruchom aktualizację ponownie.`);
    }
    return NextResponse.json<BlockOperationResponse>({ results, dryRun, blockId, warnings });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>({ error: err.message, code: err.code }, { status: err.status });
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas aktualizacji bloku." },
      { status: 500 },
    );
  }
}
