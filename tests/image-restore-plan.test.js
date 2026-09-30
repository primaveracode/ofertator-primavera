/*
 * Testy planu przywracania zdjęć (`lib/image-restore-plan.ts`) — czysta logika.
 *
 * 🔴 SEDNO: po usunięciu zdjęć przywrócenie ma wstawić je z powrotem NA TE SAME
 * POZYCJE i nie ruszać niczego innego. Wcześniej przywracanie nadpisywało całą
 * galerię listą z kopii — zdjęcia dodane po kopii znikały bez ostrzeżenia.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/image-restore-plan.test.js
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

const plan = require(path.join(__dirname, "out", "lib", "image-restore-plan.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

const A = "a.jpg", B = "b.jpg", C = "c.jpg", D = "d.jpg", E = "e.jpg", X = "x.jpg";
const remove = (images) => ({ images, reason: "remove" });

// --- tryb reinsert (kopia po usunięciu)
{
  const p = plan.planImageRestore([A, C, E], remove([A, B, C, D, E]));
  check("usunięte ze środka wracają na swoje pozycje", p.target, [A, B, C, D, E]);
  check("usunięte ze środka: restored", p.restored, [B, D]);
  check("usunięte ze środka: nic nie jest zdejmowane", p.dropped, []);
  check("usunięte ze środka: tryb", p.mode, "reinsert");
  check("usunięte ze środka: noop", p.noop, false);
}
{
  const p = plan.planImageRestore([B, C], remove([A, B, C]));
  check("usunięta miniatura wraca na pozycję 1", p.target, [A, B, C]);
}
{
  const p = plan.planImageRestore([A, B], remove([A, B, C]));
  check("usunięte ostatnie wraca na koniec", p.target, [A, B, C]);
}
{
  const p = plan.planImageRestore([A, C, X], remove([A, B, C]));
  check("zdjęcie dodane po kopii ZOSTAJE", p.target, [A, B, C, X]);
  check("zdjęcie dodane po kopii: dropped puste", p.dropped, []);
}
{
  const p = plan.planImageRestore([X, A, C], remove([A, B, C]));
  check("dodane na początku: usunięte wraca za swoim sąsiadem z kopii", p.target, [X, A, B, C]);
}
{
  const p = plan.planImageRestore([X, B, C], remove([A, B, C]));
  check("usunięta miniatura przy dodanym zdjęciu: staje przed następnikiem", p.target, [X, A, B, C]);
}
{
  const p = plan.planImageRestore([X], remove([A, B]));
  check("żadnego sąsiada w galerii: pozycja z kopii", p.target, [A, B, X]);
}
{
  const p = plan.planImageRestore([A, B, C], remove([A, B, C]));
  check("nic nie brakuje → noop", p.noop, true);
  check("nic nie brakuje → lista bez zmian", p.target, [A, B, C]);
}
{
  const p = plan.planImageRestore([C, A], remove([A, B, C]));
  check("zmieniona kolejność pozostałych nie jest cofana (tylko wstawienie)", p.target, [C, A, B]);
}
{
  const p = plan.planImageRestore([A], remove([A, B, B, C]));
  check("duplikat adresu w kopii wstawiany raz", p.target, [A, B, C]);
}

// --- tryb exact (podmiana, stare kopie bez `reason`)
{
  const p = plan.planImageRestore([A, X, C], { images: [A, B, C], reason: "replace" });
  check("podmiana: galeria wraca DOKŁADNIE do kopii", p.target, [A, B, C]);
  check("podmiana: restored", p.restored, [B]);
  check("podmiana: nowe zdjęcie zostanie zdjęte (dropped)", p.dropped, [X]);
  check("podmiana: tryb", p.mode, "exact");
}
{
  const p = plan.planImageRestore([A, B, C, D], { images: [A, B, C] });
  check("stara kopia bez reason → exact", p.mode, "exact");
  check("stara kopia: dropped pokazuje dodane po kopii", p.dropped, [D]);
}
{
  const p = plan.planImageRestore([A, B], { images: [A, B], reason: "before-restore" });
  check("exact: identyczna galeria → noop", p.noop, true);
}
{
  const p = plan.planImageRestore([B, A], { images: [A, B], reason: "replace" });
  check("exact: sama zmiana kolejności to NIE noop", p.noop, false);
  check("exact: sama zmiana kolejności → target z kopii", p.target, [A, B]);
}

// --- porównania
check("sameImageOrder: ta sama kolejność", plan.sameImageOrder([A, B], [A, B]), true);
check("sameImageOrder: inna kolejność", plan.sameImageOrder([A, B], [B, A]), false);
check("sameImageMultiset: inna kolejność", plan.sameImageMultiset([A, B], [B, A]), true);
check("sameImageMultiset: inna liczność", plan.sameImageMultiset([A, A], [A]), false);
check("sameImageMultiset: inne elementy", plan.sameImageMultiset([A, B], [A, C]), false);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`image-restore-plan: ${pass} testów OK`);
