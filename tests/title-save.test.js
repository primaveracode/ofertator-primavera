/**
 * ZAPIS TYTUŁÓW — test PRAWDZIWEJ trasy `POST /api/allegro/save` przeciwko
 * atrapie API Allegro (plan napraw P1.7, audyt A8).
 *
 * Pilnuje, że:
 *  - brak `dryRun` = tryb próbny (nic nie wysłane, widać bieżący tytuł),
 *  - 429 / 5xx przy sprawdzaniu statusu operacji NIE jest „błędem" (tytuł mógł
 *    się zapisać — „błąd" kazał zapisywać drugi raz),
 *  - o „zapisano" decyduje odczyt tytułu po zapisie, inaczej „niepotwierdzone",
 *  - stary tytuł trafia do kopii (ręczny ratunek).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/title-save.test.js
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

const OFFER = "10000000001";
const OLD = "Krem nawilżający do twarzy 50 ml stary tytuł";
const NEW = "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();

  const log = { error: console.error, warn: console.warn };
  const quiet = () => {
    console.error = () => {};
    console.warn = () => {};
  };
  const loud = () => {
    console.error = log.error;
    console.warn = log.warn;
  };

  const saveRoute = require(path.join(OUT_DIR, "app", "api", "allegro", "save", "route.js"));

  async function save(body) {
    const req = new Request("http://localhost/api/allegro/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    quiet();
    try {
      const res = await saveRoute.POST(req);
      return { status: res.status, body: await res.json() };
    } finally {
      loud();
    }
  }

  async function scenario(fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({ offers: [{ id: OFFER, name: OLD }] });
    useMock(mock.origin);
    try {
      await fn(mock);
    } finally {
      await mock.close();
    }
  }

  await test("brak dryRun = tryb próbny: zero PATCH-y, widać bieżący tytuł", () =>
    scenario(async (mock) => {
      const r = await save({ items: [{ offerId: OFFER, title: NEW }] });
      assert.strictEqual(r.status, 200);
      const res = r.body.results[0];
      assert.strictEqual(res.status, "dry-run");
      assert.strictEqual(res.currentTitle, OLD);
      assert.strictEqual(mock.namePatchLog(OFFER).length, 0);
      assert.strictEqual(mock.offerName(OFFER), OLD);
    }));

  await test("zapis od razu (200) → „zapisano” po odczycie, kopia starego tytułu", () =>
    scenario(async (mock) => {
      const r = await save({ dryRun: false, items: [{ offerId: OFFER, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "saved");
      assert.strictEqual(mock.offerName(OFFER), NEW);
      const file = path.join(env.dataDir, ".data", `title-backup.${env.accountId}.${OFFER}.json`);
      const backup = JSON.parse(fs.readFileSync(file, "utf8"));
      assert.strictEqual(backup.title, OLD);
    }));

  await test("5xx przy sprawdzaniu statusu operacji → odpytywanie dalej, „zapisano” (nie błąd)", () =>
    scenario(async (mock) => {
      mock.setNameScript(OFFER, ["async"], ["503", "SUCCESS"]);
      const r = await save({ dryRun: false, items: [{ offerId: OFFER, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
      assert.strictEqual(mock.namePatchLog(OFFER).length, 1);
    }));

  await test("429 przy sprawdzaniu statusu → ponowienie z odstępem, „zapisano”", () =>
    scenario(async (mock) => {
      mock.setNameScript(OFFER, ["async"], ["429", "SUCCESS"]);
      const r = await save({ dryRun: false, items: [{ offerId: OFFER, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "saved", r.body.results[0].message);
    }));

  await test("Allegro przyjmuje PATCH, ale tytułu nie zmienia → „niepotwierdzone”", () =>
    scenario(async (mock) => {
      mock.setNameScript(OFFER, ["ignore"]);
      const r = await save({ dryRun: false, items: [{ offerId: OFFER, title: NEW }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "unconfirmed");
      assert.strictEqual(res.currentTitle, OLD);
      assert.strictEqual(mock.namePatchLog(OFFER).length, 1);
    }));

  await test("operacja wciąż w toku, tytuł jeszcze stary → „w toku”, nie błąd", () =>
    scenario(async (mock) => {
      mock.setNameScript(OFFER, ["async"], Array(10).fill("IN_PROGRESS"));
      const r = await save({ dryRun: false, items: [{ offerId: OFFER, title: NEW }] });
      assert.strictEqual(r.body.results[0].status, "pending");
    }));

  await test("ponad 25 ofert → 400 too_many_items, zero zapisów", () =>
    scenario(async (mock) => {
      const items = Array.from({ length: 26 }, (_, i) => ({ offerId: String(20000000000 + i), title: NEW }));
      const r = await save({ dryRun: false, items });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_items");
      assert.strictEqual(mock.countCalls("PATCH"), 0);
    }));

  await test("błąd krytyczny (brak konta) → kod błędu RAZEM z wynikami per oferta (audyt 10.11, M2)", () =>
    scenario(async (mock) => {
      fs.rmSync(path.join(env.dataDir, ".data", "allegro-accounts.json"), { force: true });
      const r = await save({
        dryRun: false,
        items: [
          { offerId: OFFER, title: NEW },
          { offerId: "20000000001", title: NEW },
        ],
      });
      assert.strictEqual(r.status, 401);
      assert.strictEqual(r.body.code, "not_connected");
      assert.ok(Array.isArray(r.body.results), "odpowiedź z błędem niesie `results`");
      assert.deepStrictEqual(r.body.results.map((x) => x.offerId), [OFFER, "20000000001"]);
      assert.ok(r.body.results.every((x) => x.status === "error"));
      assert.strictEqual(mock.countCalls("PATCH"), 0);
    }));

  console.log(`\ntitle-save: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
