/**
 * TESTY TRASY OCENY AI DUBLI (`POST /api/dedup/ai`, D-32 z 23.11.2026) — atrapa Allegro
 * i PODSTAWIONE API Anthropic (żadnego realnego wywołania, żadnego kosztu).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-ai-routes.test.js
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
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const EAN = "5901234123457";
const KEY = "05901234123457";

/** Podstawione API Anthropic: kolejka odpowiedzi + licznik wywołań. */
const anthropic = { calls: [], replies: [] };
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.anthropic.com/")) {
    anthropic.calls.push(JSON.parse(init.body));
    const reply = anthropic.replies.shift() ?? { status: 500, body: { error: { message: "brak odpowiedzi w kolejce" } } };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }
  return realFetch(url, init);
};
const modelReply = (grupy, usage = { input_tokens: 1000, output_tokens: 200 }) => ({
  status: 200,
  body: { content: [{ type: "text", text: JSON.stringify({ grupy }) }], stop_reason: "end_turn", usage },
});

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";
  const route = require(path.join(OUT_DIR, "app", "api", "dedup", "ai", "route.js"));
  const post = async (body) => {
    const res = await route.POST(
      new Request("http://localhost/api/dedup/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    return { status: res.status, body: await res.json() };
  };

  async function scenario(offers, run) {
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    resetStore(env.dataDir);
    anthropic.calls.length = 0;
    anthropic.replies.length = 0;
    try {
      return await run(mock);
    } finally {
      await mock.close();
    }
  }

  const colors = [
    { id: "960000001", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
    { id: "960000002", ean: EAN, name: "Lakier OPI różowy 15 ml" },
    { id: "960000003", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
  ];
  const ids = colors.map((o) => o.id);

  await test("model spoza listy -> 400 bad_model, zero wywolan", async () => {
    await scenario(colors, async () => {
      const r = await post({ accountId: env.accountId, model: "claude-opus-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "bad_model");
      assert.strictEqual(anthropic.calls.length, 0);
    });
  });

  await test("ponad limit grup -> odmowa CALOSCI (too_many_groups)", async () => {
    await scenario([], async () => {
      const groups = Array.from({ length: 41 }, (_, i) => ({ key: `k${i}`, offerIds: ["1", "2"] }));
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_groups");
    });
  });

  await test("grupa bez par niepewnych -> pominieta bez wywolania AI", async () => {
    await scenario(
      [
        { id: "960000011", ean: EAN, name: "Krem Nivea 50 ml" },
        { id: "960000012", ean: EAN, name: "Krem Nivea 50 ml" },
      ],
      async () => {
        const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ["960000011", "960000012"] }] });
        assert.strictEqual(r.status, 200);
        assert.match(r.body.groups[0].skipped, /nic do oceny/);
        assert.strictEqual(anthropic.calls.length, 0);
        assert.strictEqual(r.body.costUsd, 0);
      },
    );
  });

  await test("ocena: AI rozdziela kolory -> rozstrzygniecia DIFFERENT, zapis, drugi raz z pamieci bez kosztu", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(
        modelReply([
          {
            klucz: KEY,
            produkty: [
              { oferty: ["960000001", "960000003"], pewnosc: "wysoka", uzasadnienie: "czerwony" },
              { oferty: ["960000002"], pewnosc: "wysoka", uzasadnienie: "różowy" },
            ],
          },
        ]),
      );
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(anthropic.calls.length, 1);
      const call = anthropic.calls[0];
      assert.strictEqual(call.model, "claude-haiku-5-5");
      assert.deepStrictEqual(call.thinking, { type: "disabled" });
      assert.ok(!("temperature" in call), "Haiku 5.5 nie przyjmuje temperature");
      assert.ok(call.messages[0].content.includes("Lakier OPI różowy 15 ml"), "treść ofert pobrana przez serwer");
      const g = r.body.groups[0];
      assert.deepStrictEqual(
        g.verdicts.map((v) => `${v.a}|${v.b}|${v.relation}`),
        ["960000001|960000002|DIFFERENT", "960000002|960000003|DIFFERENT"],
      );
      assert.ok(r.body.costUsd > 0);
      // Drugi raz: wszystkie pary niepewne rozstrzygnięte → z pamięci, bez wywołania.
      const r2 = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(anthropic.calls.length, 1, "drugie uruchomienie bez wywołania AI");
      assert.strictEqual(r2.body.groups[0].fromCache, true);
      assert.strictEqual(r2.body.costUsd, 0);
    });
  });

  await test("niespojna odpowiedz AI -> grupa pominieta, nic nie zapisane", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(modelReply([{ klucz: KEY, produkty: [{ oferty: ["960000001"], pewnosc: "wysoka" }] }]));
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.match(r.body.groups[0].skipped, /nie przypisało wszystkich ofert/);
      assert.strictEqual(r.body.groups[0].verdicts.length, 0);
    });
  });

  await test("limit Anthropic (429) -> blad 429 z retryAfter, bez zgadywania", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push({ status: 429, body: { error: { message: "rate limit" } } });
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 429);
      assert.strictEqual(r.body.code, "rate_limited");
    });
  });

  await test("oferty nie ma w Allegro -> grupa pominieta z powodem", async () => {
    await scenario(colors.slice(0, 2), async () => {
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.match(r.body.groups[0].skipped, /nie udało się pobrać ofert 960000003/);
      assert.strictEqual(anthropic.calls.length, 0);
    });
  });

  await test("D-33: odczyt rozstrzygniec porcjami (1201 par) — wyniki na swoich miejscach", async () => {
    resetStore(env.dataDir);
    const aiServer = require(path.join(OUT_DIR, "lib", "dedup-ai-server.js"));
    const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
    const pairs = Array.from({ length: 1201 }, (_, i) => [
      { id: String(970000000 + i), name: `Lakier ${i}`, rawEan: EAN },
      { id: "979999999", name: "Lakier wzorcowy", rawEan: EAN },
    ]);
    const verdict = (relation) => ({ relation, reason: "atrapa", model: "claude-haiku-5-5", at: "2026-11-23T10:00:00Z" });
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[0]), verdict("SAME"));
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[600]), verdict("DIFFERENT"));
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[1200]), verdict("SAME"));
    const rows = await aiServer.readPairVerdicts(pairs);
    assert.strictEqual(rows.length, 1201);
    assert.deepStrictEqual(
      rows.map((r, i) => (r ? `${i}:${r.relation}` : null)).filter(Boolean),
      ["0:SAME", "600:DIFFERENT", "1200:SAME"],
    );
  });

  console.log(`\nOcena AI dubli (atrapa): ${passed} OK, ${failures.length} błędów`);
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
