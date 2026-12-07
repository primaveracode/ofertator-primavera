import { NextRequest, NextResponse } from "next/server";

import { getDedupAllowlist, mergeDedupAllowlist } from "@/lib/dedup-store";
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
 * Zapisuje zmiany listy wyjątków. Body: { offerIds: string[], eans: string[], base: { offerIds, eans } }.
 * `base` = lista, którą karta odczytała przy otwarciu — serwer nakłada dodane/usunięte wpisy na listę
 * AKTUALNĄ (audyt 07.12, D16), więc zapis z drugiej karty nie kasuje cudzych zmian. Bez `base` (stara
 * karta) zapis jest odrzucany — „przeładuj (F5)”, nigdy nadpisanie listy ochronnej.
 * EAN-y są zapisywane jako same cyfry, żeby zapis z odstępami chronił tak samo.
 */
export async function POST(req: NextRequest) {
  let body: DedupAllowlist & { base?: DedupAllowlist };
  try {
    body = (await req.json()) as DedupAllowlist & { base?: DedupAllowlist };
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const base = body?.base;
  if (!base || !Array.isArray(base.offerIds) || !Array.isArray(base.eans)) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Ta karta ma starą wersję aplikacji — przeładuj stronę (F5) i otwórz listę wyjątków ponownie.", code: "stale_client" },
      { status: 400 },
    );
  }
  try {
    const saved = await mergeDedupAllowlist(base, {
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
