/**
 * WYNIK POLECEŃ PUBLIKACJI ALLEGRO — `lib/publication-outcome.ts` (pakiet P6).
 * Czysta logika, która rozstrzyga słowo „zakończono”: odczyt postępu i zadań,
 * normalizacja statusów i tablica „zadanie × odczyt kontrolny → stan”.
 * Wcześniej sprawdzana tylko pośrednio przez `dedup-end` na atrapie.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/publication-outcome.test.js
 */
const assert = require("node:assert");
const path = require("node:path");

const po = require(path.join(__dirname, "out", "lib", "publication-outcome.js"));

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

// ---- normalizeTaskStatus ----
test("statusy sukcesu", () => {
  for (const s of ["SUCCESS", "succeeded", " done ", "OK"]) assert.strictEqual(po.normalizeTaskStatus(s), "SUCCESS", s);
});
test("FAIL/ERROR wygrywa z każdym wariantem", () => {
  for (const s of ["FAIL", "FAILED", "error", "SUCCESS_WITH_ERRORS", "PARTIAL_FAILURE"]) {
    assert.strictEqual(po.normalizeTaskStatus(s), "FAIL", s);
  }
});
test("w toku", () => {
  for (const s of ["NEW", "PROCEEDING", "processing", "WAITING"]) assert.strictEqual(po.normalizeTaskStatus(s), "PROCEEDING", s);
});
test("nieznane / puste → UNKNOWN (nigdy sukces)", () => {
  for (const s of [undefined, null, "", "COMPLETED", 42]) assert.strictEqual(po.normalizeTaskStatus(s), "UNKNOWN", String(s));
});

// ---- readCommandProgress ----
test("completedAt bez zadań → NIE rozliczone (znikająca paczka)", () => {
  const p = po.readCommandProgress({ completedAt: "2026-10-21T10:00:00Z" });
  assert.strictEqual(p.hasTaskCount, false);
  assert.strictEqual(p.settled, false);
  assert.strictEqual(p.completedAt, "2026-10-21T10:00:00Z");
});
test("wszystkie zadania rozstrzygnięte → rozliczone", () => {
  const p = po.readCommandProgress({ taskCount: { total: 3, success: 2, failed: 1 } });
  assert.deepStrictEqual([p.hasTaskCount, p.settled, p.total, p.success, p.failed], [true, true, 3, 2, 1]);
});
test("część w toku → nie rozliczone; śmieci w liczbach → 0", () => {
  assert.strictEqual(po.readCommandProgress({ taskCount: { total: 3, success: 1, failed: 0 } }).settled, false);
  const p = po.readCommandProgress({ taskCount: { total: "x", success: -2 } });
  assert.deepStrictEqual([p.total, p.success, p.hasTaskCount], [0, 0, false]);
});

// ---- readCommandTasks ----
test("zadania: status znormalizowany, komunikat z errors[].userMessage, wpis bez oferty pominięty", () => {
  const tasks = po.readCommandTasks({
    tasks: [
      { offer: { id: "1" }, status: "SUCCESS" },
      { offer: { id: "2" }, status: "FAIL", errors: [{ userMessage: "Oferta zablokowana" }] },
      { status: "SUCCESS" },
      { offer: { id: "3" }, status: "FAIL", message: "zwykły komunikat" },
    ],
  });
  assert.deepStrictEqual(tasks, [
    { offerId: "1", status: "SUCCESS", message: undefined },
    { offerId: "2", status: "FAIL", message: "Oferta zablokowana" },
    { offerId: "3", status: "FAIL", message: "zwykły komunikat" },
  ]);
  assert.deepStrictEqual(po.readCommandTasks({}), []);
  assert.strictEqual(po.readTasksTotalCount({ totalCount: 7 }), 7);
  assert.strictEqual(po.readTasksTotalCount({}), null);
});

