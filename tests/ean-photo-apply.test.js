/*
 * „Zmiana zdjęć po EAN", etap 4 — PUBLIKACJA i COFANIE na ATRAPIE API Allegro
 * z DWOMA kontami (`lib/ean-photo-apply.ts`, trasy `ean-photos/{upload,apply,undo,history}`).
 * Każdy test porównuje RAPORT z RZECZYWISTOŚCIĄ w atrapie (galeria, opis, kopie).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/ean-photo-apply.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

const H = "https://a.allegroimg.com";
const EAN = "3600542416412";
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

const img = (a, b) => `${H}/original/${a}/${b}/Garnier`;
const OLD = img("aa", "01");
const desc = (url) => ({
  sections: [{ items: [{ type: "IMAGE", url }] }, { items: [{ type: "TEXT", content: "<p>Krem BB</p>" }] }],
});
const offers = [
  { id: "70100000001", token: TA, name: "Garnier BB A", ean: EAN, images: [OLD, img("aa", "02")], description: desc(OLD) },
  { id: "80100000001", token: TB, name: "Garnier BB B", ean: EAN, images: [OLD, img("bb", "03")] },
  { id: "80100000002", token: TB, name: "Garnier BB B2", ean: EAN, images: [OLD, img("bb", "04")] },
  { id: "70100000002", token: TA, name: "Garnier BB A2 (kolejność)", ean: EAN, images: [OLD, img("aa", "05")], patchScript: ["reorder", "reorder"] },
  { id: "70100000003", token: TA, name: "Garnier BB A3 (odmowa)", ean: EAN, images: [OLD, img("aa", "06")], patchScript: ["422"] },
  { id: "70100000004", token: TA, name: "Garnier BB A4 (adres z nazwą)", ean: EAN, images: [OLD, img("aa", "07")], patchScript: ["slug", "slug"] },
  { id: "70100000005", token: TA, name: "Garnier BB A5 (dołożone)", ean: EAN, images: [OLD, img("aa", "08")], patchScript: ["extra", "extra"], extraImage: OLD },
];

(async () => {
  const mockOptions = { offers, listFiltersAndPages: true };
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
  const backups = require(path.join(OUT_DIR, "lib", "image-backup-store.js"));
  const apply = require(path.join(OUT_DIR, "lib", "ean-photo-apply.js"));
  const R = (name) => require(path.join(OUT_DIR, "app", "api", "ean-photos", name, "route.js"));
  const uploadRoute = R("upload");
  const applyRoute = R("apply");
  const undoRoute = R("undo");
  const historyRoute = R("history");

  const withUrl = (req) => {
    req.nextUrl = new URL(req.url);
    return req;
  };
  const upload = async (qs, bytes, type = "image/jpeg") => {
    const res = await uploadRoute.POST(
      withUrl(new Request(`http://localhost/api/ean-photos/upload?${qs}`, { method: "POST", headers: { "Content-Type": type }, body: bytes })),
    );
    return { status: res.status, body: await res.json() };
  };
  const post = async (route, url, body) => {
    const res = await route.POST(new Request(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const getHistory = async (qs = "") => {
    const res = await historyRoute.GET(withUrl(new Request(`http://localhost/api/ean-photos/history${qs}`)));
    return { status: res.status, body: await res.json() };
  };
  const OP = { id: "op-test-0001", note: "BOK #123 — nowe opakowanie", ean: EAN, title: "Garnier BB", mode: "replace-main", files: ["nowe.jpg"] };
  const A = "konto-testowe";
  const B = "konto-b";
  const patches = (id) => mock.patchLog(id).length;
  const writes = () => mock.calls.filter((c) => c.method !== "GET");
  const JPEG = Buffer.alloc(2048, 0xff);

  console.log("Zmiana zdjęć po EAN — publikacja i cofanie (2 konta, atrapa)");

  await test("0. budowa indeksu obu kont", async () => {
    for (const acc of [A, B]) {
      for (let i = 0; i < 10; i++) if ((await sync.syncAccountStep(acc, { budgetMs: 30_000 })).done) break;
    }
    assert.ok((await store.readAccountRows(A)).has("70100000001"));
  });

  let urlA;
  let urlB;
  await test("1. wgranie: bez dryRun=false nic nie leci do Allegro; zły typ, obce konto, za duży plik → odmowa", async () => {
    const r0 = await upload(`accountId=${A}`, JPEG);
    assert.strictEqual(r0.body.dryRun, true);
    assert.strictEqual((await upload(`accountId=${A}&dryRun=false`, JPEG, "image/gif")).status, 415);
    assert.strictEqual((await upload(`accountId=obce&dryRun=false`, JPEG)).status, 400);
    assert.strictEqual((await upload(`accountId=${A}&dryRun=false`, Buffer.alloc(4_100_000, 1))).status, 413);
    assert.strictEqual((await upload(`accountId=${A}&dryRun=false`, Buffer.alloc(0))).status, 400);
    assert.strictEqual(mock.binaryUploads().length, 0);
  });

  await test("2. wgranie osobno na każde konto — każde konto dostaje własny adres", async () => {
    const a = await upload(`accountId=${A}&dryRun=false`, JPEG);
    const b = await upload(`accountId=${B}&dryRun=false`, JPEG);
    assert.strictEqual(a.status, 200);
    urlA = a.body.url;
    urlB = b.body.url;
    assert.notStrictEqual(urlA, urlB);
    assert.deepStrictEqual(mock.binaryUploads().map((u) => u.token), [TA, TB]);
    assert.strictEqual(mock.binaryUploads()[0].bytes, JPEG.length);
  });

  const itemA = () => ({
    accountId: A,
    offerId: "70100000001",
    expected: [OLD, img("aa", "02")],
    target: [urlA, img("aa", "02")],
    description: [{ oldId: "aa/01", newUrl: urlA }],
  });

  await test("3. zapis w trybie próbnym (brak dryRun) → nic nie zapisano, brak historii", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", { op: OP, items: [itemA()] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.dryRun, true);
    assert.strictEqual(r.body.results[0].status, "dry-run");
    assert.strictEqual(patches("70100000001"), 0);
    assert.deepStrictEqual((await getHistory()).body.ops, []);
  });

  await test("4. zapis: nowe główne + podmiana w opisie, potwierdzone odczytem; kopia; historia z notatką BOK", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", { op: OP, dryRun: false, items: [itemA()] });
    const res = r.body.results[0];
    assert.strictEqual(res.status, "ok", res.message);
    assert.deepStrictEqual(mock.offerImages("70100000001"), [urlA, img("aa", "02")]);
    assert.strictEqual(res.description.status, "ok");
    assert.deepStrictEqual(res.description.replaced, [{ index: 1, oldUrl: OLD, newUrl: urlA }]);
    assert.strictEqual(mock.offerDescription("70100000001").sections[0].items[0].url, urlA);
    assert.strictEqual(mock.offerDescription("70100000001").sections[1].items[0].content, "<p>Krem BB</p>", "tekst opisu nietknięty");
    assert.strictEqual(res.otherChanged, undefined, "inne pola bez zmian");
    const kopie = await backups.listOfferImageBackups("70100000001", A);
    assert.strictEqual(kopie[0].reason, "ean-photo");
    assert.deepStrictEqual(kopie[0].images, [OLD, img("aa", "02")]);
    assert.strictEqual(res.backupTimestamp, kopie[0].timestamp);
    const h = (await getHistory()).body.ops;
    assert.strictEqual(h.length, 1);
    assert.strictEqual(h[0].note, "BOK #123 — nowe opakowanie");
    assert.deepStrictEqual(h[0].counts, { total: 1, ok: 1, pending: 0, failed: 0, undone: 0 });
  });

  await test("5. indeks dogonił zapis (nowa galeria w rekordzie)", async () => {
    const [rec] = await store.readIndexRecords([{ accountId: A, offerId: "70100000001" }]);
    assert.deepStrictEqual(rec.imgs, [urlA, img("aa", "02")]);
  });

  await test("6. galeria zmieniła się od podglądu → „galeria się zmieniła”, NIC nie zapisano", async () => {
    const before = mock.offerImages("80100000002");
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: OP,
      dryRun: false,
      items: [{ accountId: B, offerId: "80100000002", expected: [OLD], target: [urlB] }],
    });
    assert.strictEqual(r.body.results[0].status, "stale");
    assert.strictEqual(patches("80100000002"), 0);
    assert.deepStrictEqual(mock.offerImages("80100000002"), before);
    assert.deepStrictEqual(await backups.listOfferImageBackups("80100000002", B), [], "bez kopii, bo bez zapisu");
  });

  await test("7. Allegro zapisało w innej kolejności → „niepotwierdzone”, nie sukces", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: OP,
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000002", expected: [OLD, img("aa", "05")], target: [urlA, img("aa", "05")] }],
    });
    assert.strictEqual(r.body.results[0].status, "pending");
    assert.match(r.body.results[0].message, /miniatura po zapisie jest inna/);
  });

  await test("8. odmowa Allegro (422) → błąd z komunikatem Allegro", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: OP,
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000003", expected: [OLD, img("aa", "06")], target: [urlA, img("aa", "06")] }],
    });
    assert.strictEqual(r.body.results[0].status, "error");
    assert.match(r.body.results[0].message, /odrzuciło/);
  });

  await test("9. walidacja: obcy adres zdjęcia, duplikat, pusta galeria, nieznane konto → bez zapisu; 11 ofert → 400", async () => {
    const before = writes().length;
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: OP,
      dryRun: false,
      items: [
        { accountId: B, offerId: "80100000001", expected: [OLD, img("bb", "03")], target: ["https://zly.pl/x.jpg"] },
        { accountId: B, offerId: "80100000001", expected: [OLD, img("bb", "03")], target: [urlB, urlB] },
        { accountId: B, offerId: "80100000001", expected: [OLD, img("bb", "03")], target: [] },
        { accountId: "obce", offerId: "80100000001", expected: [OLD], target: [urlB] },
      ],
    });
    assert.deepStrictEqual(r.body.results.map((x) => x.status), ["error", "error", "error", "error"]);
    assert.strictEqual(writes().length, before);
    const many = Array.from({ length: 11 }, (_, i) => ({ accountId: A, offerId: String(70200000000 + i), expected: [OLD], target: [urlA] }));
    const r2 = await post(applyRoute, "/api/ean-photos/apply", { op: OP, dryRun: false, items: many });
    assert.strictEqual(r2.status, 400);
    assert.strictEqual(r2.body.code, "too_many_offers");
    assert.strictEqual((await post(applyRoute, "/api/ean-photos/apply", { op: { id: "x" }, dryRun: false, items: [itemA()] })).status, 400);
  });

  await test("10. historia: operacja z wszystkimi wynikami; szczegóły po id", async () => {
    const list = (await getHistory()).body.ops;
    // 70100000001 ok, 70100000002 niepotwierdzone, 80100000002 stale, 70100000003 błąd + 2 pozycje odrzucone walidacją (błędy też są w historii)
    assert.deepStrictEqual(list[0].counts, { total: 6, ok: 1, pending: 1, failed: 4, undone: 0 });
    const op = (await getHistory(`?id=${OP.id}`)).body.op;
    assert.strictEqual(op.items.length, 6);
    assert.strictEqual(op.items.find((i) => i.offerId === "70100000001").accountLabel, "Konto A");
    assert.strictEqual((await getHistory("?id=nie-ma-takiej")).status, 404);
  });

  await test("11. cofnięcie w trybie próbnym → nic nie zapisano, historia bez zmian", async () => {
    const n = patches("70100000001");
    const r = await post(undoRoute, "/api/ean-photos/undo", { opId: OP.id, items: [{ accountId: A, offerId: "70100000001" }] });
    assert.strictEqual(r.body.results[0].undo.status, "dry-run");
    assert.strictEqual(patches("70100000001"), n);
  });

  await test("12. „Cofnij”: galeria i opis wracają do stanu sprzed zmiany, potwierdzone; drugie cofnięcie = pominięte", async () => {
    const r = await post(undoRoute, "/api/ean-photos/undo", { opId: OP.id, dryRun: false, items: [{ accountId: A, offerId: "70100000001" }] });
    assert.strictEqual(r.body.results[0].undo.status, "ok", r.body.results[0].undo.message);
    assert.deepStrictEqual(mock.offerImages("70100000001"), [OLD, img("aa", "02")]);
    assert.strictEqual(mock.offerDescription("70100000001").sections[0].items[0].url, OLD);
    const op = (await getHistory(`?id=${OP.id}`)).body.op;
    assert.strictEqual(op.items.find((i) => i.offerId === "70100000001").undo.status, "ok");
    assert.strictEqual((await getHistory()).body.ops[0].counts.undone, 1);
    const again = await post(undoRoute, "/api/ean-photos/undo", { opId: OP.id, dryRun: false, items: [{ accountId: A, offerId: "70100000001" }] });
    assert.strictEqual(again.body.results[0].undo.status, "skipped");
  });

  await test("13. „Cofnij” po późniejszej zmianie galerii → odmowa, galeria nietknięta", async () => {
    const OP2 = { ...OP, id: "op-test-0002" };
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: OP2,
      dryRun: false,
      items: [{ accountId: B, offerId: "80100000001", expected: [OLD, img("bb", "03")], target: [urlB, img("bb", "03")] }],
    });
    assert.strictEqual(r.body.results[0].status, "ok");
    mock.setOfferImages("80100000001", [urlB, img("bb", "03"), img("cc", "09")]); // ktoś dodał zdjęcie
    const n = patches("80100000001");
    const u = await post(undoRoute, "/api/ean-photos/undo", { opId: OP2.id, dryRun: false, items: [{ accountId: B, offerId: "80100000001" }] });
    assert.strictEqual(u.body.results[0].undo.status, "stale");
    assert.strictEqual(patches("80100000001"), n);
    assert.deepStrictEqual(mock.offerImages("80100000001"), [urlB, img("bb", "03"), img("cc", "09")]);
  });

  await test("14. cofanie: oferta z błędem nie ma czego cofać; obca operacja → 404; 11 ofert → 400", async () => {
    const r = await post(undoRoute, "/api/ean-photos/undo", { opId: OP.id, dryRun: false, items: [{ accountId: A, offerId: "70100000003" }] });
    assert.strictEqual(r.body.results[0].undo.status, "skipped");
    assert.strictEqual((await post(undoRoute, "/api/ean-photos/undo", { opId: "op-nie-ma-0001", dryRun: false, items: [{ accountId: A, offerId: "1" }] })).status, 404);
    const many = Array.from({ length: 11 }, (_, i) => ({ accountId: A, offerId: String(i) }));
    assert.strictEqual((await post(undoRoute, "/api/ean-photos/undo", { opId: OP.id, items: many })).status, 400);
  });

  await test("15. z Allegro zapisy WYŁĄCZNIE: wgrania plików i PATCH ofert z tego testu", async () => {
    const w = writes();
    const allowed = w.every((c) => c.path === "/sale/images" || (c.method === "PATCH" && /^\/sale\/product-offers\/\d+$/.test(c.path)));
    assert.ok(allowed, JSON.stringify(w));
    assert.strictEqual(w.filter((c) => c.method === "PATCH" && c.path.endsWith("80100000002")).length, 0);
  });

  await test("16. Allegro oddaje wgrany plik pod adresem z nazwą → „zmieniono” (porównanie po pliku, nie po adresie)", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { ...OP, id: "op-test-0003" },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000004", expected: [OLD, img("aa", "07")], target: [urlA, img("aa", "07")] }],
    });
    const res = r.body.results[0];
    assert.strictEqual(res.status, "ok", res.message);
    assert.match(res.message, /potwierdzone odczytem/);
    assert.deepStrictEqual(mock.offerImages("70100000004"), [`${urlA}/Nazwa-z-tytulu`, img("aa", "07")]);
  });

  await test("17. Allegro dołożyło zdjęcie (12.10: plik był już w jego bazie) → „zmieniono” z ostrzeżeniem, nie fałszywe „niepotwierdzone”", async () => {
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { ...OP, id: "op-test-0003" },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000005", expected: [OLD, img("aa", "08")], target: [urlA, img("aa", "08")] }],
    });
    const res = r.body.results[0];
    assert.strictEqual(res.status, "ok", res.message);
    // P2.3: dołożone = POPRZEDNIA miniatura (OLD) — komunikat mówi to wprost, bez „kopii z bazy”.
    assert.match(res.message, /zostawiło poprzednie zdjęcie na końcu galerii/);
    assert.doesNotMatch(res.message, /w bazie/);
    assert.deepStrictEqual(res.actual, [urlA, img("aa", "08"), OLD]);
    // „Cofnij” nadal działa (galeria = opublikowana wg odczytu).
    const u = await post(undoRoute, "/api/ean-photos/undo", { opId: "op-test-0003", dryRun: false, items: [{ accountId: A, offerId: "70100000005" }] });
    assert.strictEqual(u.body.results[0].undo.status, "ok", u.body.results[0].undo.message);
    assert.deepStrictEqual(mock.offerImages("70100000005"), [OLD, img("aa", "08")]);
  });

  await test("18. Poprawa miniatur (zakładka 08), ścieżka A: samo przestawienie kolejności → „zmieniono”, kolejność potwierdzona, kopia i historia", async () => {
    const g = [img("cc", "01"), img("cc", "02"), img("cc", "03")];
    mock.putOffer({ id: "70100000009", token: TA, name: "Szampon (miniatury A)", ean: EAN, images: g });
    const target = [g[2], g[0], g[1]];
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { id: "miniatury-test-0001", note: "", ean: null, title: "Poprawa miniatur — 1 oferta", mode: "Poprawa miniatur (zakładka 08)", files: [] },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000009", expected: g, target }],
    });
    const res = r.body.results[0];
    assert.strictEqual(res.status, "ok", res.message);
    assert.deepStrictEqual(mock.offerImages("70100000009"), target, "kolejność w Allegro = wysłana");
    assert.ok((await backups.listOfferImageBackups("70100000009", A)).some((b) => JSON.stringify(b.images) === JSON.stringify(g)), "kopia galerii sprzed zmiany");
    const h = await getHistory("?id=miniatury-test-0001");
    assert.strictEqual(h.status, 200);
    assert.strictEqual(h.body.op.mode, "Poprawa miniatur (zakładka 08)");
  });

  await test("19. Poprawa miniatur, ścieżka A: Allegro przestawiło kolejność po swojemu → „niepotwierdzone”, nie sukces", async () => {
    const g = [img("dd", "01"), img("dd", "02"), img("dd", "03")];
    mock.putOffer({ id: "70100000010", token: TA, name: "Szampon (miniatury A2)", ean: EAN, images: g, patchScript: ["reorder", "reorder"] });
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { id: "miniatury-test-0002", note: "", ean: null, title: "Poprawa miniatur — 1 oferta", mode: "Poprawa miniatur (zakładka 08)", files: [] },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000010", expected: g, target: [g[2], g[0], g[1]] }],
    });
    assert.notStrictEqual(r.body.results[0].status, "ok", "sam zgodny ZBIÓR zdjęć nie może dać sukcesu przy zmianie kolejności");
  });

  await test("19a. Poprawa miniatur: ZESTAW (tytuł z Allegro „4x …”) → pominięty, galeria bez zmian, bez kopii (04.11)", async () => {
    const g = [img("de", "01"), img("de", "02"), img("de", "03")];
    mock.putOffer({ id: "70100000012", token: TA, name: "Szampon 4x 400ml zestaw", ean: EAN, images: g });
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { id: "miniatury-test-0003", note: "", ean: null, title: "Poprawa miniatur — 1 oferta", mode: "Poprawa miniatur (zakładka 08)", files: [] },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000012", expected: g, target: [g[2], g[0], g[1]] }],
    });
    const res = r.body.results[0];
    assert.strictEqual(res.status, "skipped", res.message);
    assert.match(res.message, /zestaw/i);
    assert.deepStrictEqual(mock.offerImages("70100000012"), g, "galeria w Allegro bez zmian");
    assert.strictEqual(res.backupTimestamp, null, "bez kopii — nic nie zmieniano");
  });

  await test("19b. Zmiana zdjęć po EAN (09) — zestaw NIE jest blokowany (zmiana celowa)", async () => {
    const g = [img("df", "01"), img("df", "02")];
    mock.putOffer({ id: "70100000013", token: TA, name: "Szampon 4 sztuki zestaw", ean: EAN, images: g });
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { id: "op-test-zestaw-09", note: "", ean: EAN, title: "Zestaw", mode: "Nowe zdjęcie główne", files: [] },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000013", expected: g, target: [g[1], g[0]] }],
    });
    assert.strictEqual(r.body.results[0].status, "ok", r.body.results[0].message);
  });

  await test("20. galeria docelowa > 16 zdjęć → odmowa serwera, NIC nie zapisano (P3c)", async () => {
    const g = [img("ee", "01"), img("ee", "02")];
    mock.putOffer({ id: "70100000011", token: TA, name: "Szampon (limit 16)", ean: EAN, images: g });
    const target = Array.from({ length: 17 }, (_, i) => img("ee", String(10 + i)));
    const r = await post(applyRoute, "/api/ean-photos/apply", {
      op: { id: "op-test-limit-16", note: "", ean: null, title: "Limit", mode: "Nowe zdjęcie główne", files: [] },
      dryRun: false,
      items: [{ accountId: A, offerId: "70100000011", expected: g, target }],
    });
    const res = r.body.results[0];
    assert.notStrictEqual(res.status, "ok");
    assert.match(res.message, /najwyżej 16/);
    assert.deepStrictEqual(mock.offerImages("70100000011"), g, "galeria w Allegro bez zmian");
    // 16 zdjęć to jeszcze dozwolone (walidacja wejścia).
    assert.strictEqual(apply.validateApplyItem({ accountId: A, offerId: "70100000011", expected: g, target: target.slice(0, 16) }), null);
  });

  await mock.close();
  console.log(`\n${passed} OK, ${failed.length} nie przeszło`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
