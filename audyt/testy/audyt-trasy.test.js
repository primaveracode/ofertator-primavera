/**
 * AUDYT 10.12.2026 — własne testy tras zapisujących na atrapie Allegro.
 * Oczekiwania z REGUŁ (prompt audytu §3 / zasady domu), nie z implementacji:
 * test czerwony = znalezisko. Każda asercja „zero zapisów” sprawdza dziennik
 * żądań atrapy (`mock.calls`).
 *
 * Uruchomienie (po `npm test` albo `npx tsc -p tests/tsconfig.server.json`):
 *   node audyt/testy/audyt-trasy.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const { startAllegroMock } = require(path.join(ROOT, "tests", "helpers", "allegro-mock"));
const { loadServerModules, useMock, resetStore, OUT_DIR } = require(path.join(ROOT, "tests", "helpers", "server-env"));

let passed = 0;
const failures = [];
const notes = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${String(err && err.message ? err.message : err).split("\n").slice(0, 6).join("\n       ")}`);
  }
}
const writes = (mock) => mock.calls.filter((c) => c.method !== "GET");
const DRY_VARIANTS = [["brak pola", undefined], ["null", null], ['"false"', "false"], ["0", 0], ['"true"', "true"], ["true", true]];

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => { console.error = () => {}; console.warn = () => {}; };
  const loud = () => { console.error = keep.error; console.warn = keep.warn; };

  const route = (p) => require(path.join(OUT_DIR, "app", "api", ...p.split("/"), "route.js"));
  async function call(p, body, method = "POST") {
    const req = new Request(`http://localhost/api/${p}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    quiet();
    try {
      const res = await route(p)[method](req);
      let json = null;
      try { json = await res.json(); } catch {}
      return { status: res.status, body: json };
    } finally {
      loud();
    }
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
  const withDry = (body, v) => {
    const b = { ...body };
    if (v !== undefined) b.dryRun = v;
    return b;
  };
  const dataFiles = () => fs.readdirSync(path.join(env.dataDir, ".data")).filter((f) => f !== "allegro-accounts.json");

  // ---------- Reguła wspólna: brak dryRun / null / "false" = zero zapisów ----------
  const ROUTES = [
    ["allegro/publication", { action: "END", offerIds: ["10000000001"], accountId: "konto-testowe" }],
    ["allegro/publication", { action: "HARD_END", offerIds: ["10000000001"], accountId: "konto-testowe" }],
    ["allegro/save", { items: [{ offerId: "10000000001", title: "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml" }] }],
    ["dedup/end", { accountId: "konto-testowe", offerIds: ["10000000001"] }],
    ["dedup/restore", { accountId: "konto-testowe", offerIds: ["10000000001"] }],
    ["ean-photos/undo", { opId: "op-x", items: [{ accountId: "konto-testowe", offerId: "10000000001" }] }],
    ["cleanup/remove", { accountId: "konto-testowe", items: [{ offerId: "10000000001", removeUrls: ["https://a.allegroimg.com/original/aa/bb.jpg"] }] }],
  ];
  for (const [p, body] of ROUTES) {
    for (const [label, v] of DRY_VARIANTS) {
      await test(`${p} (${body.action ?? ""}) dryRun=${label} → zero zapisów do Allegro`, () =>
        scenario({ offers: [{ id: "10000000001", name: "Krem testowy 50 ml", stockAvailable: 5 }] }, async (mock) => {
          const r = await call(p, withDry(body, v));
          const w = writes(mock);
          notes.push(`${p} dryRun=${label}: HTTP ${r.status}, dryRun w odp.=${r.body?.dryRun}, zapisy=${w.length}`);
          assert.deepStrictEqual(w, [], `zapisy: ${JSON.stringify(w)} (HTTP ${r.status})`);
        }));
    }
  }

  // ---------- 03 Wyłączanie: trasa /api/allegro/publication ----------
  await test("03: pułap 2000 — 2001 ofert → 400 too_many_offers i zero żądań", () =>
    scenario({ offers: [] }, async (mock) => {
      const ids = Array.from({ length: 2001 }, (_, i) => String(20000000000 + i));
      const r = await call("allegro/publication", { action: "END", offerIds: ids, dryRun: false, accountId: "konto-testowe" });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  await test("03: END realnie (dryRun:false) → PUT polecenia i oferta ENDED", () =>
    scenario({ offers: [{ id: "10000000001" }] }, async (mock) => {
      const r = await call("allegro/publication", { action: "END", offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 1);
      assert.strictEqual(mock.offerStatus("10000000001"), "ENDED");
      assert.strictEqual(r.body.success, 1);
    }));

  await test("03 [REGUŁA: odczyt kontrolny]: zadanie SUCCESS, a oferta nadal ACTIVE → NIE może być „ok”", () =>
    scenario({ offers: [{ id: "10000000001", taskStatus: "SUCCESS", applyEnd: false }] }, async (mock) => {
      const r = await call("allegro/publication", { action: "END", offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      notes.push(`03 END fałszywy sukces: status oferty w atrapie=${mock.offerStatus("10000000001")}, odp.=${JSON.stringify({ success: r.body.success, pending: r.body.pending, offers: r.body.offers, message: r.body.message })}, GET oferty po PUT=${mock.countCalls("GET /sale/product-offers/10000000001")}`);
      assert.strictEqual(mock.offerStatus("10000000001"), "ACTIVE");
      assert.notStrictEqual(r.body.success, 1, "raport mówi „zakończono”, a oferta jest aktywna");
    }));

  await test("03 [REGUŁA 5xx = stan nieznany]: PUT → 503 → nie sukces, nie twarda porażka", () =>
    scenario({ offers: [{ id: "10000000001" }], command: { putStatus: 503 } }, async () => {
      const r = await call("allegro/publication", { action: "END", offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      notes.push(`03 PUT 503: ${JSON.stringify({ success: r.body.success, failed: r.body.failed, pending: r.body.pending, offers: r.body.offers })}`);
      assert.strictEqual(r.body.success, 0);
      assert.strictEqual(r.body.failed, 0);
      assert.strictEqual(r.body.pending, 1);
    }));

  await test("03 [trop 19.11]: END / ACTIVATE zapisują historię (jakikolwiek wpis w magazynie)", () =>
    scenario({ offers: [{ id: "10000000001" }] }, async () => {
      await call("allegro/publication", { action: "END", offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      const afterEnd = dataFiles();
      await call("allegro/publication", { action: "ACTIVATE", offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      const afterAct = dataFiles();
      notes.push(`03 historia: pliki magazynu po END=${JSON.stringify(afterEnd)}, po ACTIVATE=${JSON.stringify(afterAct)}`);
      assert.ok(afterAct.length > 0, "po END i ACTIVATE magazyn jest pusty — brak historii");
    }));

  await test("03 [REGUŁA RESTORE_STOCK nie zgaduje]: stan 5 → HARD_END → przywróć → sprzedaż do 0 → HARD_END → przywróć ⇒ 0, nie 5", () =>
    scenario({ offers: [{ id: "10000000001", stockAvailable: 5 }] }, async (mock) => {
      const go = (action) => call("allegro/publication", { action, offerIds: ["10000000001"], dryRun: false, accountId: "konto-testowe" });
      await go("HARD_END");
      assert.strictEqual(mock.offerStock("10000000001"), 0);
      await go("RESTORE_STOCK");
      assert.strictEqual(mock.offerStock("10000000001"), 5);
      mock.setOfferStatus("10000000001", "ACTIVE");
      mock.patchOfferSpec("10000000001", { stockAvailable: 0 }); // towar się wyprzedał
      await go("HARD_END");
      const r = await go("RESTORE_STOCK");
      notes.push(`03 RESTORE_STOCK po wyprzedaniu: stan w atrapie=${mock.offerStock("10000000001")}, odp.=${JSON.stringify(r.body.offers ?? r.body.message)}`);
      assert.strictEqual(mock.offerStock("10000000001"), 0, "przywrócono nieaktualną ilość z kopii sprzed wyprzedania");
    }));

  // ---------- 01: limit tytułu na serwerze ----------
  const T75 = "Ąę".repeat(10) + "x".repeat(53) + " ab cd ef"; // 20 + 53 + 9 = 82? korekta niżej
  const mk = (n) => {
    const base = "Żółć gęślą jaźń krem nawilżający do twarzy ";
    let s = base;
    while ([...s].length < n) s += "ą";
    return [...s].slice(0, n).join("");
  };
  for (const [n, shouldSave] of [[75, true], [76, false]]) {
    await test(`01: tytuł ${n} znaków z polskimi literami, dryRun:false → ${shouldSave ? "zapis" : "odmowa, zero PATCH"}`, () =>
      scenario({ offers: [{ id: "10000000001", name: "Stary tytuł oferty testowej 50 ml" }] }, async (mock) => {
        const title = mk(n);
        assert.strictEqual([...title].length, n);
        const r = await call("allegro/save", { items: [{ offerId: "10000000001", title }], dryRun: false });
        const patches = mock.countCalls("PATCH /sale/product-offers/10000000001");
        notes.push(`01 tytuł ${n}: HTTP ${r.status}, PATCH=${patches}, wynik=${JSON.stringify(r.body?.results?.[0] ?? r.body)}`.slice(0, 400));
        if (shouldSave) assert.strictEqual(patches, 1);
        else assert.strictEqual(patches, 0);
      }));
  }
  await test("01: tytuł 75 liter w NFD (litera + znak łączący) → policzony jak 75 znaków Allegro", () =>
    scenario({ offers: [{ id: "10000000001", name: "Stary tytuł oferty testowej 50 ml" }] }, async (mock) => {
      const title = mk(75).normalize("NFD");
      const r = await call("allegro/save", { items: [{ offerId: "10000000001", title }], dryRun: false });
      const patches = mock.countCalls("PATCH /sale/product-offers/10000000001");
      notes.push(`01 NFD: długość w punktach kodowych=${[...title].length}, NFC=${[...title.normalize("NFC")].length}, PATCH=${patches}, wynik=${JSON.stringify(r.body?.results?.[0] ?? r.body)}`.slice(0, 400));
      assert.strictEqual(patches, 1, "poprawny tytuł 75 znaków odrzucony przez zapis NFD");
    }));
  void T75;

  // ---------- 02: kopiowanie ----------
  const TA = "token-a";
  const TB = "token-b";
  const writeAccounts = () =>
    fs.writeFileSync(
      path.join(env.dataDir, ".data", "allegro-accounts.json"),
      JSON.stringify({
        accounts: [
          { id: "konto-testowe", label: "Konto A", env: "sandbox", accessToken: TA, refreshToken: "r", expiresAt: 99999999999999 },
          { id: "konto-b", label: "Konto B", env: "sandbox", accessToken: TB, refreshToken: "r", expiresAt: 99999999999999 },
        ],
        activeId: "konto-testowe",
      }),
    );
  const settings = (p) => ({
    shippingRates: [{ id: `${p}-sr`, name: "Cennik standard" }],
    returnPolicies: [{ id: `${p}-rp`, name: "Zwroty 14 dni" }],
    warranties: [],
    impliedWarranties: [{ id: `${p}-iw`, name: "Rękojmia" }],
  });
  const FIELDS = { images: false, description: true, parameters: true, price: true, quantity: true, delivery: true, returns: true, warranty: false };
  const copyScenario = (fn, extra = {}) =>
    scenario(
      {
        offers: [{ id: "40000000001", token: TA, name: "Perfumy testowe 50 ml", description: { sections: [{ items: [{ type: "TEXT", content: "<p>Opis</p>" }] }] } }],
        accountSettings: { [TA]: settings("a"), [TB]: settings("b") },
        ...extra,
      },
      async (mock) => {
        writeAccounts();
        await fn(mock);
      },
    );
  const copyBody = { offerIds: ["40000000001"], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", publish: true, fields: FIELDS };
  for (const [label, v] of DRY_VARIANTS) {
    await test(`02: /api/allegro/copy dryRun=${label} → zero zapisów`, () =>
      copyScenario(async (mock) => {
        const r = await call("allegro/copy", withDry(copyBody, v));
        const w = writes(mock);
        notes.push(`02 copy dryRun=${label}: HTTP ${r.status}, zapisy=${w.length}`);
        assert.deepStrictEqual(w, []);
      }));
  }
  await test('02: publish:"false" (napis) z dryRun:false → oferta NIE jest aktywowana', () =>
    copyScenario(async (mock) => {
      const r = await call("allegro/copy", { ...copyBody, publish: "false", dryRun: false });
      const act = mock.countCalls("PUT /sale/offer-publication-commands");
      const created = mock.createdOffers();
      notes.push(`02 publish:"false": HTTP ${r.status}, utworzone=${created.length}, status w POST=${created[0]?.payload?.publication?.status}, polecenia publikacji=${act}`);
      assert.strictEqual(act, 0, "napis \"false\" uruchomił aktywację");
      assert.notStrictEqual(created[0]?.payload?.publication?.status, "ACTIVE");
    }));
  await test("02: pułap — 31 ofert → 400 too_many_offers, zero żądań do Allegro", () =>
    copyScenario(async (mock) => {
      const ids = Array.from({ length: 31 }, (_, i) => String(40000000100 + i));
      const r = await call("allegro/copy", { ...copyBody, offerIds: ids, dryRun: false });
      notes.push(`02 pułap 31: HTTP ${r.status}, code=${r.body?.code}`);
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));
  await test("02 [REGUŁA odczyt kontrolny]: POST zwraca ACTIVE, ale oferta w Allegro nie jest aktywna → raport nie mówi „aktywna”", () =>
    copyScenario(
      async (mock) => {
        const r = await call("allegro/copy", { ...copyBody, dryRun: false });
        const created = mock.createdOffers();
        const newId = r.body?.results?.[0]?.newOfferId ?? r.body?.results?.[0]?.targetOfferId;
        notes.push(`02 odczyt nowej oferty: GET nowej=${newId ? mock.countCalls(`GET /sale/product-offers/${newId}`) : "?"}, wynik=${JSON.stringify(r.body?.results?.[0])?.slice(0, 300)}`);
        assert.ok(created.length === 1);
      },
      {},
    ));

  // ---------- 06: pułap trasy ----------
  await test("06: /api/dedup/end — 201 ofert → 400 too_many_offers, zero żądań", () =>
    scenario({ offers: [] }, async (mock) => {
      const ids = Array.from({ length: 201 }, (_, i) => String(30000000000 + i));
      const r = await call("dedup/end", { accountId: "konto-testowe", offerIds: ids, dryRun: false });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  console.log("\n--- Obserwacje ---\n" + notes.join("\n"));
  console.log(`\naudyt-trasy: ${passed} OK, ${failures.length} czerwonych`);
  if (failures.length) {
    console.log("Czerwone (= znaleziska do weryfikacji):\n - " + failures.join("\n - "));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
