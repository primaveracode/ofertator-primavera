/**
 * Historia zmian „Co nowego” (`config/changelog.ts`) — czysta logika, bez sieci.
 * Pilnuje, żeby nowy wpis trafił NA GÓRĘ, miał unikalne `id` i niepustą treść:
 * po `id` przeglądarka pamięta, co już obejrzano.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/changelog.test.js
 */
const assert = require("node:assert");
const { CHANGELOG, unseenCount, formatChangelogDate } = require("./out/config/changelog");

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

test("lista nie jest pusta", () => assert.ok(CHANGELOG.length > 0));
test("identyfikatory są unikalne", () => {
  const ids = CHANGELOG.map((e) => e.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});
test("daty w formacie RRRR-MM-DD i od najnowszej (nowy wpis na górze)", () => {
  for (const e of CHANGELOG) assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, e.id);
  for (let i = 1; i < CHANGELOG.length; i++) {
    assert.ok(CHANGELOG[i - 1].date >= CHANGELOG[i].date, `${CHANGELOG[i - 1].id} przed ${CHANGELOG[i].id}`);
  }
});
test("każdy wpis ma tytuł, obszar i co najmniej jeden punkt", () => {
  for (const e of CHANGELOG) {
    assert.ok(e.title.trim() && e.area.trim(), e.id);
    assert.ok(e.items.length > 0 && e.items.every((i) => i.trim()), e.id);
  }
});

const sample = [
  { id: "c", date: "2026-10-09", area: "A", title: "t", items: ["x"] },
  { id: "b", date: "2026-10-09", area: "A", title: "t", items: ["x"] },
  { id: "a", date: "2026-10-01", area: "A", title: "t", items: ["x"] },
];
test("unseenCount: pierwsza wizyta → tylko wpisy z najświeższego dnia", () => {
  assert.strictEqual(unseenCount(sample, null), 2);
});
test("unseenCount: obejrzany najnowszy → 0", () => assert.strictEqual(unseenCount(sample, "c"), 0));
test("unseenCount: obejrzany starszy → liczba wpisów nad nim", () => {
  assert.strictEqual(unseenCount(sample, "b"), 1);
  assert.strictEqual(unseenCount(sample, "a"), 2);
});
test("unseenCount: nieznany identyfikator → 0 (nie zgadujemy)", () => {
  assert.strictEqual(unseenCount(sample, "usuniety"), 0);
});
test("unseenCount: pusta lista → 0", () => assert.strictEqual(unseenCount([], null), 0));
test("formatChangelogDate", () => {
  assert.strictEqual(formatChangelogDate("2026-10-09"), "9 października 2026");
  assert.strictEqual(formatChangelogDate("2026-01-31"), "31 stycznia 2026");
  assert.strictEqual(formatChangelogDate("zla-data"), "zla-data");
});

console.log(`changelog: ${passed} testów przeszło`);
if (failures.length) {
  console.log(`NIEZALICZONE: ${failures.length}`);
  process.exit(1);
}
