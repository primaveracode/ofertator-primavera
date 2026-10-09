import { NextRequest, NextResponse } from "next/server";

import { lookupByOffer } from "@/lib/ean-index-search";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/ean-index/lookup  { query }  — numer albo link oferty.
 * Odczytuje ofertę NA ŻYWO (konto ustalane z indeksu, a gdy go tam nie ma —
 * próbą na wszystkich kontach) i zwraca wszystkie oferty z tym samym EAN-em
 * z indeksu wszystkich kont. Z Allegro wyłącznie odczyt.
 */
export async function POST(req: NextRequest) {
  let body: { query?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const query = typeof body?.query === "string" ? body.query.slice(0, 2000) : "";
  const result = await lookupByOffer(query);
  if (!result.ok) {
    const status = result.code === "bad_ref" || result.code === "no_accounts" ? 400 : result.code === "not_found" ? 404 : 502;
    return NextResponse.json({ error: result.error, code: result.code, coverage: result.coverage }, { status });
  }
  return NextResponse.json(result);
}
