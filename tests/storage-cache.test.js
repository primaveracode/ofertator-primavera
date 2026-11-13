/**
 * PAMIĘĆ ODCZYTU KONT I USTAWIEŃ (14.10) — liczba operacji Upstash.
 *
 * Darmowy plan Upstash (500 tys. operacji/mies.) przekroczony 13.10: każde
 * zapytanie do Allegro czytało z bazy całą listę kont, każde wywołanie modelu —
 * klucz Anthropic. Test stawia ATRAPĘ Upstash REST (liczy polecenia) i sprawdza:
 *  - powtarzane odczyty konta / klucza = jedno polecenie GET na okno pamięci,
 *  - odczyt „świeży” (ścieżka odświeżania tokenu) ZAWSZE idzie do bazy,
 *  - zapis tokenów od razu aktualizuje pamięć (bez starego tokenu),
 *  - po upływie okna pamięci odczyt wraca do bazy,
 *  - zmiana obiektu zwróconego wywołującemu nie psuje pamięci.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/storage-cache.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const OUT_DIR = path.join(__dirname, "out-server");

// ---- Atrapa Upstash REST (format @upstash/redis: odpowiedzi base64) ----
const store = new Map();
const commands = [];
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const enc = (v) => (v === null || v === undefined ? null : typeof v === "number" ? v : v === "OK" ? "OK" : b64(v));

function exec(cmd) {
  const [name, ...args] = cmd.map((x) => (typeof x === "string" ? x : String(x)));
  const op = name.toLowerCase();
  commands.push(op);
  switch (op) {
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}
const count = (op) => commands.filter((c) => c === op).length;

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofertator-upstash-"));
  process.chdir(dir);
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${port}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = "atrapa";
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (typeof request === "string" && request.startsWith("@/")) {
      return original.call(this, path.join(OUT_DIR, request.slice(2)), ...rest);
    }
    return original.call(this, request, ...rest);
  };

  const ACC = (token) => ({ id: "k1", label: "Konto", env: "production", accessToken: token, refreshToken: "r-" + token, expiresAt: 9e15 });
  store.set("ofertator:allegro-accounts", JSON.stringify({ accounts: [ACC("t1")], activeId: "k1" }));
  store.set("ofertator:settings", JSON.stringify({ anthropicApiKey: "klucz-z-bazy" }));

  const tokens = require(path.join(OUT_DIR, "lib", "token-store.js"));
  const settings = require(path.join(OUT_DIR, "lib", "settings-store.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));

  await test("tryb wspólnego magazynu wykryty (atrapa Upstash)", () => {
    assert.strictEqual(storage.usesSharedStore(), true);
  });

  await test("50 odczytów konta = 1 polecenie GET", async () => {
    commands.length = 0;
    for (let i = 0; i < 50; i++) assert.strictEqual((await tokens.getAccountById("k1", "production")).accessToken, "t1");
    assert.strictEqual(count("get"), 1, commands.join(","));
  });

  await test("lista kont i konto aktywne korzystają z tej samej pamięci", async () => {
    commands.length = 0;
    await tokens.listAccounts("production");
    await tokens.getActiveAccount("production");
    assert.strictEqual(count("get"), 0, commands.join(","));
  });

  await test("odczyt ŚWIEŻY (odświeżanie tokenu) zawsze idzie do bazy", async () => {
    commands.length = 0;
    for (let i = 0; i < 3; i++) await tokens.getAccountByIdFresh("k1", "production");
    assert.strictEqual(count("get"), 3);
  });

  await test("zmiana konta zwróconego wywołującemu nie psuje pamięci", async () => {
    const a = await tokens.getAccountById("k1", "production");
    a.accessToken = "ZEPSUTY";
    assert.strictEqual((await tokens.getAccountById("k1", "production")).accessToken, "t1");
  });

  await test("zapis nowych tokenów od razu widoczny bez dodatkowego odczytu", async () => {
    await tokens.updateAccountTokens("k1", "production", { accessToken: "t2", refreshToken: "r-t2", expiresAt: 9e15 });
    commands.length = 0;
    const a = await tokens.getAccountById("k1", "production");
    assert.strictEqual(a.accessToken, "t2");
    assert.strictEqual(a.refreshToken, "r-t2");
    assert.strictEqual(count("get"), 0, commands.join(","));
    assert.match(store.get("ofertator:allegro-accounts"), /"t2"/);
  });

  await test("zmiana w bazie z innej instancji: widoczna po upływie okna pamięci", async () => {
    store.set("ofertator:allegro-accounts", JSON.stringify({ accounts: [ACC("t3")], activeId: "k1" }));
    assert.strictEqual((await tokens.getAccountById("k1", "production")).accessToken, "t2", "w oknie — z pamięci");
    const realNow = Date.now;
    Date.now = () => realNow() + 31_000;
    try {
      commands.length = 0;
      assert.strictEqual((await tokens.getAccountById("k1", "production")).accessToken, "t3");
      assert.strictEqual(count("get"), 1);
    } finally {
      Date.now = realNow;
    }
  });

  await test("klucz Anthropic: 20 odczytów = 1 polecenie GET", async () => {
    commands.length = 0;
    for (let i = 0; i < 20; i++) assert.strictEqual(await settings.getStoredAnthropicKey(), "klucz-z-bazy");
    assert.strictEqual(count("get"), 1, commands.join(","));
  });

  await test("klucz Anthropic zmieniony w Ustawieniach działa od razu", async () => {
    await settings.setStoredAnthropicKey("nowy-klucz");
    commands.length = 0;
    assert.strictEqual(await settings.getStoredAnthropicKey(), "nowy-klucz");
    assert.strictEqual(count("get"), 0);
  });

  // ---------- audyt 10.11, L35: blokada ścisła ----------
  const journal = require(path.join(OUT_DIR, "lib", "copy-journal.js"));

  await test("withLock: zajęta blokada bez `strict` → praca wykonana mimo wszystko (jak dotąd)", async () => {
    store.set("ofertator:lock:test-l35", "cudzy-token");
    let ran = 0;
    await storage.withLock("test-l35", async () => void ran++, { waitMs: 200 });
    assert.strictEqual(ran, 1);
    assert.strictEqual(store.get("ofertator:lock:test-l35"), "cudzy-token", "cudzej blokady nie zwalniamy");
  });

  await test("withLock `strict`: zajęta blokada → `lock_timeout`, praca NIE wykonana", async () => {
    let ran = 0;
    await assert.rejects(
      storage.withLock("test-l35", async () => void ran++, { waitMs: 200, strict: true }),
      /lock_timeout/,
    );
    assert.strictEqual(ran, 0);
    store.delete("ofertator:lock:test-l35");
    await storage.withLock("test-l35", async () => void ran++, { waitMs: 200, strict: true });
    assert.strictEqual(ran, 1, "wolna blokada — praca wykonana");
    assert.strictEqual(store.has("ofertator:lock:test-l35"), false, "własna blokada zwolniona");
  });

  await test("dziennik kopii: zajęta blokada → wpis NIE nadpisuje dziennika (missing), wolna → dopisany", async () => {
    const entry = (id) => ({ id, from: "1", sourceAccountId: "a", targetAccountId: "b", at: 1 });
    store.set("ofertator:copy-journal", JSON.stringify({ entries: [entry("stary")] }));
    store.set("ofertator:lock:copy-journal", "cudzy-token");
    const keep = console.error;
    console.error = () => {};
    let out;
    try {
      out = await journal.appendCopyJournal([entry("nowy")], { waitMs: 200 });
    } finally {
      console.error = keep;
    }
    assert.deepStrictEqual(out, { saved: 0, missing: 1 });
    assert.deepStrictEqual(JSON.parse(store.get("ofertator:copy-journal")).entries.map((e) => e.id), ["stary"]);
    store.delete("ofertator:lock:copy-journal");
    assert.deepStrictEqual(await journal.appendCopyJournal([entry("nowy")], { waitMs: 200 }), { saved: 1, missing: 0 });
    assert.deepStrictEqual(JSON.parse(store.get("ofertator:copy-journal")).entries.map((e) => e.id), ["stary", "nowy"]);
  });

  server.close();
  if (failures.length) {
    console.error(`\n${passed} OK, ${failures.length} NIE PRZESZŁO`);
    process.exit(1);
  }
  console.log(`storage-cache: ${passed} testów OK`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
