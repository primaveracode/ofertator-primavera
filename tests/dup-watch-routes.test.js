/*
 * Checker dubli na żywo na ATRAPIE API Allegro (`lib/dup-watch-server.ts`, trasy
 * `/api/dup-watch/*`, krok w cronie). Nowa oferta przychodzi zdarzeniem
 * `OFFER_ACTIVATED` (jak oferta wystawiona poza ofertatorem), indeks 09 dociąga ją
 * przyrostowo, checker porównuje grupy z punktem startu.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dup-watch-routes.test.js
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
const EAN_C = "96385074";

const origLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && (a[0].startsWith("[ean-index]") || a[0].startsWith("[dup-audit]") || a[0].startsWith("[dup-watch]"))) return;
  origLog(...a);
};

(async () => {
  const mock = await startAllegroMock({
    offers: [
      { id: "101", token: T1, name: "Perfumy Alfa 50 ml", ean: EAN_A, externalId: "1001", createdAt: "2026-01-10T10:00:00Z" },
      { id: "102", token: T1, name: "Perfumy Alfa 50 ml", ean: EAN_A, externalId: "1001", createdAt: "2026-02-10T10:00:00Z" },
      { id: "103", token: T1, name: "Krem Beta 50 ml", ean: EAN_B, externalId: "1002", createdAt: "2026-01-10T10:00:00Z" },
      { id: "201", token: T2, name: "Krem Beta 50 ml", ean: EAN_B, externalId: "1002" },
      { id: "401", token: BAD, name: "Wygasłe", ean: EAN_A },
    ],
    listFiltersAndPages: true,
    unauthorizedTokens: [BAD],
  });
  const env = loadServerModules({ apiOrigin: mock.origin });
  const account = (id, label, accessToken) => ({ id, label, env: "sandbox", accessToken, refreshToken: `r-${id}`, expiresAt: 99999999999999 });
  fs.writeFileSync(
    path.join(env.dataDir, ".data", "allegro-accounts.json"),
    JSON.stringify({ accounts: [account(env.accountId, "Sklep A", T1), account("konto-2", "Sklep B", T2), account("konto-zle", "Wygasłe", BAD)], activeId: env.accountId }),
    "utf8",
  );
  const sync = require(path.join(OUT_DIR, "lib", "ean-index-sync.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const journal = require(path.join(OUT_DIR, "lib", "copy-journal.js"));
  const tickRoute = require(path.join(OUT_DIR, "app", "api", "dup-watch", "tick", "route.js"));
  const statusRoute = require(path.join(OUT_DIR, "app", "api", "dup-watch", "status", "route.js"));
  const ackRoute = require(path.join(OUT_DIR, "app", "api", "dup-watch", "ack", "route.js"));
  const A1 = env.accountId;
  const tick = async () => (await tickRoute.POST()).json();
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

  console.log("Checker dubli na żywo — atrapa Allegro");
  await runUntilDone(A1);
  await runUntilDone("konto-2");

  await test("1. pierwszy krok: punkt startu, istniejący dubel 101/102 nie jest „nowy”", async () => {
    const s = await tick();
    assert.strictEqual(s.pending, 0);
    assert.strictEqual(s.events.length, 0);
    assert.ok(s.lastTickAt);
  });

  await test("2. oferta wystawiona poza ofertatorem (zdarzenie) dopisana do grupy → nowy dubel", async () => {
    mock.putOffer({ id: "104", token: T1, name: "Perfumy Alfa 50 ml", ean: EAN_A, externalId: "1001", createdAt: "2026-11-05T08:00:00Z" });
    mock.pushEvent("OFFER_ACTIVATED", "104");
    const s = await tick();
    assert.strictEqual(s.added, 1);
    assert.strictEqual(s.pending, 1);
    const e = s.events[0];
    assert.strictEqual(e.accountLabel, "Sklep A");
    assert.deepStrictEqual(e.newOfferIds, ["104"]);
    assert.strictEqual(e.source, "external");
    assert.strictEqual(e.offers.find((o) => o.id === "104").createdAt, "2026-11-05T08:00:00Z");
  });

  await test("3. kolejny krok bez zmian nie powtarza zdarzenia", async () => {
    const s = await tick();
    assert.strictEqual(s.added, 0);
    assert.strictEqual(s.pending, 1);
  });

  await test("4. nowa grupa z oferty z dziennika kopii → źródło „ofertator”, data wskazuje nowszą", async () => {
    mock.putOffer({ id: "105", token: T1, name: "Tusz Gamma", ean: EAN_C, createdAt: "2026-03-01T10:00:00Z" });
    mock.putOffer({ id: "106", token: T1, name: "Tusz Gamma", ean: EAN_C, createdAt: "2026-11-05T09:00:00Z" });
    mock.pushEvent("OFFER_ACTIVATED", "105");
    mock.pushEvent("OFFER_ACTIVATED", "106");
    await journal.appendCopyJournal([{ id: "106", from: "999", sourceAccountId: "konto-2", targetAccountId: A1, at: Date.now() }]);
    const s = await tick();
    const e = s.events.find((x) => x.newOfferIds.includes("106"));
    assert.ok(e, "zdarzenie dla grupy 105/106");
    assert.strictEqual(e.source, "ofertator");
    assert.deepStrictEqual(e.newOfferIds, ["106"]);
  });

  await test("5. ten sam EAN na innym koncie nie jest dublem", async () => {
    mock.putOffer({ id: "202", token: T2, name: "Perfumy Alfa 50 ml", ean: EAN_A });
    mock.pushEvent("OFFER_ACTIVATED", "202");
    const s = await tick();
    assert.strictEqual(s.added, 0);
  });

  await test("6. zakończona oferta (zdarzenie ENDED) → zdarzenie rozwiązane, licznik maleje", async () => {
    mock.setOfferStatus("106", "ENDED");
    mock.pushEvent("OFFER_ENDED", "106");
    const s = await tick();
    const e = s.events.find((x) => x.newOfferIds.includes("106"));
    assert.ok(e.resolvedAt, "rozwiązane");
    assert.strictEqual(s.pending, 1);
  });

  await test("7. konto bez indeksu (wygasły token) nie przerywa kroku i nie daje fałszywych zdarzeń", async () => {
    const s = await tick();
    assert.ok(!s.busy);
    assert.strictEqual(s.added, 0);
  });

  await test("8. drugi krok w trakcie trwającego zwraca „busy” bez pracy", async () => {
    const release = await storage.tryLock("dup-watch.tick", 60_000);
    const calls = mock.calls.length;
    const s = await tick();
    await release();
    assert.strictEqual(s.busy, true);
    assert.strictEqual(mock.calls.length, calls);
  });

  await test("9. przejrzenie: pojedynczo i wszystkie; walidacja", async () => {
    const st = await (await statusRoute.POST()).json();
    const open = st.events.find((e) => !e.acknowledged && !e.resolvedAt);
    const r1 = await (await post(ackRoute, { ids: [open.id] })).json();
    assert.strictEqual(r1.pending, 0);
    const r2 = await (await post(ackRoute, { all: true })).json();
    assert.ok(r2.events.every((e) => e.acknowledged));
    assert.strictEqual((await post(ackRoute, {})).status, 400);
  });

  await test("10. zero zapisów do Allegro", async () => {
    const writes = mock.calls.filter((c) => c.method !== "GET");
    assert.deepStrictEqual(writes, [], "checker tylko czyta");
  });

  mock.close && (await mock.close());
  console.log(`\nChecker dubli (atrapa): ${passed} OK, ${failed.length} błędów`);
  if (failed.length) process.exit(1);
  process.exit(0);
})();
