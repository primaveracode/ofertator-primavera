/*
 * Synchronizacja indeksu „Zmiany zdjęć po EAN" na ATRAPIE API Allegro
 * (`lib/ean-index-sync.ts`, `lib/ean-index-store.ts`, trasy `ean-index/*` i cron).
 *
 * Izolacja jak w pozostałych testach serwerowych: puste Upstash (magazyn plikowy
 * w katalogu tymczasowym), sandbox, adres API podmieniony na atrapę.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/ean-index-sync.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore, OUT_DIR } = require("./helpers/server-env");

const H = "https://a.allegroimg.com";
const EAN_A = "5901571043661";
const EAN_B = "5900000000008";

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

function baseOffers() {
  return [
    { id: "101", name: "WIBO Lip Sensation 6", ean: EAN_A, images: [`${H}/original/11/aa`, `${H}/original/12/ab`], externalId: "S-1" },
    { id: "102", name: "WIBO Lip Sensation 6 (druga)", ean: EAN_A, images: [`${H}/original/21/ba`] },
    { id: "103", name: "Inny produkt", ean: EAN_B, images: [`${H}/original/31/ca`] },
    { id: "104", name: "Szkic", ean: EAN_B, status: "INACTIVE", images: [] },
    { id: "105", name: "Zakończona", ean: EAN_A, status: "ENDED", images: [`${H}/original/51/ea`] },
  ];
}

// Log kroku (`[ean-index] krok`) zaśmiecałby wynik testów.
const origLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].startsWith("[ean-index]")) return;
  origLog(...a);
};

(async () => {
  const mockOptions = { offers: baseOffers(), listFiltersAndPages: true, maxListPage: 2 };
  const mock = await startAllegroMock(mockOptions);
  const env = loadServerModules({ apiOrigin: mock.origin });
  const sync = require(path.join(OUT_DIR, "lib", "ean-index-sync.js"));
  const store = require(path.join(OUT_DIR, "lib", "ean-index-store.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const ACC = env.accountId;

  async function runUntilDone(opts = {}, max = 20) {
    let r;
    for (let i = 0; i < max; i++) {
      r = await sync.syncAccountStep(ACC, { budgetMs: 30_000, ...opts });
      opts = { ...opts, restart: false };
      if (r.done && r.queue === 0) return { r, steps: i + 1 };
    }
    return { r, steps: max };
  }

  console.log("Indeks EAN — synchronizacja na atrapie");

  await test("1. pierwsza budowa: ACTIVE + INACTIVE w indeksie, ENDED pominięte, kilka stron listy", async () => {
    const { r } = await runUntilDone();
    assert.strictEqual(r.done, true);
    assert.strictEqual(r.count, 4);
    const rows = await store.readAccountRows(ACC);
    assert.deepStrictEqual([...rows.keys()].sort(), ["101", "102", "103", "104"]);
    assert.strictEqual(rows.get("101").ean, EAN_A);
    assert.strictEqual(rows.get("101").n, 2);
    assert.strictEqual(rows.get("101").th, "11/aa");
    assert.strictEqual(rows.get("104").s, "INACTIVE");
    // Lista była stronicowana po 2 (atrapa) — 3 strony dla 4 ofert w zakresie + pusta/końcowa.
    assert.ok(mock.countCalls("GET /sale/offers") >= 2, "lista czytana stronami");
    // Pełny odczyt tylko ofert w zakresie (ENDED nie było nawet czytane).
    assert.strictEqual(mock.countCalls("GET /sale/product-offers/105"), 0);
  });

  await test("2. pełny rekord ma listę zdjęć; strony listy posprzątane; kursor zdarzeń ustawiony", async () => {
    const [rec] = await store.readIndexRecords([{ accountId: ACC, offerId: "101" }]);
    assert.deepStrictEqual(rec.imgs, [`${H}/original/11/aa`, `${H}/original/12/ab`]);
    const files = fs.readdirSync(path.join(env.dataDir, ".data"));
    assert.strictEqual(files.filter((f) => f.startsWith("ean-idx.lp.")).length, 0);
    const st = await store.readIndexState(ACC);
    assert.strictEqual(st.phase, "idle");
    assert.notStrictEqual(st.eventsCursor, null);
    assert.ok(st.fullDoneAt > 0);
  });

  await test("3. zdarzenie OFFER_CHANGED → ponowny odczyt i nowy odcisk galerii; zmiana ceny pomijana", async () => {
    const before = (await store.readAccountRows(ACC)).get("101").fp;
    mock.setOfferImages("101", [`${H}/original/99/ff`, `${H}/original/11/aa`]);
    mock.pushEvent("OFFER_CHANGED", "101");
    mock.pushEvent("OFFER_PRICE_CHANGED", "103");
    const callsBefore103 = mock.countCalls("GET /sale/product-offers/103");
    const r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
    assert.ok(r.events >= 2);
    const row = (await store.readAccountRows(ACC)).get("101");
    assert.notStrictEqual(row.fp, before);
    assert.strictEqual(row.th, "99/ff");
    assert.strictEqual(mock.countCalls("GET /sale/product-offers/103"), callsBefore103, "cena nie wymaga odczytu");
  });

  await test("4. zdarzenie OFFER_ENDED → oferta znika z indeksu (po odczycie statusu)", async () => {
    mock.setOfferStatus("102", "ENDED");
    mock.pushEvent("OFFER_ENDED", "102");
    await runUntilDone();
    const rows = await store.readAccountRows(ACC);
    assert.strictEqual(rows.has("102"), false);
    const st = await store.readIndexState(ACC);
    assert.strictEqual(st.count, 3);
    const [rec] = await store.readIndexRecords([{ accountId: ACC, offerId: "102" }]);
    assert.strictEqual(rec, null);
  });

  await test("5. kursor starszy niż 23 h → tani przegląd listy łapie nową i usuniętą ofertę bez zdarzeń", async () => {
    mock.putOffer({ id: "106", name: "Nowa bez zdarzenia", ean: EAN_B, images: [`${H}/original/61/fa`] });
    mock.removeOffer("103");
    const t0 = Date.now() + 24 * 3600 * 1000;
    let tick = 0;
    const now = () => t0 + tick++;
    let r;
    for (let i = 0; i < 10; i++) {
      r = await sync.syncAccountStep(ACC, { budgetMs: 30_000, now });
      if (r.phase === "idle" && r.queue === 0) break;
    }
    const rows = await store.readAccountRows(ACC);
    assert.strictEqual(rows.has("106"), true, "nowa oferta dodana");
    assert.strictEqual(rows.has("103"), false, "usunięta oferta wypadła");
    assert.strictEqual(rows.get("106").ean, EAN_B);
    // Niezmienione oferty NIE są czytane ponownie przy przeglądzie listy.
    const st = await store.readIndexState(ACC);
    assert.ok(st.lastListAt >= t0);
  });

  await test("6. przegląd listy bez zmian nie czyta pełnych ofert ponownie", async () => {
    const before = mock.countCalls("GET /sale/product-offers/");
    const t0 = Date.now() + 48 * 3600 * 1000;
    let tick = 0;
    await sync.syncAccountStep(ACC, { budgetMs: 30_000, now: () => t0 + tick++ });
    // Jedyne odczyty mogą pochodzić z rolowanego odświeżenia — rekordy są świeże (< 7 dni), więc zero.
    const extra = mock.calls.filter((c) => c.path.startsWith("/sale/product-offers/")).slice(before);
    assert.strictEqual(JSON.stringify(extra), "[]");
  });

  await test("6a. lista urwana (pusta strona przed totalCount) → nic nie znika z indeksu (audyt 10.11, M11)", async () => {
    const before = [...(await store.readAccountRows(ACC)).keys()].sort();
    assert.ok(before.length > 2, "w indeksie jest więcej ofert niż jedna strona listy");
    mockOptions.listEmptyFromOffset = 2;
    try {
      const t0 = Date.now() + 72 * 3600 * 1000;
      let tick = 0;
      const now = () => t0 + tick++;
      for (let i = 0; i < 5; i++) {
        const r = await sync.syncAccountStep(ACC, { budgetMs: 30_000, now });
        if (r.phase === "idle" && r.queue === 0) break;
      }
    } finally {
      delete mockOptions.listEmptyFromOffset;
    }
    const after = [...(await store.readAccountRows(ACC)).keys()].sort();
    assert.deepStrictEqual(after, before, "oferty spoza urwanej listy zostają w indeksie");
  });

  await test("7. oferta, której nie da się odczytać → 3 próby, potem wypada z kolejki z wpisem błędu", async () => {
    mock.putOffer({ id: "107", name: "Zablokowana", ean: EAN_B, httpStatus: 403 });
    mock.pushEvent("OFFER_CHANGED", "107");
    let r;
    for (let i = 0; i < 6; i++) {
      r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
      if (r.queue === 0 && r.phase === "idle") break;
    }
    assert.strictEqual(r.queue, 0);
    const st = await store.readIndexState(ACC);
    assert.ok(st.errors.some((e) => e.offerId === "107"), "błąd zapisany");
    assert.strictEqual((await store.readAccountRows(ACC)).has("107"), false);
    assert.strictEqual(mock.countCalls("GET /sale/product-offers/107"), 3);
  });

  await test("8. zajęta blokada konta → krok zwraca busy i nic nie robi", async () => {
    const release = await storage.tryLock(`ean-idx.sync.${ACC}`, 60_000);
    assert.ok(release);
    const calls = mock.calls.length;
    const r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
    assert.strictEqual(r.busy, true);
    assert.strictEqual(mock.calls.length, calls);
    await release();
  });

  await test("9. restart = pełna przebudowa: wszystkie oferty czytane ponownie", async () => {
    const before = mock.countCalls("GET /sale/product-offers/101");
    const { r } = await runUntilDone({ restart: true });
    assert.strictEqual(r.done, true);
    assert.strictEqual(mock.countCalls("GET /sale/product-offers/101") - before, 1);
    assert.strictEqual(r.count, 3); // 101, 104, 106
  });

  await test("10. trasa POST /api/ean-index/sync: walidacja i krok", async () => {
    const { POST } = require(path.join(OUT_DIR, "app", "api", "ean-index", "sync", "route.js"));
    const bad = await POST(new Request("http://localhost/api/ean-index/sync", { method: "POST", body: "{}" }));
    assert.strictEqual(bad.status, 400);
    const unknown = await POST(new Request("http://localhost/api/ean-index/sync", {
      method: "POST", body: JSON.stringify({ accountId: "obce-konto" }) }));
    assert.strictEqual(unknown.status, 400);
    const ok = await POST(new Request("http://localhost/api/ean-index/sync", {
      method: "POST", body: JSON.stringify({ accountId: ACC }) }));
    assert.strictEqual(ok.status, 200);
    const body = await ok.json();
    assert.strictEqual(body.accountId, ACC);
    assert.strictEqual(body.count, 3);
  });

  await test("11. trasa GET /api/ean-index/status: stan bez kolejki i tokenów", async () => {
    const { GET } = require(path.join(OUT_DIR, "app", "api", "ean-index", "status", "route.js"));
    const res = await GET();
    const body = await res.json();
    assert.strictEqual(body.accounts.length, 1);
    const a = body.accounts[0];
    assert.strictEqual(a.accountId, ACC);
    assert.strictEqual(a.count, 3);
    assert.strictEqual(typeof a.queue, "number");
    assert.ok(!JSON.stringify(body).includes("test-token"), "bez tokenów");
  });

  await test("12. cron: bez CRON_SECRET 503, zły sekret 401, dobry 200", async () => {
    const { GET } = require(path.join(OUT_DIR, "app", "api", "cron", "ean-index", "route.js"));
    delete process.env.CRON_SECRET;
    let res = await GET(new Request("http://localhost/api/cron/ean-index"));
    assert.strictEqual(res.status, 503);
    process.env.CRON_SECRET = "sekret-testowy";
    res = await GET(new Request("http://localhost/api/cron/ean-index", { headers: { authorization: "Bearer zly" } }));
    assert.strictEqual(res.status, 401);
    res = await GET(new Request("http://localhost/api/cron/ean-index"));
    assert.strictEqual(res.status, 401);
    const log = console.log;
    console.log = () => {};
    try {
      res = await GET(new Request("http://localhost/api/cron/ean-index", { headers: { authorization: "Bearer sekret-testowy" } }));
    } finally {
      console.log = log;
    }
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.results.length, 1);
    assert.strictEqual(body.results[0].accountId, ACC);
    delete process.env.CRON_SECRET;
  });

  await test("13. synchronizacja tylko CZYTA z Allegro (zero PATCH/POST/PUT)", async () => {
    const writes = mock.calls.filter((c) => c.method !== "GET");
    assert.deepStrictEqual(writes, []);
  });

  await mock.close();
  resetStore(env.dataDir);

  // Wersja indeksu inna niż bieżąca → stan od zera (pełna przebudowa).
  const mock2 = await startAllegroMock({ offers: baseOffers(), listFiltersAndPages: true });
  useMock(mock2.origin);
  await test("14. stan z inną wersją rekordu = indeks do przebudowy", async () => {
    fs.writeFileSync(path.join(env.dataDir, ".data", `ean-idx.state.${ACC}.json`), JSON.stringify({ v: 0, accountId: ACC, phase: "idle" }));
    const st = await store.readIndexState(ACC);
    assert.strictEqual(st.phase, "new");
    const { r } = await runUntilDone();
    assert.strictEqual(r.count, 4);
  });
  await mock2.close();

  // Zapis hurtowy i odporność na awarię zapisu (poprawka 09.10 po wolnej budowie na produkcji).
  const many = Array.from({ length: 300 }, (_, i) => ({
    id: String(50000000000 + i),
    name: `Produkt ${i}`,
    ean: EAN_A,
    images: [`${H}/original/${(i + 16).toString(16)}/aa`],
  }));
  const mock3 = await startAllegroMock({ offers: many, listFiltersAndPages: true });
  useMock(mock3.origin);
  resetStore(env.dataDir);
  const fsp = require("node:fs").promises;
  const origWrite = fsp.writeFile;
  let bucketWrites = 0;
  let recordWrites = 0;
  let failBuckets = false;
  fsp.writeFile = function (file, ...rest) {
    if (String(file).includes("ean-idx.b.")) {
      if (failBuckets) return Promise.reject(new Error("symulowana awaria magazynu"));
      bucketWrites++;
    }
    if (String(file).includes("ean-idx.o.")) recordWrites++;
    return origWrite.call(this, file, ...rest);
  };
  try {
    await test("15. awaria zapisu kubełków w trakcie kroku → stan nie zapisany, oferty zostają w kolejce", async () => {
      // Przegląd listy nie zapisuje kubełków (nic do usunięcia), więc awaria dotyka
      // dopiero zapisu bufora z fazy odczytu — na końcu tego samego kroku.
      failBuckets = true;
      const r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
      failBuckets = false;
      assert.match(r.message ?? "", /Nie udało się zapisać indeksu/);
      const after = await store.readIndexState(ACC);
      assert.strictEqual(after.phase, "fetch", "stan sprzed fazy odczytu");
      assert.strictEqual(after.queue.length, 300, "żadna oferta nie zniknęła z kolejki");
      assert.strictEqual((await store.readAccountRows(ACC)).size, 0);
    });

    await test("16. budowa 300 ofert: każdy kubełek zapisany raz na zapis bufora (nie po każdej porcji)", async () => {
      bucketWrites = 0;
      let r;
      let steps = 0;
      for (; steps < 10; steps++) {
        r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
        if (r.done) break;
      }
      assert.strictEqual(r.done, true);
      assert.strictEqual(r.count, 300);
      // 300 ofert w 64 kubełkach; przy zapisie po każdej porcji 48 ofert byłoby ~7 × do 48 zapisów.
      // Hurtowo: ≤ 64 zapisów na jeden zapis bufora (tu 1 bufor ≤ 400 ofert).
      assert.ok(bucketWrites <= 64, `zapisów kubełków: ${bucketWrites}`);
    });

    const fullRebuild = async () => {
      let r = await sync.syncAccountStep(ACC, { budgetMs: 30_000, restart: true });
      for (let steps = 0; steps < 10 && !r.done; steps++) r = await sync.syncAccountStep(ACC, { budgetMs: 30_000 });
      return r;
    };

    await test("17. P5: ponowny odczyt 300 ofert bez zmian → 0 zapisów rekordów i kubełków", async () => {
      bucketWrites = 0;
      recordWrites = 0;
      const r = await fullRebuild();
      assert.strictEqual(r.done, true);
      assert.strictEqual(r.count, 300);
      assert.strictEqual(recordWrites, 0, `zapisów rekordów: ${recordWrites}`);
      assert.strictEqual(bucketWrites, 0, `zapisów kubełków: ${bucketWrites}`);
    });

    await test("18. P5: zmiana zdjęć jednej oferty → dokładnie 1 zapis rekordu i 1 kubełka", async () => {
      const id = String(50000000000 + 7);
      mock3.putOffer({ ...many[7], images: [`${H}/original/ff/nowe`] });
      bucketWrites = 0;
      recordWrites = 0;
      await fullRebuild();
      assert.strictEqual(recordWrites, 1);
      assert.strictEqual(bucketWrites, 1);
      const [rec] = await store.readIndexRecords([{ accountId: ACC, offerId: id }]);
      assert.deepStrictEqual(rec.imgs, [`${H}/original/ff/nowe`]);
    });

    await test("19. P5: usunięcie konta sprząta cały indeks (stan, kubełki, rekordy)", async () => {
      const n = await store.deleteAccountIndex(ACC);
      assert.ok(n >= 300 + 64 + 1, `usunięto kluczy: ${n}`);
      assert.strictEqual((await store.readAccountRows(ACC)).size, 0);
      const [rec] = await store.readIndexRecords([{ accountId: ACC, offerId: String(50000000000 + 7) }]);
      assert.strictEqual(rec, null);
      assert.strictEqual((await store.readIndexState(ACC)).phase, "new");
    });
  } finally {
    fsp.writeFile = origWrite;
  }
  await mock3.close();

  console.log(`\n${passed} OK, ${failed.length} nie przeszło`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
