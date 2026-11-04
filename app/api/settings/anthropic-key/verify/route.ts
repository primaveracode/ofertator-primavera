import { NextResponse } from "next/server";

import { describeKeyCheck, type KeyCheckResult } from "@/lib/anthropic-key-check";
import { getStoredAnthropicKey } from "@/lib/settings-store";

export const dynamic = "force-dynamic";

const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models";
const ANTHROPIC_VERSION = "2023-06-01";
const TIMEOUT_MS = 15_000;

/**
 * POST /api/settings/anthropic-key/verify — „Sprawdź klucz" (04.11).
 * Sprawdza TEN klucz, którego serwer naprawdę używa (zapisany w Ustawieniach,
 * a bez niego zmienna środowiskowa — jak `resolveApiKey`), darmowym
 * `GET /v1/models`. Klucz nie wraca do przeglądarki ani do logu.
 */
export async function POST() {
  const stored = await getStoredAnthropicKey();
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  const key = stored || env || "";
  const source: KeyCheckResult["source"] = stored ? "stored" : env ? "env" : "none";
  if (!key) return NextResponse.json(describeKeyCheck("none", null, null));

  let status: number | null = null;
  let body: unknown = null;
  try {
    const res = await fetch(`${ANTHROPIC_MODELS_URL}?limit=100`, {
      method: "GET",
      cache: "no-store",
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch {
    // brak odpowiedzi — `status: null`
  }
  const result = describeKeyCheck(source, status, body);
  console.log("[settings] sprawdzenie klucza Anthropic", { zrodlo: source, status, ok: result.ok });
  return NextResponse.json(result);
}
