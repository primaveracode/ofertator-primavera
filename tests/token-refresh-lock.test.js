/**
 * AUDYT 10.11, PAKIET D (M7) — blokada odświeżania tokenu Allegro we WSPÓLNYM magazynie.
 *
 * Refresh token Allegro jest jednorazowy. Gdy blokada odświeżania była zajęta dłużej niż czas
 * czekania, `withLock` wykonywał pracę BEZ blokady — dwa żądania wymieniały ten sam refresh token
 * i jedno kończyło się `invalid_grant`. Test pilnuje, że:
 *  - przy zajętej blokadzie żądanie NIE woła Allegro i kończy się czytelnym `refresh_busy`,
 *  - jeśli w tym czasie inne żądanie zdążyło odświeżyć token, bierzemy jego wynik,
 *  - dwa równoległe żądania przy wolnej blokadzie odświeżają token dokładnie RAZ.
 *
 * Magazyn = atrapa Upstash REST (jak w `storage-cache.test.js`); Allegro = podstawiony `fetch`,
 * żadne żądanie nie wychodzi poza ten proces. Czas: ok. 12 s (tyle trwa czekanie na blokadę).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/token-refresh-lock.test.js
 */
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const OUT_DIR = path.join(__dirname, "out-server");
const API = "http://127.0.0.1:1";

// ---- Atrapa Upstash REST (format @upstash/redis: odpowiedzi base64) ----
const store = new Map();
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const enc = (v) => (v === null || v === undefined ? null : typeof v === "number" ? v : v === "OK" ? "OK" : b64(v));

