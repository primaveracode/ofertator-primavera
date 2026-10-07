import { NextRequest, NextResponse } from "next/server";

import {
  assertAllowedTitleModel,
  AnthropicError,
  optimizeTitle,
} from "@/lib/anthropic";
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
 * Górna granica długości promptu systemowego z przeglądarki.
 *
 * Prompt jest edytowalny w „Ustawieniach zaawansowanych" i leci do modelu przy
 * KAŻDYM tytule, więc jego długość mnoży się przez liczbę ofert. Domyślny prompt
 * ma ~3100 znaków; limit daje kilkukrotny zapas na własne rozbudowane reguły,
 * a jednocześnie odcina przypadkowe wklejenie całego dokumentu (albo celowe
 * napompowanie rachunku).
 */
const MAX_SYSTEM_PROMPT_CHARS = 12_000;

/**
 * Górna granica długości tytułu wejściowego (audyt 07.10.2026). Tytuł Allegro ma
 * najwyżej 75 znaków; 500 to szeroki zapas na tytuły z innych źródeł, a odcina
 * wklejenie całego dokumentu jako „tytułu" — poszedłby do modelu w całości (koszt).
 */
const MAX_TITLE_CHARS = 500;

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
  if (title.length > MAX_TITLE_CHARS) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Tytuł ma ${title.length} znaków — limit to ${MAX_TITLE_CHARS}. Sprawdź, czy w wierszu nie skleiło się kilka pól.`,
        code: "title_too_long",
      },
      { status: 400 },
    );
  }
  if (!model) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wybrano modelu Anthropic." },
      { status: 400 },
    );
  }
  if (systemPrompt.length > MAX_SYSTEM_PROMPT_CHARS) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Prompt systemowy ma ${systemPrompt.length} znaków — limit to ${MAX_SYSTEM_PROMPT_CHARS}. Prompt leci do modelu przy każdym tytule, więc jego długość mnoży się przez liczbę ofert.`,
        code: "system_prompt_too_long",
      },
      { status: 400 },
    );
  }

  try {
    // Biała lista modeli PO STRONIE SERWERA — bez niej dałoby się podstawić
    // z przeglądarki dowolny identyfikator modelu.
    const allowedModel = await assertAllowedTitleModel(model);
    const optimized = await optimizeTitle({
      title,
      model: allowedModel,
      systemPrompt,
    });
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
