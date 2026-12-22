// Pakiet S-B: dzienny limit AI (lib/ai-budget.ts) i polityka CSP. Tylko pliki lokalne i atrapa `fetch`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { loadServerModules, resetStore, OUT_DIR } = require("./helpers/server-env");
const { NextRequest } = require("next/server");

const initialCwd = process.cwd();
const env = loadServerModules({ apiOrigin: "http://127.0.0.1:1" });
const here = (file) => require(path.join(OUT_DIR, file));
const budget = here("lib/ai-budget");
const auth = here("lib/auth");
const { proxy } = here("proxy");
const { optimizeTitle } = here("lib/anthropic");
const settingsRoute = here("app/api/settings/anthropic-key/route");
const cspRoute = here("app/api/csp-report/route");
const { MODEL_RATES } = here("lib/image-cost");
const { STATIC_MODELS, VISION_MODELS, DEDUP_AI_MODELS, DESCRIPTION_MODELS } = here("config/models");

const PASS = "atrapa";
process.env.APP_PASSWORD = PASS;
process.env.ANTHROPIC_API_KEY = PASS;
const model = "claude-haiku-5-5";
const NOON = Date.parse("2026-12-15T12:00:00Z");
const DAY_KEY = "ai-budget.2026-12-15";
const payload = (content) => ({ model, max_tokens: 256, messages: [{ role: "user", content }] });
const call = (content) => budget.sendMessage(PASS, payload(content));
const holdOf = (p) => budget.reservedCost(p, JSON.stringify(p)) / 1e9;
const file = (key) => path.join(env.dataDir, ".data", `${key}.json`);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const success = (title = "Poprawny tytuł oferty") =>
  Response.json({
    usage: { input_tokens: 100, output_tokens: 20 },
    content: [{ type: "text", text: title }],
    stop_reason: "end_turn",
  });
const SUCCESS_COST = 0.00002; // 100 × 0,10 + 20 × 0,50 USD za milion

const original = { fetch: global.fetch, now: Date.now, warn: console.warn, error: console.error, info: console.info };
let time = NOON;
let sent = 0;
let respond;
let logs = [];
Date.now = () => time;
for (const level of ["warn", "error", "info"]) console[level] = (...args) => logs.push(args);
global.fetch = async (url, opts) => {
  assert.equal(String(url), "https://api.anthropic.com/v1/messages");
  assert.ok(opts.signal, "wywołanie bez limitu czasu");
  return respond(++sent);
};

let passed = 0;
async function check(name, run) {
  resetStore(env.dataDir);
  fs.mkdirSync(path.join(env.dataDir, ".data"), { recursive: true });
  time = NOON;
  delete process.env.AI_DAILY_LIMIT_USD;
  delete process.env.CSP_MODE;
  sent = 0;
  logs = [];
  respond = () => success();
  await run();
  passed++;
  console.log("OK", name);
}

const page = async (route, headers = {}) =>
  proxy(new NextRequest(`http://localhost${route}`, { headers: { host: "localhost", ...headers } }));

