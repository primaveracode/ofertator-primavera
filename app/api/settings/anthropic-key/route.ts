import { NextRequest, NextResponse } from "next/server";

import {
  clearStoredAnthropicKey,
  getStoredAnthropicKey,
  setStoredAnthropicKey,
} from "@/lib/settings-store";
import { budgetStatus } from "@/lib/ai-budget";
import type { AnthropicKeyStatus, ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

function mask(key: string): string {
  const k = key.trim();
  if (k.length <= 12) return "••••";
  return `${k.slice(0, 8)}…${k.slice(-4)}`;
}

async function buildStatus(): Promise<AnthropicKeyStatus> {
  const budget = await budgetStatus().catch(() => null);
  const stored = await getStoredAnthropicKey();
  if (stored) {
    return { budget, configured: true, source: "stored", masked: mask(stored) };
  }
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) {
    return { budget, configured: true, source: "env", masked: mask(env) };
  }
  return { budget, configured: false, source: "none" };
}

/** GET — status klucza (bez ujawniania pełnej wartości). */
export async function GET() {
  return NextResponse.json(await buildStatus());
}

/** POST { apiKey } — zapisuje klucz po stronie serwera. */
export async function POST(req: NextRequest) {
  let body: { apiKey?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Podaj klucz API." },
      { status: 400 },
    );
  }
  if (apiKey.length < 12) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Klucz wygląda na zbyt krótki — sprawdź, czy wkleiłeś całość." },
      { status: 400 },
    );
  }
  if (apiKey.length > 512 || /[^!-~]/.test(apiKey)) {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowy format klucza API." }, { status: 400 });
  }
  try {
    await setStoredAnthropicKey(apiKey);
    console.info("[settings] zapisano klucz Anthropic");
  } catch {
    console.error("[settings] błąd zapisu ustawień klucza Anthropic");
    return NextResponse.json<ApiErrorBody>(
      {
        error: "Nie udało się zapisać klucza po stronie serwera.",
      },
      { status: 503 },
    );
  }
  return NextResponse.json(await buildStatus());
}

/** DELETE — usuwa zapisany klucz (pozostaje ewentualny klucz z .env.local). */
export async function DELETE() {
  try {
    await clearStoredAnthropicKey();
    console.info("[settings] usunięto zapisany klucz Anthropic");
  } catch {
    console.error("[settings] błąd zapisu ustawień klucza Anthropic");
    return NextResponse.json<ApiErrorBody>(
      {
        error: "Nie udało się usunąć klucza po stronie serwera.",
      },
      { status: 503 },
    );
  }
  return NextResponse.json(await buildStatus());
}
