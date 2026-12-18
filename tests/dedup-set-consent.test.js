/**
 * W6 z audytu funkcji 10.12.2026 (decyzja A, 18.12.2026): 06 zamyka ZESTAW, po którym nie zostaje oferta
 * tego samego produktu (cała grupa / cały produkt), wyłącznie z OSOBNĄ zgodą „zamknij też zestawy”
 * (`acknowledgedSetIds` — tylko zestawy pokazane w oknie zamykania). Wcześniej wystarczała zgoda na oferty
 * niepewne (`allowUnsure`), choć pole wyboru w oknie mówiło tylko o niepewnych.
 *
 * Pilnuje, że:
 *  - zgoda na niepewne + zgoda na cały produkt NIE zamyka zestawu (to był błąd W6),
 *  - osobna zgoda zamyka dokładnie zestawy z listy (inne zestawy zostają),
 *  - zgoda na zestawy bez zgody na całą grupę / produkt niczego nie zamyka,
 *  - tryb próbny z listą zestawów nic nie zapisuje,
 *  - trasa `/api/dedup/end` przekazuje listę i odrzuca w niej śmieci (`setConsentIds`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-set-consent.test.js
 */
const assert = require("node:assert");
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

const EAN = "4006381333931";
const KEY = "04006381333931";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { endDuplicateOffers, setConsentIds } = env.dedupApply;

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => Object.assign(console, { error() {}, warn() {}, log() {} });
  const loud = () => Object.assign(console, keep);
  const route = (p) => require(path.join(OUT_DIR, "app", "api", ...p.split("/"), "route.js"));
  async function call(p, body) {
    const req = new Request(`http://localhost/api/${p}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    req.nextUrl = new URL(req.url);
    const res = await route(p).POST(req);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  async function scenario(opts, fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock(opts);
    useMock(mock.origin);
    quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      await mock.close();
    }
  }
  const endPuts = (mock) => mock.countCalls("PUT /sale/offer-publication-commands");

  // Dwa takie same zestawy + pojedynczy krem: zaznaczone oba zestawy = cały produkt „zestaw”, zostaje inny produkt.
  const twoSets = { offers: [
    { id: "56000000021", ean: EAN, name: "Zestaw Soft krem 50 ml + balsam 200 ml" },
    { id: "56000000022", ean: EAN, name: "Zestaw Soft krem 50 ml + balsam 200 ml" },
    { id: "56000000023", ean: EAN, name: "Krem Soft 50 ml" },
  ] };
  const SETS = ["56000000021", "56000000022"];
  const wholeProduct = {
    accountId: env.accountId,
    offerIds: SETS,
    groupMembers: { [KEY]: ["56000000021", "56000000022", "56000000023"] },
    acknowledgeWholeGroup: true,
    acknowledgedWholeIds: SETS,
  };
  const byId = (r, id) => r.results.find((x) => x.offerId === id) ?? {};

  await test("W6: zgoda na niepewne + zgoda na cały produkt, BEZ zgody na zestawy → zestawy nie zamknięte", () =>
    scenario(twoSets, async (mock) => {
      const r = await endDuplicateOffers({ ...wholeProduct, allowUnsure: true, allowSetRemoval: true, dryRun: false });
      for (const id of SETS) {
        const z = byId(r, id);
        assert.strictEqual(z.kind, "ZESTAW", `dane: ${id} miała być ZESTAW (${z.kind})`);
        assert.strictEqual(z.skipCode, "set_needs_consent", JSON.stringify(z));
        assert.match(z.message ?? "", /zamknij też zestawy/, z.message);
        assert.strictEqual(mock.offerStatus(id), "ACTIVE");
      }
      assert.strictEqual(endPuts(mock), 0);
    }));

  await test("W6: osobna zgoda na oba zestawy → oba zakończone i potwierdzone", () =>
    scenario(twoSets, async (mock) => {
      const r = await endDuplicateOffers({ ...wholeProduct, acknowledgedSetIds: SETS, dryRun: false });
      for (const id of SETS) {
        const z = byId(r, id);
        assert.strictEqual(z.status, "CLOSE_CONFIRMED", JSON.stringify(z));
        assert.strictEqual(mock.offerStatus(id), "ENDED");
      }
      assert.strictEqual(mock.offerStatus("56000000023"), "ACTIVE");
    }));

  await test("W6: zgoda obejmuje tylko zestawy z listy — drugi zestaw zostaje", () =>
    scenario(twoSets, async (mock) => {
      const r = await endDuplicateOffers({ ...wholeProduct, acknowledgedSetIds: ["56000000021"], dryRun: false });
      assert.strictEqual(byId(r, "56000000021").status, "CLOSE_CONFIRMED", JSON.stringify(byId(r, "56000000021")));
      assert.strictEqual(mock.offerStatus("56000000021"), "ENDED");
      assert.strictEqual(byId(r, "56000000022").skipCode, "set_needs_consent", JSON.stringify(byId(r, "56000000022")));
      assert.strictEqual(mock.offerStatus("56000000022"), "ACTIVE");
    }));

  await test("W6: zgoda na zestawy BEZ zgody na cały produkt → nic nie zamknięte", () =>
    scenario(twoSets, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: SETS,
        groupMembers: wholeProduct.groupMembers,
        acknowledgedSetIds: SETS,
        dryRun: false,
      });
      for (const id of SETS) {
        assert.notStrictEqual(byId(r, id).status, "CLOSE_CONFIRMED", JSON.stringify(byId(r, id)));
        assert.strictEqual(mock.offerStatus(id), "ACTIVE");
      }
      assert.strictEqual(endPuts(mock), 0);
    }));

  await test("W6: cała grupa (zestaw + pojedynczy) — zestaw tylko z osobną zgodą", () =>
    scenario(twoSets, async (mock) => {
      const all = ["56000000021", "56000000022", "56000000023"];
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: all,
        groupMembers: wholeProduct.groupMembers,
        acknowledgeWholeGroup: true,
        acknowledgedWholeIds: all,
        allowUnsure: true,
        acknowledgedSetIds: ["56000000022"],
        dryRun: false,
      });
      assert.strictEqual(byId(r, "56000000021").skipCode, "set_needs_consent", JSON.stringify(byId(r, "56000000021")));
      assert.strictEqual(mock.offerStatus("56000000021"), "ACTIVE");
      assert.strictEqual(mock.offerStatus("56000000022"), "ENDED");
      assert.strictEqual(mock.offerStatus("56000000023"), "ENDED");
    }));

  await test("W6: tryb próbny ze zgodą na zestawy → zero zapisów", () =>
    scenario(twoSets, async (mock) => {
      await endDuplicateOffers({ ...wholeProduct, acknowledgedSetIds: SETS, dryRun: true });
      assert.deepStrictEqual(mock.calls.filter((c) => c.method !== "GET"), []);
    }));

  await test("W6: trasa /api/dedup/end przekazuje acknowledgedSetIds → zestawy zakończone", () =>
    scenario(twoSets, async (mock) => {
      const r = await call("dedup/end", { ...wholeProduct, acknowledgedSetIds: SETS, dryRun: false });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      for (const id of SETS) assert.strictEqual(mock.offerStatus(id), "ENDED", JSON.stringify(r.body?.results));
    }));

  await test("W6: trasa odrzuca śmieci w acknowledgedSetIds (napis, zero na początku) → zestawy zostają", () =>
    scenario(twoSets, async (mock) => {
      const r = await call("dedup/end", {
        ...wholeProduct,
        allowUnsure: true,
        acknowledgedSetIds: ["056000000021", "zestawy", { id: "56000000022" }],
        dryRun: false,
      });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      for (const id of SETS) assert.strictEqual(mock.offerStatus(id), "ACTIVE", JSON.stringify(r.body?.results));
      assert.strictEqual(endPuts(mock), 0);
    }));

  await test("W6: setConsentIds — tylko poprawne ID, przycięte; brak listy = pusto", () => {
    assert.deepStrictEqual([...setConsentIds({ acknowledgedSetIds: [" 56000000021 ", "x", "0123", "56000000022"] })], [
      "56000000021",
      "56000000022",
    ]);
    assert.strictEqual(setConsentIds({}).size, 0);
    assert.strictEqual(setConsentIds({ acknowledgedSetIds: "56000000021" }).size, 0);
  });

  console.log(`dedup-set-consent: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
