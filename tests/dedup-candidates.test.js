/**
 * Kandydaci do skanu duplikatów z indeksu 09 (`lib/dedup-candidates.ts`, D-32 z 23.11.2026).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/dedup-candidates.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const Module = require("node:module");

// Alias `@/` z kompilacji testów → tests/out (jak w pozostałych testach czystych).
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};

const { pickDedupCandidates } = require(path.join(__dirname, "out", "lib", "dedup-candidates.js"));

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const row = (id, over = {}) => ({ id, s: "ACTIVE", ean: null, pid: null, ext: null, ...over });
const EAN = "5901234123457";

test("ten sam EAN (także 12/13 cyfr tego samego GTIN-u) -> obie oferty", () => {
  const r = pickDedupCandidates([row("1", { ean: EAN }), row("2", { ean: ` ${EAN} ` }), row("3", { ean: "036000291452" }), row("4", { ean: "0036000291452" })]);
  assert.deepStrictEqual(r.offerIds, ["1", "2", "3", "4"]);
  assert.strictEqual(r.buckets, 2);
});

test("pojedyncza oferta z kodem -> nie jest kandydatem", () => {
  const r = pickDedupCandidates([row("1", { ean: EAN }), row("2", { ean: "4006381333931" })]);
  assert.deepStrictEqual(r.offerIds, []);
  assert.strictEqual(r.liveOffers, 2);
});

test("niepoprawny EAN i same zera nie łączą; karta produktu i sygnatura łączą", () => {
  const r = pickDedupCandidates([
    row("1", { ean: "5901234123456" }),
    row("2", { ean: "5901234123456" }),
    row("3", { ean: "00000000" }),
    row("4", { ean: "00000000" }),
    row("5", { pid: "abc-1" }),
    row("6", { ean: EAN, pid: "abc-1" }),
    row("7", { ext: "PR 001" }),
    row("8", { ext: "pr001" }),
    row("9", { ext: "ab" }),
    row("10", { ext: "ab" }),
  ]);
  assert.deepStrictEqual(r.offerIds, ["5", "6", "7", "8"]);
});

test("oferty nieaktywne nie są kandydatami ani partnerami; brak statusu = aktywna", () => {
  const r = pickDedupCandidates([
    row("1", { ean: EAN }),
    row("2", { ean: EAN, s: "ENDED" }),
    row("3", { ean: EAN, s: "" }),
    row("4", { pid: "x", s: "INACTIVE" }),
    row("5", { pid: "x" }),
  ]);
  assert.deepStrictEqual(r.offerIds, ["1", "3"]);
  assert.strictEqual(r.liveOffers, 3);
});

test("powtórzone ID i śmieci w ID -> każde raz, tylko cyfry", () => {
  const r = pickDedupCandidates([row("1", { ean: EAN }), row("1", { ean: EAN }), row("x2", { ean: EAN }), row("2", { ean: EAN })]);
  assert.deepStrictEqual(r.offerIds, ["1", "2"]);
});

console.log(`\nKandydaci do skanu dubli: ${passed} OK, ${failures.length} błędów`);
if (failures.length > 0) process.exitCode = 1;
