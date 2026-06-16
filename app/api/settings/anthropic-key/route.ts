import { NextRequest, NextResponse } from "next/server";

import {
  clearStoredAnthropicKey,
  getStoredAnthropicKey,
  setStoredAnthropicKey,
} from "@/lib/settings-store";
import type { AnthropicKeyStatus, ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

function mask(key: string): string {
  const k = key.trim();
  if (k.length <= 12) return "••••";
  return `${k.slice(0, 8)}…${k.slice(-4)}`;
}

async function buildStatus(): Promise<AnthropicKeyStatus> {
  const stored = await getStoredAnthropicKey();
  if (stored) {
    return { configured: true, source: "stored", masked: mask(stored) };
  }
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) {
    return { configured: true, source: "env", masked: mask(env) };
  }
  return { configured: false, source: "none" };
}

/** GET — status klucza (bez ujawniania pełnej wartości). */
export async function GET() {
  return NextResponse.json(await buildStatus());
}

/** POST { apiKey } — zapisuje klucz po stronie serwera. */
export async function POST(req: NextRequest) {
  let body: { apiKey?: string };
  try {
    body = (await req.json()) as { apiKey?: string };
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const apiKey = (body.apiKey ?? "").trim();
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
  try {
    await setStoredAnthropicKey(apiKey);
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      {
        error:
          err instanceof Error
            ? err.message
            : "Nie udało się zapisać klucza po stronie serwera.",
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
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      {
        error:
          err instanceof Error
            ? err.message
            : "Nie udało się usunąć klucza po stronie serwera.",
      },
      { status: 503 },
    );
  }
  return NextResponse.json(await buildStatus());
}
