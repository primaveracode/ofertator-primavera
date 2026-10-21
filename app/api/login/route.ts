import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, SESSION_TTL_SECONDS, createSessionToken, passwordMatches } from "@/lib/auth";
import {
  LOGIN_MAX_FAILURES,
  clearLoginFailures,
  clientIp,
  loginBlockedFor,
  recordLoginFailure,
} from "@/lib/login-guard";

export const dynamic = "force-dynamic";

function tooMany(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return NextResponse.json(
    {
      error: `Za dużo nieudanych prób logowania. Spróbuj ponownie za ${minutes} min.`,
      code: "too_many_attempts",
      retryAfter: seconds,
    },
    { status: 429, headers: { "Retry-After": String(seconds) } },
  );
}

/**
 * POST { password } — sprawdza hasło i ustawia ciasteczko sesji (podpisany
 * token, `lib/auth.ts`). Pakiet P4a: limit 10 nieudanych prób na IP w 15 min,
 * porównanie hasła stałoczasowe.
 */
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

  const ip = clientIp(req.headers);
  // Licznik jest zabezpieczeniem, nie warunkiem działania: gdy magazyn padnie,
  // logowanie dalej działa (bez limitu), a błąd trafia do logów.
  const blocked = await loginBlockedFor(ip).catch((err) => {
    console.error("[login] nie udało się odczytać licznika prób", err);
    return 0;
  });
  if (blocked > 0) return tooMany(blocked);

  if (!(await passwordMatches(provided, password))) {
    const count = await recordLoginFailure(ip).catch((err) => {
      console.error("[login] nie udało się zapisać nieudanej próby", err);
      return 0;
    });
    if (count >= LOGIN_MAX_FAILURES) {
      console.warn(`[login] blokada prób logowania dla ${ip} (${count} nieudanych)`);
      return tooMany(await loginBlockedFor(ip).catch(() => 900));
    }
    return NextResponse.json({ error: "Nieprawidłowe hasło." }, { status: 401 });
  }

  await clearLoginFailures(ip).catch(() => {});
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, await createSessionToken(password), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  return res;
}
