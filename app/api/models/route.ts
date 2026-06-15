import { NextResponse } from "next/server";

import { listModels } from "@/lib/anthropic";
import { STATIC_MODELS } from "@/config/models";

export const dynamic = "force-dynamic";

/**
 * GET /api/models
 * Zwraca listę modeli scaloną ze statyczną (config/models.ts) i dynamiczną
 * (GET /v1/models). Przy braku klucza / błędzie sieci zwraca samą statyczną.
 */
export async function GET() {
  try {
    const models = await listModels();
    return NextResponse.json({ models, source: "merged" });
  } catch {
    return NextResponse.json({ models: STATIC_MODELS, source: "static" });
  }
}
