/*
 * Testy czystej logiki publikacji — „Zmiana zdjęć po EAN", etap 4
 * (`lib/ean-photo-publish.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/ean-photo-publish.test.js
 */
const path = require("path");
const fs = require("fs");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const pub = require(path.join(__dirname, "out", "lib", "ean-photo-publish.js"));
const plan = require(path.join(__dirname, "out", "lib", "ean-photo-plan.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

const H = "https://a.allegroimg.com/original";
const u = (n) => `${H}/1${n}/a${n}0${n}/Zdjecie-${n}`;
const G = [u(1), u(2), u(3)];
const O = { maxImages: 16 };
const NEW_A = `${H}/fa/fa01/nowe-a`;
const NEW_B = `${H}/fb/fb01/nowe-b`;

// ---- resolveTarget ------------------------------------------------------------------------------
check("adresy: znaczniki zamienione na adresy konta", pub.resolveTarget(["new:0", u(2), "new:1"], [NEW_A, NEW_B]), { ok: true, images: [NEW_A, u(2), NEW_B] });
check("adresy: brak adresu dla znacznika → odmowa z numerem", pub.resolveTarget(["new:0", "new:1", "new:1"], [NEW_A]), { ok: false, missing: [1] });
check("adresy: pusty adres to brak", pub.resolveTarget(["new:0"], [""]), { ok: false, missing: [0] });
check("adresy: bez znaczników bez zmian", pub.resolveTarget(G, []), { ok: true, images: G });

check("adres Allegro: allegroimg ok", pub.isAllegroImageUrl(u(1)), true);
check("adres Allegro: obca domena", pub.isAllegroImageUrl("https://allegroimg.com.zly.net/x"), false);
check("adres Allegro: http", pub.isAllegroImageUrl("http://a.allegroimg.com/original/x"), false);
check("adres Allegro: znacznik", pub.isAllegroImageUrl("new:0"), false);
check("adres Allegro: śmieci", pub.isAllegroImageUrl("nie adres"), false);

// ---- porównania ----------------------------------------------------------------------------------
check("galeria: ta sama kolejność", pub.sameGallery(G, [...G]), true);
check("galeria: inna kolejność", pub.sameGallery(G, [u(2), u(1), u(3)]), false);
check("zbiór: inna kolejność", pub.sameGallerySet(G, [u(2), u(1), u(3)]), true);
check("zbiór: wariant rozmiaru to to samo zdjęcie", pub.sameGallerySet([u(1)], [u(1).replace("/original/", "/s512/")]), true);
check("zbiór: inna liczba", pub.sameGallerySet(G, [u(1), u(2)]), false);

// ---- weryfikacja po zapisie (po identyfikatorze pliku) -----------------------------------------------
const slug = (url) => `${url}/Olivia-Garden-szczotka`;
const vg = (s, a) => pub.verifyGallery(s, a);
check("weryfikacja: identyczne → exact", vg(G, G).kind, "exact");
check("weryfikacja: Allegro dokleiło nazwę pliku do adresu → nadal exact", vg([NEW_A, u(2)], [slug(NEW_A), u(2)]).kind, "exact");
check("weryfikacja: wariant rozmiaru → exact", vg([u(1)], [u(1).replace("/original/", "/s512/")]).kind, "exact");
{
  const v = vg([NEW_A, u(2)], [NEW_A, u(2), u(3)]);
  check("weryfikacja: Allegro dołożyło zdjęcie na końcu → extra", v.kind, "extra");
  check("weryfikacja: extra wskazuje dołożone", v.extra, [u(3)]);
  check("weryfikacja: nic nie brakuje", v.missing, []);
}
check("weryfikacja: dołożone w środku, nasza kolejność zachowana → extra", vg([NEW_A, u(2)], [NEW_A, u(3), u(2)]).kind, "extra");
{
  // 12.10: wgrany plik był już w bazie Allegro → ten sam plik dwa razy w galerii
  const v = vg([NEW_A, u(2)], [NEW_A, u(2), slug(NEW_A)]);
  check("weryfikacja: duplikat naszego zdjęcia → extra (jedna kopia nadmiarowa)", [v.kind, v.extra.length], ["extra", 1]);
}
check("weryfikacja: inna miniatura → mismatch", vg([NEW_A, u(2)], [u(3), NEW_A, u(2)]).kind, "mismatch");
check("weryfikacja: brak naszego zdjęcia → mismatch", vg([NEW_A, u(2)], [NEW_A, u(3)]).kind, "mismatch");
check("weryfikacja: brak — wskazany", vg([NEW_A, u(2)], [NEW_A, u(3)]).missing, [u(2)]);
check("weryfikacja: zamieniona kolejność naszych → mismatch", vg([NEW_A, u(2), u(3)], [NEW_A, u(3), u(2)]).kind, "mismatch");
check("weryfikacja: pusta galeria → mismatch", vg([NEW_A], []).kind, "mismatch");

// ---- opis (galeria i opis jednym zapisem, 09.11) ----------------------------------------------------
{
  const all = plan.planGallery([u(1), u(2)], { mode: "replace-all" }, [{ sha256: "a" }], O);
  const d = plan.planDescription(all, [u(1), u(2)]);
  check("opis: znaczniki → adresy konta, usunięcie zostaje null", pub.resolveDescriptionActions(d.actions, [NEW_A]), {
    ok: true,
    actions: [{ oldId: "11/a101", newUrl: NEW_A }, { oldId: "12/a202", newUrl: null }],
  });
  check("opis: brak adresu nowego zdjęcia → odmowa", pub.resolveDescriptionActions(d.actions, []), { ok: false, missing: [0] });
  check("opis: bez akcji → pusto", pub.resolveDescriptionActions([], [NEW_A]), { ok: true, actions: [] });
  // Tryb „wybrane zdjęcia” (03.12): opis bez innych zdjęć dostaje zdjęcie, które zostaje w galerii — adres przechodzi bez zmian.
  check("opis: adres zostającego zdjęcia przechodzi", pub.resolveDescriptionActions([{ oldId: "12/a202", newToken: u(1) }], []), {
    ok: true,
    actions: [{ oldId: "12/a202", newUrl: u(1) }],
  });
  check("opis: nie-adres i nie-znacznik → odmowa", pub.resolveDescriptionActions([{ oldId: "12/a202", newToken: "cokolwiek" }], []).ok, false);
}
{
  const T = (c) => ({ type: "TEXT", content: c });
  const I = (url) => ({ type: "IMAGE", url });
  // Typowy opis: tytuł, zdjęcie przodu z tekstem, zdjęcie tyłu samo w sekcji.
  const desc = {
    sections: [
      { items: [T("<h1>Krem</h1>")] },
      { items: [I(u(1).replace("/original/", "/s1440/")), T("<p>Opis przodu</p>")] },
      { items: [I(u(2))] },
      { items: [T("<p>Skład</p>")] },
    ],
  };
  const e = pub.applyDescriptionActions(desc, [{ oldId: "11/a101", newUrl: NEW_A }, { oldId: "12/a202", newUrl: null }], NEW_A);
  check("opis: przód podmieniony (po pliku), sekcja z samym tyłem znika, tekst nietknięty", e.next, {
    sections: [{ items: [T("<h1>Krem</h1>")] }, { items: [I(NEW_A), T("<p>Opis przodu</p>")] }, { items: [T("<p>Skład</p>")] }],
  });
  check("opis: lista podmian", e.replaced, [{ index: 1, oldUrl: desc.sections[1].items[0].url, newUrl: NEW_A }]);
  check("opis: lista usunięć", e.removed, [{ index: 2, oldUrl: u(2) }]);
  const onlyBack = { sections: [{ items: [I(u(2)), T("<p>x</p>")] }] };
  check(
    "opis: nie zostaje bez zdjęcia — jedyne usuwane dostaje nowe główne",
    pub.applyDescriptionActions(onlyBack, [{ oldId: "12/a202", newUrl: null }], NEW_A).next,
    { sections: [{ items: [I(NEW_A), T("<p>x</p>")] }] },
  );
  check("opis: brak tych plików w opisie → null (bez zapisu opisu)", pub.applyDescriptionActions(desc, [{ oldId: "19/a909", newUrl: NEW_A }], NEW_A), null);
  check("opis: brak opisu → null", pub.applyDescriptionActions(null, [{ oldId: "11/a101", newUrl: NEW_A }], NEW_A), null);
  check(
    "opis: zdjęcie spoza akcji nietknięte",
    pub.applyDescriptionActions({ sections: [{ items: [I(u(3)), I(u(1))] }] }, [{ oldId: "11/a101", newUrl: NEW_B }], NEW_B).next,
    { sections: [{ items: [I(u(3)), I(NEW_B)] }] },
  );
  check(
    "opis po pliku: adres z nazwą i wariantem = ten sam plik",
    JSON.stringify(pub.descriptionByFile({ sections: [{ items: [I(slug(NEW_A))] }] })) ===
      JSON.stringify(pub.descriptionByFile({ sections: [{ items: [I(NEW_A.replace("/original/", "/s720/"))] }] })),
    true,
  );
}

// ---- odcisk pól -------------------------------------------------------------------------------------
const raw = {
  name: "Garnier BB 50 ml",
  sellingMode: { format: "BUY_NOW", price: { amount: "29.99", currency: "PLN" } },
  category: { id: "123" },
  parameters: [{ id: "2", values: ["b"] }, { id: "1", values: ["a"] }],
  description: { sections: [{ items: [{ type: "TEXT", content: "<p>x</p>" }] }] },
  stock: { available: 5 },
  images: G,
};
{
  const a = pub.offerFingerprint(raw);
  check("odcisk: cena z walutą", a.price, "29.99 PLN");
  check("odcisk: kolejność parametrów i kluczy bez znaczenia", pub.offerFingerprint({ ...raw, parameters: [{ values: ["a"], id: "1" }, { id: "2", values: ["b"] }] }).parameters, a.parameters);
  check("odcisk: zmiana zdjęć i stanu magazynowego NIE jest zmianą pól", pub.changedFields(a, pub.offerFingerprint({ ...raw, images: [u(9)], stock: { available: 1 } })), []);
  check("odcisk: zmiana ceny wykryta", pub.changedFields(a, pub.offerFingerprint({ ...raw, sellingMode: { ...raw.sellingMode, price: { amount: "19.99", currency: "PLN" } } })), ["cena"]);
  const descChanged = pub.offerFingerprint({ ...raw, description: { sections: [] } });
  check("odcisk: zmiana opisu wykryta", pub.changedFields(a, descChanged), ["opis"]);
  check("odcisk: opis pominięty, gdy zmieniliśmy go sami", pub.changedFields(a, descChanged, ["description"]), []);
  check("odcisk: tytuł i parametry", pub.changedFields(a, pub.offerFingerprint({ ...raw, name: "inny", parameters: [] })), ["tytuł", "parametry"]);
  check("odcisk: pusta oferta nie rzuca", pub.offerFingerprint(null).name, "");
}

// ---- cofnięcie -----------------------------------------------------------------------------------------
const after = [NEW_A, u(2), u(3)];
check("cofnięcie: galeria = opublikowana → ok", pub.undoCheck(after, after, G), "ok");
check("cofnięcie: opublikowana w innej kolejności → ok (zbiór)", pub.undoCheck([u(2), NEW_A, u(3)], after, G), "ok");
check("cofnięcie: już jak przed zmianą → already", pub.undoCheck(G, after, G), "already");
check("cofnięcie: ktoś dodał zdjęcie po publikacji → changed", pub.undoCheck([...after, u(5)], after, G), "changed");
check("cofnięcie: ktoś podmienił nowe zdjęcie → changed", pub.undoCheck([NEW_B, u(2), u(3)], after, G), "changed");

check("canUndo: ok z kopią", pub.canUndo({ status: "ok", backupTimestamp: 1 }), true);
check("canUndo: niepotwierdzone z kopią", pub.canUndo({ status: "pending", backupTimestamp: 1 }), true);
check("canUndo: bez kopii", pub.canUndo({ status: "ok" }), false);
check("canUndo: błąd", pub.canUndo({ status: "error", backupTimestamp: 1 }), false);
check("canUndo: galeria się zmieniła (nic nie zapisano)", pub.canUndo({ status: "stale", backupTimestamp: 1 }), false);
check("canUndo: już cofnięte", pub.canUndo({ status: "ok", backupTimestamp: 1, undo: { status: "ok" } }), false);
check("canUndo: nieudane cofnięcie można ponowić", pub.canUndo({ status: "ok", backupTimestamp: 1, undo: { status: "error" } }), true);

check("liczniki operacji", pub.countOpItems([
  { status: "ok" },
  { status: "ok", undo: { status: "ok" } },
  { status: "pending" },
  { status: "stale" },
  { status: "error" },
  { status: "skipped" },
]), { total: 6, ok: 2, pending: 1, failed: 3, undone: 1 });

check("etykiety: każdy status zapisu", ["ok", "pending", "stale", "error", "skipped", "dry-run"].every((s) => pub.PUBLISH_STATUS_LABEL[s]), true);
check("etykiety: każdy status cofnięcia", ["ok", "pending", "stale", "error", "skipped", "dry-run"].every((s) => pub.UNDO_STATUS_LABEL[s]), true);

check("zmniejszanie: 4000×3000 → 2560×1920", pub.fitSide(4000, 3000, 2560), { width: 2560, height: 1920 });
check("zmniejszanie: małe bez powiększania", pub.fitSide(800, 600, 2560), { width: 800, height: 600 });
check("limity: 10 ofert na żądanie, potwierdzenie liczbą od 25", [pub.APPLY_MAX_OFFERS, pub.TYPED_CONFIRM_FROM], [10, 25]);
check("limit pliku poniżej limitu Vercel (4,5 MB)", pub.UPLOAD_MAX_BYTES < 4_500_000, true);

// ---- czystość ------------------------------------------------------------------------------------------
const compiled = fs.readFileSync(path.join(__dirname, "out", "lib", "ean-photo-publish.js"), "utf8");
check("ean-photo-publish: bez fetch", /\bfetch\(/.test(compiled), false);
check("ean-photo-publish: bez Allegro/magazynu/AI", /lib\/(allegro|storage|anthropic|ean-index-store|ean-index-search)/.test(compiled), false);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`ean-photo-publish: ${pass} testów OK`);
