/**
 * AUDYT 10.11, PAKIET F — „Duplikaty ofert” (06): kończenie ofert i dziennik, przeciwko atrapie API Allegro.
 *
 * Pilnuje, że:
 *  - H7: na jednym koncie biegnie naraz JEDNO kończenie ofert (drugie dostaje odmowę, nic nie wysyła),
 *        a przed END serwer czyta z Allegro, czy oferta, która według raportu „zostaje”, jest nadal
 *        aktywna — dwie karty albo dwie osoby nie zamkną razem wszystkich ofert jednego EAN-u,
 *  - M9: wpis wstępny dziennika jest zastępowany końcowym, a przy braku miejsca najpierw wypadają
 *        wpisy, które niczego nie zmieniły (tryb próbny, pominięcia), nie zakończenia.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-f.test.js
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
    process.stderr.write(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n   ") : err}\n`);
  }
}

const EAN = "5901234123457";
const EAN2 = "5901234123464";
const A = "610000001";
const B = "610000002";
const C = "610000003";
const D = "610000004";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { endDuplicateOffers } = env.dedupApply;
  const store = require(path.join(OUT_DIR, "lib", "dedup-store.js"));

  const keep = { log: console.log, warn: console.warn, error: console.error };
  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};
    try {
      await fn(mock);
    } finally {
      Object.assign(console, keep);
      await mock.close();
    }
  }
  const end = (offerIds, groupMembers, extra = {}) =>
    endDuplicateOffers({ accountId: env.accountId, offerIds, groupMembers, dryRun: false, allowSetRemoval: false, ...extra });
  const stateOf = (r, id) => r.results.find((x) => x.offerId === id)?.status;
  const messageOf = (r, id) => r.results.find((x) => x.offerId === id)?.message ?? "";
  const endCommands = (mock) => mock.countCalls("PUT /sale/offer-publication-commands");

  // =========================== H7: blokada konta ===========================

  await test("H7: dwa równoczesne kończenia na jednym koncie → drugie dostaje odmowę i nic nie wysyła", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }, { id: C, ean: EAN2 }, { id: D, ean: EAN2 }], async (mock) => {
      const [first, second] = await Promise.allSettled([
        end([A], { [EAN]: [A, B] }),
        end([C], { [EAN2]: [C, D] }),
      ]);
      assert.strictEqual(first.status, "fulfilled", first.reason && first.reason.message);
      assert.strictEqual(stateOf(first.value, A), "CLOSE_CONFIRMED");
      assert.strictEqual(second.status, "rejected");
      assert.strictEqual(second.reason.code, "end_in_progress");
      assert.strictEqual(second.reason.status, 409);
      assert.strictEqual(endCommands(mock), 1, "tylko pierwsze żądanie wysyła polecenie END");
      assert.strictEqual(mock.offerStatus(C), "ACTIVE", "oferta z odmówionego żądania nietknięta");
    }));

  await test("H7: blokada jest zwalniana po zakończeniu żądania (także gdy nic nie wysłano)", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN, status: "ENDED" }, { id: C, ean: EAN2 }, { id: D, ean: EAN2 }], async (mock) => {
      const blocked = await end([A], { [EAN]: [A, B] }); // zatrzymane przez odczyt oferty zostającej
      assert.strictEqual(stateOf(blocked, A), "SKIPPED_BLOCKED");
      const next = await end([C], { [EAN2]: [C, D] });
      assert.strictEqual(stateOf(next, C), "CLOSE_CONFIRMED");
      assert.strictEqual(endCommands(mock), 1);
    }));

  await test("H7: tryb próbny nie bierze blokady i nie jest przez nią zatrzymywany", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }, { id: C, ean: EAN2 }, { id: D, ean: EAN2 }], async (mock) => {
      const [real, dry] = await Promise.allSettled([
        end([A], { [EAN]: [A, B] }),
        end([C], { [EAN2]: [C, D] }, { dryRun: true }),
      ]);
      assert.strictEqual(real.status, "fulfilled");
      assert.strictEqual(dry.status, "fulfilled", dry.reason && dry.reason.message);
      assert.strictEqual(stateOf(dry.value, C), "DETECTED");
      // Dwa podglądy naraz też przechodzą.
      const both = await Promise.allSettled([
        end([C], { [EAN2]: [C, D] }, { dryRun: true }),
        end([D], { [EAN2]: [C, D] }, { dryRun: true }),
      ]);
      assert.deepStrictEqual(both.map((x) => x.status), ["fulfilled", "fulfilled"]);
      assert.strictEqual(endCommands(mock), 1);
    }));

  // =========================== H7: oferta, która „zostaje” ===========================

  await test("H7: oferta zostająca jest już zakończona → wskazana oferta NIE jest kończona", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN, status: "ENDED" }], async (mock) => {
      const r = await end([A], { [EAN]: [A, B] });
      assert.strictEqual(stateOf(r, A), "SKIPPED_BLOCKED");
      assert.match(messageOf(r, A), /żadna z pozostałych ofert EAN-u 5901234123457 nie jest już aktywna/);
      assert.strictEqual(endCommands(mock), 0, "nic nie wysłano");
      assert.strictEqual(mock.offerStatus(A), "ACTIVE");
      assert.strictEqual(r.confirmed, 0);
    }));

  await test("H7: oferta zostająca jest aktywna → zakończenie idzie normalnie", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }], async (mock) => {
      const r = await end([A], { [EAN]: [A, B] });
      assert.strictEqual(stateOf(r, A), "CLOSE_CONFIRMED");
      assert.strictEqual(mock.offerStatus(A), "ENDED");
      assert.strictEqual(mock.offerStatus(B), "ACTIVE");
    }));

  await test("H7: wystarczy JEDNA aktywna z kilku zostających", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN, status: "ENDED" }, { id: C, ean: EAN }], async (mock) => {
      const r = await end([A], { [EAN]: [A, B, C] });
      assert.strictEqual(stateOf(r, A), "CLOSE_CONFIRMED");
      assert.strictEqual(mock.offerStatus(C), "ACTIVE");
    }));

  await test("H7: nie da się odczytać oferty zostającej → „niepewne”, nic nie wysłano", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN, httpStatus: 500 }], async (mock) => {
      const r = await end([A], { [EAN]: [A, B] });
      assert.strictEqual(stateOf(r, A), "SKIPPED_UNCERTAIN");
      assert.match(messageOf(r, A), /Nie udało się potwierdzić, że zostaje aktywna oferta/);
      assert.strictEqual(endCommands(mock), 0);
      assert.strictEqual(mock.offerStatus(A), "ACTIVE");
    }));

  await test("H7: dwie karty po kolei, każda zostawia „tę drugą” → druga karta zostaje zatrzymana", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }], async (mock) => {
      const tab1 = await end([A], { [EAN]: [A, B] }); // karta 1: kończy A, zostaje B
      assert.strictEqual(stateOf(tab1, A), "CLOSE_CONFIRMED");
      const tab2 = await end([B], { [EAN]: [A, B] }); // karta 2 (stary raport): kończy B, „zostaje” A
      assert.strictEqual(stateOf(tab2, B), "SKIPPED_BLOCKED");
      assert.strictEqual(mock.offerStatus(B), "ACTIVE", "produkt nadal w sprzedaży");
      assert.strictEqual(endCommands(mock), 1);
    }));

  await test("H7: tryb próbny pokazuje to samo zatrzymanie co zapis", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN, status: "ENDED" }], async (mock) => {
      const r = await end([A], { [EAN]: [A, B] }, { dryRun: true });
      assert.strictEqual(stateOf(r, A), "SKIPPED_BLOCKED");
      assert.strictEqual(endCommands(mock), 0);
    }));

  await test("H7: grupa zaznaczona w całości ze świadomą zgodą nadal się kończy (bez odczytu „zostających”)", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }], async (mock) => {
      await assert.rejects(end([A, B], { [EAN]: [A, B] }), (e) => e.code === "whole_group");
      const r = await end([A, B], { [EAN]: [A, B] }, { acknowledgeWholeGroup: true, acknowledgedWholeIds: [A, B] });
      assert.strictEqual(stateOf(r, A), "CLOSE_CONFIRMED");
      assert.strictEqual(stateOf(r, B), "CLOSE_CONFIRMED");
      assert.strictEqual(endCommands(mock), 1);
    }));

  // =========================== M9: dziennik ===========================

  const entry = (over) => ({ timestamp: 1, accountId: "k", offerId: "1", kind: "POJEDYNCZY_PRODUKT", decision: "DRY_RUN", reason: "", result: "DETECTED", hasSnapshot: false, ...over });

  await test("M9: wpis końcowy zastępuje wstępny tej samej oferty z tego samego przebiegu", async () => {
    const prelim = entry({ offerId: "7", timestamp: 50, decision: "END", result: "CLOSE_REQUESTED", preliminary: true });
    const otherRun = entry({ offerId: "7", timestamp: 40, decision: "END", result: "CLOSE_REQUESTED", preliminary: true });
    const final = entry({ offerId: "7", timestamp: 50, decision: "END", result: "CLOSE_CONFIRMED" });
    const merged = store.mergeAuditEntries([final], [prelim, otherRun]);
    assert.deepStrictEqual(merged.map((e) => [e.timestamp, e.result, Boolean(e.preliminary)]), [
      [50, "CLOSE_CONFIRMED", false],
      [40, "CLOSE_REQUESTED", true], // inny przebieg — jego wpis wstępny zostaje jako ślad
    ]);
  });

  await test("M9: ponad limit wypadają najpierw wpisy, które niczego nie zmieniły — zakończenia zostają", async () => {
    const oldEnds = Array.from({ length: 50 }, (_, i) => entry({ offerId: `e${i}`, timestamp: 10, decision: "END", result: "CLOSE_CONFIRMED" }));
    const oldRestores = Array.from({ length: 5 }, (_, i) => entry({ offerId: `r${i}`, timestamp: 9, decision: "RESTORE", result: "RESTORED" }));
    const noise = Array.from({ length: 300 }, (_, i) => entry({ offerId: `d${i}`, timestamp: 20 }));
    const merged = store.mergeAuditEntries(noise, [...oldEnds, ...oldRestores], 100);
    assert.strictEqual(merged.length, 100);
    assert.strictEqual(merged.filter((e) => e.decision === "END").length, 50, "wszystkie zakończenia zostają");
    assert.strictEqual(merged.filter((e) => e.decision === "RESTORE").length, 5, "przywrócenia też");
    assert.strictEqual(merged.filter((e) => e.decision === "DRY_RUN").length, 45);
    assert.strictEqual(merged[0].offerId, "d0", "kolejność: najnowsze na początku");
    assert.strictEqual(merged[44].offerId, "d44", "z szumu zostają najnowsze");
  });

  await test("M9: same zakończenia ponad limit → zostają najnowsze; poniżej limitu nic nie wypada", async () => {
    const ends = Array.from({ length: 30 }, (_, i) => entry({ offerId: `e${i}`, timestamp: 100 - i, decision: "END", result: "CLOSE_CONFIRMED" }));
    const merged = store.mergeAuditEntries(ends.slice(0, 10), ends.slice(10), 20);
    assert.deepStrictEqual(merged.map((e) => e.offerId), ends.slice(0, 20).map((e) => e.offerId));
    assert.strictEqual(store.mergeAuditEntries(ends.slice(0, 3), ends.slice(3, 6), 20).length, 6);
    assert.ok(store.MAX_AUDIT_ENTRIES >= 1000);
  });

  await test("M9: po realnym zakończeniu w dzienniku jest JEDEN wpis END na ofertę — końcowy, nie wstępny", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }, { id: C, ean: EAN }], async () => {
      await end([A, B], { [EAN]: [A, B, C] });
      const audit = await store.listDedupAudit(env.accountId);
      const ends = audit.filter((e) => e.decision === "END");
      assert.deepStrictEqual(ends.map((e) => e.offerId).sort(), [A, B]);
      assert.ok(ends.every((e) => e.result === "CLOSE_CONFIRMED" && !e.preliminary), JSON.stringify(ends.map((e) => [e.result, e.preliminary])));
    }));

  await test("M9: tysiąc wpisów trybu próbnego nie wypycha zakończeń z dziennika", () =>
    scenario([{ id: A, ean: EAN }, { id: B, ean: EAN }], async () => {
      await end([A], { [EAN]: [A, B] });
      await store.appendDedupAudit(Array.from({ length: 1200 }, (_, i) => entry({ accountId: env.accountId, offerId: `9${i}`, timestamp: Date.now() + 1 })));
      const audit = await store.listDedupAudit(env.accountId);
      assert.strictEqual(audit.length, store.MAX_AUDIT_ENTRIES);
      assert.ok(audit.some((e) => e.decision === "END" && e.offerId === A), "zakończenie oferty A nadal w dzienniku");
    }));

  console.log(`\naudit-f: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