// ---- tablica decyzji ----
const ended = { ended: true, status: "ENDED" };
const active = { ended: false, status: "ACTIVE" };
const unknown = { ended: null, error: "HTTP 503" };
const table = [
  // [zadanie, odczyt, oczekiwany stan]
  ["SUCCESS", ended, "CLOSE_CONFIRMED"],
  ["SUCCESS", active, "INCONSISTENT"],
  ["SUCCESS", unknown, "VERIFICATION_PENDING"],
  ["FAIL", ended, "CLOSE_FAILED"],
  ["FAIL", active, "CLOSE_FAILED"],
  ["FAIL", unknown, "CLOSE_FAILED"],
  ["PROCEEDING", ended, "CLOSE_CONFIRMED"],
  ["PROCEEDING", active, "CLOSE_REQUESTED"],
  ["PROCEEDING", unknown, "VERIFICATION_PENDING"],
  [null, ended, "CLOSE_CONFIRMED"],
  [null, active, "CLOSE_REQUESTED"],
  [null, unknown, "VERIFICATION_PENDING"],
  ["UNKNOWN", active, "CLOSE_REQUESTED"],
];
for (const [task, verification, expected] of table) {
  test(`tablica: zadanie ${task} × odczyt ${verification.ended} → ${expected}`, () => {
    const r = po.classifyCloseOutcome({ task, verification, taskMessage: "powód" });
    assert.strictEqual(r.state, expected);
    assert.ok(r.message.length > 10);
  });
}
test("„zamknięte” WYŁĄCZNIE po odczycie potwierdzającym", () => {
  for (const [task, verification, expected] of table) {
    if (expected === "CLOSE_CONFIRMED") assert.strictEqual(verification.ended, true, String(task));
  }
});
test("odmowa Allegro niesie powód w komunikacie", () => {
  assert.match(po.classifyCloseOutcome({ task: "FAIL", taskMessage: "Aukcja trwa", verification: active }).message, /Aukcja trwa/);
});

// ---- ponowne sprawdzenie ----
test("ponowny odczyt: zakończona → potwierdzone; brak odczytu → nadal pending", () => {
  assert.strictEqual(po.classifyReverification(ended, "CLOSE_REQUESTED").state, "CLOSE_CONFIRMED");
  assert.strictEqual(po.classifyReverification(unknown, "INCONSISTENT").state, "VERIFICATION_PENDING");
});
test("ponowny odczyt: aktywna — rozbieżność zostaje rozbieżnością, reszta = zlecone", () => {
  assert.strictEqual(po.classifyReverification(active, "INCONSISTENT").state, "INCONSISTENT");
  assert.strictEqual(po.classifyReverification(active, "VERIFICATION_PENDING").state, "CLOSE_REQUESTED");
});

// ---- liczniki i opis ----
test("countCloseStates + describeCloseCounts", () => {
  const c = po.countCloseStates(["CLOSE_CONFIRMED", "CLOSE_CONFIRMED", "INCONSISTENT", "SKIPPED_BLOCKED", "CLOSE_FAILED"]);
  assert.deepStrictEqual([c.confirmed, c.inconsistent, c.skippedBlocked, c.failed, c.requested], [2, 1, 1, 1, 0]);
  assert.ok(po.describeCloseCounts(c, false).length > 0);
  assert.ok(po.describeCloseCounts(po.countCloseStates([]), true).length > 0);
});
test("isPublishedStatus: ACTIVE i ACTIVATING", () => {
  assert.strictEqual(po.isPublishedStatus("active"), true);
  assert.strictEqual(po.isPublishedStatus("ACTIVATING"), true);
  assert.strictEqual(po.isPublishedStatus("ENDED"), false);
  assert.strictEqual(po.isPublishedStatus(null), false);
});

console.log(`\npublication-outcome: ${passed} testów przeszło${failures.length ? `, ${failures.length} nie` : ""}`);
if (failures.length > 0) process.exit(1);
