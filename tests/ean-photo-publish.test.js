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

// ---- opis -------------------------------------------------------------------------------------------
{
  const p = plan.planGallery(G, { mode: "replace-main" }, [{ sha256: "a" }], O);
  check("opis: replace-main → para stare główne → nowe 0", pub.descriptionPairs(p, "replace-main"), [{ oldId: "11/a101", newIndex: 0 }]);
  const at = plan.planGallery(G, { mode: "replace-at", position: 3 }, [{ sha256: "a" }], O);
  check("opis: replace-at → para z pozycji 3", pub.descriptionPairs(at, "replace-at"), [{ oldId: "13/a303", newIndex: 0 }]);
  const ins = plan.planGallery(G, { mode: "insert-at", position: 1 }, [{ sha256: "a" }], O);
  check("opis: wstawienie nic nie zastępuje", pub.descriptionPairs(ins, "insert-at"), []);
  const all = plan.planGallery(G, { mode: "replace-all" }, [{ sha256: "a" }], O);
  check("opis: cała galeria — brak par (nie wiadomo, co czemu odpowiada)", pub.descriptionPairs(all, "replace-all"), []);
  const bad = plan.planGallery(G, { mode: "replace-main" }, [], O);
  check("opis: plan z błędem — brak par", pub.descriptionPairs(bad, "replace-main"), []);
}
{
  const desc = [u(1).replace("/original/", "/s1440/"), u(4), u(1)];
  check("opis: wszystkie kopie starego zdjęcia (po pliku, nie adresie)", pub.descriptionReplacements(desc, [{ oldId: "11/a101", newUrl: NEW_A }]), [
    { index: 1, oldUrl: desc[0], newUrl: NEW_A },
    { index: 3, oldUrl: desc[2], newUrl: NEW_A },
  ]);
  check("opis: brak starego zdjęcia w opisie → nic", pub.descriptionReplacements([u(4)], [{ oldId: "11/a101", newUrl: NEW_A }]), []);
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
