/**
 * RAPORTY ZAPISU 01–03 (pakiet P3b) — czysta logika, bez sieci:
 *  - szacunek kosztu optymalizacji tytułów (`lib/title-cost.ts`) do dialogu
 *    przed dużym przebiegiem AI,
 *  - wynik PER OFERTA z zadań polecenia Allegro (`offerResultsFromTasks`
 *    w `lib/publication-outcome.ts`) — eksport i „Ponów nieudane” w zakładce 03.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/write-reports.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const Module = require("node:module");

const OUT = path.join(__dirname, "out");
// Alias `@/…` → skompilowane moduły w tests/out (jak w pozostałych testach).
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(OUT, request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const cost = require(path.join(OUT, "lib", "title-cost.js"));
const outcome = require(path.join(OUT, "lib", "publication-outcome.js"));

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDŁ: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

// ---- koszt tytułów ----------------------------------------------------------

test("próg dialogu: powyżej 25 tytułów", () => {
  assert.strictEqual(cost.TITLE_COST_CONFIRM_ABOVE, 25);
});

test("Haiku 5.5, prompt ~3100 znaków → ok. $0,0003 za tytuł (pomiar z 08.10)", () => {
  const e = cost.estimateTitleCost("claude-haiku-5-5", 1, 3100);
  assert.ok(e.perTitleUsd > 0.0002 && e.perTitleUsd < 0.0005, String(e.perTitleUsd));
});

test("koszt całości = koszt tytułu × liczba tytułów", () => {
  const one = cost.estimateTitleCost("claude-sonnet-4-6", 1, 3100);
  const many = cost.estimateTitleCost("claude-sonnet-4-6", 400, 3100);
  assert.ok(Math.abs(many.totalUsd - one.perTitleUsd * 400) < 1e-9);
});

test("droższy model → wyższy szacunek (Sonnet 4.6 > Haiku 5.5)", () => {
  const h = cost.estimateTitleCost("claude-haiku-5-5", 100, 3100).totalUsd;
  const s = cost.estimateTitleCost("claude-sonnet-4-6", 100, 3100).totalUsd;
  assert.ok(s > h * 10, `${s} vs ${h}`);
});

test("model „zawsze myślący” (Opus 5.5) liczy większe wyjście", () => {
  const opus = cost.estimateTitleCost("claude-opus-5-5", 1, 0).perTitleUsd;
  // 80 tok. wejścia × $4 + 800 tok. wyjścia × $20, × 2 zapytania
  const expected = ((80 * 4 + 800 * 20) / 1e6) * 2;
  assert.ok(Math.abs(opus - expected) < 1e-12, `${opus} vs ${expected}`);
});

test("nieznany model → stawki zapasowe (nie zero)", () => {
  const e = cost.estimateTitleCost("claude-nowy-model-x", 10, 3000);
  assert.ok(e.totalUsd > 0);
});

test("dłuższy prompt → wyższy koszt; ujemne wejścia nie psują wyniku", () => {
  const a = cost.estimateTitleCost("claude-haiku-5-5", 1, 1000).perTitleUsd;
  const b = cost.estimateTitleCost("claude-haiku-5-5", 1, 12000).perTitleUsd;
  assert.ok(b > a);
  assert.strictEqual(cost.estimateTitleCost("claude-haiku-5-5", -5, -10).totalUsd, 0);
});

test("formatUsd: grosze z 4 miejscami, reszta z 2", () => {
  assert.strictEqual(cost.formatUsd(0.0003), "$0.0003");
  assert.strictEqual(cost.formatUsd(0.12), "$0.12");
  assert.strictEqual(cost.formatUsd(12.345), "$12.35");
  assert.strictEqual(cost.formatUsd(0), "$0.00");
});

// ---- wynik per oferta --------------------------------------------------------

const task = (offerId, status, message) => [offerId, { offerId, status, message }];

test("SUCCESS → ok, FAIL → błąd z komunikatem zadania", () => {
  const r = outcome.offerResultsFromTasks(
    ["1", "2"],
    new Map([task("1", "SUCCESS"), task("2", "FAIL", "Oferta zablokowana")]),
    [],
  );
  assert.deepStrictEqual(r[0], { offerId: "1", status: "ok" });
  assert.strictEqual(r[1].status, "error");
  assert.strictEqual(r[1].message, "Oferta zablokowana");
});

test("brak zadania → „bez potwierdzenia”, NIGDY ok", () => {
  const r = outcome.offerResultsFromTasks(["3"], new Map(), []);
  assert.strictEqual(r[0].status, "pending");
  assert.match(r[0].message, /nie potwierdziło/);
});

test("PROCEEDING / UNKNOWN → bez potwierdzenia", () => {
  const r = outcome.offerResultsFromTasks(
    ["4", "5"],
    new Map([task("4", "PROCEEDING"), task("5", "UNKNOWN")]),
    [],
  );
  assert.deepStrictEqual(r.map((x) => x.status), ["pending", "pending"]);
});

test("5xx na PUT (komunikat bez zadania) → bez potwierdzenia z komunikatem „stan nieznany”", () => {
  const r = outcome.offerResultsFromTasks(
    ["6"],
    new Map(),
    [{ offerId: "6", message: "Stan nieznany (HTTP 503) — rozstrzygnie odczyt oferty." }],
  );
  assert.strictEqual(r[0].status, "pending");
  assert.match(r[0].message, /Stan nieznany/);
});

test("FAIL bez komunikatu → komunikat z listy błędów albo domyślny", () => {
  const r = outcome.offerResultsFromTasks(
    ["7", "8"],
    new Map([task("7", "FAIL"), task("8", "FAIL")]),
    [{ offerId: "7", message: "Brak kopii stanu" }, { offerId: "", message: "ogólny" }],
  );
  assert.strictEqual(r[0].message, "Brak kopii stanu");
  assert.match(r[1].message, /odrzuciło/);
});

test("kolejność i liczba wierszy = kolejność wysłanych ID", () => {
  const ids = ["30", "10", "20"];
  const r = outcome.offerResultsFromTasks(ids, new Map([task("10", "SUCCESS")]), []);
  assert.deepStrictEqual(r.map((x) => x.offerId), ids);
});

console.log(`\nwrite-reports: ${passed} testów przeszło${failures.length ? `, ${failures.length} nie` : ""}`);
if (failures.length > 0) process.exit(1);
