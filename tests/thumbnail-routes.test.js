/**
 * „Poprawa miniatur" — testy PRAWDZIWYCH tras na atrapie API Allegro
 * i z podsłuchem Anthropic (zero sieci, zero kosztów):
 *   GET  /api/thumbnails/list
 *   POST /api/thumbnails/galleries
 *   POST /api/thumbnails/classify   (płatna w produkcji; także `source: "catalog"` — etap 2)
 *   POST /api/thumbnails/catalog    (etap 2, ścieżka C — karta produktu, tylko odczyt)
 *
 * Pilnuje: zakazu NIVEA (0 wywołań modelu), białej listy modeli, odmowy
 * całego żądania ponad limit, cache po pHash + tytule (kopie ofert na innych
 * kontach nie kosztują), kontraktu odpowiedzi (awaria ≠ wynik), rozpoznania
 * Erotyki po drzewie kategorii i tego, że Allegro jest tylko CZYTANE.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/thumbnail-routes.test.js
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
    console.error(`NIE PRZESZEDŁ: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/aa${n}/plik-${n}`;
const S512 = (n) => `https://a.allegroimg.com/s512/aa${n}/plik-${n}`;
const HAIKU = "claude-haiku-4-5-20251001";
const SONNET5 = "claude-sonnet-5";

const CATEGORIES = {
  "1": { name: "Uroda", parent: null },
  "11": { name: "Makijaż", parent: "1" },
  "111": { name: "Usta", parent: "11" },
  "2": { name: "Zdrowie", parent: null },
  "22": { name: "Erotyka", parent: "2" },
  "222": { name: "Gadżety erotyczne", parent: "22" },
};

const OFFERS = [
  { id: "18982111806", name: "ESSENCE Poutline Soft Glide Lip Pencil 04 Cocoa", categoryId: "111", images: [IMG(1), IMG(2), IMG(3), IMG(4)], ean: "4059729585226", productId: "afc0a7c0-d7de-4b9c-b0c6-ad1716804df9", productImages: [IMG(90)] },
  { id: "22222222222", name: "Nivea Men Sensitive pianka do golenia", categoryId: "111", images: [IMG(5)] },
  { id: "88888888881", name: "Gillette Blue3 maszynki do golenia 4x zestaw", categoryId: "111", images: [IMG(8), IMG(9)] },
  { id: "33333333333", name: "Gadżet testowy masażer", categoryId: "222", images: [IMG(6), IMG(7)] },
  { id: "44444444444", name: "Kopia: ESSENCE Poutline Soft Glide Lip Pencil 04 Cocoa", categoryId: "111", images: [IMG(11), IMG(12)] },
  { id: "55555555555", name: "Oferta na zdjęciach katalogu", categoryId: "111", images: [], productImages: [IMG(91)] },
  { id: "66666666666", name: "Pomadka testowa 3 zdjęcia", categoryId: "111", images: [IMG(21), IMG(22), IMG(23)] },
  // Etap 2, ścieżka C — karta produktu:
  { id: "77777777771", name: "Kredka powiązana z produktem bez zdjęć w ofercie", categoryId: "111", images: [IMG(31)], productId: "prod-z-karty" },
  { id: "77777777772", name: "Kredka z EAN, bez powiązania", categoryId: "111", images: [IMG(32)], ean: "5900000000001" },
  { id: "77777777773", name: "Kredka z EAN dwóch produktów", categoryId: "111", images: [IMG(33)], ean: "5900000000002" },
  { id: "77777777774", name: "Kredka bez EAN i bez produktu", categoryId: "111", images: [IMG(34)] },
  { id: "77777777775", name: "Kredka z EAN spoza katalogu", categoryId: "111", images: [IMG(35)], ean: "5900000000003" },
];

const PRODUCTS = {
  "prod-z-karty": { name: "Kredka z karty", images: [IMG(94)], gtins: [] },
  "prod-uniq": { name: "Kredka jedyna", images: [IMG(95), IMG(96)], gtins: ["5900000000001"] },
  "prod-a": { name: "Wariant A", images: [IMG(97)], gtins: ["5900000000002"] },
  "prod-b": { name: "Wariant B", images: [IMG(98)], gtins: ["5900000000002"] },
};

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  // ---- Podsłuch Anthropic ----
  let calls = [];
  /** Odpowiedź modelu: (payload, liczbaZdjęć) → { text?, status?, error?, stop? } */
  let reply = (_p, n) => ({ text: JSON.stringify({ zdjecia: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), i === 0 ? "S S 0 0 0 9" : "P W 0 1 0 9"])) }) });
  const realFetch = global.fetch;
  /** `GET /v1/models` („Sprawdź klucz”): status i lista modeli. */
  let modelsReply = { status: 200, body: { data: [{ id: "claude-haiku-5-5" }, { id: "claude-sonnet-5-5" }] } };
  let modelsCalls = [];
  global.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/v1/models")) {
      modelsCalls.push({ url: String(url), key: init?.headers?.["x-api-key"], cache: init?.cache });
      return new Response(JSON.stringify(modelsReply.body), { status: modelsReply.status, headers: { "content-type": "application/json" } });
    }
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      const n = payload.messages[0].content.filter((c) => c.type === "image").length;
      const r = reply(payload, n, calls.length);
      if (r.status && r.status >= 400) {
        return new Response(JSON.stringify({ error: { message: r.error ?? "błąd" } }), { status: r.status, headers: { "content-type": "application/json" } });
      }
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: r.text }], stop_reason: r.stop ?? "end_turn", usage: { input_tokens: 1000, output_tokens: 50 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return realFetch(url, init);
  };

  const log = console.log;
  const warn = console.warn;
  const errLog = console.error;
  console.log = () => {};
  console.warn = () => {};
  const { NextRequest } = require("next/server");
  const listRoute = require(path.join(OUT_DIR, "app", "api", "thumbnails", "list", "route.js"));
  const galleriesRoute = require(path.join(OUT_DIR, "app", "api", "thumbnails", "galleries", "route.js"));
  const classifyRoute = require(path.join(OUT_DIR, "app", "api", "thumbnails", "classify", "route.js"));
  const catalogRoute = require(path.join(OUT_DIR, "app", "api", "thumbnails", "catalog", "route.js"));

  const mock = await startAllegroMock({ offers: OFFERS, categories: CATEGORIES, products: PRODUCTS });
  useMock(mock.origin);

  const post = async (route, url, body) => {
    const res = await route.POST(new NextRequest(`http://localhost${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };
  const classify = (offers, model = HAIKU) =>
    post(classifyRoute, "/api/thumbnails/classify", { accountId: env.accountId, model, offers });
  const writes = () => mock.calls.filter((c) => c.method !== "GET").length;

  // ================= LISTA =================
  await test("lista: aktywne oferty z miniaturą i kategorią", async () => {
    const res = await listRoute.GET(new NextRequest(`http://localhost/api/thumbnails/list?accountId=${env.accountId}&limit=1000`));
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    const essence = body.offers.find((o) => o.id === "18982111806");
    assert.strictEqual(essence.thumbnail, IMG(1));
    assert.strictEqual(essence.categoryId, "111");
    assert.ok(!essence.excluded);
  });
  await test("lista: NIVEA oznaczona jako wykluczona", async () => {
    const res = await listRoute.GET(new NextRequest(`http://localhost/api/thumbnails/list?accountId=${env.accountId}`));
    const body = await res.json();
    assert.ok(body.offers.find((o) => o.id === "22222222222").excluded.includes("NIVEA"));
  });
  await test("lista: zestaw („4x … zestaw”) oznaczony jako wykluczony (04.11)", async () => {
    const res = await listRoute.GET(new NextRequest(`http://localhost/api/thumbnails/list?accountId=${env.accountId}`));
    const body = await res.json();
    assert.match(body.offers.find((o) => o.id === "88888888881").excluded, /zestaw/i);
  });
  await test("klasyfikacja i miniatura: zestaw → 0 wywołań modelu", async () => {
    calls = [];
    const g = await classify([{ offerId: "88888888881" }]);
    const t = await classify([{ offerId: "88888888881", source: "thumb" }]);
    assert.strictEqual(calls.length, 0);
    assert.match(g.body.results[0].excluded, /zestaw/i);
    assert.match(t.body.results[0].excluded, /zestaw/i);
  });
  await test("lista: bez konta → 400 (activeId nie jest domyślnym kontem skanu)", async () => {
    const res = await listRoute.GET(new NextRequest("http://localhost/api/thumbnails/list"));
    assert.strictEqual(res.status, 400);
  });

  // ================= GALERIE =================
  await test("galerie: zdjęcia w kolejności oferty + katalog + EAN + produkt", async () => {
    const { status, body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["18982111806"] });
    assert.strictEqual(status, 200);
    const r = body.results[0];
    assert.deepStrictEqual(r.images, [IMG(1), IMG(2), IMG(3), IMG(4)]);
    assert.deepStrictEqual(r.catalogImages, [IMG(90)]);
    assert.strictEqual(r.ean, "4059729585226");
    assert.strictEqual(r.productId, "afc0a7c0-d7de-4b9c-b0c6-ad1716804df9");
    assert.strictEqual(r.erotica, false);
  });
  await test("galerie: Erotyka rozpoznana po drzewie kategorii", async () => {
    const { body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["33333333333"] });
    assert.strictEqual(body.results[0].erotica, true);
  });
  await test("galerie: ścieżka kategorii w cache — drugi odczyt bez zapytań o kategorie", async () => {
    const before = mock.calls.filter((c) => c.path.startsWith("/sale/categories/")).length;
    await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["33333333333", "18982111806"] });
    const after = mock.calls.filter((c) => c.path.startsWith("/sale/categories/")).length;
    assert.strictEqual(after, before);
  });
  await test("galerie: NIVEA → wykluczona, bez zdjęć", async () => {
    const { body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["22222222222"] });
    assert.ok(body.results[0].excluded);
    assert.strictEqual(body.results[0].images, undefined);
  });
  await test("galerie: oferta na zdjęciach katalogu → usesCatalogImages", async () => {
    const { body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["55555555555"] });
    assert.strictEqual(body.results[0].usesCatalogImages, true);
  });
  await test("galerie: nieistniejąca oferta → błąd tej oferty, reszta działa", async () => {
    const { body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ["99999999999", "66666666666"] });
    assert.strictEqual(body.results[0].ok, false);
    assert.ok(body.results[0].error);
    assert.strictEqual(body.results[1].ok, true);
  });
  await test("galerie: 21 ofert → odmowa całego żądania", async () => {
    const ids = Array.from({ length: 21 }, (_, i) => String(10000000000 + i));
    const { status, body } = await post(galleriesRoute, "/api/thumbnails/galleries", { accountId: env.accountId, offerIds: ids });
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "too_many_offers");
  });

  // ================= KLASYFIKACJA =================
  await test("klasyfikacja: model spoza białej listy → 400, zero wywołań", async () => {
    calls = [];
    const { status, body } = await classify([{ offerId: "18982111806" }], "claude-opus-5");
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "model_not_allowed");
    assert.strictEqual(calls.length, 0);
  });
  await test("klasyfikacja: 6 ofert → odmowa całego żądania", async () => {
    calls = [];
    const offers = Array.from({ length: 6 }, (_, i) => ({ offerId: String(20000000000 + i) }));
    const { status, body } = await classify(offers);
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "too_many_offers");
    assert.strictEqual(calls.length, 0);
  });
  await test("klasyfikacja: NIVEA → 0 wywołań modelu, oferta w raporcie jako wykluczona", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "22222222222" }]);
    assert.strictEqual(calls.length, 0);
    assert.ok(body.results[0].excluded.includes("NIVEA"));
  });
  await test("klasyfikacja: cała galeria jednym wywołaniem, warianty 512 px, tytuł w wiadomości", async () => {
    resetStore(env.dataDir);
    calls = [];
    const { status, body } = await classify([{ offerId: "18982111806" }]);
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
    const content = calls[0].messages[0].content;
    assert.deepStrictEqual(content.filter((c) => c.type === "image").map((c) => c.source.url), [S512(1), S512(2), S512(3), S512(4)]);
    assert.ok(content[content.length - 1].text.includes("ESSENCE Poutline"));
    assert.strictEqual(calls[0].model, HAIKU);
    assert.strictEqual(calls[0].thinking, undefined, "Haiku nie dostaje pola thinking");
    const r = body.results[0];
    assert.deepStrictEqual(r.images.map((i) => i.code), ["S S 0 0 0 9", "P W 0 1 0 9", "P W 0 1 0 9", "P W 0 1 0 9"]);
    assert.ok(body.costUsd > 0);
    assert.strictEqual(writes(), 0, "Allegro tylko czytane");
  });
  await test("klasyfikacja: etapowanie `only` → model widzi tylko wskazane zdjęcia, reszta „skipped”", async () => {
    resetStore(env.dataDir);
    calls = [];
    const { status, body } = await classify([{ offerId: "18982111806", only: [IMG(1), IMG(3)] }]);
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
    const sent = calls[0].messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);
    assert.deepStrictEqual(sent, [S512(1), S512(3)]);
    const r = body.results[0];
    assert.deepStrictEqual(r.images.map((i) => i.url), [IMG(1), IMG(2), IMG(3), IMG(4)], "kolejność i komplet galerii z serwera");
    assert.deepStrictEqual(r.images.map((i) => i.source), ["model", "skipped", "model", "skipped"]);
    assert.strictEqual(r.images[1].code, null);
    assert.ok(!r.images[1].error, "pominięte w turze to nie awaria");
  });
  await test("klasyfikacja: tura 2 dosyła resztę — tura 1 z cache, płacimy tylko za nowe", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "18982111806", only: [IMG(2), IMG(4)] }]);
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url), [S512(2), S512(4)]);
    assert.deepStrictEqual(body.results[0].images.map((i) => i.source), ["skipped", "model", "skipped", "model"]);
  });
  await test("klasyfikacja: `only` spoza galerii → 0 wywołań i 0 kosztu", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "18982111806", only: ["https://a.allegroimg.com/original/obce"] }]);
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(body.costUsd, 0);
    assert.ok(body.results[0].images.every((i) => i.source === "skipped"));
  });

  await test("klasyfikacja: powtórka tej samej oferty → 0 wywołań (cache)", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "18982111806" }]);
    assert.strictEqual(calls.length, 0);
    assert.ok(body.results[0].images.every((i) => i.source === "cache"));
    assert.strictEqual(body.costUsd, 0);
  });
  await test("klasyfikacja: Sonnet 5 dostaje thinking: disabled", async () => {
    resetStore(env.dataDir);
    calls = [];
    await classify([{ offerId: "66666666666" }], SONNET5);
    assert.deepStrictEqual(calls[0].thinking, { type: "disabled" });
  });

  // Sprawdzenie treści białej miniatury (03.11): sama miniatura z odczytu serwera.
  await test("miniatura: `source: thumb` → model widzi tylko zdjęcie 1, odpowiedź z jednym zdjęciem i Erotyką", async () => {
    resetStore(env.dataDir);
    calls = [];
    const { status, body } = await classify([{ offerId: "18982111806", source: "thumb", only: [IMG(3)] }]);
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url), [S512(1)], "`only` nie zmienia zdjęcia — wybiera serwer");
    const r = body.results[0];
    assert.strictEqual(r.source, "thumb");
    assert.deepStrictEqual(r.images.map((i) => i.url), [IMG(1)]);
    assert.strictEqual(r.images[0].code, "S S 0 0 0 9");
    assert.strictEqual(r.erotica, false);
    assert.strictEqual(writes(), 0, "Allegro tylko czytane");
  });
  await test("miniatura: Erotyka z drzewa kategorii", async () => {
    const { body } = await classify([{ offerId: "33333333333", source: "thumb" }]);
    assert.strictEqual(body.results[0].erotica, true);
  });
  await test("miniatura: NIVEA → 0 wywołań modelu", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "22222222222", source: "thumb" }]);
    assert.strictEqual(calls.length, 0);
    assert.ok(body.results[0].excluded.includes("NIVEA"));
  });
  await test("miniatura: oferta na zdjęciach karty → błąd oferty, 0 wywołań", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "55555555555", source: "thumb" }]);
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(body.results[0].ok, false);
    assert.ok(body.results[0].error.includes("karty produktu"));
  });
  await test("sędzia: Sonnet 5.5 na białej liście analizy zdjęć", async () => {
    resetStore(env.dataDir);
    calls = [];
    const { status } = await classify([{ offerId: "66666666666" }], "claude-sonnet-5-5");
    assert.strictEqual(status, 200);
    assert.strictEqual(calls[0].model, "claude-sonnet-5-5");
  });

  // „Sprawdź klucz” i wpis „[thumbnails] ocena” (04.11).
  const verifyRoute = require(path.join(OUT_DIR, "app", "api", "settings", "anthropic-key", "verify", "route.js"));
  await test("sprawdź klucz: klucz serwera przyjęty → ok, modele aplikacji dostępne, klucz nie wraca", async () => {
    modelsCalls = [];
    modelsReply = { status: 200, body: { data: [{ id: "claude-haiku-5-5" }, { id: "claude-sonnet-5-5" }] } };
    const res = await verifyRoute.POST();
    const body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.strictEqual(body.source, "env");
    assert.deepStrictEqual(body.models.map((m) => m.available), [true, true]);
    assert.strictEqual(modelsCalls.length, 1);
    assert.strictEqual(modelsCalls[0].key, "test-key-atrapa", "pyta tym kluczem, którego używa serwer");
    assert.strictEqual(modelsCalls[0].cache, "no-store");
    assert.ok(!JSON.stringify(body).includes("test-key-atrapa"), "klucz nie trafia do odpowiedzi");
  });
  await test("sprawdź klucz: Anthropic 401 → „nieważny”, bez wywołania płatnego modelu", async () => {
    calls = [];
    modelsReply = { status: 401, body: { error: { type: "authentication_error", message: "invalid x-api-key" } } };
    const body = await (await verifyRoute.POST()).json();
    assert.strictEqual(body.ok, false);
    assert.match(body.message, /nieważny/);
    assert.strictEqual(calls.length, 0, "żadnego POST /v1/messages");
    modelsReply = { status: 200, body: { data: [{ id: "claude-haiku-5-5" }, { id: "claude-sonnet-5-5" }] } };
  });
  await test("log oceny: model / pamięć / bez oceny i pierwszy błąd (odrzucony klucz)", async () => {
    const lines = [];
    console.log = (...a) => lines.push(a);
    try {
      resetStore(env.dataDir);
      await classify([{ offerId: "66666666666", source: "thumb" }]);
      await classify([{ offerId: "66666666666", source: "thumb" }]);
      const prev = reply;
      reply = () => ({ status: 401, error: "invalid x-api-key" });
      resetStore(env.dataDir);
      await classify([{ offerId: "66666666666", source: "thumb" }]);
      reply = prev;
    } finally {
      console.log = () => {};
    }
    const ocena = lines.filter((a) => a[0] === "[thumbnails] ocena").map((a) => a[1]);
    assert.strictEqual(ocena.length, 3);
    assert.deepStrictEqual([ocena[0].zdjecia.model, ocena[1].zdjecia.pamiec, ocena[2].zdjecia.bezOceny], [1, 1, 1]);
    assert.strictEqual(ocena[0].zrodla, "thumb");
    assert.ok(ocena[0].kosztUsd > 0 && ocena[1].kosztUsd === 0);
    assert.match(ocena[2].pierwszyBlad, /401/);
    assert.ok(!JSON.stringify(ocena).includes("test-key-atrapa"), "klucz nie trafia do logu");
  });

  await test("klasyfikacja: ta sama treść (pHash) i tytuł na innej ofercie → cache, mimo innych adresów", async () => {
    resetStore(env.dataDir);
    // Oferta 18982111806 i 44444444444 mają różne tytuły — sprawdzamy na dwóch
    // kopiach tej samej oferty: zmieniamy tytuł kopii na identyczny.
    const copy = OFFERS.find((o) => o.id === "44444444444");
    const original = OFFERS.find((o) => o.id === "18982111806");
    const mock2 = await startAllegroMock({
      offers: [original, { ...copy, name: original.name }],
      categories: CATEGORIES,
    });
    useMock(mock2.origin);
    try {
      calls = [];
      await classify([{ offerId: "18982111806", hashes: { [IMG(1)]: "aaaaaaaaaaaaaaaa", [IMG(2)]: "bbbbbbbbbbbbbbbb", [IMG(3)]: "cccccccccccccccc", [IMG(4)]: "dddddddddddddddd" } }]);
      assert.strictEqual(calls.length, 1);
      calls = [];
      const { body } = await classify([{ offerId: "44444444444", hashes: { [IMG(11)]: "aaaaaaaaaaaaaaaa", [IMG(12)]: "bbbbbbbbbbbbbbbb" } }]);
      assert.strictEqual(calls.length, 0, "kopia na innym adresie trafia w cache po pHash");
      assert.deepStrictEqual(body.results[0].images.map((i) => i.source), ["cache", "cache"]);
    } finally {
      await mock2.close();
      useMock(mock.origin);
    }
  });
  await test("klasyfikacja: ten sam pHash, INNY tytuł → nowe wywołanie (warianty 03/04)", async () => {
    calls = [];
    await classify([{ offerId: "44444444444", hashes: { [IMG(11)]: "aaaaaaaaaaaaaaaa", [IMG(12)]: "bbbbbbbbbbbbbbbb" } }]);
    assert.strictEqual(calls.length, 1);
  });

  await test("klasyfikacja: odpowiedź niezgodna z kontraktem → jedna poprawka → wynik", async () => {
    resetStore(env.dataDir);
    calls = [];
    const saved = reply;
    reply = (_p, n, k) =>
      k === 1
        ? { text: '{"zdjecia":{"1":"P W 0 1 0 9"}}' } // za mało ocen
        : { text: JSON.stringify({ zdjecia: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), "P W 0 1 0 8"])) }) };
    console.error = () => {};
    try {
      const { body } = await classify([{ offerId: "66666666666" }]);
      assert.strictEqual(calls.length, 2);
      assert.ok(body.results[0].images.every((i) => i.code === "P W 0 1 0 8"));
      assert.ok(calls[1].messages.length === 3, "druga próba z korektą");
    } finally {
      reply = saved;
      console.error = errLog;
    }
  });
  await test("klasyfikacja: dwa razy zły kontrakt → zdjęcia BEZ OCENY (nie „packshot”)", async () => {
    resetStore(env.dataDir);
    calls = [];
    const saved = reply;
    reply = () => ({ text: "Na zdjęciach widać pomadki." });
    console.error = () => {};
    try {
      const { body } = await classify([{ offerId: "66666666666" }]);
      assert.strictEqual(calls.length, 2);
      assert.ok(body.results[0].images.every((i) => i.code === null && i.source === "failed"));
      assert.ok(body.results[0].images[0].error);
    } finally {
      reply = saved;
      console.error = errLog;
    }
  });
  await test("klasyfikacja: odmowa modelu w paczce → ocena pojedynczo, winne zdjęcie bez oceny", async () => {
    resetStore(env.dataDir);
    calls = [];
    const saved = reply;
    reply = (p, n) => {
      const urls = p.messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);
      if (urls.includes(S512(22))) return { text: "", stop: "refusal" };
      return { text: JSON.stringify({ zdjecia: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), "P W 0 1 0 9"])) }) };
    };
    try {
      const { body } = await classify([{ offerId: "66666666666" }]);
      assert.strictEqual(calls.length, 4, "1 paczka + 3 pojedynczo");
      assert.deepStrictEqual(body.results[0].images.map((i) => i.code), ["P W 0 1 0 9", null, "P W 0 1 0 9"]);
    } finally {
      reply = saved;
    }
  });
  await test("klasyfikacja: wariant 512 px niedostępny → powtórka z oryginałami", async () => {
    resetStore(env.dataDir);
    calls = [];
    const saved = reply;
    reply = (p, n) => {
      const urls = p.messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);
      if (urls.some((u) => u.includes("/s512/"))) return { status: 400, error: "Could not fetch image from URL" };
      return { text: JSON.stringify({ zdjecia: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), "P W 0 1 0 9"])) }) };
    };
    console.warn = () => {};
    try {
      const { body } = await classify([{ offerId: "66666666666" }]);
      assert.strictEqual(calls.length, 2);
      assert.ok(calls[1].messages[0].content.filter((c) => c.type === "image").every((c) => c.source.url.includes("/original/")));
      assert.ok(body.results[0].images.every((i) => i.code === "P W 0 1 0 9"));
    } finally {
      reply = saved;
    }
  });
  await test("klasyfikacja: oferta bez własnych zdjęć → błąd oferty, zero wywołań", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "55555555555" }]);
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(body.results[0].ok, false);
    assert.ok(body.results[0].error.includes("karty produktu"));
  });
  await test("klasyfikacja: brak klucza API → 400, zero wywołań", async () => {
    const savedKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "";
    calls = [];
    try {
      const { status, body } = await classify([{ offerId: "66666666666" }]);
      assert.strictEqual(status, 400);
      assert.strictEqual(body.code, "missing_api_key");
      assert.strictEqual(calls.length, 0);
    } finally {
      process.env.ANTHROPIC_API_KEY = savedKey;
    }
  });
  // ================= KARTA PRODUKTU (etap 2, ścieżka C) =================
  const catalog = (offerIds) => post(catalogRoute, "/api/thumbnails/catalog", { accountId: env.accountId, offerIds });
  await test("katalog: oferta powiązana z produktem — zdjęcia z productSet, bez zapytań do katalogu", async () => {
    const before = mock.calls.filter((c) => c.path.startsWith("/sale/products")).length;
    const { status, body } = await catalog(["18982111806"]);
    assert.strictEqual(status, 200);
    const c = body.results[0].catalog;
    assert.strictEqual(c.status, "found");
    assert.strictEqual(c.source, "offer");
    assert.deepStrictEqual(c.images, [IMG(90)]);
    assert.strictEqual(mock.calls.filter((x) => x.path.startsWith("/sale/products")).length, before);
  });
  await test("katalog: produkt powiązany, ale bez zdjęć w ofercie → GET /sale/products/{id}", async () => {
    const { body } = await catalog(["77777777771"]);
    const c = body.results[0].catalog;
    assert.strictEqual(c.status, "found");
    assert.strictEqual(c.source, "product");
    assert.deepStrictEqual(c.images, [IMG(94)]);
    assert.strictEqual(c.productName, "Kredka z karty");
  });
  await test("katalog: EAN jednego produktu → znaleziony po GTIN", async () => {
    const { body } = await catalog(["77777777772"]);
    const c = body.results[0].catalog;
    assert.strictEqual(c.status, "found");
    assert.strictEqual(c.source, "gtin");
    assert.strictEqual(c.productId, "prod-uniq");
    assert.deepStrictEqual(c.images, [IMG(95), IMG(96)]);
    const q = mock.calls.filter((x) => x.path === "/sale/products").length;
    assert.ok(q >= 1);
  });
  await test("katalog: EAN dwóch produktów → wymaga decyzji, bez zgadywania", async () => {
    const { body } = await catalog(["77777777773"]);
    const c = body.results[0].catalog;
    assert.strictEqual(c.status, "ambiguous");
    assert.deepStrictEqual(c.images, []);
    assert.deepStrictEqual(c.candidates.map((p) => p.id).sort(), ["prod-a", "prod-b"]);
  });
  await test("katalog: bez EAN i bez produktu → no_ean; EAN spoza katalogu → not_found", async () => {
    const { body } = await catalog(["77777777774", "77777777775"]);
    assert.strictEqual(body.results[0].catalog.status, "no_ean");
    assert.strictEqual(body.results[1].catalog.status, "not_found");
  });
  await test("katalog: NIVEA → wykluczona, bez zapytań o katalog", async () => {
    const before = mock.calls.filter((c) => c.path.startsWith("/sale/products")).length;
    const { body } = await catalog(["22222222222"]);
    assert.ok(body.results[0].excluded.includes("NIVEA"));
    assert.strictEqual(body.results[0].catalog, undefined);
    assert.strictEqual(mock.calls.filter((c) => c.path.startsWith("/sale/products")).length, before);
  });
  await test("katalog: 11 ofert → odmowa całego żądania", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(30000000000 + i));
    const { status, body } = await catalog(ids);
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "too_many_offers");
  });
  await test("katalog: Allegro odmawia dostępu (403) → no_permission, trasa nie wywraca się", async () => {
    const forbidden = await startAllegroMock({ offers: OFFERS, categories: CATEGORIES, products: PRODUCTS, productsForbidden: true });
    useMock(forbidden.origin);
    try {
      const { status, body } = await catalog(["77777777772"]);
      assert.strictEqual(status, 200);
      assert.strictEqual(body.results[0].ok, true);
      assert.strictEqual(body.results[0].catalog.status, "no_permission");
    } finally {
      useMock(mock.origin);
      await forbidden.close();
    }
  });
  await test("ocena karty produktu: zdjęcia KARTY (ustalone przez serwer) jednym wywołaniem, tytuł oferty", async () => {
    resetStore(env.dataDir);
    calls = [];
    const { status, body } = await classify([{ offerId: "77777777772", source: "catalog" }]);
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
    const urls = calls[0].messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);
    assert.deepStrictEqual(urls, [S512(95), S512(96)]);
    const text = calls[0].messages[0].content.filter((c) => c.type === "text").map((c) => c.text).join(" ");
    assert.ok(text.includes("Kredka z EAN, bez powiązania"));
    assert.strictEqual(body.results[0].source, "catalog");
    assert.deepStrictEqual(body.results[0].images.map((i) => i.url), [IMG(95), IMG(96)]);
  });
  await test("ocena karty produktu: brak karty / kilka produktów → błąd oferty, zero wywołań modelu", async () => {
    calls = [];
    const { body } = await classify([
      { offerId: "77777777773", source: "catalog" },
      { offerId: "77777777774", source: "catalog" },
    ]);
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(body.results[0].ok, false);
    assert.ok(body.results[0].error.includes("2 produkty"));
    assert.strictEqual(body.results[1].ok, false);
  });
  await test("ocena karty produktu: NIVEA → 0 wywołań modelu", async () => {
    calls = [];
    const { body } = await classify([{ offerId: "22222222222", source: "catalog" }]);
    assert.strictEqual(calls.length, 0);
    assert.ok(body.results[0].excluded);
  });

  await test("całość: żadna trasa nie zapisuje w Allegro", async () => {
    assert.strictEqual(writes(), 0);
  });

  await mock.close();
  console.log = log;
  console.warn = warn;
  global.fetch = realFetch;
  console.log(`\nthumbnail-routes: ${passed} testów przeszło`);
  if (failures.length) {
    console.error(`${failures.length} NIEUDANYCH: ${failures.join("; ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
