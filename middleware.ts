import { NextRequest, NextResponse } from "next/server";

/**
 * Bramka dostępu dla całej aplikacji (wspólne hasło, HTTP Basic Auth).
 *
 *  - Jeśli ustawiono APP_PASSWORD → każde wejście wymaga hasła (login dowolny).
 *    Przeglądarka zapamiętuje dane po pierwszym podaniu.
 *  - Jeśli APP_PASSWORD jest puste/niezdefiniowane → aplikacja jest otwarta
 *    (wygodne lokalnie). Na wdrożeniu publicznym KONIECZNIE ustaw APP_PASSWORD.
 *
 * Działa w środowisku Edge — używamy atob (Buffer może być niedostępny).
 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

export function middleware(req: NextRequest) {
  const password = process.env.APP_PASSWORD;
  if (!password) return NextResponse.next();

  const header = req.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const providedPassword = decoded.slice(decoded.indexOf(":") + 1);
      if (providedPassword === password) {
        return NextResponse.next();
      }
    } catch {
      // nieprawidłowy nagłówek — potraktuj jak brak autoryzacji
    }
  }

  return new NextResponse("Dostęp do aplikacji wymaga hasła.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="Ofertator Primavera", charset="UTF-8"',
    },
  });
}
