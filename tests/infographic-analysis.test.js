/**
 * TESTY TRYBU „TYLKO INFOGRAFIKI" PO STRONIE SERWERA — przeciwko atrapie API
 * Anthropic. Zero sieci, zero kosztów.
 *
 * Sprawdzamy to, czego nie widać w czystej logice: jak wygląda ŻĄDANIE do
 * modelu (512 px, paczki, brak myślenia, limit odpowiedzi), ile wywołań
 * faktycznie poleci (to są pieniądze) i co się dzieje przy awariach —
 * żadna awaria nie może dać werdyktu „brak infografiki".
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/infographic-analysis.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const OUT_DIR = path.join(__dirname, "out-server");

// ---- Izolacja: magazyn plikowy w katalogu tymczasowym, fikcyjny klucz ----
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ofertator-infografiki-"));
fs.mkdirSync(path.join(dataDir, ".data"), { recursive: true });
process.chdir(dataDir);
process.env.UPSTASH_REDIS_REST_URL = "";
process.env.UPSTASH_REDIS_REST_TOKEN = "";
process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === "string" && request.startsWith("@/")) {
    return originalResolve.call(this, path.join(OUT_DIR, request.slice(2)), ...rest);
  }
  return originalResolve.call(this, request, ...rest);
};

// ---- Atrapa Anthropic: podmieniony global fetch ----
let calls = [];
let responder = () => okText('{"oceny":"C"}');

function okText(text, stopReason = "end_turn") {
  return {
    status: 200,
    body: {
      content: [{ type: "text", text }],
      stop_reason: stopReason,
      usage: { input_tokens: 1000, output_tokens: 10 },
    },
  };
}
function apiError(status, message) {
  return { status, body: { type: "error", error: { type: "invalid_request_error", message } } };
}

const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.anthropic.com/")) {
    throw new Error(`Test nie powinien wychodzić do sieci: ${url}`);
  }
  const payload = JSON.parse(init.body);
  calls.push(payload);
  const r = responder(payload, calls.length);
  return new Response(JSON.stringify(r.body), {
    status: r.status,
    headers: { "content-type": "application/json" },
  });
};

/** Adresy obrazów w żądaniu, w kolejności. */
const imageUrls = (payload) =>
  payload.messages[0].content.filter((c) => c.type === "image").map((c) => c.source.url);

const IMG = (n) => `https://a.allegroimg.com/original/aa${n}/plik-${n}`;
const IMG512 = (n) => `https://a.allegroimg.com/s512/aa${n}/plik-${n}`;
const imgs = (count) => Array.from({ length: count }, (_, i) => IMG(i + 1));

const HAIKU = "claude-haiku-4-5-20251001";
const SETTINGS = (extra = {}) => ({
  sensitivity: "medium",
  criteria: {
    infographic: true, marketingOverlay: true, sellerBranding: true, contactData: true,
    logistics: true, watermark: true, collage: true, mainPhotoRules: true, prohibited: true,
  },
  skipFirstImage: false,
  mode: "infographic",
  model: HAIKU,
  ...extra,
});

/** Pliki cache ocen: od 07.10 jeden plik na zdjęcie (`img-cls.*`) + ewentualny stary wspólny. */
const cacheFiles = () =>
  fs.readdirSync(path.join(dataDir, ".data")).filter((f) => f.startsWith("img-cls.") || f === "image-analysis-cache.json");

