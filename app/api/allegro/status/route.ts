import { NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";

export const dynamic = "force-dynamic";

/** GET /api/allegro/status — stan konfiguracji i połączenia z Allegro. */
export async function GET() {
  const status = await getConnectionStatus();
  return NextResponse.json(status);
}
