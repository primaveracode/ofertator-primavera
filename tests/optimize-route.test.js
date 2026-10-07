/**
 * TRASA `POST /api/optimize` (optymalizacja tytułów, PŁATNA) — bramki przed
 * wywołaniem modelu. Podsłuch Anthropic, zero sieci, zero kosztów.
 *
 * Audyt 07.10.2026: tytuł nie miał limitu długości — wklejony dokument jako
 * „tytuł" poszedłby do modelu w całości. Sedno testu: odmowa PRZED modelem.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/optimize-route.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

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

const HAIKU = "claude-haiku-4-5-20251001";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  let calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/")) {
      calls.push(init?.body ? JSON.parse(init.body) : null);
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "MAYBELLINE Superstay pomadka 130" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return realFetch(url, init);
  };

  const { NextRequest } = require("next/server");
  const { POST } = require(path.join(OUT_DIR, "app", "api", "optimize", "route.js"));
  const optimize = async (body) => {
    const res = await POST(new NextRequest("http://localhost/api/optimize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  };

  await test("tytuł dłuższy niż 500 znaków → 400 title_too_long, ZERO wywołań modelu", async () => {
    calls = [];
    const { status, body } = await optimize({ title: "Zażółć gęślą jaźń ".repeat(40), model: HAIKU });
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "title_too_long");
    assert.strictEqual(calls.length, 0);
  });
  await test("tytuł dokładnie 500 znaków → przechodzi do modelu", async () => {
    calls = [];
    const { status } = await optimize({ title: "a".repeat(500), model: HAIKU });
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
  });
  await test("zwykły tytuł → jedno wywołanie, wynik w odpowiedzi", async () => {
    calls = [];
    const { status, body } = await optimize({ title: "Maybelline pomadka Superstay Vinyl Ink 130", model: HAIKU });
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(body.title, "MAYBELLINE Superstay pomadka 130");
  });
  await test("pusty tytuł → 400, zero wywołań", async () => {
    calls = [];
    const { status } = await optimize({ title: "   ", model: HAIKU });
    assert.strictEqual(status, 400);
    assert.strictEqual(calls.length, 0);
  });
  await test("prompt systemowy ponad 12 000 znaków → 400, zero wywołań", async () => {
    calls = [];
    const { status, body } = await optimize({ title: "Pomadka", model: HAIKU, systemPrompt: "x".repeat(12_001) });
    assert.strictEqual(status, 400);
    assert.strictEqual(body.code, "system_prompt_too_long");
    assert.strictEqual(calls.length, 0);
  });

  global.fetch = realFetch;
  console.log(`\nZaliczone: ${passed}`);
  if (failures.length) {
    console.log(`NIEZALICZONE: ${failures.length}`);
    process.exit(1);
  }
  console.log("Wszystkie testy trasy optymalizacji tytułów przeszly.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
