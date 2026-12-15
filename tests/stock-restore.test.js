/**
 * KOPIE STANÓW MAGAZYNOWYCH — „Trwałe wyłączenie" (HARD_END) i „Przywróć stany"
 * (RESTORE_STOCK) przeciwko atrapie API Allegro (plan napraw P1.8, audyt A9).
 *
 * Pilnuje, że:
 *  - powtórny HARD_END nie nadpisuje kopii zerem (przywrócenie daje PIERWOTNY stan),
 *  - kopie per oferta nie wypychają się nawzajem (3 × 2000 ofert),
 *  - stary wspólny magazyn działa jako zapas do odczytu,
 *  - oferta bez kopii nie dostaje zgadniętej ilości,
 *  - (K2, audyt 10.12) zero po znaczniku „przywrócono” jest realne; znacznik działa też dla
 *    ofert ze starego magazynu; podgląd liczy kopie z datami.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/stock-restore.test.js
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { hardEndOffers, restoreOfferQuantities } = env.allegro;
  const store = require(path.join(OUT_DIR, "lib", "stock-backup-store.js"));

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

  await test("HARD_END ×2, potem RESTORE_STOCK → wraca PIERWOTNY stan (nie zero)", () =>
    scenario(
      [
        { id: "500000001", stockAvailable: 7 },
        { id: "500000002", stockAvailable: 3 },
      ],
      async (mock) => {
        const ids = ["500000001", "500000002"];
        const first = await hardEndOffers(env.accountId, ids);
        assert.strictEqual(first.stockBackup.saved, 2);
        assert.strictEqual(mock.offerStock("500000001"), 0);
        // Drugie wyłączenie czyta stan JUŻ wyzerowany — kopia nie może go przejąć.
        await hardEndOffers(env.accountId, ids);
        const r = await restoreOfferQuantities(env.accountId, ids);
        assert.strictEqual(r.success, 2, JSON.stringify(r.errors));
        assert.strictEqual(mock.offerStock("500000001"), 7);
        assert.strictEqual(mock.offerStock("500000002"), 3);
        // Dwie różne ilości = dwa polecenia (jedno polecenie niesie jedną wartość).
        const restoreCmds = mock.quantityLog().filter((c) => c.value > 0);
        assert.strictEqual(restoreCmds.length, 2);
      },
    ));

  await test("oferta bez kopii → błąd z komunikatem, ilość NIE zgadywana", () =>
    scenario([{ id: "500000011", stockAvailable: 4 }], async (mock) => {
      const r = await restoreOfferQuantities(env.accountId, ["500000011"]);
      assert.strictEqual(r.success, 0);
      assert.match(r.errors[0].message, /Brak zapisanej kopii/);
      assert.strictEqual(mock.quantityLog().length, 0);
    }));

  await test("HARD_END: stan wyzerowany, ale END odrzucony → endUnconfirmed i wynik per oferta (P3b)", () =>
    scenario(
      [
        { id: "500000021", stockAvailable: 5 },
        { id: "500000022", stockAvailable: 2, endTaskStatus: "FAIL", taskMessage: "Oferta w trakcie zmian" },
      ],
      async (mock) => {
        const r = await hardEndOffers(env.accountId, ["500000021", "500000022"]);
        // Zerowanie (etap kluczowy) potwierdzone dla obu.
        assert.strictEqual(r.success, 2, JSON.stringify(r.errors));
        assert.strictEqual(mock.offerStock("500000022"), 0);
        assert.strictEqual(r.endUnconfirmed, 1);
        const byId = new Map(r.offers.map((o) => [o.offerId, o]));
        assert.strictEqual(byId.get("500000021").status, "ok");
        assert.strictEqual(byId.get("500000021").endConfirmed, true);
        assert.strictEqual(byId.get("500000022").status, "ok");
        assert.strictEqual(byId.get("500000022").endConfirmed, false);
      },
    ));

  await test("RESTORE_STOCK: wynik per oferta — przywrócona ok, bez kopii = błąd (nie „bez potwierdzenia”)", () =>
    scenario(
      [
        { id: "500000031", stockAvailable: 6 },
        { id: "500000032", stockAvailable: 1 },
      ],
      async () => {
        await hardEndOffers(env.accountId, ["500000031"]);
        const r = await restoreOfferQuantities(env.accountId, ["500000031", "500000032"]);
        const byId = new Map(r.offers.map((o) => [o.offerId, o]));
        assert.strictEqual(byId.get("500000031").status, "ok");
        assert.strictEqual(byId.get("500000032").status, "error");
        assert.match(byId.get("500000032").message, /Brak zapisanej kopii/);
        assert.strictEqual(r.offers.length, 2);
      },
    ));

  await test("3 × 2000 ofert w kopiach → żadna kopia nie wypada", async () => {
    resetStore(env.dataDir);
    for (let batch = 0; batch < 3; batch++) {
      const entries = Array.from({ length: 2000 }, (_, i) => ({
        offerId: String(600000000 + batch * 2000 + i),
        accountId: env.accountId,
        available: 1 + ((batch * 2000 + i) % 50),
        timestamp: Date.now(),
      }));
      assert.strictEqual(await store.saveStockBackups(entries), true);
    }
    const probe = ["600000000", "600001999", "600002000", "600005999"];
    const got = await store.getLatestStockBackups(probe, env.accountId);
    assert.strictEqual(got.size, 4);
    assert.strictEqual(got.get("600000000"), 1);
    assert.strictEqual(got.get("600005999"), 1 + (5999 % 50));
  });

  await test("zero nie nadpisuje realnego stanu; sama kopia z zerem → 0", async () => {
    resetStore(env.dataDir);
    const e = (offerId, available) => ({ offerId, accountId: env.accountId, available, timestamp: Date.now() });
    await store.saveStockBackups([e("700000001", 9)]);
    await store.saveStockBackups([e("700000001", 0), e("700000002", 0)]);
    const got = await store.getLatestStockBackups(["700000001", "700000002"], env.accountId);
    assert.strictEqual(got.get("700000001"), 9);
    assert.strictEqual(got.get("700000002"), 0);
  });

  await test("stary wspólny magazyn czytany jako zapas", async () => {
    resetStore(env.dataDir);
    fs.writeFileSync(
      path.join(env.dataDir, ".data", "stock-backups.json"),
      JSON.stringify({
        entries: [
          { offerId: "800000001", accountId: env.accountId, available: 12, timestamp: 2 },
          { offerId: "800000001", accountId: env.accountId, available: 30, timestamp: 1 },
        ],
      }),
    );
    const got = await store.getLatestStockBackups(["800000001", "800000002"], env.accountId);
    assert.strictEqual(got.get("800000001"), 12);
    assert.strictEqual(got.has("800000002"), false);
  });

  await test("K2 zeroIsReal: brak kopii / znacznik po kopii → realne; bez znacznika albo znacznik starszy → nie", () => {
    assert.strictEqual(store.zeroIsReal(undefined), true);
    assert.strictEqual(store.zeroIsReal({ entries: [] }), true);
    const e = (t) => ({ offerId: "1", accountId: "a", available: 5, timestamp: t });
    assert.strictEqual(store.zeroIsReal({ entries: [e(100)] }), false);
    assert.strictEqual(store.zeroIsReal({ entries: [e(100)], restoredAt: 150 }), true);
    assert.strictEqual(store.zeroIsReal({ entries: [e(200), e(100)], restoredAt: 150 }), false);
  });

  await test("K2 znacznik: zero po przywróceniu zapisane i przywracane; kolejne nasze zero — już nie", async () => {
    resetStore(env.dataDir);
    const e = (available, timestamp) => ({ offerId: "710000001", accountId: env.accountId, available, timestamp });
    await store.saveStockBackups([e(5, 1000)]);
    assert.deepStrictEqual(await store.markStockRestored(env.accountId, [{ offerId: "710000001" }], 2000), { saved: 1, missing: 0 });
    await store.saveStockBackups([e(0, 3000)]); // wyprzedane po przywróceniu
    assert.strictEqual((await store.getLatestStockBackups(["710000001"], env.accountId)).get("710000001"), 0);
    await store.saveStockBackups([e(3, 4000)]); // dostawa
    await store.saveStockBackups([e(0, 5000)]); // nasze zero (drugi HARD_END) — pominięte
    assert.strictEqual((await store.getLatestStockBackups(["710000001"], env.accountId)).get("710000001"), 3);
  });

  await test("K2 znacznik dla oferty tylko ze starego magazynu → klucz per oferta z tą kopią", async () => {
    resetStore(env.dataDir);
    fs.writeFileSync(
      path.join(env.dataDir, ".data", "stock-backups.json"),
      JSON.stringify({ entries: [{ offerId: "810000001", accountId: env.accountId, available: 8, timestamp: 10 }] }),
    );
    const picks = await store.getStockBackupPicks(["810000001"], env.accountId);
    assert.deepStrictEqual(picks.get("810000001"), { available: 8, timestamp: 10, source: "legacy" });
    const m = await store.markStockRestored(env.accountId, [{ offerId: "810000001", pick: picks.get("810000001") }], 20);
    assert.deepStrictEqual(m, { saved: 1, missing: 0 });
    await store.saveStockBackups([{ offerId: "810000001", accountId: env.accountId, available: 0, timestamp: 30 }]);
    const after = await store.getStockBackupPicks(["810000001"], env.accountId);
    assert.strictEqual(after.get("810000001").available, 0);
    assert.strictEqual(after.get("810000001").source, "offer");
    // Oferta bez żadnej kopii nie dostaje znacznika (nie ma do czego się odnieść).
    assert.deepStrictEqual(await store.markStockRestored(env.accountId, [{ offerId: "810000002" }]), { saved: 0, missing: 1 });
  });

  await test("planStockRestore: liczy kopie, braki, zera i zakres dat", () => {
    const picks = new Map([
      ["1", { available: 4, timestamp: 300, source: "offer" }],
      ["2", { available: 0, timestamp: 100, source: "legacy" }],
    ]);
    const p = store.planStockRestore(["1", "2", "3"], picks);
    assert.strictEqual(p.withBackup, 2);
    assert.strictEqual(p.withoutBackup, 1);
    assert.strictEqual(p.zeroBackups, 1);
    assert.strictEqual(p.oldestAt, 100);
    assert.strictEqual(p.newestAt, 300);
    assert.deepStrictEqual(p.offers[2], { offerId: "3" });
    const none = store.planStockRestore(["9"], new Map());
    assert.strictEqual(none.oldestAt, undefined);
  });

  console.log(`\nstock-restore: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
