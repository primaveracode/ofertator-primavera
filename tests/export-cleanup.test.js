/* Eksport wyników zakładki 04 (czysta logika: wiersze i kolumny, bez pobierania pliku). */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const ex = require(path.join(OUT, "export-cleanup.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

const base = { name: "Oferta", imageCount: 0, violationCount: 0, uncertainCount: 0, failedCount: 0, maxConfidence: 0, images: [], catalogOnly: false };

check("oferta niesprawdzona (błąd) → NIE SPRAWDZONO, nie BRAK ZDJĘĆ",
  ex.toExportRows([{ ...base, offerId: "1", notChecked: true, error: "HTTP 504" }])[0].verdict, "NIE SPRAWDZONO");
check("powód niesprawdzenia trafia do arkusza",
  ex.toExportRows([{ ...base, offerId: "1", notChecked: true, error: "HTTP 504" }])[0].reason, "HTTP 504");
check("oferta bez zdjęć → BRAK ZDJĘĆ", ex.toExportRows([{ ...base, offerId: "2" }])[0].verdict, "BRAK ZDJĘĆ");
check("oferta z katalogu → ZDJĘCIA Z KATALOGU", ex.toExportRows([{ ...base, offerId: "3", catalogOnly: true }])[0].verdict, "ZDJĘCIA Z KATALOGU");
check("zakaz NIVEA → POMINIĘTE", ex.toExportRows([{ ...base, offerId: "4", excluded: "NIVEA" }])[0].verdict, "POMINIĘTE (zakaz analizy)");
const img = (extra) => ({ url: "u", position: 1, isThumbnail: true, verdict: "CLEAN", reason: "r", confidence: 0.9, ...extra });
check("zdjęcie wczytane bez analizy → NIE ANALIZOWANO",
  ex.toExportRows([{ ...base, offerId: "5", images: [img({ notAnalyzed: true })] }])[0].verdict, "NIE ANALIZOWANO");
check("naruszenie w trybie infografik → INFOGRAFIKA",
  ex.toExportRows([{ ...base, offerId: "6", images: [img({ verdict: "VIOLATION", analysisMode: "infographic" })] }])[0].verdict, "INFOGRAFIKA");
check("XLSX: tyle szerokości kolumn, ile nagłówków", ex.COLUMN_WIDTHS.length, ex.HEADERS.length);
check("wiersz ma tyle pól, ile nagłówków",
  ex.rowToArray(ex.toExportRows([{ ...base, offerId: "7" }])[0]).length, ex.HEADERS.length);

console.log(`\nexport-cleanup: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n` + failures.join("\n"));
  process.exit(1);
}
