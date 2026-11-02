/*
 * „Oferty z wznawianiem" na ATRAPIE API Allegro: pole wznawiania w indeksie
 * (`lib/ean-index-sync.ts`), dosprawdzanie starych wierszy (`checkRepublish`)
 * i wyszukiwanie na wszystkich kontach (`lib/republish-search.ts`, trasa
 * `GET /api/republish/search`). Trzy konta: dwa działające, jedno z unieważnionym
 * tokenem (401) — jego błąd ma być przy nim, a pozostałe konta mają dać wynik.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/republish-search.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed.push(name);
    console.error(`  ✗ ${name}\n    ${err && err.message ? err.message : err}`);
  }
}

const T1 = "test-token";
const T2 = "token-2";
const BAD = "bad-token";

function offers() {
  return [
    { id: "201", token: T1, name: "Perfumy A", republish: true, stockAvailable: 3 },
    { id: "202", token: T1, name: "Krem bez wznawiania", republish: false },
    { id: "203", token: T1, name: "Szkic ze wznawianiem", status: "INACTIVE", republish: true, stockAvailable: 0 },
    { id: "204", token: T1, name: "Bez pola", republish: null },
    { id: "205", token: T1, name: "Zakończona", status: "ENDED", republish: true },
    { id: "301", token: T2, name: "Tusz B", republish: true, stockAvailable: 12 },
    { id: "302", token: T2, name: "Puder B", republish: false },
    { id: "401", token: BAD, name: "Na wygasłym koncie", republish: true },
  ];
}

// Logi kroków i wyszukiwania zaśmiecałyby wynik testów.
const origLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && (a[0].startsWith("[ean-index]") || a[0].startsWith("[republish]"))) return;
  origLog(...a);
};

(async () => {
  const mock = await startAllegroMock({
    offers: offers(),
    listFiltersAndPages: true,
    unauthorizedTokens: [BAD],
  });
  const env = loadServerModules({ apiOrigin: mock.origin });
  const account = (id, label, accessToken) => ({
    id,
    label,
    env: "sandbox",
    accessToken,
    refreshToken: `r-${id}`,
    expiresAt: 99999999999999,
  });
  fs.writeFileSync(
    path.join(env.dataDir, ".data", "allegro-accounts.json"),
    JSON.stringify({
      accounts: [account(env.accountId, "Sklep B", T1), account("konto-2", "Sklep A", T2), account("konto-zle", "Wygasłe", BAD)],
      activeId: env.accountId,
    }),
    "utf8",
  );
  const sync = require(path.join(OUT_DIR, "lib", "ean-index-sync.js"));
  const store = require(path.join(OUT_DIR, "lib", "ean-index-store.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const search = require(path.join(OUT_DIR, "lib", "republish-search.js"));
  const route = require(path.join(OUT_DIR, "app", "api", "republish", "search", "route.js"));
  const A1 = env.accountId;
  const A2 = "konto-2";

  async function runUntilDone(acc, opts = {}, max = 20) {
    let r;
    for (let i = 0; i < max; i++) {
      r = await sync.syncAccountStep(acc, { budgetMs: 30_000, ...opts });
      opts = { ...opts, restart: false, checkRepublish: false };
      if (r.done && r.queue === 0) return r;
    }
    return r;
  }
  const byAcc = (res, id) => res.accounts.find((a) => a.accountId === id);

  console.log("Oferty z wznawianiem — atrapa Allegro");

  await test("1. budowa indeksu zapisuje wznawianie w wierszach (true / false / null)", async () => {
    await runUntilDone(A1);
    await runUntilDone(A2);
    const rows = await store.readAccountRows(A1);
    assert.strictEqual(rows.get("201").rp, true);
    assert.strictEqual(rows.get("202").rp, false);
    assert.strictEqual(rows.get("203").rp, true);
    assert.strictEqual(rows.get("204").rp, null);
    assert.strictEqual(rows.has("205"), false, "zakończone nie są w indeksie");
  });

  await test("2. wyszukiwanie: tylko oferty z wznawianiem, dane na żywo, błąd tokenu przy koncie", async () => {
    const res = await search.searchRepublishOffers(30_000);
    const ids = res.offers.map((o) => `${o.accountId}:${o.id}`).sort();
    assert.deepStrictEqual(ids, [`${A1}:201`, `${A1}:203`, `${A2}:301`].sort());
    const o201 = res.offers.find((o) => o.id === "201");
    assert.deepStrictEqual(
      { title: o201.title, status: o201.status, stock: o201.stock, live: o201.live, label: o201.accountLabel },
      { title: "Perfumy A", status: "ACTIVE", stock: 3, live: true, label: "Sklep B" },
    );
    assert.strictEqual(res.offers.find((o) => o.id === "203").stock, 0, "zero sztuk to 0, nie brak danych");
    assert.strictEqual(res.offers.find((o) => o.id === "203").status, "INACTIVE");
    assert.strictEqual(res.offers.find((o) => o.id === "301").stock, 12);

    const s1 = byAcc(res, A1);
    assert.deepStrictEqual(
      { found: s1.found, indexed: s1.indexed, unchecked: s1.unchecked, unknown: s1.unknown, listTotal: s1.listTotal, error: s1.error, built: s1.indexBuilt },
      { found: 2, indexed: 4, unchecked: 0, unknown: 1, listTotal: 4, error: undefined, built: true },
    );
    const bad = byAcc(res, "konto-zle");
    assert.ok(bad.error && /zaloguj/i.test(bad.error), `błąd tokenu przy koncie: ${bad.error}`);
    assert.strictEqual(bad.found, 0);
    assert.strictEqual(bad.indexBuilt, false);
  });

  await test("3. stare wiersze (sprzed pola) → niesprawdzone; checkRepublish dosprawdza tylko je", async () => {
    // Wiersze sprzed zmiany: bez `rp` i z odciskiem policzonym bez tego pola.
    for (let k = 0; k < 64; k++) {
      const key = `ean-idx.b.${A1}.${k}`;
      const b = await storage.readJson(key);
      if (!b) continue;
      for (const r of Object.values(b.rows)) {
        delete r.rp;
        r.h = "stary-odcisk";
      }
      await storage.writeJson(key, b);
    }
    let res = await search.searchRepublishOffers(30_000);
    assert.strictEqual(byAcc(res, A1).unchecked, 4);
    assert.strictEqual(byAcc(res, A1).found, 0, "niesprawdzone nie są ani „z wznawianiem”, ani „bez”");

    const before = mock.countCalls("GET /sale/product-offers/");
    const first = await sync.syncAccountStep(A1, { budgetMs: 30_000, checkRepublish: true });
    assert.strictEqual(first.unchecked, 4);
    const r = first.done ? first : await runUntilDone(A1);
    assert.strictEqual(r.done, true);
    const read = mock.countCalls("GET /sale/product-offers/") - before;
    assert.strictEqual(read, 4, `odczytano ${read} ofert`);

    res = await search.searchRepublishOffers(30_000);
    assert.strictEqual(byAcc(res, A1).unchecked, 0);
    assert.strictEqual(byAcc(res, A1).found, 2);

    // Wszystko sprawdzone — flaga nie dokłada żadnego odczytu.
    const again = mock.countCalls("GET /sale/product-offers/");
    const r2 = await sync.syncAccountStep(A1, { budgetMs: 30_000, checkRepublish: true });
    assert.strictEqual(r2.unchecked, 0);
    assert.strictEqual(mock.countCalls("GET /sale/product-offers/"), again);
  });

  await test("4. zmiana wznawiania wyłapana zdarzeniem OFFER_CHANGED", async () => {
    mock.setOfferRepublish("202", true);
    mock.pushEvent("OFFER_CHANGED", "202");
    await runUntilDone(A1);
    const res = await search.searchRepublishOffers(30_000);
    assert.ok(res.offers.some((o) => o.id === "202"));
  });

  await test("5. brak czasu na odczyt na żywo → wiersze z indeksu, liczba sztuk nieznana, policzone", async () => {
    const res = await search.searchRepublishOffers(-1);
    const o = res.offers.find((x) => x.id === "201");
    assert.strictEqual(o.live, false);
    assert.strictEqual(o.stock, null);
    assert.strictEqual(o.title, "Perfumy A");
    assert.strictEqual(byAcc(res, A1).notLive, byAcc(res, A1).found);
  });

  await test("6. trasa GET /api/republish/search: 200 i zero zapisów do Allegro", async () => {
    const res = await route.GET();
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.offers) && Array.isArray(body.accounts));
    assert.strictEqual(body.accounts.length, 3);
    const writes = mock.calls.filter((c) => c.method !== "GET");
    assert.deepStrictEqual(writes, [], "funkcja tylko do odczytu");
  });

  mock.close && (await mock.close());
  console.log(`\nOferty z wznawianiem (atrapa): ${passed} OK, ${failed.length} błędów`);
  if (failed.length) process.exit(1);
  process.exit(0);
})();
