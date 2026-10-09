/*
 * Wyszukiwanie w indeksie EAN na ATRAPIE API Allegro z DWOMA kontami
 * (`lib/ean-index-search.ts`, trasy `ean-index/{lookup,search,refresh}`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/ean-index-search.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

const H = "https://a.allegroimg.com";
const EAN_A = "5901571043661";
const EAN_B = "5900000000008";
const TA = "test-token"; // konto A (z server-env)
const TB = "token-b";

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed.push(name);
    console.error(`  ✗ ${name}\n    ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n    ") : err}`);
  }
}

const img = (a, b) => [`${H}/original/${a}/${b}`];
const offers = [
  { id: "20100000001", token: TA, name: "Essence Poutline 05 Nude kredka", ean: EAN_A, productId: "P1", images: img("aa", "01") },
  { id: "20100000002", token: TA, name: "Essence Poutline 08 Red kredka", ean: EAN_B, productId: "P2", images: img("bb", "02") },
  { id: "20100000003", token: TA, name: "Essence Poutline bez kodu", productId: "P9", externalId: "SKU-77", images: img("cc", "03") },
  { id: "30100000001", token: TB, name: "ESSENCE Poutline 05 Nude", ean: EAN_A, productId: "P1", images: img("aa", "01") },
  { id: "30100000002", token: TB, name: "Essence Poutline 05 stare zdjęcie", ean: EAN_A, productId: "P1", images: img("dd", "04") },
  { id: "30100000003", token: TB, name: "Essence Poutline kredka (bez EAN)", productId: "P9", images: img("ee", "05") },
  { id: "30100000004", token: TB, name: "Essence Poutline 05 zakończona", ean: EAN_A, status: "ENDED", images: img("ff", "06") },
  { id: "30100000005", token: TB, name: "Kredka sygnatura", externalId: " sku-77 ", images: img("ab", "07") },
  { id: "30100000006", token: TB, name: "Wibo Lip Sensation", ean: "5900000000015", images: img("ac", "08") },
  { id: "40000000001", token: "obce-konto", name: "Cudza oferta", ean: EAN_A, images: img("ad", "09") },
];

(async () => {
  const mock = await startAllegroMock({ offers, listFiltersAndPages: true });
  const env = loadServerModules({ apiOrigin: mock.origin });
  // Drugie konto — w atrapie rozpoznawane po tokenie.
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
  const sync = require(path.join(OUT_DIR, "lib", "ean-index-sync.js"));
  const store = require(path.join(OUT_DIR, "lib", "ean-index-store.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const search = require(path.join(OUT_DIR, "lib", "ean-index-search.js"));
  const lookupRoute = require(path.join(OUT_DIR, "app", "api", "ean-index", "lookup", "route.js"));
  const searchRoute = require(path.join(OUT_DIR, "app", "api", "ean-index", "search", "route.js"));
  const refreshRoute = require(path.join(OUT_DIR, "app", "api", "ean-index", "refresh", "route.js"));

  const post = (route, url, body) =>
    route.POST(new Request(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body) }));
  const get = (route, url) => {
    const req = new Request(`http://localhost${url}`);
    req.nextUrl = new URL(req.url); // NextRequest — w trasie czytamy tylko searchParams
    return route.GET(req);
  };

  console.log("Indeks EAN — wyszukiwanie (2 konta, atrapa)");

  await test("0. budowa indeksu obu kont (każde widzi tylko swoje oferty)", async () => {
    for (const acc of ["konto-testowe", "konto-b"]) {
      for (let i = 0; i < 10; i++) {
        const r = await sync.syncAccountStep(acc, { budgetMs: 30_000 });
        if (r.done) break;
      }
    }
    const a = await store.readAccountRows("konto-testowe");
    const b = await store.readAccountRows("konto-b");
    assert.deepStrictEqual([...a.keys()].sort(), ["20100000001", "20100000002", "20100000003"]);
    assert.strictEqual(b.size, 5); // bez zakończonej 30100000004
  });

  await test("1. link do oferty konta B → wszystkie oferty z tym EAN-em na obu kontach, źródło świeże", async () => {
    const before = mock.calls.filter((c) => c.path === "/sale/product-offers/30100000001").length;
    const res = await post(lookupRoute, "/api/ean-index/lookup", { query: "https://allegro.pl/oferta/essence-poutline-05-nude-30100000001?bi_s=ads" });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.source.accountLabel, "Konto B");
    assert.strictEqual(body.source.ean, EAN_A);
    assert.strictEqual(body.matchBy, "ean");
    assert.deepStrictEqual(body.same.map((o) => `${o.accountLabel}:${o.id}`), [
      "Konto B:30100000001", // źródło pierwsze
      "Konto A:20100000001",
      "Konto B:30100000002",
    ]);
    // Zestawy zdjęć: 2 oferty ze zdjęciem aa/01, jedna ze starym dd/04.
    assert.deepStrictEqual(body.sets.map((s) => s.count), [2, 1]);
    assert.deepStrictEqual(body.probable.map((o) => `${o.id}:${o.reason}`), []);
    // Właściciel znany z indeksu → jeden odczyt, bez prób na koncie A.
    const after = mock.calls.filter((c) => c.path === "/sale/product-offers/30100000001").length;
    assert.strictEqual(after - before, 1);
    assert.strictEqual(body.coverage.built, 2);
  });

  await test("2. nowa oferta spoza indeksu → odnaleziona na właściwym koncie i dopisana do indeksu", async () => {
    mock.putOffer({ id: "30100000009", token: TB, name: "Essence Poutline 05 nowa", ean: EAN_A, productId: "P1", images: img("aa", "01") });
    const res = await post(lookupRoute, "/api/ean-index/lookup", { query: "30100000009" });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.source.accountId, "konto-b");
    assert.strictEqual(body.same.length, 4);
    const b = await store.readAccountRows("konto-b");
    assert.ok(b.has("30100000009"), "indeks dogonił świeży odczyt");
    // Rekord pełny też jest (lista zdjęć).
    const [rec] = await store.readIndexRecords([{ accountId: "konto-b", offerId: "30100000009" }]);
    assert.deepStrictEqual(rec.imgs, img("aa", "01"));
  });

  await test("3. oferta zakończona → wynik z jej EAN-em, ale do indeksu nie trafia", async () => {
    const body = await (await post(lookupRoute, "/api/ean-index/lookup", { query: "30100000004" })).json();
    assert.strictEqual(body.source.s, "ENDED");
    assert.strictEqual(body.same[0].id, "30100000004");
    assert.ok(body.same.length >= 4);
    assert.strictEqual((await store.readAccountRows("konto-b")).has("30100000004"), false);
  });

  await test("4. oferta bez EAN-u → osobno „prawdopodobnie ten sam”: po produkcie, potem po sygnaturze", async () => {
    const body = await (await post(lookupRoute, "/api/ean-index/lookup", { query: "20100000003" })).json();
    assert.strictEqual(body.matchBy, "none");
    assert.deepStrictEqual(body.same, []);
    assert.deepStrictEqual(body.probable.map((o) => `${o.accountLabel}:${o.id}:${o.reason}`), [
      "Konto B:30100000003:product",
      "Konto B:30100000005:signature",
    ]);
  });

  await test("5. cudza oferta i nieistniejący numer → 404 z jasnym komunikatem", async () => {
    const r1 = await post(lookupRoute, "/api/ean-index/lookup", { query: "40000000001" });
    assert.strictEqual(r1.status, 404);
    assert.match((await r1.json()).error, /nie ma na żadnym zalogowanym koncie/);
    const r2 = await post(lookupRoute, "/api/ean-index/lookup", { query: "49999999999" });
    assert.strictEqual(r2.status, 404);
  });

  await test("6. zły numer / zapis wykładniczy → 400 bez żadnego żądania do Allegro", async () => {
    const calls = mock.calls.length;
    const r1 = await post(lookupRoute, "/api/ean-index/lookup", { query: "1,40006E+10" });
    assert.strictEqual(r1.status, 400);
    const r2 = await post(lookupRoute, "/api/ean-index/lookup", { query: "abc" });
    assert.strictEqual(r2.status, 400);
    assert.strictEqual(mock.calls.length, calls);
  });

  await test("7. linia „Essence Poutline” → grupy po EAN na obu kontach, grupa z różnymi zdjęciami", async () => {
    const res = await get(searchRoute, "/api/ean-index/search?q=" + encodeURIComponent("essence poutline"));
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    const g = body.groups.find((x) => x.ean === EAN_A);
    assert.ok(g, "grupa EAN_A");
    assert.strictEqual(g.accounts, 2);
    assert.strictEqual(g.mixedImages, true);
    assert.deepStrictEqual(g.offers.map((o) => o.id).sort(), ["20100000001", "30100000001", "30100000002", "30100000009"]);
    assert.ok(body.groups.some((x) => x.ean === EAN_B && x.offers.length === 1));
    assert.ok(body.groups.some((x) => x.key === "pid:P9" && x.offers.length === 2), "bez EAN-u, wspólny produkt");
    assert.ok(!body.groups.some((x) => x.offers.some((o) => o.id === "30100000006")), "Wibo poza linią");
    assert.strictEqual(body.truncated, false);
  });

  await test("8. filtr marki i krótka fraza", async () => {
    const wibo = await (await get(searchRoute, "/api/ean-index/search?q=poutline&brand=wibo")).json();
    assert.deepStrictEqual(wibo.groups, []);
    const short = await get(searchRoute, "/api/ean-index/search?q=es");
    assert.strictEqual(short.status, 400);
  });

  await test("9. „Odśwież z Allegro”: nowe zdjęcia i zakończona oferta", async () => {
    mock.setOfferImages("30100000002", img("aa", "01"));
    mock.setOfferStatus("30100000009", "ENDED");
    const res = await post(refreshRoute, "/api/ean-index/refresh", {
      refs: [
        { accountId: "konto-b", offerId: "30100000002" },
        { accountId: "konto-b", offerId: "30100000009" },
        { accountId: "konto-testowe", offerId: "30100000001" }, // cudze dla konta A → błąd, nie wynik
      ],
    });
    const body = await res.json();
    assert.deepStrictEqual(body.offers.map((o) => o.id), ["30100000002"]);
    assert.deepStrictEqual(body.gone.map((g) => `${g.offerId}:${g.status}`), ["30100000009:ENDED"]);
    assert.strictEqual(body.failed.length, 1);
    const lk = await (await post(lookupRoute, "/api/ean-index/lookup", { query: "20100000001" })).json();
    assert.deepStrictEqual(lk.sets.map((s) => s.count), [3], "po odświeżeniu jeden zestaw zdjęć");
  });

  await test("10. odświeżenie: pusto i ponad limit → 400", async () => {
    assert.strictEqual((await post(refreshRoute, "/api/ean-index/refresh", { refs: [] })).status, 400);
    const many = Array.from({ length: 61 }, (_, i) => ({ accountId: "konto-b", offerId: String(30100000100 + i) }));
    assert.strictEqual((await post(refreshRoute, "/api/ean-index/refresh", { refs: many })).status, 400);
  });

  await test("11. trwa synchronizacja konta → wyszukiwanie działa, indeksu nie ruszamy", async () => {
    mock.putOffer({ id: "30100000010", token: TB, name: "Essence Poutline 05 kolejna", ean: EAN_A, images: img("aa", "01") });
    const release = await storage.tryLock("ean-idx.sync.konto-b", 60_000);
    const body = await (await post(lookupRoute, "/api/ean-index/lookup", { query: "30100000010" })).json();
    await release();
    assert.strictEqual(body.source.id, "30100000010");
    assert.strictEqual((await store.readAccountRows("konto-b")).has("30100000010"), false);
  });

  await test("12. pamięć wierszy: drugie wyszukiwanie bez zmian nie czyta kubełków", async () => {
    // Odczyt pliku stanu jest tani; kubełki czytamy tylko, gdy zmieniła się ich wersja.
    const fsp = require("node:fs").promises;
    const orig = fsp.readFile;
    let bucketReads = 0;
    fsp.readFile = function (file, ...rest) {
      if (String(file).includes("ean-idx.b.")) bucketReads++;
      return orig.call(this, file, ...rest);
    };
    try {
      const r1 = await search.searchByLine("essence poutline", "");
      bucketReads = 0;
      const r2 = await search.searchByLine("essence poutline", "");
      assert.strictEqual(bucketReads, 0, "drugie wyszukiwanie bez odczytu kubełków");
      assert.strictEqual(JSON.stringify(r1.groups), JSON.stringify(r2.groups));
      // Zmiana jednej oferty → ponownie czytany wyłącznie jej kubełek.
      mock.setOfferImages("20100000001", img("ba", "11"));
      await search.refreshOffers([{ accountId: "konto-testowe", offerId: "20100000001" }]);
      bucketReads = 0;
      await search.searchByLine("essence poutline", "");
      assert.strictEqual(bucketReads, 1, "tylko zmieniony kubełek");
    } finally {
      fsp.readFile = orig;
    }
  });

  await test("13. wyszukiwanie tylko CZYTA z Allegro (zero PATCH/POST/PUT)", async () => {
    assert.deepStrictEqual(mock.calls.filter((c) => c.method !== "GET"), []);
  });

  await mock.close();
  console.log(`\n${passed} OK, ${failed.length} nie przeszło`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
