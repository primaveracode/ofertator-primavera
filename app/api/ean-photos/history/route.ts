import { NextRequest, NextResponse } from "next/server";

import { getOp, isValidOpId, listOps } from "@/lib/ean-photo-history";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/ean-photos/history          — lista operacji (skrót)
 * GET /api/ean-photos/history?id=…     — pełna operacja (oferty, wyniki, cofnięcia)
 * Tylko odczyt magazynu.
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id !== null) {
    if (!isValidOpId(id)) return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowy identyfikator." }, { status: 400 });
    const op = await getOp(id);
    if (!op) return NextResponse.json<ApiErrorBody>({ error: "Nie znaleziono operacji." }, { status: 404 });
    return NextResponse.json({ op });
  }
  return NextResponse.json({ ops: await listOps() });
}
