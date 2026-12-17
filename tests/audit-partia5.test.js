/**
 * Partia 5 audytu funkcji 10.12.2026 — testy, których brakowało (T1–T3), na atrapie API Allegro.
 * Każda z tych reguł dało się wcześniej zepsuć bez czerwonego testu (celowe usterki M1, M3b, M6 w audycie).
 *
 * Pilnuje, że:
 *  - T1: trasy zapisu 06 i 07 (`/api/dedup/end`, `/api/dedup/restore`, `/api/blocks/apply`, `/api/blocks/remove`) bez
 *    jawnego `dryRun: false` niczego nie zapisują (brak pola, `null`, napis "false", 0, "true", true). Przy każdej
 *    trasie najpierw próba kontrolna z `dryRun: false` MUSI coś zapisać — inaczej test trybu próbnego nic nie dowodzi
 *    (w audycie dane odpadały na walidacji, zanim doszły do zapisu); pułap `/api/dedup/end` = 200 ofert,
 *  - T2: 06 nie zamyka ZESTAWU bez zgody na niepewne (`set_needs_consent`), także przy zgodzie na całą grupę,
 *  - T3: 5xx na PUT polecenia publikacji = „bez potwierdzenia”, nigdy sukces (silnik `runOfferCommand`, bez odczytu z 03).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-partia5.test.js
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

const DRY_VARIANTS = [["brak pola", undefined], ["null", null], ['"false"', "false"], ["0", 0], ['"true"', "true"], ["true", true]];
const EAN = "5901234123457";
const KEY = "05901234123457";
const EAN_B = "4006381333931";
const KEY_B = "04006381333931";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const blocks = require(path.join(OUT_DIR, "lib", "content-blocks.js"));
  const blockStore = require(path.join(OUT_DIR, "lib", "content-blocks-store.js"));
  const { endDuplicateOffers } = env.dedupApply;
  const { changeOffersPublication } = env.allegro;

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
  const writes = (mock) => mock.calls.filter((c) => c.method !== "GET");
  const withDry = (body, v) => (v === undefined ? { ...body } : { ...body, dryRun: v });

  // ---- 06 /api/dedup/end ----
  const dupOffers = { offers: [
    { id: "50000000001", ean: EAN, name: "Krem nawilżający Aqua 50 ml" },
    { id: "50000000002", ean: EAN, name: "Krem nawilżający Aqua 50 ml" },
  ] };
  const endBody = { accountId: env.accountId, offerIds: ["50000000001"], groupMembers: { [KEY]: ["50000000001", "50000000002"] } };
  await test("T1 kontrola /api/dedup/end: dryRun:false → END wysłany (dane dochodzą do zapisu)", () =>
    scenario(dupOffers, async (mock) => {
      const r = await call("dedup/end", { ...endBody, dryRun: false });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(writes(mock).some((c) => c.path.startsWith("/sale/offer-publication-commands")), `brak polecenia END: ${JSON.stringify(r.body?.results)}`);
    }));
  for (const [label, v] of DRY_VARIANTS) {
    await test(`T1: /api/dedup/end dryRun=${label} → zero zapisów`, () =>
      scenario(dupOffers, async (mock) => {
        const r = await call("dedup/end", withDry(endBody, v));
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(writes(mock), []);
      }));
  }
  await test("T1: /api/dedup/end pułap — 201 ofert → 400 too_many_offers, zero żądań", () =>
    scenario(dupOffers, async (mock) => {
      const ids = Array.from({ length: 201 }, (_, i) => String(51000000000 + i));
      const r = await call("dedup/end", { ...endBody, offerIds: ids, dryRun: false });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  // Ten sam pułap ma też `endDuplicateOffers`, więc test wyżej przechodzi i bez sprawdzenia w trasie. Trasa odmawia
  // WCZEŚNIEJ — zanim ustali konto: bez podłączonego konta 201 ofert to nadal `too_many_offers`, nie `no_account`.
  await test("T1: /api/dedup/end pułap trasy działa przed ustaleniem konta (201 ofert bez konta → too_many_offers)", () =>
    scenario(dupOffers, async (mock) => {
      const clientId = process.env.ALLEGRO_CLIENT_ID;
      process.env.ALLEGRO_CLIENT_ID = "";
      try {
        const ids = Array.from({ length: 201 }, (_, i) => String(51000000000 + i));
        const over = await call("dedup/end", { offerIds: ids, dryRun: false });
        assert.strictEqual(over.status, 400);
        assert.strictEqual(over.body.code, "too_many_offers");
        // Kontrola: w pułapie to samo żądanie dochodzi do ustalania konta.
        const within = await call("dedup/end", { offerIds: ids.slice(0, 200), dryRun: false });
        assert.strictEqual(within.status, 400);
        assert.strictEqual(within.body.code, "no_account");
        assert.strictEqual(mock.calls.length, 0);
      } finally {
        process.env.ALLEGRO_CLIENT_ID = clientId;
      }
    }));

  // ---- 06 /api/dedup/restore ----
  const endedOffer = { offers: [{ id: "52000000001", ean: EAN, name: "Krem nawilżający Aqua 50 ml", status: "ENDED" }] };
  const restoreBody = { accountId: env.accountId, offerIds: ["52000000001"] };
  await test("T1 kontrola /api/dedup/restore: dryRun:false → ACTIVATE wysłany", () =>
    scenario(endedOffer, async (mock) => {
      const r = await call("dedup/restore", { ...restoreBody, dryRun: false });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(writes(mock).length > 0, `brak zapisu: ${JSON.stringify(r.body)}`);
    }));
  for (const [label, v] of DRY_VARIANTS) {
    await test(`T1: /api/dedup/restore dryRun=${label} → zero zapisów`, () =>
      scenario(endedOffer, async (mock) => {
        const r = await call("dedup/restore", withDry(restoreBody, v));
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(writes(mock), []);
      }));
  }

  // ---- 07 /api/blocks/apply i /api/blocks/remove ----
  const draft = {
    id: "blok-p5",
    accountId: env.accountId,
    name: "Komunikat świąteczny",
    type: "TEXT_ONLY",
    hasSource: false,
    contentHtml: "<p>Wysyłki wracają 2 stycznia.</p>",
    defaultPosition: "BOTTOM",
    createdAt: 1,
    updatedAt: 1,
  };
  const block = { ...draft, fingerprint: blocks.sectionFingerprint(blocks.buildBlockSection(draft)) };
  const T = (html) => ({ items: [{ type: "TEXT", content: html }] });
  const blockOffer = (withBlock) => ({ offers: [{
    id: "53000000001",
    name: "Krem testowy 50 ml",
    description: { sections: withBlock ? [T("<p>Opis.</p>"), blocks.buildBlockSection(draft)] : [T("<p>Opis.</p>")] },
  }] });
  const applyBody = { accountId: env.accountId, blockId: block.id, offerIds: ["53000000001"], position: "BOTTOM" };
  const removeBody = { accountId: env.accountId, blockId: block.id, offerIds: ["53000000001"] };
  const seedApplied = () =>
    blockStore.upsertApplications(block.id, [{
      blockId: block.id, offerId: "53000000001", accountId: env.accountId, position: "BOTTOM", sectionIndex: 1,
      sectionFingerprint: block.fingerprint, anchorText: draft.contentHtml, status: "APPLIED", appliedAt: Date.now(), hasSnapshot: false,
    }]);

  await test("T1 kontrola /api/blocks/apply: dryRun:false → PATCH opisu", () =>
    scenario(blockOffer(false), async (mock) => {
      await blockStore.saveBlock({ ...block });
      const r = await call("blocks/apply", { ...applyBody, dryRun: false });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(mock.countCalls("PATCH ") > 0, `brak PATCH: ${JSON.stringify(r.body)}`);
    }));
  for (const [label, v] of DRY_VARIANTS) {
    await test(`T1: /api/blocks/apply dryRun=${label} → zero zapisów, ewidencja pusta`, () =>
      scenario(blockOffer(false), async (mock) => {
        await blockStore.saveBlock({ ...block });
        const r = await call("blocks/apply", withDry(applyBody, v));
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(writes(mock), []);
        assert.strictEqual(await blockStore.getApplication(block.id, "53000000001", env.accountId), null);
      }));
  }
  await test("T1 kontrola /api/blocks/remove: dryRun:false → PATCH opisu", () =>
    scenario(blockOffer(true), async (mock) => {
      await blockStore.saveBlock({ ...block });
      await seedApplied();
      const r = await call("blocks/remove", { ...removeBody, dryRun: false });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(mock.countCalls("PATCH ") > 0, `brak PATCH: ${JSON.stringify(r.body)}`);
    }));
  for (const [label, v] of DRY_VARIANTS) {
    await test(`T1: /api/blocks/remove dryRun=${label} → zero zapisów, ewidencja APPLIED`, () =>
      scenario(blockOffer(true), async (mock) => {
        await blockStore.saveBlock({ ...block });
        await seedApplied();
        const r = await call("blocks/remove", withDry(removeBody, v));
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(writes(mock), []);
        assert.strictEqual((await blockStore.getApplication(block.id, "53000000001", env.accountId)).status, "APPLIED");
      }));
  }

  // ---- T2: zestawy w 06 ----
  const setOffers = { offers: [
    { id: "54000000011", ean: EAN_B, name: "Krem Soft 50 ml" },
    { id: "54000000012", ean: EAN_B, name: "Zestaw Soft krem 50 ml + balsam 200 ml" },
  ] };
  const setBase = {
    accountId: env.accountId,
    offerIds: ["54000000012"],
    groupMembers: { [KEY_B]: ["54000000011", "54000000012"] },
  };
  const twoSets = { offers: [
    { id: "54000000021", ean: EAN_B, name: "Zestaw Soft krem 50 ml + balsam 200 ml" },
    { id: "54000000022", ean: EAN_B, name: "Zestaw Soft krem 50 ml + balsam 200 ml" },
    { id: "54000000023", ean: EAN_B, name: "Krem Soft 50 ml" },
  ] };
  await test("T2: 06 wszystkie oferty ZESTAWU zaznaczone (zostaje tylko inny produkt), zgoda na produkt, bez zgody na niepewne → nie zamknięte", () =>
    scenario(twoSets, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["54000000021", "54000000022"],
        groupMembers: { [KEY_B]: ["54000000021", "54000000022", "54000000023"] },
        acknowledgeWholeGroup: true,
        acknowledgedWholeIds: ["54000000021", "54000000022"],
        dryRun: false,
      });
      for (const id of ["54000000021", "54000000022"]) {
        const z = r.results.find((x) => x.offerId === id) ?? {};
        assert.strictEqual(z.kind, "ZESTAW", `dane: ${id} miała być ZESTAW (${z.kind})`);
        assert.strictEqual(mock.offerStatus(id), "ACTIVE", JSON.stringify(z));
        assert.strictEqual(z.skipCode, "set_needs_consent", JSON.stringify(z));
      }
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0);
    }));
  await test("T2: 06 ZESTAW przy zgodzie na całą grupę, ale bez zgody na niepewne → nadal nie zamknięty", () =>
    scenario(setOffers, async (mock) => {
      const r = await endDuplicateOffers({
        ...setBase,
        offerIds: ["54000000011", "54000000012"],
        acknowledgeWholeGroup: true,
        acknowledgedWholeIds: ["54000000011", "54000000012"],
        dryRun: false,
      });
      const z = r.results.find((x) => x.offerId === "54000000012") ?? {};
      assert.strictEqual(mock.offerStatus("54000000012"), "ACTIVE", JSON.stringify(z));
      assert.strictEqual(z.skipCode, "set_needs_consent", JSON.stringify(z));
    }));

  // ---- T3: 5xx na PUT polecenia ----
  for (const status of [500, 503]) {
    await test(`T3: ${status} na PUT polecenia END → bez potwierdzenia, nigdy sukces (silnik poleceń)`, () =>
      scenario({ offers: [{ id: "55000000001" }], command: { putStatus: status } }, async () => {
        const r = await changeOffersPublication(env.accountId, ["55000000001"], "END");
        assert.strictEqual(r.success, 0, JSON.stringify(r));
        assert.strictEqual(r.ok, false);
        assert.ok(r.pending >= 1, `pending=${r.pending}`);
        assert.notStrictEqual(r.offers?.[0]?.status, "ok");
      }));
  }

  console.log(`audit-partia5: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
