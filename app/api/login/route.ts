import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, hashToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** POST { password } — sprawdza hasło i ustawia ciasteczko sesji. */
export async function POST(req: NextRequest) {
  const password = process.env.APP_PASSWORD;

  let provided = "";
  try {
    const body = (await req.json()) as { password?: string };
    provided = (body?.password ?? "").toString();
  } catch {
    // brak / nieprawidłowe ciało
  }

  // Brak skonfigurowanego hasła → logowanie nie jest wymagane.
  if (!password) return NextResponse.json({ ok: true });

  if (provided !== password) {
    return NextResponse.json({ error: "Nieprawidłowe hasło." }, { status: 401 });
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, await hashToken(password), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 dni
  });
  return res;
}
