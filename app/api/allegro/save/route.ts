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

  const results: AllegroSaveResultItem[] = [];
  const startedAt = Date.now();

  // Przetwarzamy sekwencyjnie — bezpieczniej dla odświeżania tokenu i limitów.
  for (const [index, item] of items.entries()) {
    // Budżet czasu: lepiej zwrócić uczciwy raport częściowy niż dać żądaniu
    // zginąć w timeoucie, po którym nie wiadomo, co się zapisało.
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      for (const rest of items.slice(index)) {
        results.push({
          offerId: String(rest.offerId ?? "").trim(),
          status: "error",
          message:
            "Nie podjęto próby zapisu (limit czasu żądania) — ponów zapis dla tych ofert.",
        });
      }
      break;
    }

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
