/*
 * „Zmiana zdjęć po EAN", etap 3 — świeży odczyt ofert przed podglądem zmiany
 * (`lib/ean-photo-prepare.ts`, trasa `POST /api/ean-photos/prepare`) na ATRAPIE
 * API Allegro z DWOMA kontami i kartami produktu z `trustedContent`.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/ean-photo-prepare.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

const H = "https://a.allegroimg.com";
const EAN = "5901571043661";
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

const img = (a, b) => `${H}/original/${a}/${b}`;
const offers = [
  // A: karta bez blokady, 2 zdjęcia
  { id: "50100000001", token: TA, name: "Wibo Lip Sensation 6", ean: EAN, productId: "P-FREE", images: [img("aa", "01"), img("aa", "02")] },
  // B: karta blokuje zdjęcia
  { id: "60100000001", token: TB, name: "Wibo Lip Sensation 6", ean: EAN, productId: "P-LOCK", images: [img("aa", "01")] },
  // B: karta blokuje tylko nazwę
  { id: "60100000002", token: TB, name: "Wibo Lip Sensation 6 (2)", ean: EAN, productId: "P-NAME", images: [img("bb", "03")] },
  // B: ta sama karta co pierwsza — karta czytana RAZ
  { id: "60100000003", token: TB, name: "Wibo Lip Sensation 6 (3)", ean: EAN, productId: "P-FREE", images: [img("cc", "04")] },
  // A: zakończona
  { id: "50100000002", token: TA, name: "Wibo zakończona", ean: EAN, status: "ENDED", images: [img("dd", "05")] },
  // A: tylko zdjęcia karty produktu (bez własnych)
  { id: "50100000003", token: TA, name: "Wibo bez zdjęć", ean: EAN, productId: "P-CAT", productImages: [img("ee", "06")] },
  // A: bez karty produktu
  // A: bez karty produktu; w opisie to samo zdjęcie co w galerii (09.11: Allegro trzyma w galerii zdjęcia z opisu)
  {
    id: "50100000004",
    token: TA,
    name: "Wibo bez karty",
    ean: EAN,
    images: [img("ff", "07")],
    description: { sections: [{ items: [{ type: "TEXT", content: "<p>Wibo</p>" }] }, { items: [{ type: "IMAGE", url: img("ff", "07") }] }] },
  },
];
const mockOptions = {
  offers,
  listFiltersAndPages: true,
  products: {
    "P-FREE": { name: "Wibo free", trustedPaths: ["description"] },
    "P-LOCK": { name: "Wibo lock", trustedPaths: ["name", "images"] },
    "P-NAME": { name: "Wibo name", trustedPaths: ["name"] },
    "P-CAT": { name: "Wibo cat" },
  },
};

(async () => {
  const mock = await startAllegroMock(mockOptions);
  const env = loadServerModules({ apiOrigin: mock.origin });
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
  const prep = require(path.join(OUT_DIR, "lib", "ean-photo-prepare.js"));
  const plan = require(path.join(OUT_DIR, "lib", "ean-photo-plan.js"));
  const route = require(path.join(OUT_DIR, "app", "api", "ean-photos", "prepare", "route.js"));
  const post = (body, raw) =>
    route.POST(new Request("http://localhost/api/ean-photos/prepare", { method: "POST", body: raw ?? JSON.stringify(body) }));
  const ref = (accountId, offerId) => ({ accountId, offerId });
  const A = (id) => ref("konto-testowe", id);
  const B = (id) => ref("konto-b", id);
  const productReads = () => mock.calls.filter((c) => c.path.startsWith("/sale/products/")).length;

  console.log("Zmiana zdjęć po EAN — odczyt przed podglądem (2 konta, atrapa)");

  await test("0. budowa indeksu obu kont", async () => {
    for (const acc of ["konto-testowe", "konto-b"]) {
      for (let i = 0; i < 10; i++) {
        const r = await sync.syncAccountStep(acc, { budgetMs: 30_000 });
        if (r.done) break;
      }
    }
    assert.ok((await store.readAccountRows("konto-b")).has("60100000001"));
  });

  let first;
  await test("1. stan karty produktu: brak blokady / blokada zdjęć / blokada samej nazwy / bez karty", async () => {
    const res = await post({
      refs: [A("50100000001"), B("60100000001"), B("60100000002"), B("60100000003"), A("50100000004")],
    });
    assert.strictEqual(res.status, 200);
    first = (await res.json()).offers;
    const by = new Map(first.map((o) => [o.offerId, o]));
    assert.strictEqual(by.get("50100000001").trust, "free");
    assert.strictEqual(by.get("60100000001").trust, "blocked");
    assert.match(by.get("60100000001").trustNote, /zaufane wartości/);
    assert.deepStrictEqual(by.get("60100000001").trustPaths, ["name", "images"]);
    assert.strictEqual(by.get("60100000002").trust, "free", "blokada nazwy nie blokuje zdjęć");
    assert.strictEqual(by.get("60100000003").trust, "free");
    assert.strictEqual(by.get("50100000004").trust, "none");
    assert.strictEqual(by.get("50100000001").accountLabel, "Konto A");
    assert.strictEqual(by.get("60100000001").accountLabel, "Konto B");
  });

  await test("2. galeria z odczytu na żywo: pełne adresy w kolejności, EAN, status", async () => {
    const o = first.find((x) => x.offerId === "50100000001");
    assert.deepStrictEqual(o.images, [img("aa", "01"), img("aa", "02")]);
    assert.strictEqual(o.ean, EAN);
    assert.strictEqual(o.status, "ACTIVE");
    assert.strictEqual(o.readState, "ok");
    assert.deepStrictEqual(o.descImages, [], "opis bez zdjęć");
    const d = first.find((x) => x.offerId === "50100000004");
    assert.deepStrictEqual(d.descImages, [img("ff", "07")], "zdjęcia z opisu idą do podglądu (09.11)");
    assert.strictEqual(d.descUnsupported, undefined);
  });

  await test("3. karta wspólna dla dwóch ofert czytana RAZ; kolejny podgląd z pamięci (0 odczytów kart)", async () => {
    const reads = mock.calls.filter((c) => c.path === "/sale/products/P-FREE").length;
    assert.strictEqual(reads, 1);
    const before = productReads();
    await post({ refs: [A("50100000001"), B("60100000001")] });
    assert.strictEqual(productReads(), before);
  });

  await test("4. kwalifikacja z faktów: do zmiany / zablokowana / zakończona / tylko karta", async () => {
    const res = await (await post({ refs: [A("50100000001"), B("60100000001"), A("50100000002"), A("50100000003")] })).json();
    const el = (o) => plan.offerEligibility({ readState: o.readState, status: o.status, imageCount: o.images.length, trust: o.trust });
    assert.deepStrictEqual(res.offers.map((o) => `${o.offerId}:${el(o)}`), [
      "50100000001:editable",
      "60100000001:blocked",
      "50100000002:ended",
      "50100000003:catalog-only",
    ]);
    const cat = res.offers.find((o) => o.offerId === "50100000003");
    assert.strictEqual(cat.catImgs, 1);
    // P2.4: adresy zdjęć karty produktu idą do kroku 3 (pieczątka „K”), bez dodatkowego żądania.
    assert.deepStrictEqual(cat.catalogImages, [img("ee", "06")]);
    const free = res.offers.find((o) => o.offerId === "50100000001");
    assert.deepStrictEqual(free.catalogImages, []);
  });

  await test("5. brak dostępu do katalogu (403) → „niesprawdzone”, nie błąd oferty", async () => {
    prep.clearProductMemo();
    mockOptions.productsForbidden = true;
    try {
      const res = await (await post({ refs: [B("60100000001")] })).json();
      const o = res.offers[0];
      assert.strictEqual(o.readState, "ok");
      assert.strictEqual(o.trust, "unknown");
      assert.match(o.trustNote, /odmówiło dostępu do katalogu/);
      assert.strictEqual(plan.offerEligibility({ readState: "ok", status: o.status, imageCount: o.images.length, trust: o.trust }), "uncertain");
    } finally {
      mockOptions.productsForbidden = false;
      prep.clearProductMemo();
    }
  });

  await test("6. oferta zniknęła (404) i cudza dla konta (403) → osobne stany, reszta normalnie", async () => {
    const res = await (await post({ refs: [A("59999999999"), A("60100000001"), A("50100000004")] })).json();
    assert.deepStrictEqual(res.offers.map((o) => `${o.offerId}:${o.readState}`), [
      "59999999999:gone",
      "60100000001:error",
      "50100000004:ok",
    ]);
    assert.match(res.offers[1].message, /Brak dostępu/);
  });

  await test("7. świeży odczyt poprawia indeks (nowa galeria; zakończona wypada)", async () => {
    mock.setOfferImages("50100000004", [img("ab", "08"), img("ff", "07")]);
    await post({ refs: [A("50100000004")] });
    const [rec] = await store.readIndexRecords([A("50100000004")]);
    assert.deepStrictEqual(rec.imgs, [img("ab", "08"), img("ff", "07")]);
    mock.setOfferStatus("50100000004", "ENDED");
    await post({ refs: [A("50100000004")] });
    assert.strictEqual((await store.readAccountRows("konto-testowe")).has("50100000004"), false);
  });

  await test("8. limity i walidacja wejścia: 61 ofert, pusto, zły JSON, obce konto, duplikaty", async () => {
    const calls = mock.calls.length;
    const many = Array.from({ length: 61 }, (_, i) => A(String(50200000000 + i)));
    const r1 = await post({ refs: many });
    assert.strictEqual(r1.status, 400);
    assert.strictEqual((await r1.json()).code, "too_many_offers");
    assert.strictEqual((await post({ refs: [] })).status, 400);
    assert.strictEqual((await post(null, "{nie json")).status, 400);
    assert.strictEqual(mock.calls.length, calls, "odmowa bez żądań do Allegro");
    const r2 = await (await post({ refs: [ref("nieznane-konto", "50100000001"), A("50100000001"), A("50100000001"), A("12")] })).json();
    assert.deepStrictEqual(r2.offers.map((o) => o.offerId), ["50100000001"], "obce konto, duplikat i zły numer pominięte");
  });

  await test("9. etap 3 tylko CZYTA z Allegro (zero PATCH/POST/PUT)", async () => {
    assert.deepStrictEqual(mock.calls.filter((c) => c.method !== "GET"), []);
  });

  await mock.close();
  console.log(`\n${passed} OK, ${failed.length} nie przeszło`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
