import { NextRequest, NextResponse } from "next/server";

import { getDedupAllowlist, setDedupAllowlist } from "@/lib/dedup-store";
import type { ApiErrorBody, DedupAllowlist } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/dedup/allowlist
 * Lista wyjątków — ofert i EAN-ów, których nigdy nie wolno wygasić.
 */
export async function GET() {
  try {
    return NextResponse.json<DedupAllowlist>(await getDedupAllowlist());
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się odczytać listy wyjątków." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/dedup/allowlist
 * Nadpisuje listę wyjątków. Body: { offerIds: string[], eans: string[] }.
 * EAN-y są zapisywane jako same cyfry, żeby zapis z odstępami chronił tak samo.
 */
export async function POST(req: NextRequest) {
  let body: DedupAllowlist;
  try {
    body = (await req.json()) as DedupAllowlist;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  try {
    const saved = await setDedupAllowlist({
      offerIds: Array.isArray(body?.offerIds) ? body.offerIds : [],
      eans: Array.isArray(body?.eans) ? body.eans : [],
    });
    return NextResponse.json<DedupAllowlist>(saved);
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      {
        error:
          err instanceof Error
            ? err.message
            : "Nie udało się zapisać listy wyjątków.",
      },
      { status: 500 },
    );
  }
}
