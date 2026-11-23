/*
 * Testy czystej logiki blokady zamkniętych ofert (`lib/offer-lock.ts`, 06).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/offer-lock.test.js
 */
const path = require("path");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const L = require(path.join(__dirname, "out", "lib", "offer-lock.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

// 1. ID ofert: cyfry, bez powtórzeń, odrzucone osobno.
check("cleanOfferIds", L.cleanOfferIds(["123", " 123 ", "abc", "", "456", 789]), { ids: ["123", "456", "789"], invalid: ["abc"] });
check("cleanOfferIds: nie tablica", L.cleanOfferIds("123"), { ids: [], invalid: [] });

// 2. Dodanie blokady: nowe, już zablokowane, błędne; tytuł przycięty, EAN same cyfry.
const long = "x".repeat(200);
let r = L.addLocks(L.emptyLockState(), [
  { offerId: "100", name: `  Perfumy   Alfa  `, ean: "590-123" },
  { offerId: "101", name: long },
  { offerId: "100" },
  { offerId: "zła" },
], "dedup", 1000);
check("addLocks: dodane / błędne", [r.added, r.already, r.invalid], [["100", "101"], [], ["zła"]]);
check("addLocks: wpis", r.state.offers["100"], { lockedAt: 1000, source: "dedup", ean: "590123", name: "Perfumy Alfa" });
check("addLocks: tytuł ≤ 120", r.state.offers["101"].name.length, 120);
const before = r.state;
r = L.addLocks(before, [{ offerId: "100", name: "Inny tytuł" }, { offerId: "101", ean: "4006381333931" }, { offerId: "102" }], "manual", 2000);
check("addLocks: już zablokowane", [r.added, r.already], [["102"], ["100", "101"]]);
check("addLocks: stara data i źródło, tytuł nie nadpisany", [r.state.offers["100"].lockedAt, r.state.offers["100"].source, r.state.offers["100"].name], [1000, "dedup", "Perfumy Alfa"]);
check("addLocks: brakujący EAN uzupełniony", r.state.offers["101"].ean, "4006381333931");
check("addLocks: nie zmienia wejścia", Object.keys(before.offers), ["100", "101"]);

// 3. Zdjęcie blokady.
const rm = L.removeLocks(r.state, ["100", "999", "x"]);
check("removeLocks", [rm.removed, rm.missing, Object.keys(rm.state.offers)], [["100"], ["999"], ["101", "102"]]);
check("removeLocks: nie zmienia wejścia", Object.keys(r.state.offers).length, 3);

// 4. Podział na dozwolone i zablokowane.
check("splitLocked", L.splitLocked(new Set(["2", "3"]), ["1", "2", "2", "3", "x", "4"]), { allowed: ["1", "4"], blocked: ["2", "3"] });

// 5. Kolejka sprawdzania: nigdy nie sprawdzane najpierw (od najstarszej blokady), potem najdawniej sprawdzane.
const st = {
  version: 1,
  offers: {
    "1": { lockedAt: 50, source: "dedup", lastCheckedAt: 500 },
    "2": { lockedAt: 40, source: "dedup" },
    "3": { lockedAt: 10, source: "dedup", lastCheckedAt: 100 },
    "4": { lockedAt: 30, source: "dedup" },
    "5": { lockedAt: 20, source: "dedup", lastCheckedAt: 999999 }, // z przyszłości
  },
};
check("pickToCheck: kolejność", L.pickToCheck(st, 10, 1000), ["4", "2", "3", "1", "5"]);
check("pickToCheck: pułap", L.pickToCheck(st, 2, 1000), ["4", "2"]);
check("pickToCheck: zero", L.pickToCheck(st, 0, 1000), []);

// 6. Zapis odczytu: status, nieznany, oferta spoza blokady pominięta, tytuł uzupełniony.
let s2 = L.applyChecks(st, [
  { offerId: "1", status: "ended" },
  { offerId: "2", status: null, name: "Krem" },
  { offerId: "77", status: "ACTIVE" },
], 2000);
check("applyChecks", [s2.offers["1"].lastStatus, s2.offers["1"].lastCheckedAt, s2.offers["2"].lastStatus, s2.offers["2"].name, s2.offers["77"]], ["ENDED", 2000, "UNKNOWN", "Krem", undefined]);

// 7. Ponowne zamknięcie: licznik, data, wynik.
s2 = L.applyReEnds(s2, [{ offerId: "1", result: "CONFIRMED", statusAfter: "ENDED" }], 3000);
s2 = L.applyReEnds(s2, [{ offerId: "1", result: "PENDING", statusAfter: null }, { offerId: "88", result: "FAILED", statusAfter: null }], 4000);
check("applyReEnds", [s2.offers["1"].reEnds, s2.offers["1"].lastReEndAt, s2.offers["1"].lastReEndResult, s2.offers["1"].lastStatus, s2.offers["88"]], [2, 4000, "PENDING", "ENDED", undefined]);
check("summarizeLockState", L.summarizeLockState(s2), { locked: 5, reEndsTotal: 2, lastReEndAt: 4000 });

// 8. Klasyfikacja ponownego zamknięcia — „potwierdzone” tylko z odczytu.
check("classify: odczyt ENDED", L.classifyReEnd({ statusAfter: "ENDED", taskStatus: "FAIL" }).result, "CONFIRMED");
check("classify: nadal ACTIVE, zadanie SUCCESS", L.classifyReEnd({ statusAfter: "ACTIVE", taskStatus: "SUCCESS" }).result, "PENDING");
check("classify: nadal ACTIVE, zadanie FAIL", L.classifyReEnd({ statusAfter: "ACTIVE", taskStatus: "FAIL", taskMessage: "Brak uprawnień" }), {
  result: "FAILED",
  message: "Allegro odrzuciło zakończenie: Brak uprawnień (status ACTIVE).",
});
check("classify: odczyt nieudany", L.classifyReEnd({ statusAfter: null }).result, "PENDING");
check("classify: ACTIVATING to nadal sprzedaż", L.classifyReEnd({ statusAfter: "ACTIVATING", taskStatus: "SUCCESS" }).result, "PENDING");

// 9. Zdarzenia: per oferta do progu, powyżej jedno zbiorcze.
check("lockEventsFor: per oferta", L.lockEventsFor("LOCK", "a1", ["1", "2"], 5, "ręcznie").map((e) => [e.offerId, e.kind, e.detail]), [["1", "LOCK", "ręcznie"], ["2", "LOCK", "ręcznie"]]);
const many = Array.from({ length: 11 }, (_, i) => String(100 + i));
check("lockEventsFor: zbiorcze", L.lockEventsFor("LOCK", "a1", many, 5), [{ at: 5, accountId: "a1", offerId: "", kind: "LOCK", count: 11 }]);
check("lockEventsFor: pusto", L.lockEventsFor("UNLOCK", "a1", [], 5), []);

// 10. Łączenie zdarzeń: najnowsze na początku; ponad limit wypadają najpierw blokady.
const ev = (at, kind) => ({ at, accountId: "a1", offerId: String(at), kind });
const merged = L.mergeLockEvents([ev(10, "LOCK"), ev(11, "REACTIVATED")], [ev(5, "RE_END_CONFIRMED"), ev(4, "LOCK"), ev(3, "UNLOCK")], 3);
check("mergeLockEvents: limit chroni powroty", merged.map((e) => [e.at, e.kind]), [[11, "REACTIVATED"], [10, "LOCK"], [5, "RE_END_CONFIRMED"]]);
check("mergeLockEvents: bez limitu sortuje", L.mergeLockEvents([ev(1, "LOCK")], [ev(2, "UNLOCK")]).map((e) => e.at), [2, 1]);

// 11. Lista wpisów: od najnowszej blokady, wyszukiwanie po ID, EAN i tytule.
const rowsState = L.addLocks(L.emptyLockState(), [{ offerId: "111", name: "Perfumy Alfa", ean: "5901" }], "dedup", 10).state;
const rows2 = L.addLocks(rowsState, [{ offerId: "222", name: "Krem Beta" }], "manual", 20).state;
check("listLockRows: kolejność", L.listLockRows(rows2).map((x) => x.offerId), ["222", "111"]);
check("listLockRows: tytuł", L.listLockRows(rows2, "alfa").map((x) => x.offerId), ["111"]);
check("listLockRows: EAN", L.listLockRows(rows2, "5901").map((x) => x.offerId), ["111"]);
check("listLockRows: ID", L.listLockRows(rows2, "22").map((x) => x.offerId), ["222"]);

// 12. Podgląd: aktywne / poza sprzedażą / nieznane / już zablokowane.
const statuses = new Map([
  ["1", { status: "ACTIVE", name: "A" }],
  ["2", { status: "ENDED" }],
  ["3", { status: "ACTIVATING" }],
  ["5", { status: "INACTIVE" }],
]);
check("buildLockPreview", L.buildLockPreview(["1", "2", "3", "4", "5", "9"], statuses, new Set(["9"])), {
  active: [{ offerId: "1", status: "ACTIVE", name: "A" }, { offerId: "3", status: "ACTIVATING" }],
  ended: [{ offerId: "2", status: "ENDED" }, { offerId: "5", status: "INACTIVE" }],
  unknown: [{ offerId: "4" }],
  alreadyLocked: ["9"],
});

// 13. Kandydaci z dziennika 06.
const je = (offerId, timestamp, decision, result, extra = {}) => ({ offerId, timestamp, decision, result, accountId: "a1", ...extra });
const journal = [
  je("1", 100, "END", "CLOSE_CONFIRMED", { name: "Alfa", ean: "590" }), // kandydat
  je("2", 100, "END", "CLOSE_CONFIRMED"),
  je("2", 200, "RESTORE", "RESTORED"), // przywrócona później → nie
  je("3", 300, "RESTORE", "RESTORED"),
  je("3", 400, "END", "CLOSE_CONFIRMED"), // zamknięta po przywróceniu → kandydat
  je("4", 100, "END", "CLOSE_CONFIRMED", { preliminary: true }), // wstępny → nie
  je("5", 100, "END", "CLOSE_CONFIRMED", { legacy: true }), // sprzed odczytu kontrolnego → nie
  je("6", 100, "END", "CLOSE_REQUESTED"), // bez potwierdzenia → nie
  je("7", 100, "DRY_RUN", "DETECTED"), // tryb próbny → nie
  je("8", 100, "END", "CLOSE_CONFIRMED"),
  je("8", 150, "VERIFY", "INCONSISTENT"), // wróciła — nadal kandydat (zamknięta w 06)
  je("9", 50, "END", "CLOSE_CONFIRMED", { accountId: "a2" }), // inne konto
  je("10", 100, "END", "CLOSE_CONFIRMED"), // już zablokowana → nie
  je("1", 50, "SKIPPED", "SKIPPED_BLOCKED", { name: "Starszy tytuł" }),
];
const cands = L.journalCandidates(journal, { accountId: "a1", locked: new Set(["10"]) });
check("journalCandidates: lista", cands.map((c) => c.offerId), ["3", "1", "8"]);
check("journalCandidates: dane", cands.find((c) => c.offerId === "1"), { accountId: "a1", offerId: "1", closedAt: 100, name: "Alfa", ean: "590" });
check("journalCandidates: wszystkie konta", L.journalCandidates(journal).length, 5);

// 14. Stan z magazynu: śmieci odpadają.
check("normalizeLockState: null", L.normalizeLockState(null), { version: 1, offers: {} });
check(
  "normalizeLockState: odsiew",
  L.normalizeLockState({ offers: { "1": { lockedAt: 5, source: "x", reEnds: 2, lastReEndResult: "BAD" }, abc: { lockedAt: 1 }, "2": { source: "dedup" } } }),
  { version: 1, offers: { "1": { lockedAt: 5, source: "manual", reEnds: 2 } } },
);

console.log(`\nBlokada zamkniętych ofert (logika): ${pass} OK, ${failures.length} błędów`);
if (failures.length) {
  console.error("\nNIE PRZESZŁY:\n" + failures.map((f) => ` - ${f}`).join("\n"));
  process.exit(1);
}
