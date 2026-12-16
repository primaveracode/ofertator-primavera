/**
 * Partia 4 audytu funkcji 10.12.2026 — zakaz NIVEA i twarde wejście tras, na atrapie Allegro
 * i podsłuchu Anthropic (zero prawdziwych wywołań modelu).
 *
 * Pilnuje, że:
 *  - W4: zapisy „NIVEA” z akcentem, znakiem zerowej szerokości, pełną szerokością, odstępami
 *    między literami albo cyrylicą NIE trafiają do modelu w 04; „niveau” i zwykłe tytuły — trafiają,
 *  - W5: publikacja 08 (tryb operacji 08) dla oferty NIVEA = zero PATCH, nawet ze spreparowanego żądania;
 *    ta sama oferta w 09 (bez trybu 08) — zapis działa (zakaz dotyczy tylko 08 i oceny modelem),
 *  - D4: analiza 04 bez `settings.mode` = tryb infografik (ten sam prompt), pełny ruleset tylko na `"full"`,
 *  - D8: podgląd AI w 05 z modelem spoza białej listy = 400 `model_not_allowed`, zero wywołań modelu.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-partia4.test.js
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

const H = "https://a.allegroimg.com";
const img = (a, b) => `${H}/original/${a}/${b}/plik`;

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  const exclusions = require(path.join(OUT_DIR, "lib", "analysis-exclusions.js"));
  const { THUMBNAIL_OP_MODE } = require(path.join(OUT_DIR, "lib", "thumbnail-publish.js"));

  // Podsłuch Anthropic: odpowiedź-atrapa w kształcie trybu (infografiki / pełny ruleset / opis).
  let anthropicCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const payload = JSON.parse(init.body);
      anthropicCalls.push(payload);
      const content = payload.messages?.[0]?.content;
      const count = Array.isArray(content) ? content.filter((c) => c.type === "image").length : 0;
      const text = Array.isArray(payload.system)
        ? JSON.stringify(Array.from({ length: count }, (_, i) => ({ photo_index: i, verdict: "CLEAN", categories: [], confidence: 0.9, evidence: "" })))
        : JSON.stringify({ oceny: Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), "C"])) });
      return new Response(
        JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return realFetch(input, init);
  };

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => Object.assign(console, { error() {}, warn() {}, log() {} });
  const loud = () => Object.assign(console, keep);
  const route = (p) => require(path.join(OUT_DIR, "app", "api", ...p.split("/"), "route.js"));
  async function call(p, body) {
    const req = new Request(`http://localhost/api/${p}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    req.nextUrl = new URL(req.url);
    const res = await route(p).POST(req);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  async function scenario(offers, fn) {
    resetStore(env.dataDir);
    anthropicCalls = [];
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      await mock.close();
    }
  }
  const analyze = (offerIds, settings) => call("cleanup/analyze", { accountId: env.accountId, offerIds, settings });

  // ---- W4: czysta logika ----
  const BLOCKED = [
    "NIVEA Creme 150 ml",
    "Nivea Men krem",
    "NIVEAMEN pianka",
    "NIVÉA Creme",
    "NI​VEA krem",
    "NIV­EA krem",
    "ＮＩＶＥＡ krem",
    "N I V E A krem",
    "N.I.V.E.A. balsam",
    "NIVЕA krem", // cyrylickie „Е”
  ];
  const ALLOWED = ["Crème de jour niveau 2", "L'Oreal Revitalift serum 30 ml", "Mini vegan balsam", "Uni vea krem do rąk", "Krem Nivelle"];
  await test("W4: warianty zapisu NIVEA wykluczone, inne tytuły nie", () => {
    for (const t of BLOCKED) assert.ok(exclusions.analysisExclusionFor(t), `nie wykluczono: ${JSON.stringify(t)}`);
    for (const t of ALLOWED) assert.strictEqual(exclusions.analysisExclusionFor(t), null, `wykluczono: ${t}`);
  });

  // ---- W4: trasa 04 ----
  for (const title of ["NIVÉA Creme", "NI​VEA krem", "ＮＩＶＥＡ krem", "N I V E A krem"]) {
    await test(`W4: 04 „${JSON.stringify(title)}” → zero wywołań Anthropic, oferta pominięta`, () =>
      scenario([{ id: "465000001", name: title, images: [img("e5", "01"), img("e5", "02")] }], async () => {
        const r = await analyze(["465000001"], { mode: "infographic" });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(anthropicCalls.length, 0, `model wołany ${anthropicCalls.length}×`);
        assert.ok(r.body.results[0].excluded, "brak powodu wykluczenia");
      }));
  }
  await test("W4: 04 zwykły tytuł nadal analizowany", () =>
    scenario([{ id: "465000002", name: "Crème de jour niveau 2", images: [img("e6", "01")] }], async () => {
      const r = await analyze(["465000002"], { mode: "infographic" });
      assert.strictEqual(r.status, 200);
      assert.ok(anthropicCalls.length > 0, "model niewołany");
    }));

  // ---- D4 ----
  await test("D4: 04 bez `settings.mode` = ten sam prompt co tryb infografik; `full` — inny", () =>
    scenario([{ id: "464000001", name: "L'Oreal Revitalift serum 30 ml", images: [img("d4", "01"), img("d4", "02")] }], async () => {
      await analyze(["464000001"], {});
      const def = anthropicCalls.slice();
      resetStore(env.dataDir);
      anthropicCalls = [];
      await analyze(["464000001"], { mode: "infographic" });
      const inf = anthropicCalls.slice();
      resetStore(env.dataDir);
      anthropicCalls = [];
      await analyze(["464000001"], { mode: "full" });
      const full = anthropicCalls.slice();
      assert.ok(def.length > 0 && inf.length > 0 && full.length > 0);
      assert.deepStrictEqual(def[0].system, inf[0].system, "domyślny prompt ≠ tryb infografik");
      assert.notDeepStrictEqual(full[0].system, inf[0].system, "„full” nie przełącza na pełny ruleset");
    }));

  // ---- W5 ----
  const op = (mode) => ({ id: `op-p4-${Date.now()}`, note: "", ean: null, title: "test", mode, files: [] });
  const applyBody = (offerId, mode) => ({
    op: op(mode),
    dryRun: false,
    items: [{ accountId: env.accountId, offerId, expected: [img("f8", "01"), img("f8", "02")], target: [img("f8", "99"), img("f8", "02")] }],
  });
  for (const title of ["Nivea Creme 150 ml", "N I V E A krem 150 ml"]) {
    await test(`W5: publikacja 08 dla „${title}” (spreparowane żądanie) → pominięta, zero PATCH`, () =>
      scenario([{ id: "468000001", name: title, images: [img("f8", "01"), img("f8", "02")] }], async (mock) => {
        const r = await call("ean-photos/apply", applyBody("468000001", THUMBNAIL_OP_MODE));
        const o = r.body?.results?.[0] ?? {};
        assert.strictEqual(mock.countCalls("PATCH "), 0, `poszło ${mock.countCalls("PATCH ")} PATCH`);
        assert.strictEqual(o.status, "skipped", JSON.stringify(o));
        assert.match(o.message, /NIVEA/);
      }));
  }
  await test("W5: ta sama oferta NIVEA w 09 (bez trybu 08) → zapis działa (zakaz tylko 08 i ocena modelem)", () =>
    scenario([{ id: "468000002", name: "Nivea Creme 150 ml", images: [img("f8", "01"), img("f8", "02")] }], async (mock) => {
      const r = await call("ean-photos/apply", applyBody("468000002", "Zmiana zdjęć po EAN"));
      const o = r.body?.results?.[0] ?? {};
      assert.ok(mock.countCalls("PATCH ") >= 1, `brak zapisu: ${JSON.stringify(o)}`);
      assert.notStrictEqual(o.status, "skipped", o.message);
    }));

  // ---- D8 ----
  await test("D8: 05 podgląd AI z modelem spoza listy → 400 model_not_allowed, zero wywołań modelu", () =>
    scenario([{ id: "470000001", name: "Krem testowy 50 ml", description: { sections: [{ items: [{ type: "TEXT", content: "<p>Krem.</p>" }] }] } }], async () => {
      const r = await call("descriptions/preview", {
        accountId: env.accountId,
        offerIds: ["470000001"],
        mode: "ai",
        instruction: "Popraw literówki w opisie.",
        model: "claude-opus-5",
      });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body?.code, "model_not_allowed");
      assert.strictEqual(anthropicCalls.length, 0);
    }));
  await test("D8: 05 podgląd ręczny z dowolnym polem model → bez odmowy (model nie jest używany)", () =>
    scenario([{ id: "470000002", name: "Krem testowy 50 ml", description: { sections: [{ items: [{ type: "TEXT", content: "<p>Krem.</p>" }] }] } }], async () => {
      const r = await call("descriptions/preview", {
        accountId: env.accountId,
        offerIds: ["470000002"],
        mode: "manual",
        operations: [{ type: "replace", find: "Krem", replaceWith: "Krem nawilżający" }],
        model: "claude-opus-5",
      });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    }));

  globalThis.fetch = realFetch;
  console.log(`audit-partia4: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
