import { NextRequest, NextResponse } from "next/server";

import { AnthropicError, optimizeTitle } from "@/lib/anthropic";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/prompt";
import { countChars, TITLE_MAX_LENGTH } from "@/lib/title";
import type {
  ApiErrorBody,
  OptimizeRequestBody,
  OptimizeResponseBody,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/optimize
 * Optymalizuje pojedynczy tytuł (klient zrównolegla wywołania z limitem
 * współbieżności). Klucz API jest używany wyłącznie tutaj, po stronie serwera.
 */
export async function POST(req: NextRequest) {
  let body: OptimizeRequestBody;
  try {
    body = (await req.json()) as OptimizeRequestBody;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const title = (body.title ?? "").trim();
  const model = (body.model ?? "").trim();
  const systemPrompt = body.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;

  if (!title) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak tytułu do optymalizacji." },
      { status: 400 },
    );
  }
  if (!model) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wybrano modelu Anthropic." },
      { status: 400 },
    );
  }

  try {
    const optimized = await optimizeTitle({ title, model, systemPrompt });
    const charCount = countChars(optimized);
    // Walidacja po stronie serwera — informujemy, jeśli model przekroczył limit.
    const result: OptimizeResponseBody = { title: optimized, charCount };
    const res = NextResponse.json(result);
    if (charCount > TITLE_MAX_LENGTH) {
      res.headers.set("x-title-over-limit", "1");
    }
    return res;
  } catch (err) {
    if (err instanceof AnthropicError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code, retryAfter: err.retryAfter },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd serwera podczas optymalizacji." },
      { status: 500 },
    );
  }
}
