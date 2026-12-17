/**
 * Partia 6 audytu funkcji 10.12.2026 — drobne D2, D3, D5, D6, D9, na atrapie API Allegro.
 *
 * Pilnuje, że:
 *  - D2: 01 zapisuje tytuły na konto z żądania (pokazane w oknie zapisu), a nie na aktywne konto serwera; bez konta
 *    w żądaniu — na aktywne z POCZĄTKU żądania, także gdy ktoś przełączy konto w trakcie; nieznane konto = zero zapisów,
 *  - D3: polskie litery w zapisie rozłożonym (NFD) liczą się jak na ekranie, a do Allegro idzie zapis złożony (NFC),
 *  - D5: wiersz z numerem oferty bez tytułu jest zgłaszany (numer wiersza i oferty), a nie gubiony,
 *  - D6: brak klucza Anthropic = 400 `missing_api_key`, nie 500, i zero wywołań modelu,
 *  - D9: „Cofnij” z powtórzoną ofertą = jedno cofnięcie i „cofnięto” w historii.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-partia6.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore, OUT_DIR } = require("./helpers/server-env");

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

const A = "konto-testowe";
const B = "konto-b";
const TA = "token-a";
const TB = "token-b";
const OLD = "Krem nawilżający do twarzy 50 ml stary tytuł";
const NEW = "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml";
const OFFER_A = "61000000001";
const OFFER_B = "62000000001";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { setActiveAccount, getActiveAccount } = require(path.join(OUT_DIR, "lib", "token-store.js"));
  const { countChars, isValidForSave } = require(path.join(OUT_DIR, "lib", "title.js"));
  const { parseInput, parseInputReport } = require(path.join(OUT_DIR, "lib", "parse.js"));

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => Object.assign(console, { error() {}, warn() {}, log() {} });
  const loud = () => Object.assign(console, keep);
  async function call(p, body, method = "POST", query = "") {
    const req = new Request(`http://localhost/api/${p}${query}`, {
      method,
      ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    req.nextUrl = new URL(req.url);
    const res = await require(path.join(OUT_DIR, "app", "api", ...p.split("/"), "route.js"))[method](req);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    fs.writeFileSync(
      path.join(env.dataDir, ".data", "allegro-accounts.json"),
      JSON.stringify({
        accounts: [
          { id: A, label: "Konto A", env: "sandbox", accessToken: TA, refreshToken: "r", expiresAt: 99999999999999 },
          { id: B, label: "Konto B", env: "sandbox", accessToken: TB, refreshToken: "r", expiresAt: 99999999999999 },
        ],
        activeId: A,
      }),
    );
    await setActiveAccount(A);
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      await mock.close();
    }
  }
  const both = [
    { id: OFFER_A, token: TA, name: OLD },
    { id: OFFER_B, token: TB, name: OLD },
  ];
  const backupFile = (acc, id) => path.join(env.dataDir, ".data", `title-backup.${acc}.${id}.json`);

  // ---- D2 ----
  await test("D2: konto z żądania (nieaktywne) → zapis i kopia na TYM koncie", () =>
    scenario(both, async (mock) => {
      const r = await call("allegro/save", { accountId: B, dryRun: false, items: [{ offerId: OFFER_B, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
      assert.strictEqual(mock.offerName(OFFER_B), NEW);
      assert.ok(fs.existsSync(backupFile(B, OFFER_B)), "kopia tytułu pod kontem z żądania");
    }));
  await test("D2: konto z żądania także przy operacji w toku (status operacji i odczyt)", () =>
    scenario(both, async (mock) => {
      mock.setNameScript(OFFER_B, ["async"], ["SUCCESS"]);
      // Atrapa nie sprawdza tokenu przy PATCH-u tytułu i statusie operacji — podsłuchujemy nagłówki sami.
      const realFetch = global.fetch;
      const sent = [];
      global.fetch = (url, init) => {
        sent.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname.includes("/operations/") ? "operacja" : "oferta"} ${new Headers(init?.headers).get("authorization")}`);
        return realFetch(url, init);
      };
      try {
        const r = await call("allegro/save", { accountId: B, dryRun: false, items: [{ offerId: OFFER_B, title: NEW }] });
        assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
      } finally {
        global.fetch = realFetch;
      }
      assert.deepStrictEqual(sent, [
        `GET oferta Bearer ${TB}`,
        `PATCH oferta Bearer ${TB}`,
        `GET operacja Bearer ${TB}`,
        `GET oferta Bearer ${TB}`,
      ]);
    }));
  await test("D2: bez konta w żądaniu → aktywne konto (zgodność ze starą kartą przeglądarki)", () =>
    scenario(both, async (mock) => {
      const r = await call("allegro/save", { dryRun: false, items: [{ offerId: OFFER_A, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
      assert.strictEqual(mock.offerName(OFFER_A), NEW);
      assert.ok(fs.existsSync(backupFile(A, OFFER_A)));
    }));
  await test("D2: przełączenie aktywnego konta W TRAKCIE zapisu nie zmienia konta żądania", () =>
    scenario(both, async (mock) => {
      mock.setNameScript(OFFER_A, ["async"], ["IN_PROGRESS", "SUCCESS"]);
      const pending = call("allegro/save", { dryRun: false, items: [{ offerId: OFFER_A, title: NEW }] });
      for (let i = 0; i < 200 && mock.namePatchLog(OFFER_A).length === 0; i++) await sleep(5);
      await setActiveAccount(B);
      assert.strictEqual((await getActiveAccount("sandbox")).id, B, "dane: aktywne konto przełączone");
      const r = await pending;
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
    }));
  await test("D2: nieznane konto → 400 no_account, zero żądań do Allegro", () =>
    scenario(both, async (mock) => {
      const r = await call("allegro/save", { accountId: "nie-ma", dryRun: false, items: [{ offerId: OFFER_A, title: NEW }] });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "no_account");
      assert.strictEqual(mock.calls.length, 0);
    }));

  // ---- D3 ----
  const T75 = `Żółty żel łagodzący do twarzy ${"ó".repeat(45)}`;
  const nfd = T75.normalize("NFD");
  await test("D3: licznik i reguły — NFD liczone jak NFC (75 tak, 76 nie)", async () => {
    assert.strictEqual(countChars(T75), 75, "dane: 75 znaków");
    assert.ok([...nfd].length > 75, "dane: w NFD więcej punktów kodowych");
    assert.strictEqual(countChars(nfd), 75);
    assert.strictEqual(isValidForSave(nfd), true);
    assert.strictEqual(isValidForSave(`${nfd}${"ó".normalize("NFD")}`), false);
    assert.strictEqual(countChars("🙂ab"), 3);
  });
  await test("D3: zapis tytułu w NFD → do Allegro idzie NFC, „zapisano”", () =>
    scenario(both, async (mock) => {
      const r = await call("allegro/save", { accountId: A, dryRun: false, items: [{ offerId: OFFER_A, title: nfd }] });
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
      assert.strictEqual(mock.offerName(OFFER_A), T75);
    }));
  await test("D3: Allegro oddaje tytuł w NFD → to nadal ten sam tytuł (tryb próbny)", () =>
    scenario([{ id: OFFER_A, token: TA, name: nfd }], async () => {
      const r = await call("allegro/save", { accountId: A, items: [{ offerId: OFFER_A, title: T75 }] });
      assert.match(r.body.results[0].message, /już taki sam/);
    }));
  await test("D3: wklejka w NFD → tytuł w tabeli w NFC", async () => {
    assert.strictEqual(parseInput(`61000000001\t${nfd}`)[0].originalTitle, T75);
  });

  // ---- D5 ----
  await test("D5: wiersze bez tytułu zgłoszone z numerem wiersza i oferty, reszta bez zmian", async () => {
    const text = `61000000001\tKrem do rąk\r\n\r\n61000000002\t\r\n61000000003\t  \r\n61000000004\tSzampon`;
    const r = parseInputReport(text);
    assert.deepStrictEqual(r.rows.map((x) => x.id), ["61000000001", "61000000004"]);
    assert.deepStrictEqual(r.withoutTitle, [
      { id: "61000000002", lineNumber: 3 },
      { id: "61000000003", lineNumber: 4 },
    ]);
    assert.deepStrictEqual(parseInput(text), r.rows);
  });
  await test("D5: puste wiersze i same tytuły nie są zgłaszane", async () => {
    assert.deepStrictEqual(parseInputReport("\n \t \nKrem do rąk bez numeru\n").withoutTitle, []);
  });

  // ---- D6 ----
  await test("D6: /api/optimize bez klucza Anthropic → 400 missing_api_key, zero wywołań modelu", () =>
    scenario([], async () => {
      const savedKey = process.env.ANTHROPIC_API_KEY;
      const realFetch = global.fetch;
      let modelCalls = 0;
      process.env.ANTHROPIC_API_KEY = "";
      global.fetch = (url, init) => {
        if (String(url).includes("anthropic.com")) modelCalls++;
        return realFetch(url, init);
      };
      try {
        const r = await call("optimize", { title: "Krem do rąk 100 ml", model: "claude-haiku-5-5" });
        assert.strictEqual(r.status, 400);
        assert.strictEqual(r.body.code, "missing_api_key");
        assert.match(r.body.error, /Brak klucza API/);
        assert.strictEqual(modelCalls, 0);
      } finally {
        global.fetch = realFetch;
        if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
        else process.env.ANTHROPIC_API_KEY = savedKey;
      }
    }));

  // ---- D9 ----
  const img = (a, b) => `https://a.allegroimg.com/original/${a}/${b}/Garnier`;
  await test("D9: „Cofnij” z tą samą ofertą dwa razy → 1 PATCH, jeden wynik, historia „cofnięto”", () =>
    scenario([{ id: OFFER_A, token: TA, name: "Garnier BB krem 50 ml", images: [img("g9", "01"), img("g9", "02")] }], async (mock) => {
      const X = { accountId: A, offerId: OFFER_A };
      const op = { id: "op-partia6-undo", note: "test", ean: null, title: "Garnier BB", mode: "replace-main", files: [] };
      const ap = await call("ean-photos/apply", {
        op,
        dryRun: false,
        items: [{ ...X, expected: [img("g9", "01"), img("g9", "02")], target: [img("g9", "02"), img("g9", "01")] }],
      });
      assert.strictEqual(ap.body?.results?.[0]?.status, "ok", JSON.stringify(ap.body));
      const before = mock.countCalls("PATCH ");
      const u = await call("ean-photos/undo", { opId: op.id, dryRun: false, items: [X, X] });
      assert.strictEqual(mock.countCalls("PATCH ") - before, 1);
      assert.deepStrictEqual(u.body.results.map((r) => r.undo.status), ["ok"]);
      const h = await call("ean-photos/history", undefined, "GET", `?id=${op.id}`);
      assert.strictEqual(h.body.op.items.find((i) => i.offerId === OFFER_A).undo.status, "ok");
    }));

  console.log(`audit-partia6: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
