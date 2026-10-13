import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  patchOfferName,
  waitForOperation,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { isValidForSave } from "@/lib/title";
import type {
  AllegroSaveRequestBody,
  AllegroSaveResponseBody,
  AllegroSaveResultItem,
  ApiErrorBody,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Górny limit ofert na JEDNO żądanie. Zapis idzie sekwencyjnie, a jedna oferta
 * może zająć do ~8 s (PATCH + do 6 prób pollingu po 1200 ms), więc długa lista
 * nie zmieści się w `maxDuration`. Klient dzieli zapis na paczki — ten limit
 * jest zabezpieczeniem serwera, nie mechanizmem roboczym.
 */
const MAX_ITEMS_PER_REQUEST = 25;

/**
 * Budżet czasu na całe żądanie, z zapasem pod `maxDuration = 120`.
 * Po jego wyczerpaniu NIE zaczynamy kolejnej oferty i raportujemy pozostałe
 * jako niepodjęte. Bez tego żądanie ginęło w timeoucie, a klient nie dowiadywał
 * się, które tytuły zdążyły się zapisać — czyli cichy zapis częściowy.
 */
const TIME_BUDGET_MS = 95_000;

/** Ile ofert z jednej paczki zapisujemy naraz. */
const SAVE_CONCURRENCY = 5;

// Kody błędów Allegro, przy których nie ma sensu kontynuować zapisu reszty.
const FATAL_CODES = new Set([
  "not_connected",
  "not_configured",
  "env_mismatch",
  "refresh_failed",
]);

/**
 * POST /api/allegro/save
 * Zapisuje nowe tytuły wybranych ofert (PATCH name) i monitoruje status
 * asynchronicznej operacji. Wymaga wcześniejszego potwierdzenia w UI.
 */
export async function POST(req: NextRequest) {
  let body: AllegroSaveRequestBody;
  try {
    body = (await req.json()) as AllegroSaveRequestBody;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ofert do zapisania." },
      { status: 400 },
    );
  }

  if (items.length > MAX_ITEMS_PER_REQUEST) {
    // Odmawiamy CAŁEGO żądania, zamiast po cichu obciąć listę: obcięcie
    // wyglądałoby dla użytkownika jak udany zapis wszystkich tytułów.
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Zbyt wiele ofert w jednym żądaniu (${items.length}). Maksimum to ${MAX_ITEMS_PER_REQUEST} — podziel zapis na mniejsze paczki.`,
        code: "too_many_items",
      },
      { status: 400 },
    );
  }

  const startedAt = Date.now();
  let fatal: { message: string; code: string; status: number } | null = null;

  /*
   * Oferty zapisujemy RÓWNOLEGLE (SAVE_CONCURRENCY naraz). Wcześniej szły jedna
   * po drugiej, a każda to PATCH + czekanie na operację Allegro (do ~8 s) —
   * paczka 10 tytułów trwała do 80 s. Odświeżanie tokenu jest pod blokadą per
   * konto z ponownym sprawdzeniem (`refreshActiveTokens`), więc równoległe
   * żądania go nie psują. Raport wraca w kolejności z żądania.
   */
  const results = await runWithConcurrency(
    items,
    SAVE_CONCURRENCY,
    async (item): Promise<AllegroSaveResultItem> => {
      const offerId = String(item.offerId ?? "").trim();
      const title = String(item.title ?? "").trim();

      // Budżet czasu: lepiej zwrócić uczciwy raport częściowy niż dać żądaniu
      // zginąć w timeoucie, po którym nie wiadomo, co się zapisało.
      if (fatal || Date.now() - startedAt > TIME_BUDGET_MS) {
        return {
          offerId,
          status: "error",
          message:
            "Nie podjęto próby zapisu (limit czasu żądania) — ponów zapis dla tych ofert.",
        };
      }
      if (!/^\d+$/.test(offerId)) {
        return {
          offerId,
          status: "error",
          message: "Nieprawidłowe ID oferty (oczekiwano liczby).",
        };
      }
      if (!isValidForSave(title)) {
        return {
          offerId,
          status: "error",
          message: "Tytuł nie spełnia reguł (12–75 znaków, min. 3 słowa).",
        };
      }

      try {
        const patch = await patchOfferName(offerId, title);

        if (patch.immediate) return { offerId, status: "saved" };
        if (!patch.operationId) {
          return {
            offerId,
            status: "pending",
            message: "Zlecono zmianę; brak ID operacji do śledzenia.",
          };
        }

        const op = await waitForOperation(offerId, patch.operationId, {
          tries: 6,
          intervalMs: 1200,
        });
        if (op.status === "SUCCESS") {
          return { offerId, status: "saved", operationId: patch.operationId };
        }
        if (op.status === "FAILED") {
          return {
            offerId,
            status: "error",
            operationId: patch.operationId,
            message: op.message || "Operacja edycji nie powiodła się.",
          };
        }
        return {
          offerId,
          status: "pending",
          operationId: patch.operationId,
          message: "Zmiana w toku — sprawdź ofertę za chwilę.",
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Nieznany błąd zapisu.";
        if (err instanceof AllegroError && FATAL_CODES.has(err.code)) {
          // Problem z połączeniem/konfiguracją — nie zaczynamy kolejnych ofert.
          fatal = fatal ?? { message, code: err.code, status: err.status };
        }
        return { offerId, status: "error", message };
      }
    },
  );

  if (fatal) {
    const f = fatal as { message: string; code: string; status: number };
    return NextResponse.json<ApiErrorBody>(
      { error: f.message, code: f.code },
      { status: f.status },
    );
  }

  const response: AllegroSaveResponseBody = { results };
  return NextResponse.json(response);
}
