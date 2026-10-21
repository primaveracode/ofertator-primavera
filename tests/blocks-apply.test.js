/**
 * DODAWANIE BLOKU DO OFERTY (`applyBlockToOffer`) — przeciwko atrapie API Allegro
 * (pakiet P6: do tej pory dodawanie nie miało ŻADNEGO testu na atrapie).
 *
 * Pilnuje, że:
 *  - tryb próbny niczego nie zapisuje,
 *  - realne dodanie wkłada DOKŁADNIE jedną sekcję na właściwe miejsce, a reszta
 *    opisu zostaje bajt w bajt; ewidencja dostaje APPLIED,
 *  - Allegro „przyjęło, ale nie zapisało” → „niepotwierdzone” (PENDING), nie „ok”,
 *  - powtórne dodanie (ewidencja albo sama treść w opisie) nie dubluje bloku.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/blocks-apply.test.js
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

const OFFER = "460000001";
const baseDescription = () => ({
  sections: [
    { items: [{ type: "TEXT", content: "<p>Opis produktu sprzedawcy.</p>" }] },
    { items: [{ type: "TEXT", content: "<h2>Skład</h2><p>Woda, gliceryna.</p>" }] },
  ],
});

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { applyBlockToOffer } = env.blocksApply;
  const blocks = require(path.join(OUT_DIR, "lib", "content-blocks.js"));
  const store = require(path.join(OUT_DIR, "lib", "content-blocks-store.js"));

  const draft = {
    id: "blok-tekst",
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

  async function scenario(spec, run) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({
      offers: [{ id: OFFER, token: "test-token", name: "Krem testowy", description: baseDescription(), ...spec }],
    });
    useMock(mock.origin);
    try {
      await run(mock);
    } finally {
      await mock.close();
    }
  }
  const apply = (dryRun, position = "BOTTOM") =>
    applyBlockToOffer({ accountId: env.accountId, block, offerId: OFFER, position, dryRun });

  await test("tryb próbny: wynik dry-run, zero PATCH-y, ewidencja pusta", () =>
    scenario({}, async (mock) => {
      const r = await apply(true);
      assert.strictEqual(r.result, "dry-run", r.message);
      assert.strictEqual(r.sectionIndex, 2);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      assert.strictEqual(await store.getApplication(block.id, OFFER, env.accountId), null);
    }));

  await test("dodanie na końcu: jedna nowa sekcja, reszta opisu bez zmian, ewidencja APPLIED", () =>
    scenario({}, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "ok", r.message);
      const after = mock.offerDescription(OFFER);
      assert.strictEqual(after.sections.length, 3);
      assert.deepStrictEqual(after.sections.slice(0, 2), baseDescription().sections, "istniejące sekcje nietknięte");
      assert.strictEqual(blocks.sectionFingerprint(after.sections[2]), block.fingerprint);
      const app = await store.getApplication(block.id, OFFER, env.accountId);
      assert.strictEqual(app.status, "APPLIED");
      assert.strictEqual(app.sectionIndex, 2);
    }));

  await test("dodanie na górze: blok jako sekcja 1", () =>
    scenario({}, async (mock) => {
      const r = await apply(false, "TOP");
      assert.strictEqual(r.result, "ok", r.message);
      const after = mock.offerDescription(OFFER);
      assert.strictEqual(blocks.sectionFingerprint(after.sections[0]), block.fingerprint);
      assert.deepStrictEqual(after.sections.slice(1), baseDescription().sections);
    }));

  await test("Allegro przyjęło, ale nie zapisało → „niepotwierdzone” (PENDING), nie ok", () =>
    scenario({ descriptionPatchScript: ["ignore", "ignore", "ignore"] }, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "pending", r.message);
      assert.strictEqual(mock.offerDescription(OFFER).sections.length, 2);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).status, "PENDING");
    }));

  await test("idempotencja: drugie dodanie nie dubluje bloku (ewidencja)", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      const patches = mock.descriptionPatchLog(OFFER).length;
      const again = await apply(false);
      assert.strictEqual(again.result, "skipped");
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches, "brak drugiego PATCH");
      assert.strictEqual(mock.offerDescription(OFFER).sections.length, 3);
    }));

  await test("idempotencja: ta sama treść już w opisie (bez ewidencji) → pominięte", () =>
    scenario(
      { description: { sections: [...baseDescription().sections, blocks.buildBlockSection(draft)] } },
      async (mock) => {
        const r = await apply(false);
        assert.strictEqual(r.result, "skipped");
        assert.match(r.message, /już w opisie/);
        assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      },
    ));

  await test("oferta zakończona → pominięta bez zapisu", () =>
    scenario({ status: "ENDED" }, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "skipped");
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  console.log(`\nblocks-apply: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
