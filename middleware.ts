import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, hashToken } from "@/lib/auth";

/**
 * Bramka dostępu dla całej aplikacji (wspólne hasło + sesja w ciasteczku).
 *
 *  - Brak APP_PASSWORD  → aplikacja otwarta (wygodne lokalnie).
 *  - Jest APP_PASSWORD   → bez ważnej sesji:
 *      • żądania stron  → przekierowanie na /login (ładna strona logowania),
 *      • żądania /api/* → 401 JSON (front sobie z tym poradzi).
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export async function middleware(req: NextRequest) {
  const password = process.env.APP_PASSWORD;
  if (!password) return NextResponse.next();

  const { pathname } = req.nextUrl;

  // Strona logowania i jej API muszą być dostępne bez sesji.
  if (pathname === "/login" || pathname.startsWith("/api/login")) {
    return NextResponse.next();
  }

  // Vercel Cron nie ma sesji — trasy `/api/cron/*` same sprawdzają nagłówek
  // `Authorization: Bearer <CRON_SECRET>` i bez ustawionego sekretu odmawiają.
  if (pathname.startsWith("/api/cron/")) {
    return NextResponse.next();
  }

  const token = req.cookies.get(AUTH_COOKIE)?.value;
  const expected = await hashToken(password);
  if (token && token === expected) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Wymagane logowanie." }, { status: 401 });
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}
