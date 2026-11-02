import { NextRequest, NextResponse } from "next/server";

import { getAccountById } from "@/lib/token-store";
import { getAllegroConfig } from "@/lib/allegro";
import { syncAccountStep } from "@/lib/ean-index-sync";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Budżet jednego kroku pod `maxDuration = 60` (z zapasem na zapis stanu). */
const STEP_BUDGET_MS = 25_000;

/**
 * POST /api/ean-index/sync  { accountId, restart?: boolean, checkRepublish?: boolean }
 * Jeden krok synchronizacji indeksu dla jednego konta. Przeglądarka woła tę
 * trasę w pętli, aż `done` (pierwsza budowa ~50 tys. ofert ≈ 1,5 h).
 *
 * Z Allegro wyłącznie ODCZYT — zapis tylko do własnego magazynu, więc trasa
 * nie ma trybu próbnego. `restart: true` = pełna przebudowa indeksu konta.
 * `checkRepublish: true` = dopisz do kolejki oferty bez sprawdzonego wznawiania
 * (zakładka „Oferty z wznawianiem", tylko w pierwszym kroku przebiegu).
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: unknown; restart?: unknown; checkRepublish?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano konta Allegro.", code: "no_account" },
      { status: 400 },
    );
  }
  if (!(await getAccountById(accountId, getAllegroConfig().env))) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie znaleziono konta.", code: "no_account" },
      { status: 400 },
    );
  }
  const result = await syncAccountStep(accountId, {
    budgetMs: STEP_BUDGET_MS,
    restart: body?.restart === true,
    checkRepublish: body?.checkRepublish === true,
  });
  return NextResponse.json(result);
}
