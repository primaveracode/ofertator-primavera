import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { removeBlockFromOffer } from "@/lib/content-blocks-apply";
import {
  appendJobItems,
  getBlock,
  isActiveApplication,
  listApplications,
} from "@/lib/content-blocks-store";
import type {
  ApiErrorBody,
  BlockOperationResponse,
  BlockOperationResult,
  BlockRemoveRequest,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const OFFER_CONCURRENCY = 4;

const MAX_OFFERS_PER_REQUEST = 10;
const TIME_BUDGET_MS = 250_000;

/**
 * POST /api/blocks/remove
 *
 * Wycofuje blok ze wskazanych ofert. Bez `offerIds` bierze KOLEJNE oferty
 * z aktywnym wpisem w ewidencji — to jest silnik przycisku „Wycofaj wszędzie",
 * który klient woła w pętli, aż lista się wyczerpie.
 *
 * 🔴 CZEGO TA TRASA NIE ROBI: nie przywraca zapisanej kopii opisu. Kopia jest
 * sprzed tygodni — jej zapis skasowałby wszystko, co w międzyczasie zrobił
 * człowiek. Blok jest WYCINANY z AKTUALNEGO opisu, a gdy nie da się go
 * jednoznacznie odnaleźć, opis zostaje NIETKNIĘTY, a oferta trafia na listę
 * do ręcznej decyzji (`ORPHANED` / `MANUAL_REVIEW`).
 *
 * ZABEZPIECZENIA: `dryRun` domyślny, pułap ofert na żądanie, blok tylko z tego
 * konta, budżet czasu, błąd jednej oferty nie zatrzymuje pozostałych.
 */
export async function POST(req: NextRequest) {
  let body: BlockRemoveRequest;
  try {
    body = (await req.json()) as BlockRemoveRequest;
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
  /**
   * Sprzątanie zdjęcia bloku z GALERII oferty. Domyślnie WYŁĄCZONE
   * (`=== true`, nie `!== false`) — to osobna, destrukcyjna zmiana w innym polu
   * oferty niż opis, więc musi być poproszona wprost. UI wysyła jawne `true`.
   */
  const removeGalleryImage = body?.removeGalleryImage === true;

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

    const block = await getBlock(blockId, accountId);
    if (!block) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie znaleziono bloku na tym koncie.", code: "no_block" },
        { status: 404 },
      );
    }

    // Brak listy = „Wycofaj wszędzie": bierzemy kolejną paczkę ofert z aktywnym
    // wpisem. Klient powtarza żądanie, aż `remaining` spadnie do zera.
    let offerIds = requested;
    let remaining = 0;
    if (offerIds.length === 0) {
      const active = (await listApplications(blockId, accountId)).filter((a) =>
        isActiveApplication(a.status),
      );
      offerIds = active.slice(0, MAX_OFFERS_PER_REQUEST).map((a) => a.offerId);
      remaining = Math.max(0, active.length - offerIds.length);
      if (offerIds.length === 0) {
        return NextResponse.json<BlockOperationResponse>({
          results: [],
          dryRun,
          blockId,
          warnings: ["Ten blok nie jest aktywny w żadnej ofercie tego konta."],
        });
      }
    }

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
            "Nie podjęto próby — wyczerpany limit czasu żądania. Uruchom wycofywanie ponownie dla pozostałych ofert.",
        });
        return;
      }
      try {
        results.push(
          await removeBlockFromOffer({
            accountId,
            block,
            offerId,
            dryRun,
            removeGalleryImage,
          }),
        );
      } catch (err) {
        results.push({
          offerId,
          result: "error",
          warnings: [],
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się wycofać bloku z tej oferty.",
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

    const warnings: string[] = [];
    if (remaining > 0) {
      warnings.push(
        `Zostało jeszcze ${remaining} ${remaining === 1 ? "oferta" : "ofert"} z tym blokiem — uruchom wycofywanie ponownie.`,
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
      { error: "Nieoczekiwany błąd podczas wycofywania bloku." },
      { status: 500 },
    );
  }
}
