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

  // Audyt 10.11, H4: 5xx / zerwane połączenie = stan nieznany. Wcześniej wyjątek PRZED odczytem
  // i ZERO wpisu w ewidencji — blok mógł wisieć w ofercie bez możliwości wycofania narzędziem.
  await test("H4: 503, a Allegro zapisało → potwierdzone odczytem, ewidencja APPLIED", () =>
    scenario({ descriptionPatchScript: ["503-applied"] }, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "ok", r.message);
      assert.strictEqual(mock.offerDescription(OFFER).sections.length, 3);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).status, "APPLIED");
    }));

  await test("H4: 503 bez zapisu → PENDING w ewidencji (do sprawdzenia), nie wyjątek", () =>
    scenario({ descriptionPatchScript: ["503"] }, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "pending", r.message);
      assert.match(r.message, /nie odpowiedziało jednoznacznie/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1, "bez drugiego PATCH-a w ciemno");
      const app = await store.getApplication(block.id, OFFER, env.accountId);
      assert.ok(app, "jest wpis w ewidencji");
      assert.strictEqual(app.status, "PENDING");
    }));

  await test("H4: zerwane połączenie po zapisie → potwierdzone, ewidencja APPLIED", () =>
    scenario({ descriptionPatchScript: ["drop-applied"] }, async (mock) => {
      const r = await apply(false);
      assert.strictEqual(r.result, "ok", r.message);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).status, "APPLIED");
    }));

  await test("H4: odmowa 422 → wyjątek jak dotąd, bez wpisu w ewidencji", () =>
    scenario({ descriptionPatchScript: ["422"] }, async () => {
      await assert.rejects(() => apply(false), /odrzuciło/);
      assert.strictEqual(await store.getApplication(block.id, OFFER, env.accountId), null);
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

  // ---- D-12: aktualizacja bloku w ofertach ----
  const { updateBlockInOffer } = env.blocksApply;
  const draft2 = { ...draft, contentHtml: "<p>Wysyłki wracają 3 stycznia.</p>", updatedAt: 2 };
  const block2 = { ...draft2, fingerprint: blocks.sectionFingerprint(blocks.buildBlockSection(draft2)) };
  const update = (dryRun) => updateBlockInOffer({ accountId: env.accountId, block: block2, offerId: OFFER, dryRun });

  await test("D-12: próba aktualizacji — dry-run, zero PATCH-y, ewidencja ze starym odciskiem", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      const patches = mock.descriptionPatchLog(OFFER).length;
      const r = await update(true);
      assert.strictEqual(r.result, "dry-run", r.message);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).sectionFingerprint, block.fingerprint);
    }));

  await test("D-12: aktualizacja podmienia TYLKO sekcję bloku, ewidencja dostaje nowy odcisk", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      const r = await update(false);
      assert.strictEqual(r.result, "ok", r.message);
      const after = mock.offerDescription(OFFER);
      assert.strictEqual(after.sections.length, 3);
      assert.deepStrictEqual(after.sections.slice(0, 2), baseDescription().sections, "reszta opisu nietknięta");
      assert.strictEqual(blocks.sectionFingerprint(after.sections[2]), block2.fingerprint);
      const app = await store.getApplication(block.id, OFFER, env.accountId);
      assert.strictEqual(app.status, "APPLIED");
      assert.strictEqual(app.sectionFingerprint, block2.fingerprint);
      // Ponowienie = nic do zrobienia.
      assert.strictEqual((await update(false)).result, "skipped");
    }));

  await test("D-12: sprzedawca przerobił sekcję bloku → do ręcznej decyzji, opis i ewidencja bez zmian", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      const desc = mock.offerDescription(OFFER);
      mock.setOfferDescription(OFFER, {
        sections: [...desc.sections.slice(0, 2), { items: [{ type: "TEXT", content: "<p>Zupełnie inny tekst sprzedawcy o świętach i dostawach.</p>" }] }],
      });
      const patches = mock.descriptionPatchLog(OFFER).length;
      const r = await update(false);
      assert.strictEqual(r.result, "manual", r.message);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches, "brak zapisu");
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).sectionFingerprint, block.fingerprint);
    }));

  await test("D-12: Allegro nie zapisało → PENDING ze starym odciskiem; ponowienie kończy aktualizację", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      mock.setDescriptionPatchScript(OFFER, ["ignore", "ignore", "ignore"]);
      const r = await update(false);
      assert.strictEqual(r.result, "pending", r.message);
      const app = await store.getApplication(block.id, OFFER, env.accountId);
      assert.strictEqual(app.status, "PENDING");
      assert.strictEqual(app.sectionFingerprint, block.fingerprint);
      mock.setDescriptionPatchScript(OFFER, []);
      const again = await update(false);
      assert.strictEqual(again.result, "ok", again.message);
      assert.strictEqual(blocks.sectionFingerprint(mock.offerDescription(OFFER).sections[2]), block2.fingerprint);
    }));

  await test("D-12: nowa wersja już w opisie (zapis doszedł, odczyt nie) → poprawiona tylko ewidencja", () =>
    scenario({}, async (mock) => {
      assert.strictEqual((await apply(false)).result, "ok");
      const desc = mock.offerDescription(OFFER);
      mock.setOfferDescription(OFFER, { sections: [...desc.sections.slice(0, 2), blocks.buildBlockSection(draft2)] });
      const patches = mock.descriptionPatchLog(OFFER).length;
      const r = await update(false);
      assert.strictEqual(r.result, "ok", r.message);
      assert.match(r.message, /poprawiono tylko ewidencję/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches, "bez zapisu do Allegro");
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).sectionFingerprint, block2.fingerprint);
    }));

  // ---- Audyt 10.11, M5: „Sprawdź ponownie” (trasa /api/blocks/verify) — sam odczyt ----
  const verifyRoute = () => require(path.join(OUT_DIR, "app", "api", "blocks", "verify", "route.js"));
  const callVerify = async () => {
    const res = await verifyRoute().POST(
      new Request("http://localhost/api/blocks/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: env.accountId, blockId: block.id, offerIds: [OFFER] }),
      }),
    );
    return { status: res.status, data: await res.json() };
  };
  const markPending = async () => {
    const app = await store.getApplication(block.id, OFFER, env.accountId);
    await store.upsertApplications(block.id, [{ ...app, status: "PENDING", lastError: "test" }]);
  };

  await test("M5: PENDING ze starym odciskiem, w opisie NOWA wersja bloku → APPLIED z nowym odciskiem (nie REMOVED)", () =>
    scenario({}, async (mock) => {
      await store.saveBlock(block2);
      assert.strictEqual((await apply(false)).result, "ok");
      await markPending();
      const d = mock.offerDescription(OFFER);
      mock.setOfferDescription(OFFER, { sections: [...d.sections.slice(0, 2), blocks.buildBlockSection(draft2)] });
      const patches = mock.descriptionPatchLog(OFFER).length;
      const { status, data } = await callVerify();
      assert.strictEqual(status, 200, JSON.stringify(data));
      assert.strictEqual(data.items[0].outcome, "present", data.items[0].message);
      const app = await store.getApplication(block.id, OFFER, env.accountId);
      assert.strictEqual(app.status, "APPLIED");
      assert.strictEqual(app.sectionFingerprint, block2.fingerprint);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches, "verify niczego nie zapisuje");
    }));

  await test("M5: PENDING, w opisie podredagowany wariant bloku → MANUAL_REVIEW (wpis NIE zwolniony)", () =>
    scenario({}, async (mock) => {
      await store.saveBlock(block);
      assert.strictEqual((await apply(false)).result, "ok");
      await markPending();
      const d = mock.offerDescription(OFFER);
      mock.setOfferDescription(OFFER, {
        sections: [...d.sections.slice(0, 2), { items: [{ type: "TEXT", content: "<p>Wysyłki wracają 2 stycznia!</p>" }] }],
      });
      const { data } = await callVerify();
      assert.strictEqual(data.items[0].outcome, "manual", data.items[0].message);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).status, "MANUAL_REVIEW");
      // Ponowne dodanie jest zablokowane do decyzji człowieka — treść się nie zdubluje.
      assert.strictEqual((await apply(false)).result, "skipped");
    }));

  await test("M5: PENDING, bloku ani wariantu nie ma → REMOVED (wpis zwolniony, jak dotąd)", () =>
    scenario({}, async (mock) => {
      await store.saveBlock(block);
      assert.strictEqual((await apply(false)).result, "ok");
      await markPending();
      mock.setOfferDescription(OFFER, baseDescription());
      const { data } = await callVerify();
      assert.strictEqual(data.items[0].outcome, "absent", data.items[0].message);
      assert.strictEqual((await store.getApplication(block.id, OFFER, env.accountId)).status, "REMOVED");
    }));

  await test("D-12 trasa: bez dryRun = próba (nic nie zapisano), > 10 ofert = too_many_offers", () =>
    scenario({}, async (mock) => {
      await store.saveBlock(block2);
      assert.strictEqual((await apply(false)).result, "ok");
      const route = require(path.join(OUT_DIR, "app", "api", "blocks", "update", "route.js"));
      const call = (body) =>
        route.POST(
          new Request("http://localhost/api/blocks/update", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        );
      const patches = mock.descriptionPatchLog(OFFER).length;
      const res = await call({ accountId: env.accountId, blockId: block.id, offerIds: [OFFER] });
      const data = await res.json();
      assert.strictEqual(res.status, 200, JSON.stringify(data));
      assert.strictEqual(data.dryRun, true);
      assert.strictEqual(data.results[0].result, "dry-run", data.results[0].message);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, patches);
      const many = Array.from({ length: 11 }, (_, i) => String(470000000 + i));
      const r2 = await call({ accountId: env.accountId, blockId: block.id, offerIds: many, dryRun: false });
      assert.strictEqual(r2.status, 400);
      assert.strictEqual((await r2.json()).code, "too_many_offers");
    }));

  console.log(`\nblocks-apply: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
