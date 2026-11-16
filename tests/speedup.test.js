/**
 * PRZYSPIESZENIE (13.10) — ścieżki, które zaczęły działać RÓWNOLEGLE, a wcześniej
 * nie miały własnych testów:
 *  - wspólny silnik poleceń publikacji przy > 1000 ofert (paczki wysyłane naraz),
 *  - zapis i przywracanie opisów (oferty z paczki naraz, kopia opisu PER OFERTA),
 *  - odczyt kopii opisu ze STAREGO wspólnego magazynu (zgodność wstecz),
 *  - „Wczytaj zdjęcia (bez analizy)” — oferty czytane naraz, raport w kolejności.
 *
 * Sedno jak wszędzie: raport porównujemy ze STANEM w atrapie, a kolejność
 * raportu ma być taka jak w żądaniu, choć oferty kończą się w dowolnej kolejności.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/speedup.test.js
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/o/${n}.jpg`;
const DESC = (text, img) => ({
  sections: [
    { items: [{ type: "TEXT", content: `<p>${text}</p>` }] },
    ...(img ? [{ items: [{ type: "IMAGE", url: img }] }] : []),
  ],
});

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();

  const log = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => {
    console.error = () => {};
    console.warn = () => {};
    console.log = () => {};
  };
  const loud = () => {
    console.error = log.error;
    console.warn = log.warn;
    console.log = log.log;
  };

  const route = (...parts) => require(path.join(OUT_DIR, "app", "api", ...parts, "route.js"));
  const applyRoute = route("descriptions", "apply");
  // Od P1.2 zapis wymaga odcisku opisu z podglądu (`baseFingerprint`).
  const { descriptionFingerprint: fp } = require(path.join(OUT_DIR, "lib", "description-fingerprint.js"));
  const restoreRoute = route("descriptions", "restore");
  const imagesRoute = route("cleanup", "images");
  const backupStore = require(path.join(OUT_DIR, "lib", "description-backup-store.js"));

  async function post(handler, url, body) {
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

  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    try {
      await fn(mock);
    } finally {
      await mock.close();
    }
  }

  // ---- Silnik poleceń: > 1000 ofert = kilka paczek, wysłanych naraz ----
  await test("END dla 2500 ofert: 3 polecenia, każda oferta potwierdzona zadaniem, wszystkie zakończone", () => {
    const ids = Array.from({ length: 2500 }, (_, i) => String(20000000000 + i));
    return scenario(ids.map((id) => ({ id })), async (mock) => {
      quiet();
      let out;
      try {
        out = await env.allegro.changeOffersPublicationDetailed(env.accountId, ids, "END");
      } finally {
        loud();
      }
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands/"), 3);
      assert.strictEqual(out.result.success, 2500, JSON.stringify(out.result).slice(0, 300));
      assert.strictEqual(out.tasks.size, 2500);
      assert.ok(ids.every((id) => mock.offerStatus(id) === "ENDED"));
    });
  });

  await test("END: jedna paczka odrzucona przez Allegro nie udaje sukcesu pozostałych", () => {
    const ids = Array.from({ length: 1200 }, (_, i) => String(21000000000 + i));
    return scenario(
      ids.map((id, i) => ({ id, ...(i === 1100 ? { taskStatus: "FAIL", taskMessage: "Odmowa" } : {}) })),
      async () => {
        quiet();
        let out;
        try {
          out = await env.allegro.changeOffersPublicationDetailed(env.accountId, ids, "END");
        } finally {
          loud();
        }
        assert.strictEqual(out.result.success, 1199);
        assert.strictEqual(out.result.failed, 1);
        assert.strictEqual(out.tasks.get(ids[1100]).status, "FAIL");
      },
    );
  });

  // ---- Opisy: zapis równoległy, kopia per oferta ----
  const DESC_IDS = ["30000000001", "30000000002", "30000000003", "30000000004", "30000000005", "30000000006", "30000000007"];

  await test("zapis 7 opisów: wszystkie ok, raport w kolejności żądania, opis w atrapie zmieniony", () =>
    scenario(
      DESC_IDS.map((id) => ({ id, name: `Oferta ${id}`, description: DESC(`stary ${id}`, IMG(id)) })),
      async (mock) => {
        const r = await post(applyRoute.POST, "/api/descriptions/apply", {
          accountId: env.accountId,
          dryRun: false,
          items: DESC_IDS.map((id) => ({
            offerId: id,
            description: DESC(`nowy ${id}`, IMG(id)),
            baseFingerprint: fp(DESC(`stary ${id}`, IMG(id))),
          })),
        });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(r.body.results.map((x) => x.offerId), DESC_IDS);
        assert.ok(r.body.results.every((x) => x.status === "ok"), JSON.stringify(r.body.results[0]));
        for (const id of DESC_IDS) {
          assert.match(JSON.stringify(mock.offerDescription(id)), new RegExp(`nowy ${id}`));
        }
      },
    ));

  await test("kopia opisu: osobny klucz na ofertę (nie wspólny magazyn), najnowsza = stan sprzed zapisu", () =>
    scenario([{ id: DESC_IDS[0], name: "A", description: DESC("pierwotny", IMG(1)) }], async () => {
      const id = DESC_IDS[0];
      await post(applyRoute.POST, "/api/descriptions/apply", {
        accountId: env.accountId,
        dryRun: false,
        items: [{ offerId: id, description: DESC("druga wersja", IMG(1)), baseFingerprint: fp(DESC("pierwotny", IMG(1))) }],
      });
      await post(applyRoute.POST, "/api/descriptions/apply", {
        accountId: env.accountId,
        dryRun: false,
        items: [{ offerId: id, description: DESC("trzecia wersja", IMG(1)), baseFingerprint: fp(DESC("druga wersja", IMG(1))) }],
      });
      const files = fs.readdirSync(path.join(env.dataDir, ".data"));
      assert.ok(files.some((f) => f.startsWith(`description-backup.${env.accountId}.${id}`)), files.join(","));
      assert.ok(!files.some((f) => f.startsWith("description-backups")), "stary wspólny magazyn nie może rosnąć");
      const latest = await backupStore.getLatestDescriptionBackup(id, env.accountId);
      assert.match(JSON.stringify(latest.description), /druga wersja/);
    }));

  await test("przywrócenie: kopia per oferta wraca do Allegro, raport w kolejności", () =>
    scenario(
      DESC_IDS.slice(0, 6).map((id) => ({ id, name: id, description: DESC(`oryginał ${id}`, IMG(id)) })),
      async (mock) => {
        const ids = DESC_IDS.slice(0, 6);
        await post(applyRoute.POST, "/api/descriptions/apply", {
          accountId: env.accountId,
          dryRun: false,
          items: ids.map((id) => ({
            offerId: id,
            description: DESC(`zmiana ${id}`, IMG(id)),
            baseFingerprint: fp(DESC(`oryginał ${id}`, IMG(id))),
          })),
        });
        // Od P1.4 przywracanie domyślnie jest podglądem — zapis na jawne `dryRun: false`,
        // z kopią i odciskiem opisu z podglądu (audyt 10.11, L17).
        const pv = await post(restoreRoute.POST, "/api/descriptions/restore", {
          accountId: env.accountId,
          items: ids.map((offerId) => ({ offerId })),
        });
        const r = await post(restoreRoute.POST, "/api/descriptions/restore", {
          accountId: env.accountId,
          dryRun: false,
          items: pv.body.results.map((x) => ({
            offerId: x.offerId,
            backupTimestamp: x.backupTimestamp,
            baseFingerprint: x.baseFingerprint,
          })),
        });
        assert.deepStrictEqual(r.body.results.map((x) => x.offerId), ids);
        assert.ok(r.body.results.every((x) => x.status === "ok"));
        for (const id of ids) assert.match(JSON.stringify(mock.offerDescription(id)), new RegExp(`oryginał ${id}`));
      },
    ));

  await test("zgodność wstecz: kopia ze STAREGO wspólnego magazynu nadal przywracalna", () =>
    scenario([{ id: "30000000099", name: "X", description: DESC("bieżący", IMG(9)) }], async (mock) => {
      fs.writeFileSync(
        path.join(env.dataDir, ".data", "description-backups.json"),
        JSON.stringify({
          entries: [
            { offerId: "30000000099", accountId: env.accountId, description: DESC("z dawnej kopii", IMG(9)), timestamp: Date.now() - 1000 },
          ],
        }),
      );
      const pv = await post(restoreRoute.POST, "/api/descriptions/restore", {
        accountId: env.accountId,
        items: [{ offerId: "30000000099" }],
      });
      const r = await post(restoreRoute.POST, "/api/descriptions/restore", {
        accountId: env.accountId,
        dryRun: false,
        items: [{
          offerId: "30000000099",
          backupTimestamp: pv.body.results[0].backupTimestamp,
          baseFingerprint: pv.body.results[0].baseFingerprint,
        }],
      });
      assert.strictEqual(r.body.results[0].status, "ok", JSON.stringify(r.body));
      assert.match(JSON.stringify(mock.offerDescription("30000000099")), /z dawnej kopii/);
    }));

  // ---- Wczytanie galerii bez analizy ----
  await test("wczytanie zdjęć 12 ofert: kolejność jak w żądaniu, błędna oferta osobno", () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(40000000000 + i));
    return scenario(
      ids.filter((_, i) => i !== 5).map((id) => ({ id, images: [IMG(id)] })),
      async () => {
        const r = await post(imagesRoute.POST, "/api/cleanup/images", { accountId: env.accountId, offerIds: ids });
        assert.deepStrictEqual(r.body.offers.map((o) => o.offerId), ids.filter((_, i) => i !== 5));
        assert.deepStrictEqual(r.body.errors.map((e) => e.offerId), [ids[5]]);
      },
    );
  });

  if (failures.length) {
    console.error(`\n${passed} OK, ${failures.length} NIE PRZESZŁO`);
    process.exit(1);
  }
  console.log(`speedup: ${passed} testów OK`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
