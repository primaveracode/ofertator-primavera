/**
 * ZAKAZ ANALIZY NIVEA — test PRAWDZIWEJ trasy `POST /api/cleanup/analyze`
 * przeciwko atrapie API Allegro, z podsłuchem wywołań Anthropic.
 *
 * 🔴 Decyzja użytkownika (2026-09-30): oferta z „NIVEA" w tytule nie może
 * trafić do modelu w ŻADNYM trybie. Sedno testu: dla takiej oferty licznik
 * wywołań Anthropic MUSI zostać na zero, a oferta nie może zniknąć z raportu.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/analyze-exclusion.test.js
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/aa${n}/plik-${n}`;

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  // Podsłuch Anthropic: wszystko inne (atrapa Allegro) idzie normalnie.
  let anthropicCalls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const payload = JSON.parse(init.body);
      anthropicCalls.push(payload);
      const count = payload.messages[0].content.filter((c) => c.type === "image").length;
      // Pełny ruleset ma prompt jako tablicę bloków i oczekuje tablicy ocen.
      const text = Array.isArray(payload.system)
        ? JSON.stringify(Array.from({ length: count }, (_, i) => ({ photo_index: i, verdict: "CLEAN", categories: [], confidence: 0.9, evidence: "" })))
        : JSON.stringify({ oceny: Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), "C"])) });
      return new Response(
        JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return realFetch(url, init);
  };

  const log = console.log;
  console.log = () => {};
  const { POST } = require(path.join(OUT_DIR, "app", "api", "cleanup", "analyze", "route.js"));

  async function analyze(offerIds, mode) {
    const req = new Request("http://localhost/api/cleanup/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accountId: env.accountId,
        offerIds,
        settings: { sensitivity: "medium", criteria: {}, skipFirstImage: false, mode, model: "claude-sonnet-5" },
      }),
    });
    const res = await POST(req);
    return { status: res.status, body: await res.json() };
  }

  const mock = await startAllegroMock({
    offers: [
      { id: "11111111111", name: "NIVEA Q10 PRZECIWZMARSZCZKOWY Serum 30ml", status: "ACTIVE", images: [IMG(1), IMG(2), IMG(3)] },
      { id: "22222222222", name: "Nivea Men Sensitive pianka do golenia", status: "ACTIVE", images: [IMG(4)] },
      { id: "33333333333", name: "L'Oreal Revitalift Filler serum 30ml", status: "ACTIVE", images: [IMG(5), IMG(6)] },
    ],
  });
  useMock(mock.origin);

  for (const mode of ["infographic", "full"]) {
    await test(`[${mode}] oferta NIVEA: ZERO wywołań Anthropic, oferta w raporcie jako pominięta`, async () => {
      resetStore(env.dataDir);
      anthropicCalls = [];
      const r = await analyze(["11111111111"], mode);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(anthropicCalls.length, 0, "model NIE MOŻE być wołany dla NIVEA");
      const offer = r.body.results[0];
      assert.ok(offer.excluded && offer.excluded.includes("NIVEA"), "powód zakazu w wyniku");
      assert.strictEqual(offer.images.length, 0, "żadne zdjęcie nie ma oceny");
      assert.strictEqual(offer.imageCount, 3, "liczba zdjęć widoczna, choć nieoceniana");
      assert.strictEqual(r.body.analyzedImages, 0);
    });

    await test(`[${mode}] mieszana paczka: NIVEA pominięte, reszta analizowana normalnie`, async () => {
      resetStore(env.dataDir);
      anthropicCalls = [];
      const r = await analyze(["11111111111", "22222222222", "33333333333"], mode);
      assert.strictEqual(r.status, 200);
      const urlsSent = anthropicCalls.flatMap((p) =>
        p.messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url),
      );
      assert.ok(urlsSent.length > 0, "zwykła oferta ma zostać przeanalizowana");
      assert.ok(
        urlsSent.every((u) => u.includes("aa5/") || u.includes("aa6/")),
        `do modelu poszły wyłącznie zdjęcia oferty bez NIVEA: ${urlsSent.join(", ")}`,
      );
      const byId = Object.fromEntries(r.body.results.map((o) => [o.offerId, o]));
      assert.ok(byId["11111111111"].excluded);
      assert.ok(byId["22222222222"].excluded, "„Nivea Men” też objęte zakazem");
      assert.ok(!byId["33333333333"].excluded);
      assert.strictEqual(byId["33333333333"].images.length, 2);
      assert.strictEqual(r.body.results.length, 3, "żadna oferta nie znika z raportu");
    });
  }

  console.log = log;
  global.fetch = realFetch;
  await mock.close();

  console.log(`\nZaliczone: ${passed}`);
  if (failures.length) {
    console.log(`NIEZALICZONE: ${failures.length}`);
    process.exit(1);
  }
  console.log("Wszystkie testy zakazu NIVEA przeszly.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