function exec(cmd) {
  const [name, ...args] = cmd.map((x) => (typeof x === "string" ? x : String(x)));
  switch (name.toLowerCase()) {
    case "get":
      return store.has(args[0]) ? store.get(args[0]) : null;
    case "mget":
      return args.map((k) => (store.has(k) ? store.get(k) : null));
    case "set": {
      const nx = args.some((a) => a.toLowerCase() === "nx");
      if (nx && store.has(args[0])) return null;
      store.set(args[0], args[1]);
      return "OK";
    }
    case "del":
      return args.reduce((n, k) => n + (store.delete(k) ? 1 : 0), 0);
    case "eval": {
      // Zwolnienie blokady: if get == token then del.
      const key = args[2];
      const token = args[3];
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    }
    default:
      return null;
  }
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const parsed = JSON.parse(body || "null");
    res.setHeader("content-type", "application/json");
    if (req.url.endsWith("/pipeline") || req.url.endsWith("/multi-exec")) {
      res.end(JSON.stringify(parsed.map((c) => {
        const r = exec(c);
        return { result: Array.isArray(r) ? r.map(enc) : enc(r) };
      })));
      return;
    }
    const r = exec(parsed);
    res.end(JSON.stringify({ result: Array.isArray(r) ? r.map(enc) : enc(r) }));
  });
});

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(name);
    // `process.stderr`, nie `console.error` — ten jest wyciszony na czas testu (logi silnika).
    process.stderr.write(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack : err}\n`);
  }
}

const ACCOUNTS = "ofertator:allegro-accounts";
const acc = (id, over = {}) => ({ id, label: `Konto ${id}`, env: "sandbox", accessToken: `stary-${id}`, refreshToken: `r-${id}`, expiresAt: Date.now() - 60_000, ...over });

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const upstash = `http://127.0.0.1:${server.address().port}`;

  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "ofertator-refresh-lock-")));
  process.env.UPSTASH_REDIS_REST_URL = upstash;
  process.env.UPSTASH_REDIS_REST_TOKEN = "atrapa";
  process.env.ALLEGRO_CLIENT_ID = "test-client";
  process.env.ALLEGRO_CLIENT_SECRET = "test-secret";
  process.env.ALLEGRO_REDIRECT_URI = "http://localhost:3000/api/allegro/callback";
  process.env.ALLEGRO_ENV = "sandbox";
  process.env.ALLEGRO_API_BASE_OVERRIDE = API;
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (typeof request === "string" && request.startsWith("@/")) {
      return original.call(this, path.join(OUT_DIR, request.slice(2)), ...rest);
    }
    return original.call(this, request, ...rest);
  };

  // Wszystkie konta z WYGASŁYM tokenem — każde żądanie musi przejść przez odświeżanie.
  store.set(ACCOUNTS, JSON.stringify({ accounts: [acc("k1"), acc("k2"), acc("k3")], activeId: "k1" }));
  // Blokady odświeżania k1 i k2 trzyma „inne żądanie”.
  store.set("ofertator:lock:allegro-refresh:sandbox:k1", "cudzy-token");
  store.set("ofertator:lock:allegro-refresh:sandbox:k2", "cudzy-token");

  const realFetch = global.fetch;
  const tokenCalls = [];
  const apiCalls = [];
  global.fetch = (url, init) => {
    const u = String(url);
    if (u.startsWith(upstash)) return realFetch(url, init);
    if (u.includes("/auth/oauth/token")) {
      const refresh = new URLSearchParams(String(init.body)).get("refresh_token");
      tokenCalls.push(refresh);
      const id = String(refresh).replace(/^r-/, "");
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve(
              new Response(JSON.stringify({ access_token: `nowy-${id}`, refresh_token: `r2-${id}`, expires_in: 43200 }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
          300,
        ),
      );
    }
    if (u.startsWith(API)) {
      apiCalls.push({ path: u.slice(API.length), auth: new Headers(init.headers).get("Authorization") });
      return Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    }
    return Promise.reject(new Error(`test: nieoczekiwany adres ${u}`));
  };

  const keep = { error: console.error, warn: console.warn };
  console.error = () => {};
  console.warn = () => {};
  const allegro = require(path.join(OUT_DIR, "lib", "allegro.js"));

  // Oba czekania na zajętą blokadę biegną naraz (każde ok. 12 s).
  const startedAt = Date.now();
  const busy = allegro.getValidAccessToken().then(
    (token) => ({ token }),
    (err) => ({ err }),
  );
  const finished = allegro.allegroFetchForAccount("k2", "/sale/k2", { method: "GET" }).then(
    (res) => ({ status: res.status }),
    (err) => ({ err }),
  );
  // „Inne żądanie” kończy odświeżanie k2 po sekundzie (blokada zostaje — wygasłaby dopiero po TTL).
  setTimeout(() => {
    store.set(
      ACCOUNTS,
      JSON.stringify({ accounts: [acc("k1"), acc("k2", { accessToken: "od-innego-zadania", refreshToken: "r2-k2", expiresAt: Date.now() + 3_600_000 }), acc("k3")], activeId: "k1" }),
    );
  }, 1000);

  await test("zajęta blokada odświeżania → `refresh_busy`, bez wołania Allegro tym samym refresh tokenem", async () => {
    const out = await busy;
    assert.ok(out.err, `oczekiwano błędu, jest token ${out.token}`);
    assert.strictEqual(out.err.code, "refresh_busy", out.err.message);
    assert.strictEqual(out.err.status, 503);
    assert.ok(!tokenCalls.includes("r-k1"), "refresh token k1 nie może pójść do Allegro bez blokady");
    assert.ok(Date.now() - startedAt >= 10_000, "żądanie ma poczekać na blokadę, zanim odpuści");
    assert.strictEqual(store.get("ofertator:lock:allegro-refresh:sandbox:k1"), "cudzy-token", "cudzej blokady nie zwalniamy");
  });

  await test("zajęta blokada, ale inne żądanie zdążyło odświeżyć → bierzemy jego token, zero wołań Allegro", async () => {
    const out = await finished;
    assert.ok(!out.err, out.err && out.err.message);
    assert.strictEqual(out.status, 200);
    assert.deepStrictEqual(apiCalls.filter((c) => c.path === "/sale/k2").map((c) => c.auth), ["Bearer od-innego-zadania"]);
    assert.ok(!tokenCalls.includes("r-k2"));
  });

  await test("wolna blokada: dwa równoległe żądania odświeżają token dokładnie RAZ", async () => {
    const [a, b] = await Promise.all([
      allegro.allegroFetchForAccount("k3", "/sale/k3", { method: "GET" }),
      allegro.allegroFetchForAccount("k3", "/sale/k3", { method: "GET" }),
    ]);
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 200);
    assert.deepStrictEqual(tokenCalls.filter((r) => r === "r-k3"), ["r-k3"]);
    assert.deepStrictEqual(apiCalls.filter((c) => c.path === "/sale/k3").map((c) => c.auth), ["Bearer nowy-k3", "Bearer nowy-k3"]);
    const saved = JSON.parse(store.get(ACCOUNTS)).accounts.find((x) => x.id === "k3");
    assert.strictEqual(saved.refreshToken, "r2-k3", "nowy refresh token zapisany");
    assert.strictEqual(store.has("ofertator:lock:allegro-refresh:sandbox:k3"), false, "własna blokada zwolniona");
  });

  console.error = keep.error;
  console.warn = keep.warn;
  global.fetch = realFetch;
  server.close();
  console.log(`\ntoken-refresh-lock: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
