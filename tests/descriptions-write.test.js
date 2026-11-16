/**
 * ZAPIS I PRZYWRACANIE OPISÓW — test PRAWDZIWYCH tras
 * `POST /api/descriptions/{preview,apply,restore}` przeciwko atrapie API Allegro.
 *
 * Pilnuje trzech poprawek z planu napraw (pakiet P1, audyt A3–A5):
 *  - zapis odmawia, gdy opis w Allegro zmienił się PO podglądzie (odcisk),
 *  - po zapisie odczyt potwierdzający — bez niego „niepotwierdzone" (pending),
 *  - „Przywróć poprzednie opisy": tryb próbny domyślny, kopia stanu sprzed
 *    przywrócenia, pułap paczki z odmową całego żądania.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/descriptions-write.test.js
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

const OFFER = "10000000001";
const IMG = "https://a.allegroimg.com/original/o/opis.jpg";
const ORIGINAL = {
  sections: [
    { items: [{ type: "TEXT", content: "<p>Krem nawilżający do twarzy.</p>" }] },
    { items: [{ type: "IMAGE", url: IMG }] },
  ],
};
const EDITED = {
  sections: [
    { items: [{ type: "TEXT", content: "<p>Krem nawilżający do twarzy z kwasem hialuronowym.</p>" }] },
    { items: [{ type: "IMAGE", url: IMG }] },
  ],
};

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

  const route = (name) =>
    require(path.join(OUT_DIR, "app", "api", "descriptions", name, "route.js"));
  const previewRoute = route("preview");
  const applyRoute = route("apply");
  const restoreRoute = route("restore");
  const backupStore = require(path.join(OUT_DIR, "lib", "description-backup-store.js"));
  const { descriptionFingerprint } = require(path.join(OUT_DIR, "lib", "description-fingerprint.js"));

  async function callJson(handler, url, body) {
    const req = new Request(`http://localhost${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    quiet();
    try {
      const res = await handler(req);
      return { status: res.status, body: await res.json() };
    } finally {
      loud();
    }
  }
  const apply = (body) =>
    callJson(applyRoute.POST, "/api/descriptions/apply", { accountId: env.accountId, ...body });
  const restore = (body) =>
    callJson(restoreRoute.POST, "/api/descriptions/restore", { accountId: env.accountId, ...body });
  const preview = () =>
    callJson(previewRoute.POST, "/api/descriptions/preview", {
      accountId: env.accountId,
      offerIds: [OFFER],
      mode: "manual",
      operations: [{ type: "replace", find: "do twarzy.", replaceWith: "do twarzy z kwasem hialuronowym." }],
      protection: { freezeOfferName: false, freezeHeadings: false, freezeColorWords: false, verifyAfterEdit: false },
    });

  async function scenario(fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({
      offers: [{ id: OFFER, name: "Krem testowy", description: ORIGINAL }],
    });
    useMock(mock.origin);
    try {
      await fn(mock);
    } finally {
      await mock.close();
    }
  }

  // =========================== ZAPIS ===========================

  await test("podgląd zwraca odcisk oryginału, a zapis z nim przechodzi i jest POTWIERDZONY odczytem", () =>
    scenario(async (mock) => {
      const p = await preview();
      assert.strictEqual(p.status, 200);
      const item = p.body.items[0];
      assert.strictEqual(item.ok, true, JSON.stringify(item.warnings));
      assert.strictEqual(item.baseFingerprint, descriptionFingerprint(ORIGINAL));
      const r = await apply({
        dryRun: false,
        items: [{ offerId: OFFER, description: item.proposed, baseFingerprint: item.baseFingerprint }],
      });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerDescription(OFFER), item.proposed);
      const backups = await backupStore.listOfferDescriptionBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 1);
      assert.strictEqual(backups[0].reason, "edit");
      assert.deepStrictEqual(backups[0].description, ORIGINAL);
    }));

  await test("opis zmieniony PO podglądzie (np. dodany blok) → odmowa, zero PATCH-y, zmiana nietknięta", () =>
    scenario(async (mock) => {
      const withBlock = {
        sections: [...ORIGINAL.sections, { items: [{ type: "TEXT", content: "<p>Pakujemy ekologicznie.</p>" }] }],
      };
      mock.setOfferDescription(OFFER, withBlock);
      const r = await apply({
        dryRun: false,
        items: [{ offerId: OFFER, description: EDITED, baseFingerprint: descriptionFingerprint(ORIGINAL) }],
      });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.match(r.body.results[0].message, /zmienił się po podglądzie/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerDescription(OFFER), withBlock);
    }));

  await test("brak odcisku (stary klient) → odmowa z prośbą o F5, zero PATCH-y", () =>
    scenario(async (mock) => {
      const r = await apply({ dryRun: false, items: [{ offerId: OFFER, description: EDITED }] });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.match(r.body.results[0].message, /F5/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("tryb próbny też wykrywa opis zmieniony po podglądzie", () =>
    scenario(async (mock) => {
      mock.setOfferDescription(OFFER, EDITED);
      const r = await apply({
        items: [{ offerId: OFFER, description: EDITED, baseFingerprint: descriptionFingerprint(ORIGINAL) }],
      });
      assert.strictEqual(r.body.dryRun, true);
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("Allegro przyjmuje PATCH, ale opisu nie zapisuje → „niepotwierdzone” (pending), nie ok", () =>
    scenario(async (mock) => {
      mock.setDescriptionPatchScript(OFFER, ["ignore"]);
      const r = await apply({
        dryRun: false,
        items: [{ offerId: OFFER, description: EDITED, baseFingerprint: descriptionFingerprint(ORIGINAL) }],
      });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "pending");
      assert.match(res.message, /odczyt/);
      // Bez drugiego PATCH-a w ciemno.
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1);
      assert.deepStrictEqual(mock.offerDescription(OFFER), ORIGINAL);
    }));

  // ---- Audyt 10.11, H4: 5xx / brak odpowiedzi = stan nieznany, rozstrzyga odczyt ----
  const applyEdited = () =>
    apply({
      dryRun: false,
      items: [{ offerId: OFFER, description: EDITED, baseFingerprint: descriptionFingerprint(ORIGINAL) }],
    });

  await test("H4: 503, a Allegro zapisało → potwierdzone odczytem (ok), nie „odrzuciło”", () =>
    scenario(async (mock) => {
      mock.setDescriptionPatchScript(OFFER, ["503-applied"]);
      const res = (await applyEdited()).body.results[0];
      assert.strictEqual(res.status, "ok", JSON.stringify(res));
      assert.deepStrictEqual(mock.offerDescription(OFFER), EDITED);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1);
    }));

  await test("H4: zerwane połączenie po zapisie → potwierdzone odczytem (ok)", () =>
    scenario(async (mock) => {
      mock.setDescriptionPatchScript(OFFER, ["drop-applied"]);
      const res = (await applyEdited()).body.results[0];
      assert.strictEqual(res.status, "ok", JSON.stringify(res));
      assert.deepStrictEqual(mock.offerDescription(OFFER), EDITED);
    }));

  await test("H4: 503 bez zapisu → „niepotwierdzone” (pending) ze stanem nieznanym, bez drugiego PATCH-a", () =>
    scenario(async (mock) => {
      mock.setDescriptionPatchScript(OFFER, ["503"]);
      const res = (await applyEdited()).body.results[0];
      assert.strictEqual(res.status, "pending", JSON.stringify(res));
      assert.match(res.message, /nie odpowiedziało jednoznacznie/);
      assert.doesNotMatch(res.message, /odrzuciło/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1);
      assert.deepStrictEqual(mock.offerDescription(OFFER), ORIGINAL);
    }));

  // ---- Audyt 10.11, L16: zmiana samych cudzysłowów — zwykły odcisk jej nie widzi ----
  const QUOTED = { sections: [{ items: [{ type: "TEXT", content: "<p>Krem „Aqua” do twarzy.</p>" }] }] };
  const STRAIGHT = { sections: [{ items: [{ type: "TEXT", content: '<p>Krem "Aqua" do twarzy.</p>' }] }] };
  const applyQuotes = () =>
    apply({
      dryRun: false,
      items: [{ offerId: OFFER, description: STRAIGHT, baseFingerprint: descriptionFingerprint(QUOTED) }],
    });

  await test("L16: zmiana samych cudzysłowów, Allegro NIE zapisało → „niepotwierdzone”, nie ok", () =>
    scenario(async (mock) => {
      mock.setOfferDescription(OFFER, QUOTED);
      mock.setDescriptionPatchScript(OFFER, ["ignore"]);
      const res = (await applyQuotes()).body.results[0];
      assert.strictEqual(res.status, "pending", JSON.stringify(res));
      assert.deepStrictEqual(mock.offerDescription(OFFER), QUOTED);
    }));

  await test("L16: zmiana samych cudzysłowów zapisana → potwierdzona", () =>
    scenario(async (mock) => {
      mock.setOfferDescription(OFFER, QUOTED);
      const res = (await applyQuotes()).body.results[0];
      assert.strictEqual(res.status, "ok", JSON.stringify(res));
      assert.deepStrictEqual(mock.offerDescription(OFFER), STRAIGHT);
    }));

  await test("H4: odmowa 422 nadal jest błędem (zapisu nie było)", () =>
    scenario(async (mock) => {
      mock.setDescriptionPatchScript(OFFER, ["422"]);
      const res = (await applyEdited()).body.results[0];
      assert.strictEqual(res.status, "error", JSON.stringify(res));
      assert.match(res.message, /odrzuciło/);
      assert.deepStrictEqual(mock.offerDescription(OFFER), ORIGINAL);
    }));

  await test("ponad 10 ofert w żądaniu → 400 too_many_offers (zamiast cichego ucięcia)", () =>
    scenario(async (mock) => {
      const items = Array.from({ length: 11 }, (_, i) => ({
        offerId: String(20000000000 + i),
        description: EDITED,
        baseFingerprint: "x",
      }));
      const r = await apply({ dryRun: false, items });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.countCalls("PATCH"), 0);
    }));

  // =========================== PRZYWRACANIE ===========================

  /** Stan po jednym zapisie: kopia oryginału + w Allegro opis zmieniony. */
  async function afterEdit(mock) {
    await backupStore.saveDescriptionBackup({
      offerId: OFFER,
      accountId: env.accountId,
      name: "Krem testowy",
      description: ORIGINAL,
      timestamp: Date.now() - 60_000,
      reason: "edit",
    });
    mock.setOfferDescription(OFFER, EDITED);
  }

  await test("przywracanie bez dryRun = podgląd: zero PATCH-y, wskazana kopia i liczba zmian", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const r = await restore({ items: [{ offerId: OFFER }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.dryRun, true);
      const res = r.body.results[0];
      assert.strictEqual(res.status, "dry-run");
      assert.strictEqual(typeof res.backupTimestamp, "number");
      assert.ok(res.changedItems >= 1);
      assert.match(res.message, /Kopia z/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerDescription(OFFER), EDITED);
    }));

  await test("stary kształt żądania (offerIds) działa tylko jako podgląd", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const r = await callJson(restoreRoute.POST, "/api/descriptions/restore", {
        accountId: env.accountId,
        offerIds: [OFFER],
      });
      assert.strictEqual(r.body.dryRun, true);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("przywrócenie po podglądzie: kopia BIEŻĄCEGO opisu (before-restore), zapis potwierdzony", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const pv = await restore({ items: [{ offerId: OFFER }] });
      const ts = pv.body.results[0].backupTimestamp;
      assert.strictEqual(pv.body.results[0].baseFingerprint, descriptionFingerprint(EDITED));
      const r = await restore({
        dryRun: false,
        items: [{ offerId: OFFER, backupTimestamp: ts, baseFingerprint: pv.body.results[0].baseFingerprint }],
      });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerDescription(OFFER), ORIGINAL);
      const backups = await backupStore.listOfferDescriptionBackups(OFFER, env.accountId);
      assert.strictEqual(backups[0].reason, "before-restore");
      assert.deepStrictEqual(backups[0].description, EDITED);
      // Drugie „Przywróć" nie przełącza opisu z powrotem — opis już jest jak w kopii.
      const again = await restore({ items: [{ offerId: OFFER }] });
      assert.strictEqual(again.body.results[0].status, "skipped");
      assert.match(again.body.results[0].message, /już taki jak w kopii/);
    }));

  await test("przywrócenie niepotwierdzone odczytem → pending", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      mock.setDescriptionPatchScript(OFFER, ["ignore"]);
      const pv = await restore({ items: [{ offerId: OFFER }] });
      const r = await restore({
        dryRun: false,
        items: [{
          offerId: OFFER,
          backupTimestamp: pv.body.results[0].backupTimestamp,
          baseFingerprint: pv.body.results[0].baseFingerprint,
        }],
      });
      assert.strictEqual(r.body.results[0].status, "pending");
    }));

  await test("L17: opis zmieniony PO podglądzie przywracania → odmowa (pominięte), zero PATCH-y, zmiana nietknięta", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const pv = await restore({ items: [{ offerId: OFFER }] });
      const withBlock = { sections: [...EDITED.sections, { items: [{ type: "TEXT", content: "<p>Blok z 07.</p>" }] }] };
      mock.setOfferDescription(OFFER, withBlock);
      const r = await restore({
        dryRun: false,
        items: [{
          offerId: OFFER,
          backupTimestamp: pv.body.results[0].backupTimestamp,
          baseFingerprint: pv.body.results[0].baseFingerprint,
        }],
      });
      assert.strictEqual(r.body.results[0].status, "skipped", JSON.stringify(r.body.results[0]));
      assert.match(r.body.results[0].message, /zmienił się po podglądzie/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerDescription(OFFER), withBlock);
    }));

  await test("L17: zapis przywrócenia bez odcisku z podglądu (stara karta) → odmowa z prośbą o F5", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const pv = await restore({ items: [{ offerId: OFFER }] });
      const r = await restore({
        dryRun: false,
        items: [{ offerId: OFFER, backupTimestamp: pv.body.results[0].backupTimestamp }],
      });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.match(r.body.results[0].message, /F5/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("przywracanie: kopia z podglądu zniknęła → pominięte, zero PATCH-y", () =>
    scenario(async (mock) => {
      await afterEdit(mock);
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: 123 }] });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("przywracanie: ponad 10 ofert → 400 too_many_offers", () =>
    scenario(async () => {
      const items = Array.from({ length: 11 }, (_, i) => ({ offerId: String(30000000000 + i) }));
      const r = await restore({ dryRun: false, items });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
    }));

  console.log(`\ndescriptions-write: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
