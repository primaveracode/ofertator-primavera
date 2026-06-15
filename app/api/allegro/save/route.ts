import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  patchOfferName,
  waitForOperation,
} from "@/lib/allegro";
import { isValidForSave } from "@/lib/title";
import type {
  AllegroSaveRequestBody,
  AllegroSaveResponseBody,
  AllegroSaveResultItem,
  ApiErrorBody,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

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

  const results: AllegroSaveResultItem[] = [];

  // Przetwarzamy sekwencyjnie — bezpieczniej dla odświeżania tokenu i limitów.
  for (const item of items) {
    const offerId = String(item.offerId ?? "").trim();
    const title = String(item.title ?? "").trim();

    if (!/^\d+$/.test(offerId)) {
      results.push({
        offerId,
        status: "error",
        message: "Nieprawidłowe ID oferty (oczekiwano liczby).",
      });
      continue;
    }
    if (!isValidForSave(title)) {
      results.push({
        offerId,
        status: "error",
        message: "Tytuł nie spełnia reguł (12–75 znaków, min. 3 słowa).",
      });
      continue;
    }

    try {
      const patch = await patchOfferName(offerId, title);

      if (patch.immediate) {
        results.push({ offerId, status: "saved" });
        continue;
      }
      if (!patch.operationId) {
        results.push({
          offerId,
          status: "pending",
          message: "Zlecono zmianę; brak ID operacji do śledzenia.",
        });
        continue;
      }

      const op = await waitForOperation(offerId, patch.operationId, {
        tries: 6,
        intervalMs: 1200,
      });
      if (op.status === "SUCCESS") {
        results.push({
          offerId,
          status: "saved",
          operationId: patch.operationId,
        });
      } else if (op.status === "FAILED") {
        results.push({
          offerId,
          status: "error",
          operationId: patch.operationId,
          message: op.message || "Operacja edycji nie powiodła się.",
        });
      } else {
        results.push({
          offerId,
          status: "pending",
          operationId: patch.operationId,
          message: "Zmiana w toku — sprawdź ofertę za chwilę.",
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Nieznany błąd zapisu.";
      if (err instanceof AllegroError && FATAL_CODES.has(err.code)) {
        // Problem z połączeniem/konfiguracją — przerwij całość.
        return NextResponse.json<ApiErrorBody>(
          { error: message, code: err.code },
          { status: err.status },
        );
      }
      results.push({ offerId, status: "error", message });
    }
  }

  const response: AllegroSaveResponseBody = { results };
  return NextResponse.json(response);
}
