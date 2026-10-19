import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  applyOfferDescription,
  assertDescriptionUnchanged,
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
 * Budżet czasu pod `maxDuration` (300 s). Każda oferta to odczyt, kopia, PATCH
 * i odczyt potwierdzający (czasem z 2,5 s przerwy) — ofert, do których nie
 * zdążymy, nie zaczynamy i raportujemy jako „nie podjęto próby".
 */
const TIME_BUDGET_MS = 250_000;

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
 *  4. opis w Allegro musi być nadal TAKI JAK W PODGLĄDZIE (`baseFingerprint`) —
 *     inaczej zapis nadpisałby blok z 07 albo ręczną poprawkę,
 *  5. przed PATCH-em zapisujemy kopię oryginalnego opisu (możliwość cofnięcia),
 *  6. po PATCH-u odczyt potwierdzający — bez niego status „niepotwierdzone",
 *  7. błąd jednej oferty nie zatrzymuje pozostałych — na końcu raport,
 *  8. powyżej `MAX_ITEMS_PER_REQUEST` odmowa CAŁEGO żądania (nie ucinamy po cichu).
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
      baseFingerprint:
        typeof item?.baseFingerprint === "string" ? item.baseFingerprint : undefined,
    }))
    .filter(
      (
        item,
      ): item is {
        offerId: string;
        description: AllegroDescription;
        baseFingerprint: string | undefined;
      } =>
        /^\d+$/.test(item.offerId) &&
        !!item.description &&
        Array.isArray(item.description.sections),
    );

  if (items.length > MAX_ITEMS_PER_REQUEST) {
    // Ciche ucięcie wyglądałoby jak zapis wszystkich ofert (zasada domu nr 5).
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${items.length}, limit ${MAX_ITEMS_PER_REQUEST}) — wyślij je paczkami.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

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
    const deadline = Date.now() + TIME_BUDGET_MS;

    // Równolegle; każda oferta ma własną kopię opisu (klucz per oferta), raport sortujemy niżej.
    await runWithConcurrency(items, ITEM_CONCURRENCY, async (item) => {
      if (Date.now() > deadline) {
        results.push({
          offerId: item.offerId,
          status: "skipped",
          message: "Nie podjęto próby zapisu (limit czasu żądania) — ponów tę ofertę.",
        });
        return;
      }
      try {
        if (dryRun) {
          results.push(
            await dryRunOne(accountId, item.offerId, item.description, item.baseFingerprint),
          );
          return;
        }
        const out = await applyOfferDescription({
          accountId,
          offerId: item.offerId,
          description: item.description,
          baseFingerprint: item.baseFingerprint,
        });
        results.push({
          offerId: out.offerId,
          status: out.confirmed ? "ok" : "pending",
          sections: out.counts.sections,
          textItems: out.counts.textItems,
          imageItems: out.counts.imageItems,
          message: out.confirmed ? undefined : out.note,
        });
      } catch (err) {
        // Blokady bezpieczeństwa raportujemy jako „pominięte", a nie „błąd" —
        // to świadoma odmowa zapisu, nie awaria.
        const guardCodes = [
          "invalid_description",
          "images_changed",
          "unsupported_description",
          "description_stale",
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
  baseFingerprint: string | undefined,
): Promise<DescriptionApplyResult> {
  const current = await getOfferDescription(accountId, offerId);
  if (current.unsupported) {
    return { offerId, status: "skipped", message: current.unsupported };
  }
  try {
    assertDescriptionUnchanged(current.description, baseFingerprint);
  } catch (err) {
    return {
      offerId,
      status: "skipped",
      message: err instanceof AllegroError ? err.message : String(err),
    };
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
