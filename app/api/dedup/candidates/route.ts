import { NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import { pickDedupCandidates, type DedupCandidatesResponse } from "@/lib/dedup-candidates";
import { readAccountRows, readIndexStates } from "@/lib/ean-index-store";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/dedup/candidates — kandydaci do skanu duplikatów z indeksu ofert 09 (D-32).
 * TYLKO odczyt magazynu (bez Allegro, bez zapisów). Konto: z żądania albo aktywne.
 * Pusty / niezbudowany indeks to nie „brak dubli” — UI mówi to wprost i proponuje pełny skan.
 */
export async function POST(req: Request) {
  let body: { accountId?: unknown } = {};
  try {
    body = (await req.json()) as { accountId?: unknown };
  } catch {
    // Puste ciało = aktywne konto.
  }
  try {
    let accountId = typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : undefined;
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? undefined;
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>({ error: "Nie wybrano konta Allegro.", code: "no_account" }, { status: 400 });
    }
    const [state] = await readIndexStates([accountId]);
    const rows = await readAccountRows(accountId);
    const picked = pickDedupCandidates(Array.from(rows.values()));
    return NextResponse.json<DedupCandidatesResponse>({
      accountId,
      ...picked,
      built: state.fullDoneAt !== null,
      lastStepAt: state.lastStepAt,
    });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Nie udało się odczytać indeksu ofert: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
