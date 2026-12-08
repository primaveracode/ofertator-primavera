/**
 * AUDYT 10.11, PAKIET E — „Analiza zaśmieconych ofert” (04), przeciwko atrapie API Allegro
 * i podstawionemu modelowi (żadne żądanie nie wychodzi poza ten proces).
 *
 * Pilnuje, że:
 *  - M4:  przywracanie pokazuje zdjęcia spoza kopii i umie wrócić DOKŁADNIE do kopii (`exact`);
 *         „jak w kopii” pada tylko przy zgodności co do kolejności,
 *  - M17: podmiana zdjęcia w opisie oddaje znacznik kopii opisu (da się ją cofnąć),
 *  - M18: niepotwierdzona podmiana w galerii to „pending” ze znacznikiem kopii, nie „błąd”,
 *  - M21: analiza nie zaczyna nowych ocen po terminie, a oceny zapisuje od razu (nie po całej ofercie),
 *  - L13: oferta bez tytułu nie trafia do modelu,
 *  - L21: limit pliku = limit wysyłki (4 MB), nie martwe 20 MB,
 *  - L36: to samo zdjęcie oceniane równolegle kosztuje raz.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-e.test.js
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
    process.stderr.write(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n   ") : err}\n`);
  }
}

const OFFER = "700000001";
const IMG = (n) => `https://a.allegroimg.com/original/e0/plik-${n}`;
/** Minimalny nagłówek JPEG 500×500 (SOI + SOF0) — serwer rozpoznaje typ z bajtów. */
const JPEG_500 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xf4, 0x01, 0xf4, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  // ---- Podstawiony model: `responder(payload, nr)` może być asynchroniczny ----
  let calls = [];
  const clean = (payload) => {
    const count = payload.messages[0].content.filter((c) => c.type === "image").length;
    const text = Array.isArray(payload.system)
      ? JSON.stringify(Array.from({ length: count }, (_, i) => ({ photo_index: i, verdict: "CLEAN", categories: [], confidence: 0.9, evidence: "" })))
      : JSON.stringify({ oceny: Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), "C"])) });
    return { status: 200, body: { content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } } };
  };
  let responder = clean;
  const imageUrls = (payload) => payload.messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      const r = await responder(payload, calls.length);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }
    return realFetch(url, init);
  };

  const keep = { log: console.log, warn: console.warn, error: console.error };
  const quiet = () => {
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};
  };
  const loud = () => Object.assign(console, keep);

  quiet();
  const analysis = require(path.join(OUT_DIR, "lib", "image-analysis.js"));
  const backups = require(path.join(OUT_DIR, "lib", "image-backup-store.js"));
  const route = (...p) => require(path.join(OUT_DIR, "app", "api", ...p, "route.js"));
  const analyzeRoute = route("cleanup", "analyze");
  const backupsRoute = route("cleanup", "backups");
  const replaceRoute = route("cleanup", "replace");
  const replaceDescRoute = route("descriptions", "replace-image");
  const restoreDescRoute = route("descriptions", "restore");
  loud();

  const FULL = { sensitivity: "medium", criteria: {}, skipFirstImage: false, mode: "full", model: "claude-sonnet-5" };
  const INFO = { ...FULL, mode: "infographic" };
  const cacheFiles = () => fs.readdirSync(path.join(env.dataDir, ".data")).filter((f) => f.startsWith("img-cls."));
  const post = async (r, url, body) => {
    const res = await r.POST(new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };

  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    calls = [];
    responder = clean;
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

  // =========================== M21: termin i zapis od razu ===========================

  await test("M21: po terminie żadne nowe zdjęcie nie idzie do modelu — wraca „bez oceny” z powodem", () =>
    scenario([], async () => {
      const out = await analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(3)], FULL, { deadline: Date.now() - 1 });
      assert.strictEqual(calls.length, 0);
      assert.strictEqual(out.failed, 3);
      assert.strictEqual(out.analyzed, 0);
      assert.ok(out.images.every((i) => i.verdict === "ANALYSIS_FAILED" && i.error === analysis.DEADLINE_SKIP_ERROR), JSON.stringify(out.images.map((i) => i.verdict)));
    }));

  await test("M21: po terminie oceny z pamięci nadal wracają (nic nie kosztują)", () =>
    scenario([], async () => {
      await analysis.analyzeOfferImages([IMG(1), IMG(2)], FULL);
      calls = [];
      const out = await analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(3)], FULL, { deadline: Date.now() - 1 });
      assert.strictEqual(calls.length, 0);
      assert.strictEqual(out.fromCache, 2);
      assert.strictEqual(out.failed, 1);
      assert.strictEqual(out.images[2].error, analysis.DEADLINE_SKIP_ERROR);
    }));

  await test("M21: tryb infografik też respektuje termin", () =>
    scenario([], async () => {
      const out = await analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(3)], INFO, { deadline: Date.now() - 1 });
      assert.strictEqual(calls.length, 0);
      assert.strictEqual(out.failed, 3);
      assert.ok(out.images.every((i) => i.error === analysis.DEADLINE_SKIP_ERROR && i.analysisMode === "infographic"));
    }));

  await test("M21: oceny zapisują się od razu — przerwana analiza nie gubi zdjęć już opłaconych", () =>
    scenario([], async () => {
      // Trzecie zdjęcie kończy się odmową konta modelu PO tym, jak dwa pierwsze dostały ocenę.
      responder = async (payload) => {
        if (imageUrls(payload)[0].includes("plik-3")) {
          await sleep(200);
          return { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "requests must include the anthropic-workspace-id header" } } };
        }
        return clean(payload);
      };
      await assert.rejects(analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(3)], FULL), (e) => e && e.code === "anthropic_account");
      assert.strictEqual(cacheFiles().length, 2, `w pamięci: ${cacheFiles().join(", ")}`);
      assert.strictEqual(analysis.inFlightVerdictCount(), 0, "ocena w toku nie może zostać po błędzie");
      // Drugie podejście płaci tylko za brakujące zdjęcie.
      responder = clean;
      calls = [];
      const again = await analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(3)], FULL);
      assert.strictEqual(again.fromCache, 2);
      assert.strictEqual(again.analyzed, 1);
      assert.strictEqual(calls.length, 1);
    }));

  await test("M21: trasa analizy przekazuje termin — po 200 s żądania nie zaczyna kolejnych zdjęć", () =>
    scenario([{ id: OFFER, name: "Krem do rąk 100 ml", images: [1, 2, 3, 4, 5, 6].map(IMG) }], async () => {
      const realNow = Date.now;
      let offset = 0;
      Date.now = () => realNow() + offset;
      // Pierwsza odpowiedź modelu „trwa” 201 s: zdjęcia jeszcze nie rozpoczęte mają zostać bez oceny.
      responder = (payload, n) => {
        if (n === 1) offset = 201_000;
        return clean(payload);
      };
      try {
        const r = await post(analyzeRoute, "/api/cleanup/analyze", { accountId: env.accountId, offerIds: [OFFER], settings: FULL });
        const offer = r.body.results[0];
        const skipped = offer.images.filter((i) => i.error === analysis.DEADLINE_SKIP_ERROR);
        assert.ok(skipped.length >= 1, `pominięte: ${skipped.length}, wywołań modelu: ${calls.length}`);
        assert.strictEqual(calls.length + skipped.length, 6, "każde zdjęcie: ocena albo jawne „nie podjęto”");
        assert.strictEqual(offer.failedCount, skipped.length);
      } finally {
        Date.now = realNow;
      }
    }));

  // =========================== L36: to samo zdjęcie równolegle ===========================

  await test("L36: dwie równoległe analizy tego samego zdjęcia = jedno wywołanie modelu", () =>
    scenario([], async () => {
      responder = async (payload) => {
        await sleep(150);
        return clean(payload);
      };
      const [a, b] = await Promise.all([
        analysis.analyzeOfferImages([IMG(1)], FULL),
        analysis.analyzeOfferImages([IMG(1)], FULL),
      ]);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(a.analyzed + b.analyzed, 1, "płaci jedno żądanie");
      assert.strictEqual(a.fromCache + b.fromCache, 1, "drugie bierze wynik pierwszego");
      assert.deepStrictEqual([a.images[0].verdict, b.images[0].verdict], ["CLEAN", "CLEAN"]);
      assert.strictEqual(analysis.inFlightVerdictCount(), 0);
    }));

  await test("L36: to samo zdjęcie dwa razy w jednej ofercie = jedno wywołanie modelu", () =>
    scenario([], async () => {
      responder = async (payload) => {
        await sleep(100);
        return clean(payload);
      };
      const out = await analysis.analyzeOfferImages([IMG(1), IMG(2), IMG(2)], FULL);
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(out.analyzed, 2);
      assert.strictEqual(out.fromCache, 1);
    }));

  // =========================== L13: oferta bez tytułu ===========================

  await test("L13: oferta bez tytułu nie trafia do modelu i wraca jako niesprawdzona", () =>
    scenario([{ id: OFFER, name: "", images: [IMG(1), IMG(2)] }], async () => {
      const r = await post(analyzeRoute, "/api/cleanup/analyze", { accountId: env.accountId, offerIds: [OFFER], settings: FULL });
      assert.strictEqual(r.status, 200);
      const offer = r.body.results[0];
      assert.strictEqual(calls.length, 0, "zero wywołań modelu");
      assert.strictEqual(offer.notChecked, true);
      assert.match(offer.error, /bez tytułu/);
      assert.strictEqual(offer.images.length, 0);
    }));

  // =========================== M4: przywracanie ===========================

  const restore = (items, dryRun) => post(backupsRoute, "/api/cleanup/backups", { accountId: env.accountId, items, dryRun });
  // Świeża data: kopie starsze niż okres przechowywania wypadają z magazynu przy zapisie.
  const T = Date.now() - 60_000;
  const saveRemoveBackup = () =>
    backups.saveImageBackup({ offerId: OFFER, accountId: env.accountId, name: "Krem", images: [IMG(1), IMG(2), IMG(3)], timestamp: T, reason: "remove" });

  await test("M4: po podmianie zrobionej po kopii podgląd pokazuje zdjęcie spoza kopii", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(9), IMG(3)] }], async () => {
      await saveRemoveBackup();
      const r = (await restore([{ offerId: OFFER, backupTimestamp: T }], true)).body.results[0];
      assert.strictEqual(r.status, "dry-run");
      assert.deepStrictEqual(r.extraUrls, [IMG(9)]);
      assert.deepStrictEqual(r.targetImages, [IMG(9), IMG(1), IMG(2), IMG(3)]);
      assert.match(r.message, /spoza kopii/);
      assert.strictEqual(r.exact, undefined);
    }));

  await test("M4: `exact` — podgląd i zapis wracają DOKŁADNIE do kopii, zdjęcie spoza kopii jest zdejmowane", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(9), IMG(3)] }], async (mock) => {
      await saveRemoveBackup();
      const preview = (await restore([{ offerId: OFFER, backupTimestamp: T, exact: true }], true)).body.results[0];
      assert.strictEqual(preview.status, "dry-run");
      assert.strictEqual(preview.exact, true);
      assert.deepStrictEqual(preview.targetImages, [IMG(1), IMG(2), IMG(3)]);
      assert.deepStrictEqual(preview.droppedUrls, [IMG(9)]);
      assert.strictEqual(preview.extraUrls, undefined);
      assert.strictEqual(mock.patchLog(OFFER).length, 0, "podgląd nic nie zapisuje");
      const done = (await restore([{ offerId: OFFER, backupTimestamp: T, exact: true }], false)).body.results[0];
      assert.strictEqual(done.status, "ok", done.message);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(2), IMG(3)]);
    }));

  await test("M4: wszystkie zdjęcia z kopii są, ale w innej kolejności → bez „jak w kopii”; `exact` ma co robić", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(3), IMG(1), IMG(2)] }], async () => {
      await saveRemoveBackup();
      const r = (await restore([{ offerId: OFFER, backupTimestamp: T }], true)).body.results[0];
      assert.strictEqual(r.status, "skipped");
      assert.strictEqual(r.matchesBackup, false);
      assert.doesNotMatch(r.message, /taka jak w kopii/);
      const exact = (await restore([{ offerId: OFFER, backupTimestamp: T, exact: true }], true)).body.results[0];
      assert.strictEqual(exact.status, "dry-run");
      assert.deepStrictEqual(exact.targetImages, [IMG(1), IMG(2), IMG(3)]);
    }));

  await test("M4: galeria identyczna z kopią → „jak w kopii” (jak dotąd)", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(1), IMG(2), IMG(3)] }], async () => {
      await saveRemoveBackup();
      const r = (await restore([{ offerId: OFFER, backupTimestamp: T }], true)).body.results[0];
      assert.strictEqual(r.status, "skipped");
      assert.strictEqual(r.matchesBackup, true);
      assert.match(r.message, /taka jak w kopii/);
    }));

  // =========================== M18 + L21: podmiana w galerii ===========================

  const form = (fields, file) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    f.set("accountId", env.accountId);
    f.set("image", file ?? new File([JPEG_500], "nowe.jpg", { type: "image/jpeg" }));
    return f;
  };
  const sendForm = async (r, url, fields, file) => {
    const res = await r.POST(new Request(`http://localhost${url}`, { method: "POST", body: form(fields, file) }));
    return { status: res.status, body: await res.json() };
  };

  await test("M18: podmiana niepotwierdzona odczytem → „pending” ze znacznikiem kopii, nie „błąd”", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(1), IMG(2), IMG(3)] }], async (mock) => {
      mock.setPatchScript(OFFER, ["ignore", "ignore"]);
      const r = await sendForm(replaceRoute, "/api/cleanup/replace", { offerId: OFFER, position: "2", expectedUrl: IMG(2), dryRun: "false" });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.status, "pending", JSON.stringify(r.body));
      assert.strictEqual(typeof r.body.backupTimestamp, "number");
      assert.match(r.body.message, /SPRAWDŹ ofertę/);
      // Znacznik wskazuje prawdziwą kopię galerii sprzed podmiany — „Przywróć” ma z czego wrócić.
      const backup = await backups.getImageBackup(OFFER, env.accountId, r.body.backupTimestamp);
      assert.deepStrictEqual(backup.images, [IMG(1), IMG(2), IMG(3)]);
      assert.strictEqual(backup.reason, "replace");
    }));

  const big = () => new File([Buffer.concat([JPEG_500, Buffer.alloc(4_100_000)])], "duze.jpg", { type: "image/jpeg" });

  await test("L21: plik ponad limit wysyłki (4 MB) → czytelna odmowa w galerii, nic nie wgrane", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(1), IMG(2), IMG(3)] }], async (mock) => {
      const r = await sendForm(replaceRoute, "/api/cleanup/replace", { offerId: OFFER, position: "2", dryRun: "false" }, big());
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "image_too_big");
      assert.match(r.body.error, /limit wysyłki to 4 MB/);
      assert.strictEqual(mock.countCalls("POST /sale/images"), 0);
    }));

  // M11 audytu 06/08 (08.12): wymiary z bajtów pliku także na serwerze podmiany — klient mógł nie sprawdzić.
  const tiny = () => new File([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9])], "male.jpg", { type: "image/jpeg" });

  await test("M11: za małe zdjęcie (300×200) → odmowa z wymiarami, nic nie wgrane", () =>
    scenario([{ id: OFFER, name: "Krem", images: [IMG(1), IMG(2), IMG(3)] }], async (mock) => {
      const r = await sendForm(replaceRoute, "/api/cleanup/replace", { offerId: OFFER, position: "2", dryRun: "false" }, tiny());
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "image_bad_dimensions");
      assert.match(r.body.error, /300×200 px.*min. 400 px/);
      assert.strictEqual(mock.countCalls("POST /sale/images"), 0);
    }));

  // =========================== M17 + L21: podmiana w opisie ===========================

  const withDescription = { id: OFFER, name: "Krem", images: [IMG(1)], description: { sections: [{ items: [{ type: "TEXT", content: "<p>Opis</p>" }] }, { items: [{ type: "IMAGE", url: IMG(7) }] }] } };

  await test("M17: podmiana zdjęcia w opisie oddaje znacznik kopii opisu, z której da się przywrócić", () =>
    scenario([withDescription], async () => {
      const r = await sendForm(replaceDescRoute, "/api/descriptions/replace-image", { offerId: OFFER, index: "1", expectedUrl: IMG(7), dryRun: "false" });
      assert.strictEqual(r.body.status, "ok", JSON.stringify(r.body));
      assert.strictEqual(typeof r.body.backupTimestamp, "number");
      const preview = await post(restoreDescRoute, "/api/descriptions/restore", { accountId: env.accountId, items: [{ offerId: OFFER, backupTimestamp: r.body.backupTimestamp }], dryRun: true });
      assert.strictEqual(preview.body.results[0].status, "dry-run", JSON.stringify(preview.body.results[0]));
      assert.strictEqual(preview.body.results[0].backupTimestamp, r.body.backupTimestamp);
    }));

  await test("L21: plik ponad limit wysyłki → czytelna odmowa także przy podmianie w opisie", () =>
    scenario([withDescription], async () => {
      const r = await sendForm(replaceDescRoute, "/api/descriptions/replace-image", { offerId: OFFER, index: "1", dryRun: "false" }, big());
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "image_too_big");
      assert.match(r.body.error, /limit wysyłki to 4 MB/);
    }));

  global.fetch = realFetch;
  console.log(`\naudit-e: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
