import { NextRequest, NextResponse } from "next/server";

import { exchangeCodeForTokens } from "@/lib/allegro";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "allegro_oauth_state";

/**
 * GET /api/allegro/callback
 * Odbiera kod autoryzacyjny z Allegro, weryfikuje state (CSRF) i wymienia
 * kod na tokeny (zapisywane bezpiecznie po stronie serwera).
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const home = (params: Record<string, string>) => {
    const url = new URL("/", origin);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url;
  };

  const sp = req.nextUrl.searchParams;
  const oauthError = sp.get("error");
  if (oauthError) {
    return NextResponse.redirect(
      home({
        allegro: "error",
        // Tekst z adresu URL trafia do komunikatu — przycinamy go (audyt 10.11, L27).
        message: (sp.get("error_description") || oauthError).slice(0, 200),
      }),
    );
  }

  const code = sp.get("code");
  const state = sp.get("state");
  const savedState = req.cookies.get(STATE_COOKIE)?.value;

  if (!code || !state || !savedState || state !== savedState) {
    return NextResponse.redirect(
      home({
        allegro: "error",
        message: "Nieprawidłowy stan autoryzacji (CSRF) lub brak kodu.",
      }),
    );
  }

  try {
    await exchangeCodeForTokens(code);
  } catch (err) {
    return NextResponse.redirect(
      home({
        allegro: "error",
        message:
          err instanceof Error ? err.message : "Błąd wymiany kodu na token.",
      }),
    );
  }

  const res = NextResponse.redirect(home({ allegro: "connected" }));
  res.cookies.delete(STATE_COOKIE);
  return res;
}
