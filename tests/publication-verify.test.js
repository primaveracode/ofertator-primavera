/**
 * 03 WYŁĄCZANIE — trasa `/api/allegro/publication` na atrapie API Allegro (audyt 10.12.2026,
 * partia 1: K1 odczyt kontrolny, W2 podgląd „Przywróć oferty”, W3 historia operacji, T1 dryRun i pułap trasy).
 *
 * Pilnuje, że:
 *  - brak `dryRun` / `null` / napis "false" / 0 = zero zapisów (dla END, ACTIVATE, HARD_END),
 *  - powyżej 2000 ofert odmowa całego żądania bez ani jednego żądania do Allegro,
 *  - „Potwierdzone” wymaga odczytu oferty zgodnego z akcją; SUCCESS zadania przy aktywnej
 *    ofercie = ROZBIEŻNOŚĆ, nie sukces; 5xx na PUT = bez potwierdzenia,
 *  - podgląd ACTIVATE czyta stan i nic nie zapisuje,
 *  - każda realna operacja trafia do historii, tryb próbny — nie,
 *  - partia 2 (K2): „Przywróć stany” potwierdza ilość odczytem, zapisuje znacznik „przywrócono”,
 *    a zero po wyprzedaniu NIE wraca do starej ilości; podgląd pokazuje ilość i datę kopii.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/publication-verify.test.js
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

const A = "71000000001";
const B = "71000000002";
const C = "71000000003";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const route = require(path.join(OUT_DIR, "app", "api", "allegro", "publication", "route.js"));
  const verify = require(path.join(OUT_DIR, "lib", "publication-verify.js"));

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => {
    console.error = () => {};
    console.warn = () => {};
    console.log = () => {};
  };
  const loud = () => Object.assign(console, keep);

  async function post(body) {
    quiet();
    try {
      const res = await route.POST(
        new Request("http://localhost/api/allegro/publication", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      return { status: res.status, body: await res.json() };
    } finally {
      loud();
    }
  }
  async function get(query) {
    const res = await route.GET(new Request(`http://localhost/api/allegro/publication?${query}`));
    return { status: res.status, body: await res.json() };
  }
  async function scenario(opts, fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock(opts);
    useMock(mock.origin);
    try {
      await fn(mock);
    } finally {
      await mock.close();
    }
  }
  const writes = (mock) => mock.calls.filter((c) => c.method !== "GET");
  const run = (action, ids, extra = {}) =>
    post({ accountId: env.accountId, action, offerIds: ids, dryRun: false, ...extra });

  // ---- tryb próbny ----
  for (const action of ["END", "ACTIVATE", "HARD_END", "RESTORE_STOCK"]) {
    for (const [label, v] of [["brak pola", undefined], ["null", null], ['"false"', "false"], ["0", 0], ["true", true]]) {
      await test(`${action}: dryRun=${label} → zero zapisów, dryRun w odpowiedzi`, () =>
        scenario({ offers: [{ id: A }] }, async (mock) => {
          const body = { accountId: env.accountId, action, offerIds: [A] };
          if (v !== undefined) body.dryRun = v;
          const r = await post(body);
          assert.strictEqual(r.status, 200);
          assert.strictEqual(r.body.dryRun, true);
          assert.deepStrictEqual(writes(mock), []);
        }));
    }
  }

  await test("pułap: 2001 ofert → 400 too_many_offers, zero żądań do Allegro", () =>
    scenario({ offers: [] }, async (mock) => {
      const ids = Array.from({ length: 2001 }, (_, i) => String(72000000000 + i));
      const r = await run("END", ids);
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  // ---- odczyt kontrolny ----
  await test("END: oferta zakończona → „ok” potwierdzone odczytem", () =>
    scenario({ offers: [{ id: A }] }, async (mock) => {
      const r = await run("END", [A]);
      assert.strictEqual(r.body.ok, true, JSON.stringify(r.body));
      assert.strictEqual(r.body.success, 1);
      assert.strictEqual(r.body.verification.confirmed, 1);
      assert.ok(mock.countCalls(`GET /sale/product-offers/${A}`) >= 1, "brak odczytu oferty");
      assert.match(r.body.offers[0].message, /Potwierdzone odczytem/);
    }));

  await test("END: zadanie SUCCESS, a oferta nadal ACTIVE → ROZBIEŻNOŚĆ, nie sukces", () =>
    scenario({ offers: [{ id: A, taskStatus: "SUCCESS", applyEnd: false }] }, async (mock) => {
      const r = await run("END", [A]);
      assert.strictEqual(mock.offerStatus(A), "ACTIVE");
      assert.strictEqual(r.body.ok, false);
      assert.strictEqual(r.body.success, 0);
      assert.strictEqual(r.body.pending, 1);
      assert.strictEqual(r.body.verification.mismatched, 1);
      assert.strictEqual(r.body.offers[0].status, "pending");
      assert.match(r.body.offers[0].message, /ROZBIEŻNOŚĆ/);
    }));

  await test("END: zakończenie widoczne dopiero przy 2. odczycie → kolejna runda potwierdza", () =>
    scenario({ offers: [{ id: A, endVisibleAfterReads: 2 }] }, async () => {
      const r = await run("END", [A]);
      assert.strictEqual(r.body.success, 1, JSON.stringify(r.body.offers));
    }));

  await test("END: 503 na PUT polecenia → bez potwierdzenia (nie sukces, nie błąd)", () =>
    scenario({ offers: [{ id: A }], command: { putStatus: 503 } }, async (mock) => {
      const r = await run("END", [A]);
      assert.strictEqual(mock.offerStatus(A), "ACTIVE");
      assert.strictEqual(r.body.success, 0);
      assert.strictEqual(r.body.failed, 0);
      assert.strictEqual(r.body.pending, 1);
    }));

  await test("END: odczyt oferty pada (500) → bez potwierdzenia, nigdy „ok”", () =>
    scenario({ offers: [{ id: A, readFailAfterCommand: true }] }, async () => {
      const r = await run("END", [A]);
      assert.strictEqual(r.body.success, 0);
      assert.strictEqual(r.body.pending, 1);
      assert.strictEqual(r.body.verification.unread, 1);
      assert.match(r.body.offers[0].message, /nie udało się odczytać/);
    }));

  await test("ACTIVATE: zakończona oferta wraca → potwierdzone odczytem ACTIVE", () =>
    scenario({ offers: [{ id: A, status: "ENDED" }] }, async (mock) => {
      const r = await run("ACTIVATE", [A]);
      assert.strictEqual(mock.offerStatus(A), "ACTIVE");
      assert.strictEqual(r.body.success, 1, JSON.stringify(r.body));
    }));

  await test("HARD_END: stan 0 i ENDED → ok + endConfirmed; END nieprzyjęty → endConfirmed:false", () =>
    scenario(
      {
        offers: [
          { id: A, stockAvailable: 4 },
          { id: B, stockAvailable: 2, endTaskStatus: "FAIL", applyEnd: false, taskMessage: "Oferta w trakcie zmian" },
        ],
      },
      async () => {
        const r = await run("HARD_END", [A, B]);
        const by = new Map(r.body.offers.map((o) => [o.offerId, o]));
        assert.strictEqual(by.get(A).status, "ok");
        assert.strictEqual(by.get(A).endConfirmed, true);
        assert.strictEqual(by.get(B).status, "ok", "stan wyzerowany i potwierdzony odczytem");
        assert.strictEqual(by.get(B).endConfirmed, false);
        assert.strictEqual(r.body.endUnconfirmed, 1);
      },
    ));

  // ---- partia 2: „Przywróć stany magazynowe” (K2) ----
  await test("RESTORE_STOCK: ilość potwierdzona odczytem + znacznik „przywrócono” zapisany", () =>
    scenario({ offers: [{ id: A, stockAvailable: 3 }] }, async (mock) => {
      await run("HARD_END", [A]);
      const r = await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 3);
      assert.strictEqual(r.body.success, 1, JSON.stringify(r.body.offers));
      assert.strictEqual(r.body.verification.confirmed, 1);
      assert.strictEqual(r.body.offers[0].expectedStock, 3);
      assert.match(r.body.offers[0].message, /Potwierdzone odczytem/);
      assert.deepStrictEqual(r.body.stockMark, { saved: 1, missing: 0 });
    }));

  await test("K2: stan 5 → HARD_END → przywróć → wyprzedane do 0 → HARD_END → przywróć ⇒ 0, nie 5", () =>
    scenario({ offers: [{ id: A, stockAvailable: 5 }] }, async (mock) => {
      await run("HARD_END", [A]);
      assert.strictEqual(mock.offerStock(A), 0);
      await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 5);
      mock.setOfferStatus(A, "ACTIVE");
      mock.patchOfferSpec(A, { stockAvailable: 0 }); // towar się wyprzedał
      await run("HARD_END", [A]);
      const p = await post({ accountId: env.accountId, action: "RESTORE_STOCK", offerIds: [A], dryRun: true });
      assert.strictEqual(p.body.stockPreview.offers[0].available, 0, "podgląd proponuje starą ilość");
      assert.strictEqual(p.body.stockPreview.zeroBackups, 1);
      const r = await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 0, "przywrócono nieaktualną ilość z kopii sprzed wyprzedania");
      assert.strictEqual(r.body.offers[0].expectedStock, 0);
    }));

  await test("K2: HARD_END ×2 bez przywracania → przywrócenie daje PIERWOTNY stan (zero nie jest realne)", () =>
    scenario({ offers: [{ id: A, stockAvailable: 7 }] }, async (mock) => {
      await run("HARD_END", [A]);
      await run("HARD_END", [A]);
      await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 7);
    }));

  await test("K2: przywrócono → dostawa 4 → HARD_END → HARD_END → przywróć ⇒ 4", () =>
    scenario({ offers: [{ id: A, stockAvailable: 5 }] }, async (mock) => {
      await run("HARD_END", [A]);
      await run("RESTORE_STOCK", [A]);
      mock.patchOfferSpec(A, { stockAvailable: 4 });
      await run("HARD_END", [A]);
      await run("HARD_END", [A]); // drugie czyta NASZE zero — nie może przykryć 4
      await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 4);
    }));

  await test("RESTORE_STOCK: zadanie SUCCESS, a stan bez zmian → ROZBIEŻNOŚĆ i BEZ znacznika", () =>
    scenario({ offers: [{ id: A, stockAvailable: 6 }] }, async (mock) => {
      await run("HARD_END", [A]);
      mock.patchOfferSpec(A, { applyQuantity: false });
      const r = await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 0);
      assert.strictEqual(r.body.success, 0);
      assert.strictEqual(r.body.pending, 1);
      assert.strictEqual(r.body.verification.mismatched, 1);
      assert.match(r.body.offers[0].message, /ROZBIEŻNOŚĆ.*oczekiwano stanu 6/);
      assert.deepStrictEqual(r.body.stockMark, { saved: 0, missing: 0 });
      // Bez znacznika kolejne trwałe wyłączenie nie zapisze zera jako realnego.
      mock.patchOfferSpec(A, { applyQuantity: true });
      await run("HARD_END", [A]);
      await run("RESTORE_STOCK", [A]);
      assert.strictEqual(mock.offerStock(A), 6);
    }));

  await test("RESTORE_STOCK próbnie: ilość i data kopii, bez kopii osobno, zero zapisów", () =>
    scenario({ offers: [{ id: A, stockAvailable: 2 }, { id: B, stockAvailable: 9 }] }, async (mock) => {
      const before = Date.now();
      await run("HARD_END", [A]);
      const callsBefore = writes(mock).length;
      const r = await post({ accountId: env.accountId, action: "RESTORE_STOCK", offerIds: [A, B] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.dryRun, true);
      assert.strictEqual(writes(mock).length, callsBefore);
      const p = r.body.stockPreview;
      assert.strictEqual(p.withBackup, 1);
      assert.strictEqual(p.withoutBackup, 1);
      assert.strictEqual(p.zeroBackups, 0);
      const a = p.offers.find((o) => o.offerId === A);
      assert.strictEqual(a.available, 2);
      assert.ok(a.backupAt >= before && a.backupAt <= Date.now());
      assert.strictEqual(p.offers.find((o) => o.offerId === B).available, undefined);
    }));

  // ---- podgląd „Przywróć oferty” ----
  await test("ACTIVATE próbnie: plan z odczytu (do przywrócenia / już aktywne / nieznane / stan 0), zero zapisów", () =>
    scenario(
      { offers: [{ id: A, status: "ENDED", stockAvailable: 0 }, { id: B, status: "ACTIVE" }] },
      async (mock) => {
        const r = await post({ accountId: env.accountId, action: "ACTIVATE", offerIds: [A, B, C], dryRun: true });
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(writes(mock), []);
        const p = r.body.preview;
        assert.strictEqual(p.toActivate, 1);
        assert.strictEqual(p.alreadyActive, 1);
        assert.strictEqual(p.unknown, 1);
        assert.strictEqual(p.zeroStock, 1);
        assert.strictEqual(p.offers.find((o) => o.offerId === C).plan, "unknown");
      },
    ));

  // ---- historia ----
  await test("historia: END i ACTIVATE zapisane (najnowsze pierwsze), szczegóły per oferta; tryb próbny nie zapisuje", () =>
    scenario({ offers: [{ id: A }, { id: B }] }, async () => {
      await post({ accountId: env.accountId, action: "END", offerIds: [A], dryRun: true });
      let h = await get(`accountId=${env.accountId}`);
      assert.deepStrictEqual(h.body.entries, []);
      const e = await run("END", [A, B]);
      assert.strictEqual(e.body.history.saved, true);
      await run("ACTIVATE", [A]);
      h = await get(`accountId=${env.accountId}`);
      assert.strictEqual(h.body.entries.length, 2);
      assert.strictEqual(h.body.entries[0].action, "ACTIVATE");
      assert.strictEqual(h.body.entries[1].action, "END");
      assert.strictEqual(h.body.entries[1].requested, 2);
      assert.strictEqual(h.body.entries[1].success, 2);
      const d = await get(`accountId=${env.accountId}&id=${h.body.entries[1].id}`);
      assert.strictEqual(d.body.operation.offers.length, 2);
      const bad = await get(`accountId=${env.accountId}&id=..%2F..%2Fx`);
      assert.strictEqual(bad.status, 404);
      const stranger = await get("accountId=..%2F..%2Fsettings");
      assert.strictEqual(stranger.status, 400, "historia dla niepodłączonego konta");
    }));

  // ---- czysta logika: budżet czasu ----
  await test("budżet odczytu wyczerpany → „bez potwierdzenia”, nigdy sukces", async () => {
    const result = {
      ok: true, action: "END", requested: 1, success: 1, failed: 0, pending: 0, errors: [],
      offers: [{ offerId: A, status: "ok" }],
    };
    const v = await verify.verifyPublicationResult("x", result, 0, {
      read: async (ids) => new Map(ids.map((id) => [id, { notRead: true }])),
      sleep: async () => {},
    });
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.success, 0);
    assert.strictEqual(v.pending, 1);
    assert.strictEqual(v.offers[0].status, "pending");
  });

  await test("FAIL zadania zostaje błędem — odczyt go nie „naprawia”", async () => {
    const result = {
      ok: false, action: "END", requested: 1, success: 0, failed: 1, pending: 0, errors: [],
      offers: [{ offerId: A, status: "error", message: "odrzucone" }],
    };
    const v = await verify.verifyPublicationResult("x", result, 10_000, {
      read: async (ids) => new Map(ids.map((id) => [id, { status: "ENDED" }])),
      sleep: async () => {},
    });
    assert.strictEqual(v.failed, 1);
    assert.strictEqual(v.offers[0].status, "error");
  });

  console.log(`publication-verify: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