async function run() {
  await check("domyślnie 100 USD na dzień, po rozliczeniu zostaje tylko prawdziwy koszt", async () => {
    await call("one");
    await call("two");
    const s = await budget.budgetStatus();
    assert.equal(s.day, "2026-12-15");
    assert.equal(s.limit, 100);
    assert.equal(s.held, 0);
    near(s.settled, 2 * SUCCESS_COST);
    near(s.available, 100 - 2 * SUCCESS_COST);
  });

  await check("48 zapytań naraz (04: 12 ofert × 4 zdjęcia) i identyczne tytuły przechodzą", async () => {
    const res = await Promise.all(Array.from({ length: 48 }, (_, i) => call(i % 2 ? "ten sam tytuł" : `zdjęcie ${i}`)));
    assert.ok(res.every((r) => r.ok));
    assert.equal(sent, 48);
    const s = await budget.budgetStatus();
    assert.equal(s.held, 0);
    near(s.settled, 48 * SUCCESS_COST);
  });

  await check("równoległe zapytania nie przekroczą limitu", async () => {
    const hold = holdOf(payload("A"));
    process.env.AI_DAILY_LIMIT_USD = (hold * 3.5).toFixed(6);
    let open;
    const gate = new Promise((r) => (open = r));
    respond = async () => {
      await gate;
      return success();
    };
    let refused = 0;
    const runs = Array.from({ length: 10 }, () =>
      call("A").catch((err) => {
        refused++;
        throw err;
      }),
    );
    const settled = Promise.allSettled(runs);
    // Odmowa najpierw dodaje, potem wycofuje — stan sprawdzamy po wszystkich odmowach.
    for (let i = 0; i < 400 && (sent < 3 || refused < 7); i++) await new Promise((r) => setTimeout(r, 5));
    const during = await budget.budgetStatus();
    assert.ok(during.held > 0 && during.held <= during.limit);
    open();
    const results = await settled;
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
    for (const r of results.filter((x) => x.status === "rejected")) {
      assert.equal(r.reason.code, "ai_budget_limit");
      assert.equal(r.reason.status, 429);
    }
    assert.equal(sent, 3, "odrzucone zapytanie nie może wyjść do Anthropic");
  });

  await check("0 i błędna wartość wstrzymują płatne zadania, darmowe zostają", async () => {
    for (const value of ["0", "", "-1", "abc", "NaN", "1.2.3", "1e3"]) {
      process.env.AI_DAILY_LIMIT_USD = value;
      await assert.rejects(call("x"), { code: "ai_paused", status: 403 });
    }
    assert.equal(sent, 0);
    assert.equal((await budget.budgetStatus()).limit, 0);
  });

  await check("cennik: progi, cache, zdjęcia, modele z datą i nieznane", async () => {
    assert.equal(budget.usageCost(model, { input_tokens: 100000, output_tokens: 2 }), 10001000);
    assert.equal(budget.usageCost(model, { input_tokens: 100001, output_tokens: 2 }), 50005500);
    assert.equal(
      budget.usageCost("claude-sonnet-5-5", {
        input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 100, output_tokens: 10,
      }),
      1000 * (2 * (100 + 25 + 10) + 100),
    );
    const usage = { input_tokens: 10, output_tokens: 10 };
    assert.equal(budget.usageCost("claude-sonnet-4-5-20250929", usage), budget.usageCost("claude-sonnet-4-5", usage));
    assert.equal(budget.usageCost("claude-nowy-9", usage), 1000 * (100 + 500));
    for (const bad of [undefined, {}, { input_tokens: 1 }, { input_tokens: -1, output_tokens: 1 }]) {
      assert.equal(budget.usageCost(model, bad), null);
    }
    assert.ok(holdOf(payload([{ type: "image" }])) > holdOf(payload("x")));
    for (const m of [...STATIC_MODELS, ...VISION_MODELS, ...DEDUP_AI_MODELS, ...DESCRIPTION_MODELS]) {
      assert.ok(MODEL_RATES[m.id], `brak ceny modelu ${m.id}`);
    }
  });

  await check("rezerwacja nigdy nie jest niższa niż koszt z odpowiedzi", async () => {
    const p = { ...payload("ż".repeat(4000)), system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }] };
    const worst = budget.usageCost(model, { input_tokens: 0, cache_creation_input_tokens: 8000, output_tokens: 256 });
    assert.ok(budget.reservedCost(p, JSON.stringify(p)) >= worst);
  });

  await check("nieznany wynik zostawia rezerwację, odrzucenie żądania ją zwalnia", async () => {
    respond = () => Response.json({});
    await call("a");
    const held = (await budget.budgetStatus()).held;
    assert.ok(held > 0);
    respond = () => new Response(null, { status: 500 });
    await call("a");
    near((await budget.budgetStatus()).held, 2 * held);
    respond = () => {
      throw new TypeError("offline");
    };
    await assert.rejects(call("a"), /offline/);
    near((await budget.budgetStatus()).held, 3 * held);
    for (const status of [400, 401, 429, 529]) {
      respond = () => new Response(null, { status });
      await call("a");
    }
    near((await budget.budgetStatus()).held, 3 * held);
  });

  await check("ponowienie i skracanie tytułu przechodzą przez licznik", async () => {
    respond = (n) => (n === 1 ? new Response(null, { status: 502 }) : success(n === 2 ? "R".repeat(90) : undefined));
    await optimizeTitle({ model, title: "produkt", systemPrompt: "test" });
    const s = await budget.budgetStatus();
    assert.equal(sent, 3);
    near(s.settled, 2 * SUCCESS_COST);
    assert.ok(s.held > 0);
  });

  await check("limit czasu nie jest ponawiany (drugie wywołanie = druga opłata)", async () => {
    respond = () => {
      throw new DOMException("timeout", "TimeoutError");
    };
    await assert.rejects(optimizeTitle({ model, title: "produkt", systemPrompt: "test" }), { code: "network_error" });
    assert.equal(sent, 1);
  });

  await check("odmowa limitu dochodzi do ekranu z czytelnym komunikatem", async () => {
    process.env.AI_DAILY_LIMIT_USD = "0.000001";
    await assert.rejects(optimizeTitle({ model, title: "Test", systemPrompt: "x" }), (err) => {
      assert.equal(err.code, "ai_budget_limit");
      assert.match(err.message, /Dzienny limit wydatków na AI/);
      return true;
    });
    assert.equal(sent, 0);
  });

  await check("uszkodzony licznik wstrzymuje AI zamiast udawać zero", async () => {
    for (const broken of ["{", "null", '{"total":-1,"settled":0}', '{"total":"5","settled":0}']) {
      fs.writeFileSync(file(DAY_KEY), broken);
      await assert.rejects(call("x"), { code: "ai_budget_unavailable", status: 503 });
    }
    assert.equal(sent, 0);
    const status = await (await settingsRoute.GET()).json();
    assert.equal(status.budget, null);
    assert.equal(status.configured, true);
  });

  await check("na Vercelu bez wspólnego magazynu licznik nie działa na plikach", async () => {
    process.env.VERCEL_ENV = "preview";
    try {
      await assert.rejects(call("x"), { code: "ai_budget_unavailable" });
    } finally {
      delete process.env.VERCEL_ENV;
    }
    assert.equal(sent, 0);
  });

  await check("błąd rozliczenia nie gubi opłaconej odpowiedzi", async () => {
    respond = () => {
      fs.writeFileSync(file(DAY_KEY), "{");
      return success("Gotowy tytuł oferty na Allegro");
    };
    assert.equal(await optimizeTitle({ model, title: "Test", systemPrompt: "x" }), "Gotowy tytuł oferty na Allegro");
    assert.equal(sent, 1);
  });

  await check("nowy dzień o północy w Warszawie, latem i zimą", async () => {
    for (const stamp of ["2026-06-15T21:59:59Z", "2026-12-15T22:59:59Z"]) {
      time = Date.parse(stamp);
      respond = () => success();
      await call("x");
      assert.ok((await budget.budgetStatus()).settled > 0);
      time += 1000;
      assert.equal((await budget.budgetStatus()).settled, 0);
    }
  });

  await check("rozliczenie po północy trafia do dnia rozpoczęcia", async () => {
    time = Date.parse("2026-12-15T22:59:59Z");
    respond = () => {
      time += 2000;
      return success();
    };
    await call("x");
    assert.equal((await budget.budgetStatus()).available, 100);
    assert.deepEqual(JSON.parse(fs.readFileSync(file(DAY_KEY))), { total: 20000, settled: 20000 });
  });

  await check("ostrzeżenie w logu raz, po przekroczeniu 80% limitu", async () => {
    process.env.AI_DAILY_LIMIT_USD = "1";
    fs.writeFileSync(file(DAY_KEY), JSON.stringify({ total: 799_990_000, settled: 799_990_000 }));
    await call("a");
    await call("b");
    assert.equal(logs.filter((l) => String(l[0]).includes("80%")).length, 1);
  });

  await check("zmiana klucza nie zeruje licznika, a log nie zawiera klucza", async () => {
    const save = (apiKey) =>
      settingsRoute.POST(
        new Request("http://localhost/api/settings/anthropic-key", { method: "POST", body: JSON.stringify({ apiKey }) }),
      );
    await call("x");
    const before = await budget.budgetStatus();
    for (const invalid of [null, ["tekst"], "x".repeat(513), "klucz ze spacjami"]) {
      assert.equal((await save(invalid)).status, 400);
    }
    logs = [];
    const key = "tylko-do-testu-bez-sieci";
    const saved = await (await save(key)).json();
    assert.equal(saved.source, "stored");
    assert.deepEqual(saved.budget, before);
    const cleared = await (await settingsRoute.DELETE()).json();
    assert.equal(cleared.source, "env");
    assert.deepEqual(cleared.budget, before);
    assert.equal(logs.length, 2);
    assert.ok(!JSON.stringify([saved, logs]).includes(key));
  });

  await check("CSP domyślnie tylko raportuje, enforce blokuje, nonce jednorazowy", async () => {
    const REPORT = "content-security-policy-report-only";
    const ENFORCE = "content-security-policy";
    const first = (await page("/login")).headers;
    const csp = first.get(REPORT);
    assert.equal(first.get(ENFORCE), null, "drugi nagłówek CSP zasłania Next.js nonce");
    assert.match(csp, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'wasm-unsafe-eval'(;| 'unsafe-eval')/);
    assert.match(csp, /script-src-attr 'none'/);
    assert.match(csp, /report-uri \/api\/csp-report/);
    assert.doesNotMatch(csp, /script-src [^;]*'unsafe-inline'/);
    assert.notEqual(csp, (await page("/login")).headers.get(REPORT));
    process.env.CSP_MODE = "enforce";
    const enforced = (await page("/login")).headers;
    assert.match(enforced.get(ENFORCE), /script-src/);
    assert.equal(enforced.get(REPORT), null);
  });

  await check("next.config nie ustawia CSP dla stron (na Vercelu zasłania nonce)", async () => {
    const { default: config } = await import(pathToFileURL(path.join(initialCwd, "next.config.mjs")).href);
    const rules = (await config.headers()).filter((r) => r.headers.some((h) => /^content-security-policy/i.test(h.key)));
    assert.deepEqual(rules.map((r) => r.source), ["/api/:path*"]);
  });

  await check("strona po zalogowaniu ma CSP, API nie, zgłoszenia bez sesji odrzucone", async () => {
    const cookie = `${auth.AUTH_COOKIE}=${await auth.createSessionToken(PASS)}`;
    assert.ok((await page("/", { cookie })).headers.has("content-security-policy-report-only"));
    assert.ok(!(await page("/api/allegro/status", { cookie })).headers.has("content-security-policy-report-only"));
    const anonymous = await proxy(new NextRequest("http://localhost/api/csp-report", { method: "POST", headers: { host: "localhost" } }));
    assert.equal(anonymous.status, 401);
  });

  await check("zgłoszenie CSP: jeden wpis, bez pełnych adresów, śmieci ignorowane", async () => {
    const post = (body) => cspRoute.POST(new Request("http://localhost/api/csp-report", { method: "POST", body }));
    const report = JSON.stringify({
      "csp-report": {
        "effective-directive": "img-src",
        "blocked-uri": "https://obcy.example/a.png?token=tajne",
        "source-file": "http://localhost/_next/x.js",
        "line-number": 7,
      },
    });
    for (const body of [report, report, "{", "null", "[]", "x".repeat(20_000)]) assert.equal((await post(body)).status, 204);
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0][1], { dyrektywa: "img-src", zablokowane: "https://obcy.example", plik: "http://localhost", linia: 7 });
    assert.ok(!JSON.stringify(logs).includes("tajne"));
  });

  console.log(`S-B: ${passed} OK`);
}

run()
  .catch((err) => {
    original.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    Object.assign(console, { warn: original.warn, error: original.error, info: original.info });
    Date.now = original.now;
    global.fetch = original.fetch;
    process.chdir(initialCwd);
    if (path.dirname(env.dataDir) === os.tmpdir()) fs.rmSync(env.dataDir, { recursive: true, force: true });
  });
