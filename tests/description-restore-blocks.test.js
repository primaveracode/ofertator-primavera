/**
 * 05↔07 i 07 — partia 3 audytu funkcji 10.12.2026 (W1, W9, W10), na atrapie API Allegro.
 *
 * Pilnuje, że:
 *  - W1: „Przywróć poprzednie opisy” (05/04) nie wycina po cichu bloku z 07 dodanego po kopii:
 *    podgląd o nim mówi, zapis go zachowuje, ewidencja 07 zostaje prawdziwa, a późniejsze
 *    „Wycofaj” w 07 nadal działa; blok nie do jednoznacznego wskazania = oferta pominięta, zero PATCH;
 *    blok jako jedyna sekcja też zostaje,
 *  - W9: wycofanie bloku przy remisie [A, X, A] (ewidencja na środku) = ręczna decyzja, zero PATCH,
 *  - W10: dodanie bloku, po którym odczyt pokazuje zgubioną INNĄ sekcję, nie jest „ok”.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/description-restore-blocks.test.js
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

const T = (html) => ({ items: [{ type: "TEXT", content: html }] });

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const blocks = require(path.join(OUT_DIR, "lib", "content-blocks.js"));
  const store = require(path.join(OUT_DIR, "lib", "content-blocks-store.js"));
  const restoreBlocks = require(path.join(OUT_DIR, "lib", "description-restore-blocks.js"));
  const { descriptionFingerprint } = require(path.join(OUT_DIR, "lib", "description-fingerprint.js"));
  const applyRoute = require(path.join(OUT_DIR, "app", "api", "descriptions", "apply", "route.js"));
  const restoreRoute = require(path.join(OUT_DIR, "app", "api", "descriptions", "restore", "route.js"));
  const { applyBlockToOffer, removeBlockFromOffer } = env.blocksApply;

  // Hak po odpowiedzi atrapy (W10: „Allegro zgubiło sekcję” po PATCH-u).
  let afterAllegro = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const res = await realFetch(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (afterAllegro) await afterAllegro(String(url), init ?? {});
    return res;
  };

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => Object.assign(console, { error() {}, warn() {}, log() {} });
  const loud = () => Object.assign(console, keep);

  async function call(handler, url, body) {
    const req = new Request(`http://localhost${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    req.nextUrl = new URL(req.url);
    const res = await handler(req);
    return { status: res.status, body: await res.json() };
  }
  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    afterAllegro = null;
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    await store.saveBlock({ ...block }); // blok w bibliotece 07 (jak w aplikacji)
    quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      afterAllegro = null;
      await mock.close();
    }
  }

  const draft = {
    id: "blok-w1",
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
  const hasBlock = (d) => (d?.sections ?? []).some((s) => blocks.sectionFingerprint(s) === block.fingerprint);
  const shape = (d) => (d?.sections ?? []).map((s) => (blocks.sectionFingerprint(s) === block.fingerprint ? "BLOK" : s.items[0].content));

  /** 05: zapis opisu (jak UI: z odciskiem) → kopia „edit”. */
  async function edit05(mock, O, sections) {
    const r = await call(applyRoute.POST, "/api/descriptions/apply", {
      accountId: env.accountId,
      dryRun: false,
      items: [{ offerId: O, description: { sections }, baseFingerprint: descriptionFingerprint(mock.offerDescription(O)) }],
    });
    assert.strictEqual(r.body?.results?.[0]?.status, "ok", JSON.stringify(r.body));
  }
  /** 05 „Przywróć”: podgląd → zapis z tym, co pokazał podgląd. */
  async function restore05(O) {
    const prev = await call(restoreRoute.POST, "/api/descriptions/restore", { accountId: env.accountId, items: [{ offerId: O }] });
    const p = prev.body?.results?.[0] ?? {};
    const r = await call(restoreRoute.POST, "/api/descriptions/restore", {
      accountId: env.accountId,
      dryRun: false,
      items: [{ offerId: O, backupTimestamp: p.backupTimestamp, baseFingerprint: p.baseFingerprint }],
    });
    return { preview: p, result: r.body?.results?.[0] ?? {} };
  }

  // ---- W1 ----
  await test("W1: edycja 05 → blok 07 → „Przywróć” 05 ⇒ stary opis + blok; ewidencja APPLIED; „Wycofaj” w 07 działa", () =>
    scenario([{ id: "461000001", name: "Krem 50 ml", description: { sections: [T("<p>Stary opis.</p>")] } }], async (mock) => {
      const O = "461000001";
      await edit05(mock, O, [T("<p>Nowy opis.</p>")]);
      const add = await applyBlockToOffer({ accountId: env.accountId, block, offerId: O, position: "BOTTOM", dryRun: false });
      assert.strictEqual(add.result, "ok", add.message);
      const { preview, result } = await restore05(O);
      assert.strictEqual(preview.status, "dry-run");
      assert.match(preview.message, /Zachowam blok z zakładki 07: „Komunikat świąteczny”/);
      assert.strictEqual(result.status, "ok", result.message);
      assert.deepStrictEqual(shape(mock.offerDescription(O)), ["<p>Stary opis.</p>", "BLOK"]);
      assert.strictEqual((await store.getApplication(block.id, O, env.accountId)).status, "APPLIED");
      const rm = await removeBlockFromOffer({ accountId: env.accountId, block, offerId: O, dryRun: false });
      assert.strictEqual(rm.result, "ok", rm.message);
      assert.deepStrictEqual(shape(mock.offerDescription(O)), ["<p>Stary opis.</p>"]);
    }));

  await test("W1: blok na górze opisu zostaje na górze", () =>
    scenario([{ id: "461000002", name: "Krem", description: { sections: [T("<p>A1</p>"), T("<p>A2</p>")] } }], async (mock) => {
      const O = "461000002";
      await edit05(mock, O, [T("<p>B1</p>"), T("<p>B2</p>")]);
      await applyBlockToOffer({ accountId: env.accountId, block, offerId: O, position: "TOP", dryRun: false });
      const { result } = await restore05(O);
      assert.strictEqual(result.status, "ok", result.message);
      assert.deepStrictEqual(shape(mock.offerDescription(O)), ["BLOK", "<p>A1</p>", "<p>A2</p>"]);
    }));

  await test("W1: blok jako JEDYNA sekcja (opis z 05 = sam blok) też zostaje", () =>
    scenario([{ id: "461000003", name: "Krem", description: { sections: [T("<p>Stary.</p>")] } }], async (mock) => {
      const O = "461000003";
      await edit05(mock, O, [T("<p>Nowy.</p>")]); // kopia „edit” = [Stary]
      // Później ktoś zostawił w opisie wyłącznie blok z 07 (ewidencja: pozycja 0).
      mock.setOfferDescription(O, { sections: [blocks.buildBlockSection(draft)] });
      await store.upsertApplications(block.id, [{
        blockId: block.id, offerId: O, accountId: env.accountId, position: "TOP", sectionIndex: 0,
        sectionFingerprint: block.fingerprint, anchorText: draft.contentHtml, status: "APPLIED", appliedAt: Date.now(), hasSnapshot: false,
      }]);
      const { preview, result } = await restore05(O);
      assert.match(preview.message, /Zachowam blok/);
      assert.strictEqual(result.status, "ok", result.message);
      assert.deepStrictEqual(shape(mock.offerDescription(O)), ["BLOK", "<p>Stary.</p>"]);
    }));

  await test("W1: blok nie do jednoznacznego wskazania ([A, X, A]) → oferta pominięta, zero PATCH", () =>
    scenario([{ id: "461000004", name: "Krem", description: { sections: [T("<p>Stary.</p>")] } }], async (mock) => {
      const O = "461000004";
      const A = blocks.buildBlockSection(draft);
      await edit05(mock, O, [A, T("<p>X</p>"), A]);
      await store.upsertApplications(block.id, [{
        blockId: block.id, offerId: O, accountId: env.accountId, position: "BOTTOM", sectionIndex: 1,
        sectionFingerprint: block.fingerprint, anchorText: draft.contentHtml, status: "APPLIED", appliedAt: Date.now(), hasSnapshot: false,
      }]);
      const patches = mock.descriptionPatchLog(O).length;
      const { preview, result } = await restore05(O);
      assert.strictEqual(preview.status, "skipped");
      assert.match(preview.message, /nie da się jednoznacznie wskazać/);
      assert.strictEqual(result.status, "skipped");
      assert.strictEqual(mock.descriptionPatchLog(O).length, patches);
    }));

  await test("W1: bez bloków z 07 przywrócenie działa jak dawniej (dokładnie kopia)", () =>
    scenario([{ id: "461000005", name: "Krem", description: { sections: [T("<p>Stary.</p>")] } }], async (mock) => {
      const O = "461000005";
      await edit05(mock, O, [T("<p>Nowy.</p>")]);
      const { preview, result } = await restore05(O);
      assert.doesNotMatch(preview.message, /Zachowam/);
      assert.strictEqual(result.status, "ok", result.message);
      assert.deepStrictEqual(shape(mock.offerDescription(O)), ["<p>Stary.</p>"]);
    }));

  await test("W1 mergeKeptBlocks: wstawia rosnąco na dzisiejsze pozycje, poza końcem = na koniec", () => {
    const S = (t) => T(`<p>${t}</p>`);
    const out = restoreBlocks.mergeKeptBlocks({ sections: [S("a"), S("b")] }, [
      { blockId: "2", name: "y", currentIndex: 9, section: S("Y") },
      { blockId: "1", name: "x", currentIndex: 0, section: S("X") },
    ]);
    assert.deepStrictEqual(out.sections.map((s) => s.items[0].content), ["<p>X</p>", "<p>a</p>", "<p>b</p>", "<p>Y</p>"]);
  });

  // ---- W9 ----
  await test("W9: wycofanie przy [A, X, A] i ewidencji na środku → ręczna decyzja, zero PATCH, opis nietknięty", () =>
    scenario([{ id: "462000001", name: "Krem", description: { sections: [blocks.buildBlockSection(draft), T("<p>X</p>"), blocks.buildBlockSection(draft)] } }], async (mock) => {
      const O = "462000001";
      const before = JSON.parse(JSON.stringify(mock.offerDescription(O)));
      await store.upsertApplications(block.id, [{
        blockId: block.id, offerId: O, accountId: env.accountId, position: "BOTTOM", sectionIndex: 1,
        sectionFingerprint: block.fingerprint, anchorText: draft.contentHtml, status: "APPLIED", appliedAt: Date.now(), hasSnapshot: false,
      }]);
      const r = await removeBlockFromOffer({ accountId: env.accountId, block, offerId: O, dryRun: false });
      assert.strictEqual(r.result, "manual", r.message);
      assert.strictEqual(mock.countCalls("PATCH "), 0);
      assert.deepStrictEqual(mock.offerDescription(O), before);
      assert.strictEqual((await store.getApplication(block.id, O, env.accountId)).status, "MANUAL_REVIEW");
    }));

  // ---- W10 ----
  await test("W10: dodanie bloku, a odczyt pokazuje zgubioną sekcję „Skład” → NIE „ok”, ewidencja PENDING", () =>
    scenario([{ id: "463000001", name: "Krem", description: { sections: [T("<p>Opis.</p>"), T("<h2>Skład</h2><p>Woda.</p>")] } }], async (mock) => {
      const O = "463000001";
      afterAllegro = (url, init) => {
        if ((init.method ?? "GET").toUpperCase() === "PATCH" && url.endsWith(`/sale/product-offers/${O}`)) {
          const d = mock.offerDescription(O);
          mock.setOfferDescription(O, { sections: d.sections.filter((s) => !JSON.stringify(s).includes("Skład")) });
        }
      };
      const r = await applyBlockToOffer({ accountId: env.accountId, block, offerId: O, position: "BOTTOM", dryRun: false });
      assert.strictEqual(hasBlock(mock.offerDescription(O)), true);
      assert.strictEqual(r.result, "pending", r.message);
      assert.match(r.message, /reszta opisu różni się/);
      assert.strictEqual((await store.getApplication(block.id, O, env.accountId)).status, "PENDING");
    }));

  await test("W10: zwykłe dodanie nadal „ok” (pełny odczyt zgodny)", () =>
    scenario([{ id: "463000002", name: "Krem", description: { sections: [T("<p>Opis.</p>"), T("<h2>Skład</h2><p>Woda.</p>")] } }], async () => {
      const r = await applyBlockToOffer({ accountId: env.accountId, block, offerId: "463000002", position: "BOTTOM", dryRun: false });
      assert.strictEqual(r.result, "ok", r.message);
    }));

  globalThis.fetch = realFetch;
  console.log(`description-restore-blocks: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
