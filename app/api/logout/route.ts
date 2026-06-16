import { NextResponse } from "next/server";

import { AUTH_COOKIE } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** POST — kończy sesję (usuwa ciasteczko). */
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
