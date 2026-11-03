import { NextResponse } from "next/server";

import { buildDupAuditFromIndex } from "@/lib/dup-audit-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/dup-audit/report
 * Duble na wszystkich kontach z indeksu ofert 09 (`docs/DUPLICATES_AUDIT.md`).
 * TYLKO odczyt magazynu — bez Allegro, bez zapisów. POST, żeby Next niczego nie zapamiętał.
 */
export async function POST() {
  try {
    return NextResponse.json(await buildDupAuditFromIndex());
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się policzyć dubli." },
      { status: 500 },
    );
  }
}