function resetStore() {
  for (const f of cacheFiles()) fs.rmSync(path.join(dataDir, ".data", f));
  calls = [];
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  resetStore();
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

async function main() {
  // Logi modułu (zużycie tokenów, ostrzeżenia) zaśmiecałyby wynik testów.
  const log = console.log, warn = console.warn, error = console.error;
  console.log = () => {};
  console.warn = () => {};
  const quietError = () => {};
  const { analyzeOfferImages } = require(path.join(OUT_DIR, "lib", "image-analysis.js"));

  await test("6 zdjęć = JEDNO wywołanie, zdjęcia w 512 px, podpisy, bez myślenia na Haiku", async () => {
    responder = () => okText('{"oceny":"CICCCN","uzasadnienia":{"2":"lista cech obok"}}');
    const r = await analyzeOfferImages(imgs(6), SETTINGS());
    assert.strictEqual(calls.length, 1);
    const p = calls[0];
    assert.strictEqual(p.model, HAIKU);
    assert.deepStrictEqual(imageUrls(p), [1, 2, 3, 4, 5, 6].map(IMG512));
    const texts = p.messages[0].content.filter((c) => c.type === "text").map((c) => c.text);
    assert.strictEqual(texts[0], "Zdjęcie 1:");
    assert.ok(texts[texts.length - 1].includes("klucze od 1 do 6"));
    assert.strictEqual(typeof p.system, "string", "prompt trybu bez cache_control");
    assert.strictEqual(p.thinking, undefined, "Haiku bez pola thinking");
    assert.strictEqual(p.max_tokens, 120 + 40 * 6);
    assert.strictEqual(r.analyzed, 6);
    assert.deepStrictEqual(
      r.images.map((i) => i.verdict),
      ["CLEAN", "VIOLATION", "CLEAN", "CLEAN", "CLEAN", "UNCERTAIN"],
    );
    assert.deepStrictEqual(r.images[1].categories, ["INFOGRAPHIC"]);
    assert.strictEqual(r.images[1].reason, "lista cech obok");
    // Wynik trzyma ORYGINALNY adres — usuwanie z oferty działa na nim, nie na s512.
    assert.strictEqual(r.images[1].url, IMG(2));
    assert.ok(r.images.every((i) => i.analysisMode === "infographic"));
  });

  await test("powtórka tych samych zdjęć = ZERO wywołań (cache)", async () => {
    responder = () => okText('{"oceny":"CIC"}');
    await analyzeOfferImages(imgs(3), SETTINGS());
    calls = [];
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(r.fromCache, 3);
    assert.strictEqual(r.images[1].verdict, "VIOLATION");
  });

  await test("cache: jeden wpis na zdjęcie (bez wspólnego klucza, bez limitu 5000)", async () => {
    responder = () => okText('{"oceny":"CIC"}');
    await analyzeOfferImages(imgs(3), SETTINGS());
    const files = cacheFiles();
    assert.strictEqual(files.filter((f) => f.startsWith("img-cls.")).length, 3);
    assert.ok(!files.includes("image-analysis-cache.json"), "stary wspólny klucz nie powstaje");
  });

  await test("cache: STARY wspólny klucz przeniesiony na klucze per zdjęcie — opłacone oceny dalej darmowe", async () => {
    responder = () => okText('{"oceny":"CIC"}');
    await analyzeOfferImages(imgs(3), SETTINGS());
    // Odtwarzamy stan sprzed 07.10: te same wpisy w jednym wspólnym kluczu.
    const dir = path.join(dataDir, ".data");
    const entries = {};
    for (const f of cacheFiles()) {
      entries[f.slice("img-cls.".length, -".json".length)] = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      fs.rmSync(path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, "image-analysis-cache.json"), JSON.stringify({ entries }));
    // Świeży moduł = świeży proces (przeniesienie robi się raz na proces).
    const file = require.resolve(path.join(OUT_DIR, "lib", "image-analysis.js"));
    delete require.cache[file];
    const fresh = require(file);
    calls = [];
    const r = await fresh.analyzeOfferImages(imgs(3), SETTINGS());
    assert.strictEqual(calls.length, 0, "oceny ze starego klucza nie są kupowane drugi raz");
    assert.strictEqual(r.fromCache, 3);
    assert.strictEqual(r.images[1].verdict, "VIOLATION");
    const after = cacheFiles();
    assert.ok(!after.includes("image-analysis-cache.json"), "stary klucz usunięty po przeniesieniu");
    assert.strictEqual(after.filter((f) => f.startsWith("img-cls.")).length, 3);
  });

  await test("cache trybu infografik NIE jest cache pełnego rulesetu (inny model = nowa analiza)", async () => {
    responder = () => okText('{"oceny":"CC"}');
    await analyzeOfferImages(imgs(2), SETTINGS());
    calls = [];
    await analyzeOfferImages(imgs(2), SETTINGS({ model: "claude-sonnet-5" }));
    assert.strictEqual(calls.length, 1);
  });

  await test("429 (limit zapytań) → ponowienie, wynik kompletny, licznik rateLimited dla klienta", async () => {
    responder = (_p, n) => (n === 1 ? apiError(429, "rate_limit_error") : okText('{"oceny":"CI"}'));
    const r = await analyzeOfferImages(imgs(2), SETTINGS());
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(r.rateLimited, 1);
    assert.deepStrictEqual(r.images.map((i) => i.verdict), ["CLEAN", "VIOLATION"]);
  });

  await test("bez 429 → rateLimited = 0", async () => {
    responder = () => okText('{"oceny":"C"}');
    const r = await analyzeOfferImages(imgs(1), SETTINGS());
    assert.strictEqual(r.rateLimited, 0);
  });

  await test("10 zdjęć = 2 wywołania (8 + 2)", async () => {
    responder = (p) => okText(`{"oceny":"${"C".repeat(imageUrls(p).length)}"}`);
    const r = await analyzeOfferImages(imgs(10), SETTINGS());
    assert.deepStrictEqual(calls.map((c) => imageUrls(c).length).sort(), [2, 8]);
    assert.strictEqual(r.analyzed, 10);
  });

  await test("Sonnet 5: myślenie jawnie wyłączone", async () => {
    responder = () => okText('{"oceny":"C"}');
    await analyzeOfferImages(imgs(1), SETTINGS({ model: "claude-sonnet-5" }));
    assert.deepStrictEqual(calls[0].thinking, { type: "disabled" });
  });

  await test("model spoza białej listy → domyślny model TRYBU (Haiku 5.5 od 08.10, bez myślenia, bez temperature)", async () => {
    responder = () => okText('{"oceny":"C"}');
    await analyzeOfferImages(imgs(1), SETTINGS({ model: "claude-opus-drogi" }));
    assert.strictEqual(calls[0].model, "claude-haiku-5-5");
    assert.deepStrictEqual(calls[0].thinking, { type: "disabled" });
    assert.strictEqual(calls[0].temperature, undefined, "Haiku 5.5 odrzuca niedomyślne temperature (400)");
  });
  await test("Sonnet 5 wybrany jawnie — nadal bez myślenia", async () => {
    responder = () => okText('{"oceny":"C"}');
    await analyzeOfferImages(imgs(1), SETTINGS({ model: "claude-sonnet-5" }));
    assert.strictEqual(calls[0].model, "claude-sonnet-5");
    assert.deepStrictEqual(calls[0].thinking, { type: "disabled" });
  });

  await test("format v2 (oceny pod numerami) — wynik", async () => {
    responder = () => okText('{"oceny":{"1":"C","2":"I"},"uzasadnienia":{"2":"pasek z hasłami"}}');
    const r = await analyzeOfferImages(imgs(2), SETTINGS());
    assert.deepStrictEqual(r.images.map((i) => i.verdict), ["CLEAN", "VIOLATION"]);
    assert.strictEqual(r.images[1].reason, "pasek z hasłami");
  });

  await test("obcięta raz → powtórka z podwojonym limitem, bez korekty w rozmowie → wynik", async () => {
    responder = (p, n) => (n === 1 ? okText('{"oceny":{"1":"C"', "max_tokens") : okText('{"oceny":{"1":"C","2":"I"}}'));
    const r = await analyzeOfferImages(imgs(2), SETTINGS());
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1].max_tokens, calls[0].max_tokens * 2);
    assert.strictEqual(calls[1].messages.length, 1, "obcięcie to nie błąd treści — bez korekty");
    assert.deepStrictEqual(r.images.map((i) => i.verdict), ["CLEAN", "VIOLATION"]);
  });

  await test("zła liczba liter → jedna poprawka z korektą → wynik", async () => {
    responder = (p, n) => (n === 1 ? okText('{"oceny":"CI"}') : okText('{"oceny":"CIC"}'));
    console.error = quietError;
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    console.error = error;
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1].messages.length, 3, "odpowiedź modelu + korekta");
    assert.strictEqual(calls[1].max_tokens, (120 + 40 * 3) * 2);
    assert.strictEqual(r.images[1].verdict, "VIOLATION");
  });

  await test("dwie złe odpowiedzi → BEZ OCENY, nigdy „brak infografiki”", async () => {
    console.error = quietError;
    responder = () => okText("Wszystkie zdjęcia wyglądają dobrze.");
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    console.error = error;
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(r.failed, 3);
    assert.ok(r.images.every((i) => i.verdict === "ANALYSIS_FAILED"));
  });

  await test("obcięta dwa razy (max_tokens) → BEZ OCENY, dokładnie 2 wywołania", async () => {
    responder = () => okText('{"oceny":"C', "max_tokens");
    const r = await analyzeOfferImages(imgs(2), SETTINGS());
    assert.strictEqual(calls.length, 2);
    assert.ok(r.images.every((i) => i.verdict === "ANALYSIS_FAILED"));
  });

  await test("wariant 512 px niedostępny → jedna powtórka z ORYGINAŁAMI", async () => {
    responder = (p) =>
      imageUrls(p).some((u) => u.includes("/s512/"))
        ? apiError(400, "Could not fetch image from URL")
        : okText('{"oceny":"IC"}');
    const r = await analyzeOfferImages(imgs(2), SETTINGS());
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(imageUrls(calls[1]), [IMG(1), IMG(2)]);
    assert.strictEqual(r.images[0].verdict, "VIOLATION");
  });

  await test("jedno martwe zdjęcie → pozostałe dostają ocenę, martwe BRAK ZDJĘCIA", async () => {
    const dead = (u) => u.includes("aa2/");
    responder = (p) =>
      imageUrls(p).some(dead)
        ? apiError(400, "Could not fetch image from URL")
        : okText(`{"oceny":"${"C".repeat(imageUrls(p).length)}"}`);
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    // paczka (1) + powtórka z oryginałami (1) + pojedynczo (3)
    assert.strictEqual(calls.length, 5);
    assert.deepStrictEqual(r.images.map((i) => i.verdict), ["CLEAN", "IMAGE_UNAVAILABLE", "CLEAN"]);
    assert.strictEqual(r.failed, 1);
  });

  await test("odmowa modelu przez jedno zdjęcie → reszta galerii oceniona", async () => {
    const bad = (u) => u.includes("aa3/");
    responder = (p) =>
      imageUrls(p).some(bad)
        ? okText("", "refusal")
        : okText(`{"oceny":"${"I".repeat(imageUrls(p).length)}"}`);
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    assert.strictEqual(calls.length, 4); // paczka + 3 pojedynczo
    assert.deepStrictEqual(r.images.map((i) => i.verdict), ["VIOLATION", "VIOLATION", "ANALYSIS_FAILED"]);
  });

  await test("błąd 400 bez związku ze zdjęciem → BEZ OCENY, bez rozbijania na pojedyncze", async () => {
    responder = () => apiError(400, "Invalid request");
    const r = await analyzeOfferImages(imgs(3), SETTINGS());
    assert.strictEqual(calls.length, 1);
    assert.ok(r.images.every((i) => i.verdict === "ANALYSIS_FAILED"));
  });

  await test("pomiń miniaturę → do modelu idzie 5 z 6 zdjęć", async () => {
    responder = () => okText('{"oceny":"CCCCC"}');
    const r = await analyzeOfferImages(imgs(6), SETTINGS({ skipFirstImage: true }));
    assert.deepStrictEqual(imageUrls(calls[0]), [2, 3, 4, 5, 6].map(IMG512));
    assert.strictEqual(r.images[0].skipped, true);
  });

  await test("adres spoza allegroimg.com idzie bez przepisywania", async () => {
    responder = () => okText('{"oceny":"C"}');
    await analyzeOfferImages(["https://example.com/foto.jpg"], SETTINGS());
    assert.deepStrictEqual(imageUrls(calls[0]), ["https://example.com/foto.jpg"]);
  });

  await test("ZGODNOŚĆ WSTECZ: brak pola mode = pełny ruleset (1 zdjęcie = 1 wywołanie, prompt z cache_control)", async () => {
    responder = () =>
      okText('[{"photo_index":0,"verdict":"CLEAN","categories":[],"confidence":0.9,"evidence":"packshot"}]');
    const s = SETTINGS({ model: "claude-sonnet-5" });
    delete s.mode;
    const r = await analyzeOfferImages(imgs(2), s);
    assert.strictEqual(calls.length, 2);
    assert.ok(Array.isArray(calls[0].system));
    assert.deepStrictEqual(calls[0].system[0].cache_control, { type: "ephemeral" });
    assert.deepStrictEqual(imageUrls(calls[0]), [IMG(1)], "pełny ruleset wysyła oryginał");
    assert.ok(r.images.every((i) => i.analysisMode === "full"));
  });

  console.log = log;
  console.warn = warn;
  // ---- P3: odmowa CAŁEGO konta Anthropic zatrzymuje przebieg ----
  const ACC = (n) => `https://a.allegroimg.com/original/konto${n}/plik-${n}`;
  for (const [name, err] of [
    ["401 (zły klucz)", apiError(401, "invalid x-api-key")],
    ["400 brak środków", apiError(400, "Your credit balance is too low to access the Anthropic API.")],
    ["400 brak workspace", apiError(400, "requests must include the anthropic-workspace-id header")],
  ]) {
    await test(`odmowa konta Anthropic — ${name} → wyjątek anthropic_account, nie „bez oceny” dla każdego zdjęcia`, async () => {
      responder = () => err;
      await assert.rejects(
        () => analyzeOfferImages([ACC(name.length), ACC(name.length + 100)], SETTINGS()),
        (e) => e && e.code === "anthropic_account" && /Analiza zatrzymana/.test(e.message),
      );
      assert.strictEqual(calls.length, 1, "bez ponawiania odmowy konta");
    });
  }

  await test("zwykły błąd 400 (zdjęcie) NIE zatrzymuje przebiegu — zdjęcie bez oceny", async () => {
    responder = () => apiError(400, "Could not process image");
    const r = await analyzeOfferImages([ACC(901)], SETTINGS());
    assert.ok(["IMAGE_UNAVAILABLE", "ANALYSIS_FAILED"].includes(r.images[0].verdict));
  });

  global.fetch = realFetch;
  // Windows nie usunie katalogu, który jest bieżącym katalogiem procesu.
  process.chdir(os.tmpdir());
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // katalog tymczasowy — system i tak go posprząta
  }

  console.log(`\nZaliczone: ${passed}`);
  if (failures.length) {
    console.log(`NIEZALICZONE: ${failures.length}`);
    process.exit(1);
  }
  console.log("Wszystkie testy trybu infografik przeszly.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
