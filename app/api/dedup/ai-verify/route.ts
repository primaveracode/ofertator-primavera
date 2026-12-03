import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { AnthropicError } from "@/lib/anthropic";
import { DedupAiInputError, runDedupAiVerify } from "@/lib/dedup-ai-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/dedup/ai-verify — weryfikacja AI wszystkich dubli (03.12.2026).
 *
 * Body: `{ accountId?, model, groups: [{ key, offerIds }], recheckIds?: string[] }`.
 * Operacja CZYTAJĄCA wobec Allegro (świeży odczyt stanu ofert, nic w nich nie zmienia);
 * płatna wobec Anthropic — koszt pokazuje i zatwierdza użytkownik w oknie przed wywołaniem.
 * Stan „zamknięta / nie istnieje” rozstrzyga odczyt z Allegro, model ocenia tylko, czy aktywne
 * oferty grupy to ten sam towar. Model z białej listy, limity `DEDUP_AI_VERIFY_LIMITS`,
 * przekroczenie = odmowa całego żądania.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: unknown; model?: unknown; groups?: unknown; recheckIds?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }

  try {
    let accountId = typeof body?.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : undefined;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }
    const result = await runDedupAiVerify({
      accountId,
      groups: body?.groups,
      recheckIds: body?.recheckIds,
      model: body?.model,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DedupAiInputError) {
      return NextResponse.json<ApiErrorBody>({ error: err.message, code: err.code }, { status: err.status });
    }
    if (err instanceof AnthropicError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code, ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}) },
        { status: err.status >= 400 && err.status < 600 ? err.status : 500 },
      );
    }
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error(`[dedup-ai-verify] nieoczekiwany błąd: ${err instanceof Error ? err.message : String(err)}`);
    return NextResponse.json<ApiErrorBody>({ error: "Nieoczekiwany błąd weryfikacji AI." }, { status: 500 });
  }
}
