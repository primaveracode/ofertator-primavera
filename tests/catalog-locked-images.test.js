/*
 * Testy rozpoznawania zdjęć karty produktu w galerii (`lib/catalog-locked-images.ts`).
 *
 * 🔴 SEDNO: zdjęcie z karty produktu Allegro przywraca po każdym zapisie, więc
 * nie wolno go wysyłać do usunięcia — rozpoznanie idzie po identyfikatorze
 * pliku, nie po dosłownym adresie.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/catalog-locked-images.test.js
 */
const path = require("path");
const Module = require("module");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const lib = require(path.join(__dirname, "out", "lib", "catalog-locked-images.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

const A = "https://a.allegroimg.com/original/11be8d/e4a8affc4037b3fdd7e84680cfce";
const A_SLUG = "https://a.allegroimg.com/s512/11be8d/e4a8affc4037b3fdd7e84680cfce/Krem-do-twarzy";
const B = "https://a.allegroimg.com/original/111d0b/4518c41b48d18600375cf3a6d9c2";
const C = "https://a.allegroimg.com/original/113c86/ee515ef34177844b6423a21de0dd";

check("brak karty: nic nie jest zablokowane", lib.splitCatalogLocked([A, B], undefined), { locked: [], free: [A, B] });
check("pusta karta: nic nie jest zablokowane", lib.splitCatalogLocked([A, B], []), { locked: [], free: [A, B] });
check("zdjęcie z karty rozpoznane, kolejność zachowana", lib.splitCatalogLocked([B, A, C], [C, A]), { locked: [A, C], free: [B] });
check("ten sam plik pod innym adresem (wariant, nazwa) też z karty", lib.splitCatalogLocked([A_SLUG], [A]), { locked: [A_SLUG], free: [] });
check("isCatalogLocked: tak", lib.isCatalogLocked(A, lib.catalogImageKeys([A_SLUG])), true);
check("isCatalogLocked: nie", lib.isCatalogLocked(B, lib.catalogImageKeys([A])), false);
check("isCatalogLocked: pusty zbiór", lib.isCatalogLocked(B, lib.catalogImageKeys(undefined)), false);
check("adres spoza allegroimg porównywany bez query", lib.splitCatalogLocked(["https://x.pl/a.jpg?v=1"], ["https://x.pl/a.jpg"]).locked.length, 1);
check("komunikat: liczba pojedyncza", /^1 zaznaczone zdjęcie pochodzi z karty produktu/.test(lib.catalogLockedMessage(1)), true);
check("komunikat: liczba mnoga", /^3 zaznaczone zdjęcia pochodzą z karty produktu/.test(lib.catalogLockedMessage(3)), true);

if (failures.length) {
  console.error(`catalog-locked-images: ${failures.length} NIE PRZESZŁO, ${pass} OK`);
  for (const f of failures) console.error(" - " + f);
  process.exit(1);
}
console.log(`catalog-locked-images: ${pass} OK`);
