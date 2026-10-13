import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  applyOfferDescription,
  collectImageUrls,
  countDescription,
  getOfferDescription,
  validateDescriptionPayload,
} from "@/lib/offer-description";
import type {
  AllegroDescription,
  ApiErrorBody,
  DescriptionApplyRequest,
  DescriptionApplyResponse,
  DescriptionApplyResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const ITEM_CONCURRENCY = 5;

/** Ile ofert wolno zapisać w jednym żądaniu (UI dzieli na paczki i pokazuje progres). */
const MAX_ITEMS_PER_REQUEST = 10;

/**
 * POST /api/descriptions/apply
 *
 * Zapisuje ZATWIERDZONE opisy. Przyjmuje dokładnie tę treść, którą użytkownik
 * zobaczył w podglądzie — dzięki temu zapisuje się to, co zostało zaakceptowane,
 * a nie wynik ponownego, niewidocznego przeliczenia.
 *
 * ZABEZPIECZENIA (po stronie serwera, nie tylko w UI):
 *  1. `dryRun` jest domyślny — zapis wymaga jawnego `dryRun: false`,
 *  2. każdy opis przechodzi walidację podzbioru HTML Allegro przed wysyłką,
 *  3. obrazy muszą być identyczne jak w ofercie (liczba i kolejność),
 *  4. przed PATCH-em zapisujemy kopię oryginalnego opisu (możliwość cofnięcia),
 *  5. błąd jednej oferty nie zatrzymuje pozostałych — na końcu raport.
 */
export async function POST(req: NextRequest) {
  let body: DescriptionApplyRequest;
  try {
    body = (await req.json()) as DescriptionApplyRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const items = (Array.isArray(body?.items) ? body.items : [])
    .map((item) => ({
      offerId: String(item?.offerId ?? "").trim(),
      description: item?.description as AllegroDescription | undefined,
    }))
    .filter(
      (item): item is { offerId: string; description: AllegroDescription } =>
        /^\d+$/.test(item.offerId) &&
        !!item.description &&
        Array.isArray(item.description.sections),
    )
    .slice(0, MAX_ITEMS_PER_REQUEST);

  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ofert z poprawnym opisem do zapisania." },
      { status: 400 },
    );
  }

  // Domyślnie tryb próbny: zapisujemy tylko na wyraźne `dryRun: false`.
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

    // Równolegle; każda oferta ma własną kopię opisu (klucz per oferta), raport sortujemy niżej.
    await runWithConcurrency(items, ITEM_CONCURRENCY, async (item) => {
      try {
        if (dryRun) {
          results.push(await dryRunOne(accountId, item.offerId, item.description));
          return;
        }
        const out = await applyOfferDescription({
          accountId,
          offerId: item.offerId,
          description: item.description,
        });
        results.push({
          offerId: out.offerId,
          status: "ok",
          sections: out.counts.sections,
          textItems: out.counts.textItems,
          imageItems: out.counts.imageItems,
        });
      } catch (err) {
        // Blokady bezpieczeństwa raportujemy jako „pominięte", a nie „błąd" —
        // to świadoma odmowa zapisu, nie awaria.
        const guardCodes = [
          "invalid_description",
          "images_changed",
          "unsupported_description",
        ];
        const isGuard = err instanceof AllegroError && guardCodes.includes(err.code);
        results.push({
          offerId: item.offerId,
          status: isGuard ? "skipped" : "error",
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się zapisać opisu oferty.",
        });
      }
    });

    // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
    const order = new Map(items.map((it) => it.offerId).map((x, i) => [x, i]));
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
      { error: "Nieoczekiwany błąd podczas zapisywania opisów." },
      { status: 500 },
    );
  }
}

/**
 * Tryb próbny: liczy dokładnie te same kontrole co zapis, ale nie wysyła PATCH-a.
 * Dzięki temu „przeliczenie bez wysyłania" naprawdę sprawdza to, co się stanie.
 */
async function dryRunOne(
  accountId: string,
  offerId: string,
  description: AllegroDescription,
): Promise<DescriptionApplyResult> {
  const current = await getOfferDescription(accountId, offerId);
  if (current.unsupported) {
    return { offerId, status: "skipped", message: current.unsupported };
  }

  const originalImages = collectImageUrls(current.description);
  const problems = validateDescriptionPayload(description, originalImages);
  if (problems.length > 0) {
    return {
      offerId,
      status: "skipped",
      message: `Nie przeszłoby walidacji Allegro: ${problems.slice(0, 3).join(" • ")}`,
    };
  }

  const newImages = collectImageUrls(description);
  if (
    originalImages.length !== newImages.length ||
    originalImages.some((u, i) => u !== newImages[i])
  ) {
    return {
      offerId,
      status: "skipped",
      message: "Opis zmieniałby obrazy oferty — zapis zostałby wstrzymany.",
    };
  }

  const counts = countDescription(description);
  return {
    offerId,
    status: "dry-run",
    sections: counts.sections,
    textItems: counts.textItems,
    imageItems: counts.imageItems,
    message: `PATCH /sale/product-offers/${offerId} → description: ${counts.sections} sekcji, ${counts.textItems} tekst., ${counts.imageItems} obraz.`,
  };
}
