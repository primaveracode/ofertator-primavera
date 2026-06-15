import { NextResponse } from "next/server";

import { clearAllAccounts } from "@/lib/token-store";

export const dynamic = "force-dynamic";

/** POST /api/allegro/disconnect — usuwa wszystkie zapisane konta Allegro. */
export async function POST() {
  await clearAllAccounts();
  return NextResponse.json({ ok: true });
}
