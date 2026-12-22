import { NextRequest, NextResponse } from "next/server";

import {
  AUTH_COOKIE,
  authMode,
  createSessionToken,
  isCrossSiteWrite,
  readSessionToken,
  sessionCookieOptions,
  sessionNeedsRenewal,
} from "@/lib/auth";
import { pageResponse } from "@/lib/page-policy";
import { sessionRevoked } from "@/lib/session-revocation";

/**
 * Bramka dostępu dla całej aplikacji (wspólne hasło + sesja w ciasteczku).
 *
 *  - Jest APP_PASSWORD → bez ważnej sesji:
 *      • żądania stron  → przekierowanie na /login (ładna strona logowania),
 *      • żądania /api/* → 401 JSON (front sobie z tym poradzi).
 *  - Brak APP_PASSWORD → lokalnie aplikacja otwarta (`next dev`, testy); na Vercelu
 *    i w buildzie produkcyjnym 503 (audyt bezpieczeństwa 08.12.2026, S3 — `authMode`).
 *  - Zapis (POST/PUT/PATCH/DELETE) wysłany z cudzej strony → 403 (S4 — `isCrossSiteWrite`).
 *  - Sesja: podpis + data (`lib/auth.ts`), unieważnienia (`lib/session-revocation.ts`, S1),
 *    po dobie używania bramka wydaje nowy token tej samej sesji (7 dni od ostatniej aktywności).
 *
 * Next 16: dawny `middleware.ts` (konwencja przemianowana na `proxy`). Proxy
 * działa w środowisku Node, nie Edge.
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export async function proxy(req: NextRequest) {
  const mode = authMode(process.env);
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");

  // Strony HTML dostają politykę CSP (S-B); trasy API przechodzą bez zmian.
  const allow = () => (isApi ? NextResponse.next() : pageResponse(req));

  if (mode === "open") return allow();
  if (mode === "misconfigured") {
    console.error("[auth] brak APP_PASSWORD w środowisku produkcyjnym — aplikacja zablokowana (503)");
    const message = "Aplikacja jest zablokowana: brak hasła dostępu (APP_PASSWORD) w konfiguracji serwera.";
    return isApi
      ? NextResponse.json({ error: message, code: "auth_misconfigured" }, { status: 503 })
      : new NextResponse(message, { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const password = process.env.APP_PASSWORD as string;

  // Przed wyjątkami: także logowanie nie może przyjść z cudzej strony (login CSRF).
  if (isCrossSiteWrite(req.method, req.headers, req.headers.get("host"))) {
    console.warn(`[auth] odrzucony zapis z cudzej strony: ${req.method} ${pathname} origin=${req.headers.get("origin") ?? "-"}`);
    return NextResponse.json({ error: "Żądanie z innej strony zostało odrzucone.", code: "cross_site" }, { status: 403 });
  }

  // Strona logowania i jej API muszą być dostępne bez sesji.
  // Dokładna ścieżka, nie prefiks (audyt 10.11, L6) — nowa trasa pod `/api/login…` nie staje się publiczna.
  if (pathname === "/login" || pathname === "/api/login") {
    return allow();
  }

  // Vercel Cron nie ma sesji — trasa crona sama sprawdza nagłówek
  // `Authorization: Bearer <CRON_SECRET>` i bez ustawionego sekretu odmawia.
  // Wyjątek DOKŁADNIE dla tej jednej ścieżki (pakiet P4a).
  if (pathname === "/api/cron/ean-index") {
    return NextResponse.next();
  }

  const session = await readSessionToken(req.cookies.get(AUTH_COOKIE)?.value, password);
  if (session && !(await sessionRevoked(session))) {
    const res = allow();
    if (sessionNeedsRenewal(session)) {
      res.cookies.set(AUTH_COOKIE, await createSessionToken(password, Date.now(), session.id), sessionCookieOptions());
    }
    return res;
  }

  if (isApi) {
    return NextResponse.json({ error: "Wymagane logowanie." }, { status: 401 });
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}
