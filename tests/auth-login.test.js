/**
 * LOGOWANIE (pakiet P4a): podpisany token sesji, limit prób, bezpieczny `next`,
 * bramka middleware. Bez sieci — magazyn plikowy w katalogu tymczasowym.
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
  const gate = (pathname, cookie) =>
    middleware(
      new NextRequest(`http://localhost${pathname}`, {
        headers: cookie ? { cookie: `op_auth=${encodeURIComponent(cookie)}` } : {},
      }),
    );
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

  await test("token: po 30 dniach nieważny; zmieniona data ważności → nieważny", async () => {
    const now = Date.now();
    const t = await auth.createSessionToken(PASSWORD, now);
    assert.strictEqual(await auth.verifySessionToken(t, PASSWORD, now + 29 * 86400e3), true);
    assert.strictEqual(await auth.verifySessionToken(t, PASSWORD, now + 31 * 86400e3), false);
    const parts = t.split(".");
    parts[1] = String(Number(parts[1]) + 86400 * 365);
    assert.strictEqual(await auth.verifySessionToken(parts.join("."), PASSWORD), false, "podpis obejmuje datę");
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

  console.log(`\nauth-login: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
