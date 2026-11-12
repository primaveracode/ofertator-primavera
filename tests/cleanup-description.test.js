/*
 * Testy planu zmiany OPISU przy usuwaniu zdjęć w 04 (`lib/cleanup-description.ts`).
 *
 * 🔴 SEDNO: Allegro trzyma w galerii każde zdjęcie z opisu (09.11). Zdjęcie, którego
 * PLIK jest w opisie, musi zniknąć z opisu tym samym zapisem — rozpoznanie po pliku,
 * nie po adresie; tekst opisu zostaje; opis nie może zostać pusty.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/cleanup-description.test.js
 */
const path = require("path");
const Module = require("module");
const assert = require("assert");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const lib = require(path.join(__dirname, "out", "lib", "cleanup-description.js"));

let pass = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    pass++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/1${n}/a${n}b${n}`;
const TEXT = (t) => ({ type: "TEXT", content: `<p>${t}</p>` });
const PIC = (url) => ({ type: "IMAGE", url });

test("selectedInDescription: rozpoznaje plik mimo innej końcówki adresu", () => {
  const ids = lib.selectedInDescription([IMG(2), IMG(3)], [`${IMG(3)}/Nazwa-z-tytulu`]);
  assert.deepStrictEqual(ids, ["13/a3b3"]);
});

test("selectedInDescription: zdjęcie spoza opisu nie trafia do planu, bez powtórzeń", () => {
  assert.deepStrictEqual(lib.selectedInDescription([IMG(2)], [IMG(4)]), []);
  assert.deepStrictEqual(lib.selectedInDescription([IMG(4), IMG(4)], [IMG(4), IMG(4)]), ["14/a4b4"]);
});

test("plan: obraz znika z opisu, tekst zostaje, sekcja z samym obrazem znika", () => {
  const description = {
    sections: [
      { items: [TEXT("Opis produktu")] },
      { items: [PIC(IMG(4))] },
      { items: [PIC(IMG(5)), TEXT("Skład")] },
    ],
  };
  const plan = lib.planDescriptionRemoval(description, undefined, ["14/a4b4", "15/a5b5"]);
  assert.strictEqual(plan.kind, "edit");
  assert.strictEqual(plan.edit.removed.length, 2);
  assert.deepStrictEqual(plan.edit.next, {
    sections: [{ items: [TEXT("Opis produktu")] }, { items: [TEXT("Skład")] }],
  });
});

test("plan: obraz występujący w opisie dwa razy znika w obu miejscach", () => {
  const description = { sections: [{ items: [PIC(IMG(4)), TEXT("a")] }, { items: [TEXT("b"), PIC(IMG(4))] }] };
  const plan = lib.planDescriptionRemoval(description, undefined, ["14/a4b4"]);
  assert.strictEqual(plan.kind, "edit");
  assert.strictEqual(plan.edit.removed.length, 2);
  assert.deepStrictEqual(plan.edit.next, { sections: [{ items: [TEXT("a")] }, { items: [TEXT("b")] }] });
});

test("plan: opis, który zostałby pusty, NIE jest zmieniany (blocked)", () => {
  const description = { sections: [{ items: [PIC(IMG(4))] }] };
  const plan = lib.planDescriptionRemoval(description, undefined, ["14/a4b4"]);
  assert.strictEqual(plan.kind, "blocked");
  assert.match(plan.reason, /pusty/);
});

test("plan: nieobsługiwany opis albo brak opisu → blocked, nie zgadujemy", () => {
  const description = { sections: [{ items: [TEXT("x"), PIC(IMG(4))] }] };
  assert.strictEqual(lib.planDescriptionRemoval(description, "nieznany typ elementu", ["14/a4b4"]).kind, "blocked");
  assert.strictEqual(lib.planDescriptionRemoval(null, undefined, ["14/a4b4"]).kind, "blocked");
});

test("plan: brak plików do usunięcia albo brak ich w opisie → none", () => {
  const description = { sections: [{ items: [TEXT("x"), PIC(IMG(4))] }] };
  assert.strictEqual(lib.planDescriptionRemoval(description, undefined, []).kind, "none");
  assert.strictEqual(lib.planDescriptionRemoval(description, undefined, ["19/a9b9"]).kind, "none");
});

test("komunikat blocked: liczba i informacja, że zdjęcie zostanie", () => {
  assert.match(lib.blockedDescriptionMessage("opis byłby pusty", 1), /1 zdjęcie.*to zdjęcie zostanie/);
  assert.match(lib.blockedDescriptionMessage("opis byłby pusty", 3), /3 zdjęcia.*te zdjęcia zostaną/);
  assert.strictEqual(lib.plPhotos(12), "12 zdjęć");
  assert.strictEqual(lib.plPhotos(22), "22 zdjęcia");
});

if (failures.length) {
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`cleanup-description: ${pass} testów OK`);
