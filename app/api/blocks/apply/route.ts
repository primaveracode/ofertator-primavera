import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { validateBlockDraft } from "@/lib/content-blocks";
import { applyBlockToOffer, ensureBlockImage } from "@/lib/content-blocks-apply";
import {
  appendJobItems,
  countApplications,
  getBlock,
  saveBlock,
} from "@/lib/content-blocks-store";
import type {
  ApiErrorBody,
  BlockApplyRequest,
  BlockOperationResponse,
  BlockOperationResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const OFFER_CONCURRENCY = 4;

/**
 * Ile ofert wolno obsłużyć w JEDNYM żądaniu. Każda oferta to GET + PATCH +
 * odczyt potwierdzający (a w najgorszym razie drugi odczyt po 2,5 s), więc
 * paczka musi być mała. Klient dzieli listę i pokazuje postęp — tak samo jak
 * „Kopiowanie ofert".
 */
const MAX_OFFERS_PER_REQUEST = 10;

/**
 * Budżet czasu pod `maxDuration`. Oferty, do których nie zdążymy, wracają
 * z jawnym „nie podjęto próby" — NIGDY jako sukces i nigdy w ciszy.
 */
const TIME_BUDGET_MS = 250_000;

/**
 * POST /api/blocks/apply
 *
 * Dodaje blok do wskazanych ofert.
 *
 * ZABEZPIECZENIA (po stronie serwera, nie tylko w UI):
 *  1. `dryRun` jest DOMYŚLNY — brak pola, `null` czy literówka znaczą „nic nie
 *     zmieniaj". Realny zapis wymaga jawnego `dryRun: false`,
 *  2. pułap ofert na żądanie — powyżej odmawiamy CAŁEGO żądania, nie ucinamy
 *     listy (ciche obcięcie wygląda jak udany zapis wszystkiego),
 *  3. blok musi należeć do tego konta (sprawdzane w magazynie przy odczycie),
 *  4. blok rozjechany z już opublikowanymi ofertami NIE idzie na nowe oferty,
 *  5. każda oferta: świeży odczyt → bramka „dokładnie jedna sekcja różnicy" →
 *     walidacja formatu → kopia opisu → PATCH → ODCZYT POTWIERDZAJĄCY,
 *  6. błąd jednej oferty nie zatrzymuje pozostałych.
 */
export async function POST(req: NextRequest) {
  let body: BlockApplyRequest;
  try {
    body = (await req.json()) as BlockApplyRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const blockId = String(body?.blockId ?? "").trim();
  if (!blockId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano bloku." },
      { status: 400 },
    );
  }

  const offerIds = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((id) => String(id ?? "").trim())
        .filter((id) => /^\d+$/.test(id)),
    ),
  );
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ofert z poprawnym ID." },
      { status: 400 },
    );
  }
  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Jedno żądanie obsługuje najwyżej ${MAX_OFFERS_PER_REQUEST} ofert (przysłano ${offerIds.length}). Podziel listę na mniejsze paczki.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  // Domyślnie tryb próbny: zapisujemy wyłącznie na wyraźne `dryRun: false`.
  const dryRun = body?.dryRun !== false;

  try {
    let accountId = String(body?.accountId ?? "").trim();
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? "";
    }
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
          error: "Blok jest zarchiwizowany — przywróć go, zanim zastosujesz do ofert.",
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

    // Blok rozjechany: wisi już w ofertach z INNĄ treścią. Dołożenie go teraz
    // do kolejnych ofert zostawiłoby w sklepie dwie wersje tego samego bloku.
    const counts = await countApplications(blockId, accountId, block.fingerprint);
    if (counts.stale > 0) {
      return NextResponse.json<ApiErrorBody>(
        {
          error: `Ten blok wisi w ${counts.stale} ${counts.stale === 1 ? "ofercie" : "ofertach"} z poprzednią treścią. Ten blok zmieniono po dodaniu do ofert. Wycofaj go z ofert („Zastosowania” → „Wycofaj wszędzie”) i dodaj ponownie — inaczej w sklepie byłyby dwie różne wersje tego samego bloku.`,
          code: "block_stale",
        },
        { status: 409 },
      );
    }

    const warnings: string[] = [];

    // Zdjęcie sprawdzamy RAZ na paczkę, nie na ofertę.
    if (!dryRun) {
      const ensured = await ensureBlockImage(accountId, block);
      if (ensured.reuploaded) {
        block = await saveBlock(ensured.block);
        if (ensured.warning) warnings.push(ensured.warning);
      }
    }

    const position = body?.position ?? block.defaultPosition;
    const results: BlockOperationResult[] = [];
    const startedAt = Date.now();

    // Równolegle (ewidencja zastosowań jest pod blokadą per blok, kopie opisu per oferta).
    await runWithConcurrency(offerIds, OFFER_CONCURRENCY, async (offerId) => {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        results.push({
          offerId,
          result: "skipped",
          warnings: [],
          message:
            "Nie podjęto próby — wyczerpany limit czasu żądania. Uruchom ponownie dla pozostałych ofert.",
        });
        return;
      }
      try {
        results.push(
          await applyBlockToOffer({
            accountId,
            block,
            offerId,
            position,
            dryRun,
          }),
        );
      } catch (err) {
        // Błąd jednej oferty nie zatrzymuje pozostałych — raport per oferta.
        results.push({
          offerId,
          result: "error",
          warnings: [],
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się dodać bloku do tej oferty.",
        });
      }
    });

    // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
    const order = new Map(offerIds.map((x, i) => [x, i]));
    results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));
    const jobId = String(body?.jobId ?? "").trim();
    if (jobId && !dryRun) {
      await appendJobItems(
        jobId,
        results.map((r) => ({
          offerId: r.offerId,
          offerName: r.offerName,
          result: r.result,
          message: r.message,
          strategy: r.strategy,
          sectionIndex: r.sectionIndex,
        })),
      );
    }

    return NextResponse.json<BlockOperationResponse>({
      results,
      dryRun,
      blockId,
      jobId: jobId || undefined,
      warnings,
    });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas dodawania bloku." },
      { status: 500 },
    );
  }
}
