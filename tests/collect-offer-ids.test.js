/**
 * Pełna lista ofert konta do skanu 06 (`lib/collect-offer-ids.ts`, 03.12.2026).
 * Odtwarza przesuwającą się listę Allegro (ta sama oferta na dwóch stronach, inna nie przychodzi).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/collect-offer-ids.test.js
 */
const assert = require("node:assert");
const path = require("node:path");

const { collectAllOfferIds } = require(path.join(__dirname, "out", "lib", "collect-offer-ids.js"));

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

const ALL = Array.from({ length: 25 }, (_, i) => String(1000 + i));
/** Lista stała: strona = wycinek. */
const stable = (list) => async (offset, limit) => ({ offers: list.slice(offset, offset + limit).map((id) => ({ id })), totalCount: list.length });

/**
 * Lista „przesuwająca się” w pierwszym przejściu: po pierwszej stronie Allegro oddaje listę
 * w innej kolejności (oferta z końca wskakuje na początek), więc offset 10 powtarza jedną ofertę,
 * a inna nie przychodzi wcale. W kolejnym przejściu lista jest już stała.
 */
function shifting(list) {
  let calls = 0;
  return async (offset, limit) => {
    calls++;
    const firstPass = calls <= Math.ceil(list.length / limit);
    const view = firstPass && offset > 0 ? [list[list.length - 1], ...list.slice(0, -1)] : list;
    return { offers: view.slice(offset, offset + limit).map((id) => ({ id })), totalCount: list.length };
  };
}

(async () => {
  await test("lista stała -> komplet w jednym przejściu", async () => {
    const r = await collectAllOfferIds(stable(ALL), { pageSize: 10 });
    assert.deepStrictEqual(r.ids, ALL);
    assert.strictEqual(r.complete, true);
    assert.strictEqual(r.passes, 1);
  });

  await test("lista przesunięta między stronami -> drugie przejście dobiera brakującą ofertę", async () => {
    // Bez drugiego przejścia brakowałoby jednej oferty (dawny skan „całe konto” jej nie widział).
    const one = await collectAllOfferIds(shifting(ALL), { pageSize: 10, maxPasses: 1 });
    assert.strictEqual(one.complete, false, "jedno przejście nie może udawać kompletu");
    assert.strictEqual(new Set(one.ids).size, ALL.length - 1);
    assert.match(one.note, /brakuje 1/);

    const r = await collectAllOfferIds(shifting(ALL), { pageSize: 10 });
    assert.strictEqual(r.complete, true);
    assert.strictEqual(r.passes, 2);
    assert.deepStrictEqual([...r.ids].sort(), [...ALL].sort());
    assert.strictEqual(new Set(r.ids).size, r.ids.length, "bez powtórzeń");
  });

  await test("błąd w połowie -> zebrane ID zostają, complete=false z liczbami", async () => {
    const r = await collectAllOfferIds(
      async (offset, limit) => {
        if (offset >= 10) throw new Error("HTTP 503");
        return stable(ALL)(offset, limit);
      },
      { pageSize: 10 },
    );
    assert.strictEqual(r.ids.length, 10);
    assert.strictEqual(r.complete, false);
    assert.match(r.note, /urwała się na stronie 2.*HTTP 503.*10 z 25/);
  });

  await test("przerwanie (AbortError) przechodzi dalej", async () => {
    const abort = Object.assign(new Error("przerwano"), { name: "AbortError" });
    await assert.rejects(() => collectAllOfferIds(async () => { throw abort; }), (e) => e.name === "AbortError");
  });

  await test("pułap stron -> complete=false, nie udaje całego konta", async () => {
    const r = await collectAllOfferIds(stable(ALL), { pageSize: 10, maxPages: 2 });
    assert.strictEqual(r.ids.length, 20);
    assert.strictEqual(r.complete, false);
    assert.match(r.note, /więcej niż 20/);
  });

  await test("puste konto -> komplet, zero ID", async () => {
    const r = await collectAllOfferIds(stable([]), { pageSize: 10 });
    assert.deepStrictEqual(r.ids, []);
    assert.strictEqual(r.complete, true);
  });

  console.log(`\nPełna lista ofert konta: ${passed} OK, ${failures.length} błędów`);
  if (failures.length > 0) process.exitCode = 1;
})();
