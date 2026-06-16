import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** GET — czy logowanie jest włączone (czy ustawiono APP_PASSWORD). */
export async function GET() {
  return NextResponse.json({ enabled: Boolean(process.env.APP_PASSWORD) });
}
