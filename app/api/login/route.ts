import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, authMode, createSessionToken, passwordMatches, sessionCookieOptions } from "@/lib/auth";
import {
  LOGIN_MAX_FAILURES,
  clearLoginFailures,
  clientIp,
  loginBlockedFor,
  registerLoginAttempt,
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
 * porównanie hasła stałoczasowe; S2 (08.12.2026): wspólny limit 50 prób w 15 min dla wszystkich adresów.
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

  // Brak skonfigurowanego hasła → lokalnie logowanie nie jest wymagane; na Vercelu i w buildzie
  // produkcyjnym to błąd konfiguracji (audyt bezpieczeństwa 08.12.2026, S3), a nie „otwarte”.
  if (!password) {
    if (authMode(process.env) === "misconfigured") {
      return NextResponse.json(
        { error: "Brak hasła dostępu (APP_PASSWORD) w konfiguracji serwera.", code: "auth_misconfigured" },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: true });
  }

  const ip = clientIp(req.headers);
  // Licznik jest zabezpieczeniem, nie warunkiem działania: gdy magazyn padnie,
  // logowanie dalej działa (bez limitu), a błąd trafia do logów.
  // Blokada i zliczenie próby w jednym kroku (audyt 10.11, M13) — równoległe
  // żądania nie mijają już limitu. Udane logowanie zeruje licznik niżej.
  const attempt = await registerLoginAttempt(ip).catch((err) => {
    console.error("[login] nie udało się zliczyć próby logowania", err);
    return { blockedFor: 0, count: 0 };
  });
  if (attempt.blockedFor > 0) return tooMany(attempt.blockedFor);

  if (!(await passwordMatches(provided, password))) {
    const count = attempt.count;
    if (count >= LOGIN_MAX_FAILURES) {
      console.warn(`[login] blokada prób logowania dla ${ip} (${count} nieudanych)`);
      return tooMany(await loginBlockedFor(ip).catch(() => 900));
    }
    return NextResponse.json({ error: "Nieprawidłowe hasło." }, { status: 401 });
  }

  await clearLoginFailures(ip).catch(() => {});
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, await createSessionToken(password), sessionCookieOptions());
  return res;
}
