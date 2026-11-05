import { NextResponse } from "next/server";

import { getDupWatchStatus } from "@/lib/dup-watch-server";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/** POST /api/dup-watch/status — lista „Nowe duble” i licznik (tylko magazyn). POST, żeby Next niczego nie zapamiętał. */
export async function POST() {
  try {
    return NextResponse.json(await getDupWatchStatus());
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : "Nie udało się odczytać stanu checkera." },
      { status: 500 },
    );
  }
}
