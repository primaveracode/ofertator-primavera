import { NextRequest, NextResponse } from "next/server";

import { listDedupAudit } from "@/lib/dedup-store";
import type { ApiErrorBody, DedupAuditResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/dedup/audit?accountId=
 * Dziennik decyzji o duplikatach — co, kiedy, dlaczego i z jakim wynikiem.
 * Najnowsze wpisy pierwsze.
 */
export async function GET(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get("accountId") || undefined;
  try {
    const entries = await listDedupAudit(accountId);
    return NextResponse.json<DedupAuditResponse>({ entries });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się odczytać dziennika audytu." },
      { status: 500 },
    );
  }
}
