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
  /** Odpowiedź modelu dla kolejnego wywołania (1, 2, …). */
  let replyText = () => "MAYBELLINE Superstay pomadka 130";
  /** `stop_reason` dla kolejnego wywołania (1, 2, …). */
  let replyStop = () => "end_turn";
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/")) {
      calls.push(init?.body ? JSON.parse(init.body) : null);
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: replyText(calls.length) }], stop_reason: replyStop(calls.length), usage: { input_tokens: 10, output_tokens: 5 } }),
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

  // ---- Strażnik długości (08.10) ----
  const T84 = "Maybelline SuperStay Vinyl Ink pomadka w płynie matowa długotrwała odcień 130 do ust"; // 84 znaki
  const T70 = "Maybelline SuperStay Vinyl Ink pomadka w płynie długotrwała 130 do ust"; // 70 znaków
  const T77 = "Maybelline SuperStay Vinyl Ink pomadka w płynie matowa długotrwała 130 do ust"; // 77 znaków
  const len = (t) => [...t].length;

  await test("strażnik: tytuł ponad 75 znaków → jedna poprawka, zwraca krótszy", async () => {
    calls = [];
    replyText = (n) => (n === 1 ? T84 : T70);
    const { status, body } = await optimize({ title: "Maybelline pomadka 130", model: HAIKU });
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(body.title, T70);
    const fix = calls[1].messages;
    assert.deepStrictEqual(fix.map((m) => m.role), ["user", "assistant", "user"]);
    assert.strictEqual(fix[1].content, T84, "model widzi własną za długą odpowiedź");
    assert.ok(fix[2].content.includes(`${len(T84)} znaków`), "poprawka podaje dokładną liczbę znaków");
  });
  await test("strażnik: tytuł w limicie → bez dodatkowych zapytań", async () => {
    calls = [];
    replyText = () => T70;
    await optimize({ title: "Maybelline pomadka 130", model: HAIKU });
    assert.strictEqual(calls.length, 1);
  });
  await test("strażnik: najwyżej 2 poprawki, potem najkrótsza wersja (UI oznaczy „ponad limit”)", async () => {
    calls = [];
    replyText = (n) => (n === 1 ? T84 : n === 2 ? T77 : T77);
    const { body } = await optimize({ title: "Maybelline pomadka 130", model: HAIKU });
    assert.ok(calls.length <= 3);
    assert.strictEqual(body.title, T77);
  });
  await test("strażnik: „poprawka” dłuższa od oryginału jest odrzucana", async () => {
    calls = [];
    replyText = (n) => (n === 1 ? T77 : T84);
    const { body } = await optimize({ title: "Maybelline pomadka 130", model: HAIKU });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(body.title, T77);
  });
  await test("Haiku 5.5: myślenie wyłączone, bez temperature, zakaz dopisywania odcieni w poleceniu", async () => {
    calls = [];
    replyText = () => T70;
    const { status } = await optimize({ title: "Maybelline pomadka 130", model: "claude-haiku-5-5" });
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(calls[0].thinking, { type: "disabled" });
    assert.strictEqual(calls[0].temperature, undefined);
    assert.strictEqual(calls[0].max_tokens, 256);
    assert.ok(calls[0].messages[0].content.includes("Nie dodawaj nazw odcieni"));
  });

  // ---- Odmowa modelu (09.10) — tekst odmowy nie może wrócić jako tytuł ----
  const SATISFYER = "Satisfyer Pro 2 masażer łechtaczki bezdotykowy wibrator";
  const warn = console.warn;
  console.warn = () => {};
  await test("odmowa: stop_reason refusal → 422 model_refusal, bez tytułu w odpowiedzi", async () => {
    calls = [];
    replyText = () => "I can't help with that.";
    replyStop = () => "refusal";
    const { status, body } = await optimize({ title: SATISFYER, model: "claude-haiku-5-5" });
    assert.strictEqual(status, 422);
    assert.strictEqual(body.code, "model_refusal");
    assert.strictEqual(body.title, undefined);
    assert.ok(body.error.includes("Sonnet"), "komunikat podpowiada inny model");
    assert.strictEqual(calls.length, 1);
  });
  await test("odmowa: stop_reason refusal z PUSTĄ treścią → też model_refusal (nie „brak tekstu”)", async () => {
    calls = [];
    replyText = () => "";
    replyStop = () => "refusal";
    const { status, body } = await optimize({ title: SATISFYER, model: "claude-haiku-5-5" });
    assert.strictEqual(status, 422);
    assert.strictEqual(body.code, "model_refusal");
  });
  await test("odmowa prozą przy stop_reason end_turn (PL i EN) → model_refusal", async () => {
    replyStop = () => "end_turn";
    for (const text of [
      "Przepraszam, ale nie mogę pomóc w optymalizacji tego tytułu.",
      "I’m sorry, but I can’t assist with this request.",
      "Nie jestem w stanie przygotować tego tytułu.",
    ]) {
      calls = [];
      replyText = () => text;
      const { status, body } = await optimize({ title: SATISFYER, model: "claude-haiku-5-5" });
      assert.strictEqual(status, 422, text);
      assert.strictEqual(body.code, "model_refusal", text);
    }
  });
  await test("odmowa przy SKRACANIU → zostaje pierwszy (za długi) tytuł, bez błędu", async () => {
    calls = [];
    replyText = (n) => (n === 1 ? T84 : "I can't help with that.");
    replyStop = (n) => (n === 1 ? "end_turn" : "refusal");
    const { status, body } = await optimize({ title: "Maybelline pomadka 130", model: "claude-haiku-5-5" });
    assert.strictEqual(status, 200);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(body.title, T84);
  });
  await test("zwykły tytuł erotyczny bez odmowy → przechodzi (brak fałszywego alarmu)", async () => {
    calls = [];
    replyText = () => "Satisfyer Pro 2 bezdotykowy masażer łechtaczki wibrator USB wodoodporny";
    replyStop = () => "end_turn";
    const { status, body } = await optimize({ title: SATISFYER, model: "claude-haiku-5-5" });
    assert.strictEqual(status, 200);
    assert.ok(body.title.startsWith("Satisfyer"));
  });
  console.warn = warn;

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
