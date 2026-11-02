/*
 * Testy czystej logiki „Oferty z wznawianiem" (`lib/republish-offers.ts`) oraz pola
 * wznawiania w indeksie ofert (`rp` w `lib/ean-index.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/republish-offers.test.js
 */
const path = require("path");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const rep = require(path.join(__dirname, "out", "lib", "republish-offers.js"));
const idx = require(path.join(__dirname, "out", "lib", "ean-index.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

// ---- Rekord indeksu: pole wznawiania -----------------------------------------------------
const raw = (publication) => ({ id: "1", name: "Krem", publication, images: [] });
check("rekord: republish true", idx.extractIndexRecord(raw({ status: "ACTIVE", republish: true }), "a", 1).rp, true);
check("rekord: republish false", idx.extractIndexRecord(raw({ status: "ACTIVE", republish: false }), "a", 1).rp, false);
check("rekord: brak pola = null (nie wiadomo, nie „wyłączone”)", idx.extractIndexRecord(raw({ status: "ACTIVE" }), "a", 1).rp, null);
check("rekord: wartość nie-boolean = null", idx.extractIndexRecord(raw({ status: "ACTIVE", republish: "true" }), "a", 1).rp, null);
const recT = idx.extractIndexRecord(raw({ status: "ACTIVE", republish: true }), "a", 1);
const recF = idx.extractIndexRecord(raw({ status: "ACTIVE", republish: false }), "a", 1);
check("wiersz niesie rp", idx.toRow(recT).rp, true);
check("zmiana wznawiania zmienia odcisk wiersza (zapis do indeksu)", idx.toRow(recT).h !== idx.toRow(recF).h, true);

// ---- Wiersze bez sprawdzonego wznawiania ---------------------------------------------------
const row = (id, rp, extra = {}) => {
  const r = { id, t: `Oferta ${id}`, s: "ACTIVE", ean: null, pid: null, ext: null, brand: null, line: null, shade: null, th: null, n: 0, fp: "empty", at: 1, ...extra };
  if (rp !== "brak") r.rp = rp;
  return r;
};
const rows = [row("10", true), row("2", true), row("3", false), row("4", "brak"), row("5", null), row("6", "brak")];
check("pickUncheckedRepublish: tylko wiersze bez pola", idx.pickUncheckedRepublish(rows), ["4", "6"]);

// ---- scanRepublishRows -------------------------------------------------------------------
const scan = rep.scanRepublishRows(rows);
check("scan: tylko rp === true, po ID liczbowo", scan.matches.map((r) => r.id), ["2", "10"]);
check("scan: niesprawdzone", scan.unchecked, 2);
check("scan: bez pola z Allegro", scan.unknown, 1);
check("scan: pusto", rep.scanRepublishRows([]), { matches: [], unchecked: 0, unknown: 0 });

// ---- parseLiveOffer / toRepublishOffer -------------------------------------------------------
check(
  "parseLiveOffer: pełny wpis",
  rep.parseLiveOffer({ id: 77, name: " Perfumy ", publication: { status: "active" }, stock: { available: 3 } }),
  { id: "77", data: { title: "Perfumy", status: "ACTIVE", stock: 3 } },
);
check("parseLiveOffer: bez stanu = null", rep.parseLiveOffer({ id: "1", stock: {} }).data.stock, null);
check("parseLiveOffer: stan 0 to 0, nie null", rep.parseLiveOffer({ id: "1", stock: { available: 0 } }).data.stock, 0);
check("parseLiveOffer: bez ID = null", rep.parseLiveOffer({ name: "x" }), null);

const acc = { id: "acc-1", label: "Sklep A" };
check(
  "toRepublishOffer: dane na żywo mają pierwszeństwo",
  rep.toRepublishOffer(row("5", true, { t: "Stary tytuł", s: "INACTIVE" }), acc, { title: "Nowy", status: "ACTIVE", stock: 7 }),
  { accountId: "acc-1", accountLabel: "Sklep A", id: "5", title: "Nowy", status: "ACTIVE", stock: 7, live: true },
);
check(
  "toRepublishOffer: bez odczytu na żywo — z indeksu, liczba sztuk nieznana",
  rep.toRepublishOffer(row("5", true, { t: "Stary tytuł", s: "INACTIVE" }), acc, undefined),
  { accountId: "acc-1", accountLabel: "Sklep A", id: "5", title: "Stary tytuł", status: "INACTIVE", stock: null, live: false },
);

// ---- Sortowanie, filtr, liczniki ------------------------------------------------------------
const o = (accountId, accountLabel, id) => ({ accountId, accountLabel, id, title: "", status: "ACTIVE", stock: 1, live: true });
const offers = [o("b", "Beta", "30"), o("a", "alfa", "9"), o("a", "alfa", "100"), o("c", "Ćma", "1"), o("b", "Beta", "4")];
const key = (list) => list.map((x) => `${x.accountLabel}:${x.id}`);
check("sort rosnąco po koncie, w koncie po ID", key(rep.sortByAccount(offers, "asc")), ["alfa:9", "alfa:100", "Beta:4", "Beta:30", "Ćma:1"]);
check("sort malejąco po koncie, w koncie nadal po ID rosnąco", key(rep.sortByAccount(offers, "desc")), ["Ćma:1", "Beta:4", "Beta:30", "alfa:9", "alfa:100"]);
check("sort nie zmienia wejścia", key(offers)[0], "Beta:30");
check("filtr: tylko konto b", key(rep.filterByAccount(offers, "b")), ["Beta:30", "Beta:4"]);
check("filtr: null = wszystkie", rep.filterByAccount(offers, null).length, 5);
check("licznik per konto (konto bez ofert = 0)", rep.countByAccount(offers, ["a", "b", "c", "d"]), { a: 2, b: 2, c: 1, d: 0 });

check("status: ACTIVE", rep.statusLabel("ACTIVE"), "aktywna");
check("status: INACTIVE", rep.statusLabel("inactive"), "szkic");
check("status: ENDED", rep.statusLabel("ENDED"), "zakończona");
check("status: nieznany zostaje", rep.statusLabel("ARCHIVED"), "archived");
check("status: pusty", rep.statusLabel(""), "nieznany");

console.log(`Oferty z wznawianiem — logika: ${pass} OK, ${failures.length} błędów`);
if (failures.length) {
  for (const f of failures) console.error(" ✗ " + f);
  process.exit(1);
}
