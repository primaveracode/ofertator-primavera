import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";

import { buildAuthorizeUrl, isAllegroConfigured } from "@/lib/allegro";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "allegro_oauth_state";

/**
 * GET /api/allegro/auth
 * Rozpoczyna OAuth 2.0 Authorization Code Flow: ustawia losowy state
 * (ochrona CSRF) w ciasteczku httpOnly i przekierowuje na ekran zgody Allegro.
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const errorRedirect = (message: string) => {
    const url = new URL("/", origin);
    url.searchParams.set("allegro", "error");
    url.searchParams.set("message", message);
    return NextResponse.redirect(url);
  };

  if (!isAllegroConfigured()) {
    return errorRedirect("Brak konfiguracji Allegro w .env.local.");
  }

  const state = randomBytes(16).toString("hex");
  let authorizeUrl: string;
  try {
    authorizeUrl = buildAuthorizeUrl(state);
  } catch (err) {
    return errorRedirect(
      err instanceof Error ? err.message : "Błąd konfiguracji Allegro.",
    );
  }

  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600, // 10 minut na dokończenie logowania
  });
  return res;
}
