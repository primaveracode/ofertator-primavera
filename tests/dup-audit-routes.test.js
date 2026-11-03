/*
 * „Duble na wszystkich kontach" na ATRAPIE API Allegro: raport z indeksu 09
 * (`lib/dup-audit-server.ts`, `POST /api/dup-audit/report`) i świeży odczyt dat
 * utworzenia (`POST /api/dup-audit/details`). Trzy konta: dwa z indeksem, jedno
 * z unieważnionym tokenem (bez indeksu) — jego stan ma być przy nim, reszta działa.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dup-audit-routes.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed.push(name);
    console.error(`  ✗ ${name}\n    ${err && err.message ? err.message : err}`);
  }
}

const T1 = "test-token";
const T2 = "token-2";
const BAD = "bad-token";
const EAN_A = "5901234123457";
const EAN_B = "4006381333931";

function offers() {
  return [
    // Konto 1: dubel twardy (101, 102 — 20 s odstępu, nowsza bez sygnatury), prawdopodobny po sygnaturze (103, 104).
    { id: "101", token: T1, name: "Perfumy Alfa Eau de Parfum 50 ml", ean: EAN_A, externalId: "ALFA-50", createdAt: "2026-10-01T10:00:00Z" },
    { id: "102", token: T1, name: "Perfumy Alfa EDP 50 ml oryginał", ean: EAN_A, createdAt: "2026-10-01T10:00:20Z" },
    { id: "103", token: T1, name: "Krem Beta na dzień", externalId: "BETA-1", createdAt: "2026-09-01T08:00:00Z" },
    { id: "104", token: T1, name: "Krem Beta dzienny 50 ml", externalId: "beta-1", createdAt: "2026-09-20T08:00:00Z" },
    { id: "105", token: T1, name: "Perfumy Alfa — szkic", ean: EAN_A, status: "INACTIVE" },
    { id: "106", token: T1, name: "Tusz Gamma", ean: EAN_B },
    // Konto 2: ten sam EAN co dubel konta 1 → 3 żywe oferty na 2 kontach = ryzyko limitu.
    { id: "201", token: T2, name: "Perfumy Alfa 50 ml", ean: EAN_A },
    { id: "202", token: T2, name: "Tusz Gamma", ean: EAN_B },
    { id: "401", token: BAD, name: "Na wygasłym koncie", ean: EAN_A },
  ];
}

const origLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && (a[0].startsWith("[ean-index]") || a[0].startsWith("[dup-audit]"))) return;
  origLog(...a);
};

(async () => {
  const mock = await startAllegroMock({ offers: offers(), listFiltersAndPages: true, unauthorizedTokens: [BAD] });
  const env = loadServerModules({ apiOrigin: mock.origin });
  const account = (id, label, accessToken) => ({
    id,
    label,
    env: "sandbox",
    accessToken,
    refreshToken: `r-${id}`,
    expiresAt: 99999999999999,
  });
  fs.writeFileSync(
    path.join(env.dataDir, ".data", "allegro-accounts.json"),
    JSON.stringify({
      accounts: [account(env.accountId, "Sklep A", T1), account("konto-2", "Sklep B", T2), account("konto-zle", "Wygasłe", BAD)],
      activeId: env.accountId,
    }),
    "utf8",
  );
  const sync = require(path.join(OUT_DIR, "lib", "ean-index-sync.js"));
  const reportRoute = require(path.join(OUT_DIR, "app", "api", "dup-audit", "report", "route.js"));
  const detailsRoute = require(path.join(OUT_DIR, "app", "api", "dup-audit", "details", "route.js"));
  const A1 = env.accountId;
  const A2 = "konto-2";
  const post = (route, body) =>
    route.POST(new Request("http://localhost/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  async function runUntilDone(acc, max = 20) {
    let r;
    for (let i = 0; i < max; i++) {
      r = await sync.syncAccountStep(acc, { budgetMs: 30_000 });
      if (r.done && r.queue === 0) return r;
    }
    return r;
  }

  console.log("Duble na wszystkich kontach — atrapa Allegro");
  await runUntilDone(A1);
  await runUntilDone(A2);
  const callsBefore = mock.calls.length;

  let report;
  await test("1. raport: dubel twardy i prawdopodobny na koncie A, nic na B", async () => {
    const res = await reportRoute.POST();
    assert.strictEqual(res.status, 200);
    report = await res.json();
    const a = report.accounts.find((x) => x.accountId === A1);
    const b = report.accounts.find((x) => x.accountId === A2);
    assert.deepStrictEqual([a.hardGroups, a.hardSurplus, a.probableGroups], [1, 1, 1]);
    assert.deepStrictEqual([b.hardGroups, b.probableGroups], [0, 0]);
    const kinds = report.groups.map((g) => `${g.kind}:${g.offers.map((o) => o.id).join(",")}`);
    assert.deepStrictEqual(kinds, ["hard:101,102", "probable:103,104"]);
    assert.strictEqual(report.groupsTotal, 2);
    assert.strictEqual(report.groupsShown, 2);
    assert.deepStrictEqual([report.crossTotal, report.crossShown], [1, 1]);
  });

  await test("2. ryzyko limitu: EAN z 3 żywymi ofertami na 2 kontach (szkic się nie liczy)", async () => {
    assert.deepStrictEqual(
      report.cross.map((c) => [c.ean, c.total, c.accounts.map((x) => `${x.accountLabel}:${x.count}`)]),
      [[EAN_A, 3, ["Sklep A:2", "Sklep B:1"]]],
    );
  });

  await test("3. konto bez indeksu jest pokazane jako niezbudowane, reszta działa", async () => {
    const bad = report.coverage.find((c) => c.accountId === "konto-zle");
    assert.strictEqual(bad.built, false);
    assert.strictEqual(report.coverage.filter((c) => c.built).length, 2);
  });

  await test("4. raport nie pyta Allegro (tylko magazyn)", async () => {
    assert.strictEqual(mock.calls.length, callsBefore);
  });

  await test("5. szczegóły: data utworzenia, sygnatura; 404 jako zniknięta", async () => {
    mock.removeOffer("104");
    const res = await post(detailsRoute, { accountId: A1, offerIds: ["101", "102", "103", "104"] });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    const byId = Object.fromEntries(body.details.map((d) => [d.id, d]));
    assert.strictEqual(byId["101"].createdAt, "2026-10-01T10:00:00Z");
    assert.strictEqual(byId["101"].ext, "ALFA-50");
    assert.strictEqual(byId["102"].ext, null);
    assert.deepStrictEqual(body.gone, ["104"]);
    assert.strictEqual(body.rateLimited, false);
  });

  await test("6. szczegóły: walidacja wejścia i pułap 60 (odmowa całego żądania)", async () => {
    assert.strictEqual((await post(detailsRoute, { accountId: A1, offerIds: [] })).status, 400);
    const many = Array.from({ length: 61 }, (_, i) => String(1000 + i));
    const res = await post(detailsRoute, { accountId: A1, offerIds: many });
    assert.strictEqual(res.status, 400);
    assert.strictEqual((await res.json()).code, "too_many_offers");
  });

  await test("7. szczegóły: wygasły token — błąd przy ofertach, bez wyjątku", async () => {
    const res = await post(detailsRoute, { accountId: "konto-zle", offerIds: ["401"] });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.details.length, 0);
    assert.strictEqual(body.errors.length + body.notAttempted.length, 1);
  });

  await test("8. szczegóły: 429 po ponowieniach → reszta „nie podjęto próby” i rateLimited", async () => {
    mock.setRateLimit(50);
    const res = await post(detailsRoute, { accountId: A1, offerIds: ["101", "102", "103"] });
    mock.setRateLimit(0);
    const body = await res.json();
    assert.strictEqual(body.rateLimited, true);
    assert.strictEqual(body.details.length, 0);
    assert.deepStrictEqual([...body.notAttempted].sort(), ["101", "102", "103"]);
  });

  await test("9. zero zapisów do Allegro", async () => {
    const writes = mock.calls.filter((c) => c.method !== "GET");
    assert.deepStrictEqual(writes, [], "funkcja tylko do odczytu");
  });

  await test("10. za duża lista jest skracana jawnie (budżet znaków), nigdy po cichu", async () => {
    const server = require(path.join(OUT_DIR, "lib", "dup-audit-server.js"));
    const list = Array.from({ length: 100 }, (_, i) => ({ ean: String(i).padStart(13, "0"), total: 3 }));
    const fit = server.fitList(list, 1000);
    assert.ok(fit.length > 0 && fit.length < 100);
    assert.ok(JSON.stringify(fit).length <= 1000);
    assert.strictEqual(server.fitList(list, 1e9), list);
  });

  mock.close && (await mock.close());
  console.log(`\nDuble na wszystkich kontach (atrapa): ${passed} OK, ${failed.length} błędów`);
  if (failed.length) process.exit(1);
  process.exit(0);
})();
