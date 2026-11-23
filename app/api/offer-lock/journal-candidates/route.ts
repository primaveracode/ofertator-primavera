import { NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import { listJournalCandidates, type OfferLockCandidatesResponse } from "@/lib/offer-lock-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/offer-lock/journal-candidates?accountId=
 * Oferty zamknięte wcześniej w 06 (dziennik decyzji: potwierdzone END bez późniejszego
 * przywrócenia), których jeszcze nie ma w blokadzie. Tylko magazyn — bez Allegro.
 */
export async function GET(req: Request) {
  try {
    let accountId = new URL(req.url).searchParams.get("accountId")?.trim() ?? "";
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? "";
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }
    return NextResponse.json<OfferLockCandidatesResponse>({ accountId, candidates: await listJournalCandidates(accountId) });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się odczytać dziennika 06: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
