import { NextRequest, NextResponse } from "next/server";

import { AUTH_COOKIE, readSessionToken } from "@/lib/auth";
import { revokeAllSessions, revokeSession } from "@/lib/session-revocation";

export const dynamic = "force-dynamic";

/**
 * POST — kończy sesję: unieważnia w magazynie wszystkie jej tokeny (także sprzed odnowienia)
 * i usuwa ciasteczko (audyt bezpieczeństwa 08.12.2026, S1 — wcześniej tylko usuwało ciasteczko,
 * a skopiowany token działał dalej).
 * POST `{ "scope": "all" }` — „Wyloguj wszystkie urządzenia”: unieważnia KAŻDY
 * wydany dotąd token (także ten), np. po zgubieniu laptopa albo odejściu osoby z zespołu.
 *
 * Odpowiedź `{ ok, revoked }`: `revoked: false` = unieważnienie się nie zapisało
 * (ciasteczko i tak usunięte) — UI to mówi, nie udaje sukcesu. Trasa jest za bramką,
 * więc wymaga ważnej sesji (nikt z zewnątrz nie wyloguje zespołu).
 */
export async function POST(req: NextRequest) {
  let scope = "";
  try {
    const body = (await req.json()) as { scope?: unknown };
    scope = typeof body?.scope === "string" ? body.scope : "";
  } catch {
    // brak ciała = zwykłe wylogowanie
  }

  let revoked = true;
  const password = process.env.APP_PASSWORD;
  if (password) {
    try {
      if (scope === "all") {
        await revokeAllSessions();
        console.warn("[auth] wylogowano wszystkie urządzenia");
      } else {
        const session = await readSessionToken(req.cookies.get(AUTH_COOKIE)?.value, password);
        if (session) await revokeSession(session);
      }
    } catch (err) {
      revoked = false;
      console.error("[auth] nie udało się zapisać unieważnienia sesji", err);
    }
  }

  const res = NextResponse.json(
    revoked
      ? { ok: true, revoked }
      : { ok: false, revoked, error: "Ciasteczko usunięte, ale unieważnienie sesji nie zapisało się — spróbuj ponownie." },
    { status: revoked ? 200 : 503 },
  );
  res.cookies.set(AUTH_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
