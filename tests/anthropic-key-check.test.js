/**
 * „Sprawdź klucz” (Ustawienia, 04.11) — interpretacja odpowiedzi `GET /v1/models`
 * (`lib/anthropic-key-check.ts`). Czysta logika, bez sieci.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/anthropic-key-check.test.js
 */
const assert = require("node:assert");
const { describeKeyCheck } = require("./out/lib/anthropic-key-check");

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

const models = (...ids) => ({ data: ids.map((id) => ({ id })) });

test("200 z oboma modelami aplikacji → działa, oba dostępne", () => {
  const r = describeKeyCheck("stored", 200, models("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.models.map((m) => m.available), [true, true]);
  assert.match(r.message, /Klucz działa \(klucz zapisany w Ustawieniach\)/);
  assert.match(r.message, /Saldo/);
});
test("200 bez Sonneta 5.5 → działa, ale ostrzega o braku modelu", () => {
  const r = describeKeyCheck("env", 200, models("claude-haiku-5-5"));
  assert.strictEqual(r.ok, true);
  assert.match(r.message, /nie widzi modeli: Claude Sonnet 5\.5/);
  assert.match(r.message, /zmiennych serwera/);
});
test("401 → nieważny klucz, z treścią błędu Anthropic", () => {
  const r = describeKeyCheck("stored", 401, { error: { type: "authentication_error", message: "invalid x-api-key" } });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /401/);
  assert.match(r.message, /nieważny/);
  assert.match(r.message, /invalid x-api-key/);
  assert.ok(r.models.every((m) => m.available === null), "modeli nie sprawdzono");
});
test("403 → brak uprawnień", () => assert.match(describeKeyCheck("env", 403, null).message, /uprawnień/));
test("429 → klucz przyjęty (limit zapytań)", () => assert.strictEqual(describeKeyCheck("env", 429, null).ok, true));
test("5xx → nie wiadomo (nie „nieważny”)", () => {
  const r = describeKeyCheck("env", 503, null);
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /nie wiadomo/);
});
test("brak odpowiedzi (sieć) → nie wiadomo", () => assert.match(describeKeyCheck("stored", null, null).message, /Nie udało się połączyć/));
test("brak klucza → prośba o wpisanie", () => {
  const r = describeKeyCheck("none", null, null);
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /Brak klucza/);
});
test("komunikat nigdy nie zawiera klucza (nie dostaje go na wejściu)", () => {
  assert.strictEqual(describeKeyCheck.length, 3);
});

console.log(`anthropic-key-check: ${passed} testów przeszło${failures.length ? `, ${failures.length} nie przeszło` : ""}`);
if (failures.length) process.exit(1);
