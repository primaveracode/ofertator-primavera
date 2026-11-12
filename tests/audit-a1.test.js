/*
 * Audyt 10.11, pakiet A (etap A1) — czysta logika: parsowanie wklejki 01 (L1),
 * neutralizacja formuł w CSV (L2), encje HTML spoza zakresu (L7).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/audit-a1.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const { parseInput } = require(path.join(OUT, "parse.js"));
const csv = require(path.join(OUT, "csv.js"));
const table = require(path.join(OUT, "export-table.js"));
const html = require(path.join(OUT, "allegro-description-html.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}
const row = (text) => {
  const r = parseInput(text)[0];
  return [r.id, r.originalTitle];
};

// ---- L1: wiersz bez TAB-a ----
check("L1: „1000 ml krem…” to tytuł, nie ID 1000", row("1000 ml krem do rąk z mocznikiem"), ["", "1000 ml krem do rąk z mocznikiem"]);
check("L1: 8 cyfr na początku to nadal tytuł", row("12345678 perfumy damskie EDP"), ["", "12345678 perfumy damskie EDP"]);
check("L1: numer oferty (11 cyfr) bez TAB-a nadal jest ID", row("18484251898 Krem do rąk 100 ml"), ["18484251898", "Krem do rąk 100 ml"]);
check("L1: numer oferty (10 cyfr) z myślnikiem", row("7680123456 - Szampon 250 ml"), ["7680123456", "Szampon 250 ml"]);
check("L1: z TAB-em bez zmian (krótkie ID zostaje ID)", row("1000\tKrem do rąk"), ["1000", "Krem do rąk"]);

// ---- L2: formuły w CSV ----
check("L2: =FORMUŁA dostaje apostrof", csv.neutralizeFormula("=HYPERLINK(\"http://x\")"), "'=HYPERLINK(\"http://x\")");
check("L2: +cmd, -cmd, @cmd", ["+cmd|x", "-2+3", "@SUM(A1)"].map(csv.neutralizeFormula), ["'+cmd|x", "'-2+3", "'@SUM(A1)"]);
check("L2: tabulator i CR na początku", ["\t=1", "\r=1"].map(csv.neutralizeFormula), ["'\t=1", "'\r=1"]);
check("L2: zwykłe liczby i tekst bez zmian", ["-5", "+48", "-3,5", "Krem = zdrowie", "", "18484251898"].map(csv.neutralizeFormula),
  ["-5", "+48", "-3,5", "Krem = zdrowie", "", "18484251898"]);
check("L2: komórka raportu (tabela) — formuła z cudzysłowem i średnikiem",
  table.csvCell("=A1;\"x\""), "\"'=A1;\"\"x\"\"\"");
check("L2: liczba w tabeli bez zmian", table.csvCell(-5), "-5");
check("L2: CSV tytułów (01) — formuła w tytule",
  csv.toCsv([{ id: "1", originalTitle: "=1+1", newTitle: "Krem", charCount: 4, status: "ok" }]).split("\r\n")[1],
  "1;'=1+1;Krem;4;ok");

// ---- L7: encje spoza zakresu Unicode ----
check("L7: &#99999999; nie rzuca i zostaje bez zmian", html.decodeEntities("a &#99999999; b"), "a &#99999999; b");
check("L7: &#x110000; nie rzuca i zostaje bez zmian", html.decodeEntities("&#x110000;"), "&#x110000;");
check("L7: poprawne encje nadal dekodowane", html.decodeEntities("&#243;&#x142;&amp;"), "ół&");

console.log(`\naudit-a1: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n` + failures.join("\n"));
  process.exit(1);
}
