import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, verifySessionToken } from "@/lib/auth";

/**
 * Bramka dostępu dla całej aplikacji (wspólne hasło + sesja w ciasteczku).
 *
 *  - Brak APP_PASSWORD  → aplikacja otwarta (wygodne lokalnie).
 *  - Jest APP_PASSWORD   → bez ważnej sesji:
 *      • żądania stron  → przekierowanie na /login (ładna strona logowania),
 *      • żądania /api/* → 401 JSON (front sobie z tym poradzi).
 *
 * Next 16: dawny `middleware.ts` (konwencja przemianowana na `proxy`). Proxy
 * działa w środowisku Node, nie Edge — `lib/auth.ts` używa Web Crypto, które
 * jest w obu.
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export async function proxy(req: NextRequest) {
  const password = process.env.APP_PASSWORD;
  if (!password) return NextResponse.next();

  const { pathname } = req.nextUrl;

  // Strona logowania i jej API muszą być dostępne bez sesji.
  // Dokładna ścieżka, nie prefiks (audyt 10.11, L6) — nowa trasa pod `/api/login…` nie staje się publiczna.
  if (pathname === "/login" || pathname === "/api/login") {
    return NextResponse.next();
  }

  // Vercel Cron nie ma sesji — trasa crona sama sprawdza nagłówek
  // `Authorization: Bearer <CRON_SECRET>` i bez ustawionego sekretu odmawia.
  // Wyjątek DOKŁADNIE dla tej jednej ścieżki (pakiet P4a) — wcześniej cały
  // prefiks `/api/cron/`, więc każda nowa trasa tam byłaby publiczna.
  if (pathname === "/api/cron/ean-index") {
    return NextResponse.next();
  }

  // Podpisany token z datą ważności (`lib/auth.ts`, pakiet P4a).
  if (await verifySessionToken(req.cookies.get(AUTH_COOKIE)?.value, password)) {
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
