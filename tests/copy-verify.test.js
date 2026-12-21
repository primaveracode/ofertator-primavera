/**
 * 02 KOPIOWANIE — odczyt kontrolny nowej oferty (audyt 10.12.2026, W8).
 *
 * Pilnuje, że status kopii w raporcie pochodzi z odczytu nowej oferty z konta docelowego:
 *  - „aktywna” tylko, gdy odczyt pokazuje ACTIVE (link do oferty tylko wtedy),
 *  - Allegro zgłasza „aktywna”, a odczyt pokazuje szkic → ROZBIEŻNOŚĆ, nie „aktywna”,
 *  - odczyt nieudany / bez czasu → „UNKNOWN” (bez potwierdzenia), oferta zostaje z numerem,
 *  - tryb próbny nie czyta niczego.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/copy-verify.test.js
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

const TA = "token-a";
const TB = "token-b";
const SRC = "40000000001";
const NEW_ID = "90000000001";
const FIELDS = { images: false, description: false, parameters: true, price: true, quantity: true, delivery: false, returns: false, warranty: false };

const item = (extra = {}) => ({
  offerId: SRC,
  ok: true,
  status: "ACTIVE",
  newOfferId: NEW_ID,
  copied: [],
  skipped: [],
  warnings: [],
  editUrl: `https://allegro.pl/oferta/${NEW_ID}`,
  ...extra,
});

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { applyCopyRead, verifyCopyResults } = require(path.join(OUT_DIR, "lib", "copy-verify.js"));
  const copyRoute = require(path.join(OUT_DIR, "app", "api", "allegro", "copy", "route.js"));

  // ---------- czysta logika ----------
  await test("zgłoszone ACTIVE + odczyt ACTIVE → potwierdzone, link zostaje", () => {
    const { item: r, outcome } = applyCopyRead(item(), { status: "ACTIVE" });
    assert.strictEqual(outcome, "confirmed");
    assert.strictEqual(r.status, "ACTIVE");
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.editUrl, `https://allegro.pl/oferta/${NEW_ID}`);
    assert.deepStrictEqual(r.warnings, []);
  });

  await test("zgłoszone ACTIVE + odczyt INACTIVE → ROZBIEŻNOŚĆ, status z odczytu, bez linku", () => {
    const { item: r, outcome } = applyCopyRead(item(), { status: "INACTIVE" });
    assert.strictEqual(outcome, "mismatched");
    assert.strictEqual(r.status, "INACTIVE");
    assert.strictEqual(r.ok, true, "oferta powstała — zostaje w raporcie jako utworzona");
    assert.strictEqual(r.editUrl, undefined);
    assert.ok(r.warnings.some((w) => w.startsWith("ROZBIEŻNOŚĆ") && w.includes(NEW_ID)), r.warnings.join(" | "));
  });

  await test("odczyt nieudany → UNKNOWN (bez potwierdzenia), numer oferty zostaje", () => {
    const { item: r, outcome } = applyCopyRead(item(), { error: "HTTP 500" });
    assert.strictEqual(outcome, "unread");
    assert.strictEqual(r.status, "UNKNOWN");
    assert.strictEqual(r.verified, false);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.newOfferId, NEW_ID);
    assert.strictEqual(r.editUrl, undefined);
    assert.ok(r.warnings.some((w) => /odczyt kontrolny się nie udał \(HTTP 500\)/.test(w)), r.warnings.join(" | "));
  });

  await test("zgłoszone ACTIVATING + odczyt ACTIVE → ACTIVE, nieaktualne ostrzeżenie o aktywacji znika", () => {
    const pending = "Aktywacja zlecona, ale Allegro jeszcze jej nie potwierdziło — sprawdź ofertę za chwilę.";
    const { item: r } = applyCopyRead(item({ status: "ACTIVATING", editUrl: undefined, warnings: [pending] }), { status: "ACTIVE" });
    assert.strictEqual(r.status, "ACTIVE");
    assert.ok(!r.warnings.includes(pending));
    assert.strictEqual(r.editUrl, `https://allegro.pl/oferta/${NEW_ID}`);
  });

  await test("błąd i „nie wiadomo, czy powstała” zostają bez zmian (nie ma czego czytać)", () => {
    const err = item({ ok: false, status: "error", newOfferId: undefined, editUrl: undefined });
    const unsure = item({ ok: false, status: "uncertain", newOfferId: undefined, editUrl: undefined });
    assert.strictEqual(applyCopyRead(err, undefined).item, err);
    assert.strictEqual(applyCopyRead(unsure, { status: "ACTIVE" }).item, unsure);
  });

  await test("kolejna runda odczytu, gdy oferta jeszcze się aktywuje", async () => {
    const rounds = [{ status: "ACTIVATING" }, { status: "ACTIVE" }];
    const sleeps = [];
    const { results, verification } = await verifyCopyResults("konto-b", [item()], 60_000, {
      read: async (ids) => new Map(ids.map((id) => [id, rounds.shift() ?? { status: "ACTIVE" }])),
      sleep: async (ms) => void sleeps.push(ms),
    });
    assert.strictEqual(results[0].status, "ACTIVE");
    assert.deepStrictEqual(sleeps, [2000]);
    assert.deepStrictEqual(verification, { read: 1, active: 1, mismatched: 0, unread: 0 });
  });

  await test("brak czasu na odczyt → zero odczytów, „bez potwierdzenia”, nigdy „aktywna”", async () => {
    let reads = 0;
    const { results, verification } = await verifyCopyResults("konto-b", [item()], 0, {
      read: async () => {
        reads++;
        return new Map();
      },
      sleep: async () => {},
    });
    assert.strictEqual(reads, 0);
    assert.strictEqual(results[0].status, "UNKNOWN");
    assert.ok(results[0].warnings.some((w) => /nie zdążył się wykonać/.test(w)), results[0].warnings.join(" | "));
    assert.deepStrictEqual(verification, { read: 0, active: 0, mismatched: 0, unread: 1 });
  });

  // ---------- trasa na atrapie Allegro ----------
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
  const keep = { error: console.error, warn: console.warn };
  async function scenario(options, fn) {
    resetStore(env.dataDir);
    writeAccounts();
    const mock = await startAllegroMock({
      offers: [{ id: SRC, token: TA, name: "Perfumy testowe 50 ml", stockAvailable: 5 }],
      ...options,
    });
    useMock(mock.origin);
    console.error = () => {};
    console.warn = () => {};
    try {
      await fn(mock);
    } finally {
      console.error = keep.error;
      console.warn = keep.warn;
      await mock.close();
    }
  }
  const call = (body) =>
    copyRoute
      .POST(
        new Request("http://localhost/api/allegro/copy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ offerIds: [SRC], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", fields: FIELDS, ...body }),
        }),
      )
      .then(async (res) => ({ status: res.status, body: await res.json() }));
  const reads = (mock) => mock.countCalls(`GET /sale/product-offers/${NEW_ID}`);

  await test("trasa: kopia aktywowana → odczyt nowej oferty potwierdza ACTIVE", () =>
    scenario({}, async (mock) => {
      const { status, body } = await call({ publish: true, dryRun: false });
      assert.strictEqual(status, 200);
      const r = body.results[0];
      assert.strictEqual(r.newOfferId, NEW_ID);
      assert.ok(reads(mock) >= 1, "brak odczytu nowej oferty");
      assert.strictEqual(r.status, "ACTIVE");
      assert.strictEqual(r.verified, true);
      assert.deepStrictEqual(body.verification, { read: 1, active: 1, mismatched: 0, unread: 0 });
    }));

  await test("trasa: POST zgłasza ACTIVE, a oferta jest szkicem → ROZBIEŻNOŚĆ, nie „aktywna”", () =>
    scenario({ createdStatus: "ACTIVE" }, async (mock) => {
      const { body } = await call({ publish: true, dryRun: false });
      const r = body.results[0];
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0, "POST zgłosił ACTIVE — bez aktywacji");
      assert.ok(reads(mock) >= 1);
      assert.strictEqual(r.status, "INACTIVE");
      assert.strictEqual(r.editUrl, undefined);
      assert.ok(r.warnings.some((w) => w.startsWith("ROZBIEŻNOŚĆ")), r.warnings.join(" | "));
      assert.strictEqual(body.verification.mismatched, 1);
    }));

  await test("trasa: tryb próbny → zero odczytów, bez podsumowania odczytu", () =>
    scenario({}, async (mock) => {
      const { body } = await call({ publish: true, dryRun: true });
      assert.strictEqual(body.results[0].status, "dry-run");
      assert.strictEqual(mock.countCalls("GET /sale/product-offers/9"), 0);
      assert.strictEqual(body.verification, undefined);
    }));

  console.log(`\ncopy-verify: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
