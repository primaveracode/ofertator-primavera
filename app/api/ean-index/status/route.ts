import { NextResponse } from "next/server";

import { getAllegroConfig } from "@/lib/allegro";
import type { EanIndexAccountStatus } from "@/lib/ean-index";
import { readIndexStates } from "@/lib/ean-index-store";
import { listAccounts } from "@/lib/token-store";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * GET /api/ean-index/status
 * Stan indeksu „Zmiany zdjęć po EAN" dla każdego konta. Tylko odczyt magazynu
 * (bez Allegro). Kolejki nie wysyłamy — sama liczba.
 */
export async function GET() {
  try {
    const accounts = await listAccounts(getAllegroConfig().env);
    const states = await readIndexStates(accounts.map((a) => a.id));
    const body: EanIndexAccountStatus[] = accounts.map((a, i) => {
      const s = states[i];
      return {
        accountId: a.id,
        label: a.label,
        phase: s.phase,
        full: s.full,
        count: s.count,
        queue: s.queue.length,
        listTotal: s.listTotal,
        fullStartedAt: s.fullStartedAt,
        fullDoneAt: s.fullDoneAt,
        eventsAt: s.eventsAt,
        lastListAt: s.lastListAt,
        lastStepAt: s.lastStepAt,
        errors: s.errors.slice(-5),
      };
    });
    return NextResponse.json({ accounts: body });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się odczytać stanu indeksu." },
      { status: 500 },
    );
  }
}
