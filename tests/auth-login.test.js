/**
 * LOGOWANIE (pakiet P4a): podpisany token sesji, limit prób, bezpieczny `next`,
 * bramka middleware. Pakiet S-A audytu bezpieczeństwa (08.12.2026): token v2 (7 dni, odnawianie),
 * unieważnianie przy wylogowaniu i „wyloguj wszystkich”, odrzucanie zapisów z cudzych stron,
 * 503 bez hasła na produkcji, wspólny limit prób logowania. Bez sieci — magazyn plikowy w katalogu tymczasowym.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/auth-login.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, resetStore, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

const PASSWORD = "tajne-haslo-testowe";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.APP_PASSWORD = PASSWORD;

  const auth = require(path.join(OUT_DIR, "lib", "auth.js"));
  const loginRoute = require(path.join(OUT_DIR, "app", "api", "login", "route.js"));
  const logoutRoute = require(path.join(OUT_DIR, "app", "api", "logout", "route.js"));
  const guard = require(path.join(OUT_DIR, "lib", "login-guard.js"));
  const { proxy: middleware } = require(path.join(OUT_DIR, "proxy.js"));
  const { NextRequest } = require("next/server");

  const login = (password, ip = "203.0.113.7") =>
    loginRoute.POST(
      new Request("http://localhost/api/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `${ip}, 10.0.0.1` },
        body: JSON.stringify({ password }),
      }),
    );
  const cookieOf = (res) => {
    const raw = res.headers.get("set-cookie") ?? "";
    const m = raw.match(/op_auth=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : null;
  };
  const gate = (pathname, cookie, init = {}) =>
    middleware(
      new NextRequest(`http://localhost${pathname}`, {
        method: init.method ?? "GET",
        headers: { host: "localhost", ...(cookie ? { cookie: `op_auth=${encodeURIComponent(cookie)}` } : {}), ...(init.headers ?? {}) },
      }),
    );
  const logout = (cookie, body) =>
    logoutRoute.POST(
      new NextRequest("http://localhost/api/logout", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `op_auth=${encodeURIComponent(cookie)}` },
        body: JSON.stringify(body ?? {}),
      }),
    );
  const crypto = require("node:crypto");
  /** Token w starym formacie v1 (30 dni) — takie mają przeglądarki sprzed pakietu S-A. */
  const legacyV1 = (expires) => {
    const payload = `v1.${expires}.stary`;
    const sig = crypto.createHmac("sha256", `ofertator-primavera:session:${PASSWORD}`).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  };
  const passes = (res) => res.headers.get("x-middleware-next") === "1";

  // ---- token ----
  await test("token: ważny przechodzi, inny dla każdej sesji", async () => {
    const a = await auth.createSessionToken(PASSWORD);
    const b = await auth.createSessionToken(PASSWORD);
    assert.notStrictEqual(a, b);
    assert.strictEqual(await auth.verifySessionToken(a, PASSWORD), true);
  });

  await test("token: inne hasło (zmiana hasła) → nieważny", async () => {
    const t = await auth.createSessionToken(PASSWORD);
    assert.strictEqual(await auth.verifySessionToken(t, "nowe-haslo"), false);
  });

  await test("token: po 7 dniach nieważny; zmieniona data ważności lub wydania → nieważny", async () => {
    const now = Date.now();
    const t = await auth.createSessionToken(PASSWORD, now);
    assert.match(t, /^v2\.\d+\.\d+\.[\w-]+\.[\w-]+$/);
    assert.strictEqual(await auth.verifySessionToken(t, PASSWORD, now + 6 * 86400e3), true);
    assert.strictEqual(await auth.verifySessionToken(t, PASSWORD, now + 8 * 86400e3), false);
    for (const i of [1, 2]) {
      const parts = t.split(".");
      parts[i] = String(Number(parts[i]) + 86400 * 365);
      assert.strictEqual(await auth.verifySessionToken(parts.join("."), PASSWORD), false, `podpis obejmuje pole ${i}`);
    }
  });

  await test("token v1 (sprzed S-A) ważny do wygaśnięcia, data wydania = ważnyDo − 30 dni", async () => {
    const exp = Math.floor(Date.now() / 1000) + 20 * 86400;
    const s = await auth.readSessionToken(legacyV1(exp), PASSWORD);
    assert.ok(s);
    assert.strictEqual(s.issuedAt, exp - 30 * 86400);
    assert.strictEqual(await auth.verifySessionToken(legacyV1(Math.floor(Date.now() / 1000) - 1), PASSWORD), false);
  });

  await test("authMode: hasło / lokalnie otwarte / Vercel i build produkcyjny bez hasła → misconfigured", async () => {
    assert.strictEqual(auth.authMode({ APP_PASSWORD: "x", VERCEL_ENV: "production" }), "password");
    assert.strictEqual(auth.authMode({}), "open");
    assert.strictEqual(auth.authMode({ NODE_ENV: "development" }), "open");
    assert.strictEqual(auth.authMode({ VERCEL_ENV: "production" }), "misconfigured");
    assert.strictEqual(auth.authMode({ VERCEL_ENV: "preview" }), "misconfigured");
    assert.strictEqual(auth.authMode({ VERCEL_ENV: "preview", APP_AUTH_DISABLED: "1" }), "misconfigured", "na Vercelu bez wyjątku");
    assert.strictEqual(auth.authMode({ NODE_ENV: "production" }), "misconfigured");
    assert.strictEqual(auth.authMode({ NODE_ENV: "production", APP_AUTH_DISABLED: "1" }), "open");
  });

  await test("isCrossSiteWrite: zapis z cudzej strony tak, odczyt i ta sama strona nie", async () => {
    const H = (h) => new Headers(h);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({ origin: "https://evil.example" }), "app.example"), true);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({ "sec-fetch-site": "cross-site" }), "app.example"), true);
    assert.strictEqual(auth.isCrossSiteWrite("DELETE", H({ "sec-fetch-site": "same-site", origin: "https://app.example" }), "app.example"), true);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({ origin: "null" }), "app.example"), true);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({ origin: "https://APP.example", "sec-fetch-site": "same-origin" }), "app.example"), false);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({}), "app.example"), false, "curl / cron bez Origin");
    assert.strictEqual(auth.isCrossSiteWrite("GET", H({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }), "app.example"), false);
    assert.strictEqual(auth.isCrossSiteWrite("POST", H({ origin: "https://app.example.evil.example" }), "app.example"), true);
  });

  await test("token: śmieci, puste, stare ciasteczko (sam skrót) → nieważny", async () => {
    for (const bad of [undefined, "", "x", "v1.1.2", "v1.abc.id.sig", "a".repeat(64), "v2.99999999999.x.AAAA"]) {
      assert.strictEqual(await auth.verifySessionToken(bad, PASSWORD), false, String(bad));
    }
  });

  await test("passwordMatches: zgodne / różne / prefiks", async () => {
    assert.strictEqual(await auth.passwordMatches(PASSWORD, PASSWORD), true);
    assert.strictEqual(await auth.passwordMatches("tajne", PASSWORD), false);
    assert.strictEqual(await auth.passwordMatches("", PASSWORD), false);
  });

  await test("safeNextPath: tylko ścieżki tej witryny", async () => {
    const o = "https://ofertator.example";
    assert.strictEqual(auth.safeNextPath("/", o), "/");
    assert.strictEqual(auth.safeNextPath("/?tab=ean#x", o), "/?tab=ean#x");
    for (const bad of [null, "", "https://zly.pl", "//zly.pl", "/\\zly.pl", "\\\\zly.pl", "javascript:alert(1)", "zly"]) {
      assert.strictEqual(auth.safeNextPath(bad, o), "/", String(bad));
    }
  });

  // ---- trasa logowania ----
  await test("logowanie: poprawne hasło → 200 + ważne ciasteczko", async () => {
    resetStore(env.dataDir);
    const res = await login(PASSWORD);
    assert.strictEqual(res.status, 200);
    const c = cookieOf(res);
    assert.ok(c, "brak ciasteczka");
    assert.strictEqual(await auth.verifySessionToken(c, PASSWORD), true);
  });

  await test("logowanie: 10 złych prób → 429 (także z dobrym hasłem), inny IP nietknięty", async () => {
    resetStore(env.dataDir);
    for (let i = 1; i <= 9; i++) assert.strictEqual((await login("zle")).status, 401, `próba ${i}`);
    const tenth = await login("zle");
    assert.strictEqual(tenth.status, 429);
    assert.ok(Number(tenth.headers.get("retry-after")) > 0);
    assert.strictEqual((await login(PASSWORD)).status, 429, "blokada obejmuje też dobre hasło");
    assert.strictEqual((await login(PASSWORD, "198.51.100.1")).status, 200, "inny adres może się zalogować");
  });

  await test("logowanie: 15 RÓWNOLEGŁYCH złych prób → hasło sprawdzone najwyżej 10 razy (audyt 10.11, M13)", async () => {
    resetStore(env.dataDir);
    const statuses = (await Promise.all(Array.from({ length: 15 }, () => login("zle", "203.0.113.50")))).map((r) => r.status);
    assert.strictEqual(statuses.filter((s) => s === 401).length, 9, statuses.join(","));
    assert.strictEqual(statuses.filter((s) => s === 429).length, 6, statuses.join(","));
    assert.strictEqual((await login(PASSWORD, "203.0.113.50")).status, 429, "po limicie także dobre hasło czeka");
  });

  await test("logowanie: udane czyści licznik nieudanych", async () => {
    resetStore(env.dataDir);
    for (let i = 0; i < 9; i++) await login("zle", "192.0.2.5");
    assert.strictEqual((await login(PASSWORD, "192.0.2.5")).status, 200);
    assert.strictEqual((await login("zle", "192.0.2.5")).status, 401, "licznik od zera");
  });

  // ---- middleware ----
  await test("middleware: bez sesji API → 401, strona → /login z next", async () => {
    const api = await gate("/api/allegro/offers");
    assert.strictEqual(api.status, 401);
    const page = await gate("/");
    assert.strictEqual(page.status, 307);
    assert.match(page.headers.get("location"), /\/login\?next=%2F$/);
  });

  await test("middleware: ważny token przechodzi, stare ciasteczko (skrót) nie", async () => {
    assert.ok(passes(await gate("/api/allegro/offers", await auth.createSessionToken(PASSWORD))));
    const crypto = require("node:crypto");
    const oldStyle = crypto.createHash("sha256").update(`ofertator-primavera:${PASSWORD}`).digest("hex");
    assert.strictEqual((await gate("/api/allegro/offers", oldStyle)).status, 401);
  });

  await test("middleware: wyjątek tylko dla /api/cron/ean-index (nie całego prefiksu)", async () => {
    assert.ok(passes(await gate("/api/cron/ean-index")));
    assert.strictEqual((await gate("/api/cron/inny")).status, 401);
    assert.ok(passes(await gate("/login")));
  });

  await test("middleware: wyjątek dokładnie dla /api/login, nie dla prefiksu (audyt 10.11, L6)", async () => {
    assert.ok(passes(await gate("/api/login")));
    assert.strictEqual((await gate("/api/login/cokolwiek")).status, 401);
    assert.strictEqual((await gate("/api/login-inne")).status, 401);
  });

  // ---- pakiet S-A (audyt bezpieczeństwa 08.12.2026) ----
  await test("bramka: zapis z cudzej strony → 403 (także na /api/login), ta sama strona przechodzi", async () => {
    const t = await auth.createSessionToken(PASSWORD);
    const evil = { method: "POST", headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } };
    assert.strictEqual((await gate("/api/settings/anthropic-key", t, evil)).status, 403);
    assert.strictEqual((await gate("/api/login", undefined, evil)).status, 403, "login CSRF");
    const same = { method: "POST", headers: { origin: "http://localhost", "sec-fetch-site": "same-origin" } };
    assert.ok(passes(await gate("/api/settings/anthropic-key", t, same)));
    assert.ok(passes(await gate("/api/allegro/offers", t, { headers: { "sec-fetch-site": "cross-site" } })), "GET z linku przechodzi");
  });

  await test("wylogowanie unieważnia token; inna sesja działa dalej", async () => {
    resetStore(env.dataDir);
    const a = await auth.createSessionToken(PASSWORD);
    const b = await auth.createSessionToken(PASSWORD);
    const res = await logout(a);
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { ok: true, revoked: true });
    assert.match(res.headers.get("set-cookie") ?? "", /op_auth=;.*Max-Age=0/i);
    assert.strictEqual((await gate("/api/allegro/offers", a)).status, 401, "skopiowane ciasteczko po wylogowaniu");
    assert.ok(passes(await gate("/api/allegro/offers", b)));
  });

  await test("„wyloguj wszystkie urządzenia” → każdy wcześniejszy token (też v1) nieważny, nowe logowanie działa", async () => {
    resetStore(env.dataDir);
    const a = await auth.createSessionToken(PASSWORD, Date.now() - 5000);
    const b = await auth.createSessionToken(PASSWORD, Date.now() - 5000);
    const old = legacyV1(Math.floor(Date.now() / 1000) + 10 * 86400);
    assert.ok(passes(await gate("/api/allegro/offers", old)));
    assert.strictEqual((await logout(a, { scope: "all" })).status, 200);
    for (const t of [a, b, old]) assert.strictEqual((await gate("/api/allegro/offers", t)).status, 401);
    const fresh = await auth.createSessionToken(PASSWORD, Date.now() + 2000);
    assert.ok(passes(await gate("/api/allegro/offers", fresh)), "token wydany po unieważnieniu");
  });

  await test("odnawianie: token starszy niż doba dostaje nowe ciasteczko, świeży nie", async () => {
    resetStore(env.dataDir);
    const old = await auth.createSessionToken(PASSWORD, Date.now() - 2 * 86400e3);
    const res = await gate("/api/allegro/offers", old);
    assert.ok(passes(res));
    const renewed = cookieOf(res);
    assert.ok(renewed && renewed !== old, "brak nowego tokenu");
    const info = await auth.readSessionToken(renewed, PASSWORD);
    assert.ok(Math.abs(info.issuedAt - Date.now() / 1000) < 5);
    assert.match(res.headers.get("set-cookie") ?? "", /HttpOnly/i);
    const freshRes = await gate("/api/allegro/offers", await auth.createSessionToken(PASSWORD));
    assert.strictEqual(freshRes.headers.get("set-cookie"), null);
  });

  // ---- wylogowanie po odnowieniu (22.12.2026): wszystkie tokeny jednej sesji mają wspólne id ----
  const DAY_MS = 86400e3;
  const renew = async (cookie) => {
    const renewed = cookieOf(await gate("/api/allegro/offers", cookie));
    assert.ok(renewed && renewed !== cookie, "bramka nie odnowiła tokenu");
    return renewed;
  };
  const status = async (cookie) => {
    const res = await gate("/api/allegro/offers", cookie);
    return passes(res) ? "przechodzi" : res.status;
  };
  /** Zegar przesunięty o `ms` na czas `fn` — bramka i zapis unieważnień czytają `Date.now()`. */
  const later = async (ms, fn) => {
    const realNow = Date.now;
    Date.now = () => realNow() + ms;
    try {
      await fn();
    } finally {
      Date.now = realNow;
    }
  };

  await test("wylogowanie po odnowieniu: stary i nowy token → 401, inna sesja działa", async () => {
    resetStore(env.dataDir);
    const old = await auth.createSessionToken(PASSWORD, Date.now() - 2 * DAY_MS);
    const other = await auth.createSessionToken(PASSWORD, Date.now() - 2 * DAY_MS);
    const renewed = await renew(old);
    assert.strictEqual(await status(old), "przechodzi", "przed wylogowaniem oba tokeny działają");
    assert.strictEqual((await logout(renewed)).status, 200);
    assert.strictEqual(await status(renewed), 401, "nowy token");
    assert.strictEqual(await status(old), 401, "wcześniejsza kopia ciasteczka");
    assert.strictEqual(await status(other), "przechodzi", "inna sesja");
  });

  await test("wylogowanie starym tokenem zamyka też odnowiony, także po wygaśnięciu starego", async () => {
    resetStore(env.dataDir);
    const old = await auth.createSessionToken(PASSWORD, Date.now() - 6.5 * DAY_MS);
    const renewed = await renew(old);
    assert.strictEqual((await logout(old)).status, 200);
    assert.strictEqual(await status(renewed), 401);
    await later(DAY_MS, async () => {
      // Kolejne wylogowanie sprząta wygasłe wpisy — ten ma zostać, dopóki żyje odnowiony token.
      await logout(await auth.createSessionToken(PASSWORD));
      assert.strictEqual(await status(renewed), 401, "wpis zniknął przed wygaśnięciem odnowionego tokenu");
    });
  });

  await test("token v1 po odnowieniu: wylogowanie nowym zamyka v1 na cały jego czas (do 30 dni)", async () => {
    resetStore(env.dataDir);
    const v1 = legacyV1(Math.floor(Date.now() / 1000) + 28 * 86400);
    const renewed = await renew(v1);
    assert.strictEqual((await logout(renewed)).status, 200);
    assert.strictEqual(await status(v1), 401);
    await later(20 * DAY_MS, async () => {
      await logout(await auth.createSessionToken(PASSWORD));
      assert.strictEqual(await status(v1), 401, "wpis zniknął przed wygaśnięciem tokenu v1");
    });
  });

  await test("bez hasła na Vercelu: bramka i logowanie → 503; lokalnie otwarte", async () => {
    const saved = { ...process.env };
    try {
      delete process.env.APP_PASSWORD;
      process.env.VERCEL_ENV = "production";
      assert.strictEqual((await gate("/api/allegro/offers")).status, 503);
      assert.strictEqual((await gate("/")).status, 503);
      assert.strictEqual((await login("cokolwiek")).status, 503);
      delete process.env.VERCEL_ENV;
      assert.ok(passes(await gate("/api/allegro/offers")));
      assert.strictEqual((await login("cokolwiek")).status, 200);
    } finally {
      process.env.APP_PASSWORD = saved.APP_PASSWORD;
      if (saved.VERCEL_ENV === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = saved.VERCEL_ENV;
    }
  });

  await test(`wspólny limit: ${guard.LOGIN_GLOBAL_MAX_ATTEMPTS} prób z różnych adresów → 429 dla każdego, także dobrego hasła`, async () => {
    resetStore(env.dataDir);
    for (let i = 0; i < guard.LOGIN_GLOBAL_MAX_ATTEMPTS; i++) {
      assert.strictEqual((await login("zle", `198.18.${Math.floor(i / 200)}.${i % 200}`)).status, 401, `próba ${i + 1}`);
    }
    assert.strictEqual((await login("zle", "198.19.0.1")).status, 429);
    assert.strictEqual((await login(PASSWORD, "198.19.0.2")).status, 429, "w trakcie ataku nikt nowy się nie loguje");
    resetStore(env.dataDir);
    assert.strictEqual((await login(PASSWORD, "198.19.0.2")).status, 200, "po oknie znowu działa");
  });

  console.log(`\nauth-login: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
