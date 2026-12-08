/*
 * Testy czystej logiki planu zmiany zdjęć — „Zmiana zdjęć po EAN", etap 3
 * (`lib/ean-photo-plan.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/ean-photo-plan.test.js
 */
const path = require("path");
const fs = require("fs");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const p = require(path.join(__dirname, "out", "lib", "ean-photo-plan.js"));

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
const N1 = [{ sha256: "s1" }];
const N2 = [{ sha256: "s1" }, { sha256: "s2" }];
const O = { maxImages: 16 };
const codes = (plan) => plan.issues.map((i) => i.code);

// ---- znaczniki ---------------------------------------------------------------------------------
check("znacznik: new:0", p.newToken(0), "new:0");
check("znacznik: rozpoznany", p.isNewToken("new:3"), true);
check("znacznik: adres to nie znacznik", p.isNewToken(u(1)), false);
check("znacznik: indeks", p.newTokenIndex("new:12"), 12);
check("znacznik: indeks adresu = null", p.newTokenIndex(u(1)), null);
check("znacznik: zły indeks = null", p.newTokenIndex("new:x"), null);
check("zakres: replace-main 1..1", p.newImagesRange("replace-main"), { min: 1, max: 1 });
check("zakres: replace-all 1..∞", p.newImagesRange("replace-all"), { min: 1, max: null });
check("tryby: cztery, każdy z etykietą i opisem", p.PHOTO_MODES.every((m) => p.PHOTO_MODE_LABEL[m] && p.PHOTO_MODE_NOTE[m]), true);

// ---- replace-main (decyzja 1 A: stare główne znika) --------------------------------------------------
{
  const plan = p.planGallery(G, { mode: "replace-main" }, N1, O);
  check("główne: ok", plan.ok, true);
  check("główne: nowe na 1., reszta bez zmian", plan.after, ["new:0", u(2), u(3)]);
  check("główne: stare główne znika", plan.removed, [u(1)]);
  check("główne: zmieniona tylko pozycja 1", plan.changedPositions, [1]);
  check("główne: miniatura się zmienia", plan.mainChanged, true);
  check("główne: sloty", plan.slots.map((s) => s.kind), ["new", "kept", "kept"]);
  check("główne: before = kopia wejścia", plan.before, G);
}
check("główne: jedno zdjęcie w galerii → nowe zastępuje", p.planGallery([u(1)], { mode: "replace-main" }, N1, O).after, ["new:0"]);
check("główne: dwa nowe pliki → odmowa", codes(p.planGallery(G, { mode: "replace-main" }, N2, O)), ["too_many_new"]);
check("główne: brak nowego pliku → odmowa", codes(p.planGallery(G, { mode: "replace-main" }, [], O)), ["no_new_images"]);
check("główne: odmowa zostawia galerię nietkniętą", p.planGallery(G, { mode: "replace-main" }, [], O).after, G);
check("główne: odmowa nie ma zmian", p.planGallery(G, { mode: "replace-main" }, [], O).changedPositions, []);

// ---- replace-at ------------------------------------------------------------------------------------
{
  const plan = p.planGallery(G, { mode: "replace-at", position: 2 }, N1, O);
  check("pozycja: ok", plan.ok, true);
  check("pozycja: 2. zastąpione", plan.after, [u(1), "new:0", u(3)]);
  check("pozycja: usunięte stare 2.", plan.removed, [u(2)]);
  check("pozycja: miniatura bez zmian", plan.mainChanged, false);
  check("pozycja: zmiana na 2", plan.changedPositions, [2]);
}
{
  // Ta sama fotka w innej kolejności i innym wariancie rozmiaru — podmieniamy PLIK, nie pozycję.
  const other = [u(3), u(2).replace("/original/", "/s512/"), u(1)];
  const plan = p.planGallery(other, { mode: "replace-at", targetImageId: "12/a202", position: 1 }, N1, O);
  check("wskazane zdjęcie: znalezione po identyfikatorze, mimo innej pozycji i wariantu", plan.after, [u(3), "new:0", u(1)]);
  check("wskazane zdjęcie: identyfikator ma pierwszeństwo przed pozycją", plan.changedPositions, [2]);
}
check("wskazane zdjęcie: brak w ofercie → odmowa", codes(p.planGallery(G, { mode: "replace-at", targetImageId: "99/zz" }, N1, O)), ["target_missing"]);
check("pozycja: 0 → odmowa", codes(p.planGallery(G, { mode: "replace-at", position: 0 }, N1, O)), ["bad_position"]);
check("pozycja: za galerią → odmowa", codes(p.planGallery(G, { mode: "replace-at", position: 4 }, N1, O)), ["bad_position"]);
check("pozycja: brak → odmowa", codes(p.planGallery(G, { mode: "replace-at" }, N1, O)), ["bad_position"]);
check("pozycja: ułamek → odmowa", codes(p.planGallery(G, { mode: "replace-at", position: 1.5 }, N1, O)), ["bad_position"]);
check("pozycja: komunikat podaje liczbę zdjęć", /3 zdjęć/.test(p.planGallery(G, { mode: "replace-at", position: 9 }, N1, O).issues[0].message), true);

// ---- insert-at -------------------------------------------------------------------------------------
{
  const plan = p.planGallery(G, { mode: "insert-at", position: 2 }, N2, O);
  check("wstaw: dwa nowe na 2., reszta przesunięta", plan.after, [u(1), "new:0", "new:1", u(2), u(3)]);
  check("wstaw: nic nie znika", plan.removed, []);
  check("wstaw: sloty", plan.slots.map((s) => s.kind), ["kept", "new", "new", "moved", "moved"]);
  check("wstaw: skąd przesunięte", plan.slots.map((s) => s.from), [1, null, null, 2, 3]);
  check("wstaw: zmienione pozycje", plan.changedPositions, [2, 3, 4, 5]);
  check("wstaw: miniatura bez zmian", plan.mainChanged, false);
}
check("wstaw: na koniec (pozycja n+1)", p.planGallery(G, { mode: "insert-at", position: 4 }, N1, O).after, [...G, "new:0"]);
check("wstaw: na początek = nowa miniatura, stara zostaje", p.planGallery(G, { mode: "insert-at", position: 1 }, N1, O).after, ["new:0", ...G]);
check("wstaw: na początek → mainChanged", p.planGallery(G, { mode: "insert-at", position: 1 }, N1, O).mainChanged, true);
check("wstaw: n+2 → odmowa", codes(p.planGallery(G, { mode: "insert-at", position: 5 }, N1, O)), ["bad_position"]);

// ---- replace-all -----------------------------------------------------------------------------------
{
  const plan = p.planGallery(G, { mode: "replace-all" }, N2, O);
  check("cała galeria: nowy zestaw w kolejności wgrania", plan.after, ["new:0", "new:1"]);
  check("cała galeria: wszystkie stare znikają", plan.removed, G);
  check("cała galeria: miniatura się zmienia", plan.mainChanged, true);
}
check("cała galeria: bez plików → odmowa", codes(p.planGallery(G, { mode: "replace-all" }, [], O)), ["no_new_images"]);

// ---- walidacje wspólne ---------------------------------------------------------------------------------
check("oferta bez własnych zdjęć → pomijana (tylko karta)", codes(p.planGallery([], { mode: "replace-main" }, N1, O)), ["catalog_only"]);
check("puste wpisy w galerii są ignorowane", codes(p.planGallery(["", "  "], { mode: "replace-main" }, N1, O)), ["catalog_only"]);
check("ten sam plik dwa razy → odmowa", codes(p.planGallery(G, { mode: "replace-all" }, [{ sha256: "x" }, { sha256: "x" }], O)), ["duplicate_new"]);
{
  const g15 = Array.from({ length: 15 }, (_, i) => `${H}/aa/${i}x/f`);
  check("limit: 15 + 1 wstawione = 16 → ok", p.planGallery(g15, { mode: "insert-at", position: 16 }, N1, O).ok, true);
  check("limit: 15 + 2 = 17 → odmowa", codes(p.planGallery(g15, { mode: "insert-at", position: 1 }, N2, O)), ["over_limit"]);
  check("limit: zdjęcia karty produktu się liczą", codes(p.planGallery(g15, { mode: "insert-at", position: 1 }, N1, { maxImages: 16, catalogImages: 1 })), ["over_limit"]);
  const msg = p.planGallery(g15, { mode: "insert-at", position: 1 }, N1, { maxImages: 16, catalogImages: 1 }).issues[0].message;
  check("limit: komunikat rozbija liczbę na ofertę i kartę", /16 zdjęć \+ 1 z karty produktu = 17/.test(msg), true);
  check("limit: podmiana nie zwiększa galerii (16 z kartą = ok)", p.planGallery(g15, { mode: "replace-main" }, N1, { maxImages: 16, catalogImages: 1 }).ok, true);
  check("limit: konto zwykłe 10", codes(p.planGallery(g15.slice(0, 10), { mode: "insert-at", position: 1 }, N1, { maxImages: 10 })), ["over_limit"]);
  check("limit: przy przekroczeniu after nadal pokazany (do podglądu)", p.planGallery(g15, { mode: "insert-at", position: 1 }, N2, O).after.length, 17);
}

// ---- diffGallery ------------------------------------------------------------------------------------------
{
  const d = p.diffGallery(G, G);
  check("diff: bez zmian", d.changedPositions, []);
  check("diff: bez zmian — miniatura", d.mainChanged, false);
  check("diff: wariant rozmiaru to to samo zdjęcie", p.diffGallery(G, [u(1).replace("/original/", "/s1440/"), u(2), u(3)]).changedPositions, []);
  const swap = p.diffGallery(G, [u(2), u(1), u(3)]);
  check("diff: zamiana miejsc = przesunięte", swap.slots.map((s) => s.kind), ["moved", "moved", "kept"]);
  check("diff: zamiana miejsc nic nie usuwa", swap.removed, []);
  const dup = p.diffGallery([u(1), u(1), u(2)], [u(1), u(2)]);
  check("diff: duplikat — znika jeden egzemplarz", dup.removed, [u(1)]);
  check("diff: duplikat — pierwszy zostaje na miejscu", dup.slots.map((s) => s.kind), ["kept", "moved"]);
  check("diff: pusta galeria po = zmiana miniatury", p.diffGallery(G, []).mainChanged, true);
  check("diff: adres spoza allegroimg porównywany bez query", p.diffGallery(["https://x.pl/a.jpg?v=1"], ["https://x.pl/a.jpg?v=2"]).changedPositions, []);
}

// ---- trustedContent karty produktu ------------------------------------------------------------------------
check("trusted: brak pola → null", p.trustedPaths({ id: "P1" }), null);
check("trusted: null → null", p.trustedPaths({ trustedContent: null }), null);
check("trusted: paths jako napisy", p.trustedPaths({ trustedContent: { paths: ["images", "name"] } }), ["images", "name"]);
check("trusted: paths jako obiekty", p.trustedPaths({ trustedContent: { paths: [{ path: "description" }, { name: "images" }] } }), ["description", "images"]);
check("trusted: tablica wprost", p.trustedPaths({ trustedContent: ["category"] }), ["category"]);
check("trusted: pole bez paths → pusta lista", p.trustedPaths({ trustedContent: {} }), []);
check("trusted: images blokuje", p.trustBlocksImages(["name", "images"]), true);
check("trusted: /images blokuje", p.trustBlocksImages(["/images"]), true);
check("trusted: images[0] blokuje", p.trustBlocksImages(["images[0]"]), true);
check("trusted: images.url blokuje", p.trustBlocksImages(["images.url"]), true);
check("trusted: IMAGES (wielkość liter) blokuje", p.trustBlocksImages(["IMAGES"]), true);
check("trusted: imagesAlt nie blokuje", p.trustBlocksImages(["imagesAlt"]), false);
check("trusted: opis nie blokuje zdjęć", p.trustBlocksImages(["description", "name"]), false);
check("trusted: null nie blokuje", p.trustBlocksImages(null), false);

// ---- kwalifikacja oferty -------------------------------------------------------------------------------------
const el = (f) => p.offerEligibility(f);
check("kwal.: aktywna bez karty → do zmiany", el({ readState: "ok", status: "ACTIVE", imageCount: 3, trust: "none" }), "editable");
check("kwal.: karta bez blokady → do zmiany", el({ readState: "ok", status: "ACTIVE", imageCount: 3, trust: "free" }), "editable");
check("kwal.: szkic → do zmiany", el({ readState: "ok", status: "INACTIVE", imageCount: 1, trust: "none" }), "editable");
check("kwal.: karta blokuje zdjęcia", el({ readState: "ok", status: "ACTIVE", imageCount: 3, trust: "blocked" }), "blocked");
check("kwal.: brak dostępu do katalogu → niepewne", el({ readState: "ok", status: "ACTIVE", imageCount: 3, trust: "unknown" }), "uncertain");
check("kwal.: zakończona", el({ readState: "ok", status: "ENDED", imageCount: 3, trust: "none" }), "ended");
check("kwal.: zakończona ważniejsza niż blokada", el({ readState: "ok", status: "ENDED", imageCount: 3, trust: "blocked" }), "ended");
check("kwal.: same zdjęcia karty", el({ readState: "ok", status: "ACTIVE", imageCount: 0, trust: "free" }), "catalog-only");
check("kwal.: zniknęła", el({ readState: "gone" }), "gone");
check("kwal.: błąd odczytu", el({ readState: "error" }), "error");
check("kwal.: każda ma etykietę", ["editable", "uncertain", "blocked", "ended", "catalog-only", "gone", "error"].every((e) => p.ELIGIBILITY_LABEL[e]), true);
check("zaznaczalne: tylko do zmiany i niepewne", ["editable", "uncertain", "blocked", "ended", "catalog-only", "gone", "error"].map(p.isSelectable), [true, true, false, false, false, false, false]);
check("domyślnie: ten sam EAN, do zmiany → zaznaczone", p.defaultSelected("same", "editable"), true);
check("domyślnie: ten sam EAN, niepewne → zaznaczone", p.defaultSelected("same", "uncertain"), true);
check("domyślnie: ten sam EAN, zablokowane → nie", p.defaultSelected("same", "blocked"), false);
check("domyślnie: prawdopodobne → NIGDY", p.defaultSelected("probable", "editable"), false);

// ---- bramka „jedno zdjęcie główne = jeden EAN" ------------------------------------------------------------------
check("bramka: ten sam EAN, to samo zdjęcie → bez konfliktu", p.mainPhotoConflicts([
  { key: "a", ean: "5901571043661", mainSha: "x" },
  { key: "b", ean: "5901571043661", mainSha: "x" },
]), []);
check("bramka: UPC-12 i EAN-13 tego samego produktu → bez konfliktu", p.mainPhotoConflicts([
  { key: "a", ean: "012345678905", mainSha: "x" },
  { key: "b", ean: "0012345678905", mainSha: "x" },
]), []);
{
  const c = p.mainPhotoConflicts([
    { key: "a", ean: "5901571043661", mainSha: "x" },
    { key: "b", ean: "5900000000008", mainSha: "x" },
    { key: "c", ean: "5900000000008", mainSha: "y" },
  ]);
  check("bramka: różne EAN-y, to samo zdjęcie → konflikt", c.length, 1);
  check("bramka: konflikt wskazuje oferty", c[0].keys, ["a", "b"]);
  check("bramka: konflikt wskazuje EAN-y", c[0].eans, ["5901571043661", "5900000000008"]);
}
check("bramka: oferta bez EAN-u z tym samym zdjęciem → konflikt", p.mainPhotoConflicts([
  { key: "a", ean: "5901571043661", mainSha: "x" },
  { key: "b", ean: null, mainSha: "x" },
])[0].eans, ["5901571043661", null]);
check("bramka: miniatura bez zmian (null) się nie liczy", p.mainPhotoConflicts([
  { key: "a", ean: "5901571043661", mainSha: null },
  { key: "b", ean: "5900000000008", mainSha: null },
]), []);
{
  const plan = p.planGallery(G, { mode: "replace-main" }, N1, O);
  check("sha głównego: replace-main", p.newMainSha(plan, N1), "s1");
  check("sha głównego: wstawienie dalej → null", p.newMainSha(p.planGallery(G, { mode: "insert-at", position: 2 }, N1, O), N1), null);
  check("sha głównego: plan z błędem → null", p.newMainSha(p.planGallery(G, { mode: "replace-main" }, N2, O), N2), null);
}

// ---- podsumowanie -------------------------------------------------------------------------------------------------
{
  const ok = p.planGallery(G, { mode: "replace-main" }, N1, O);
  const bad = p.planGallery(G, { mode: "replace-at", position: 9 }, N1, O);
  const ins = p.planGallery(G, { mode: "insert-at", position: 2 }, N1, O);
  const s = p.summarizePlans([
    { accountId: "A", selected: true, plan: ok },
    { accountId: "B", selected: true, plan: ok },
    { accountId: "B", selected: true, plan: ins },
    { accountId: "C", selected: true, plan: bad },
    { accountId: "D", selected: false, plan: ok },
    { accountId: "E", selected: true, plan: null },
  ]);
  check("podsumowanie (plan null = jeszcze nie policzony, nie problem)", s, { offers: 3, accounts: 2, withIssues: 1, mainChanged: 2, removedImages: 2, descriptions: 0, heldImages: 0 });
}

// ---- opis: Allegro trzyma w galerii każde zdjęcie z opisu (09.11) ---------------------------------------------------
{
  // Zgłoszenie 09.11: stary przód + stary tył, nowy tylko przód, „Zastąp całą galerię”.
  const F = u(1); // stary przód
  const B = u(2); // stary tył
  const all = p.planGallery([F, B], { mode: "replace-all" }, N1, O);
  const d = p.planDescription(all, [F, B]);
  check("opis/replace-all: stary przód → nowe 1, stary tył znika z opisu", d.after, ["new:0", null]);
  check("opis/replace-all: akcje po plikach", d.actions, [{ oldId: "11/a101", newToken: "new:0" }, { oldId: "12/a202", newToken: null }]);
  check("opis/replace-all: liczniki", [d.replaced, d.removed], [1, 1]);
  check("opis/replace-all: nic nie zostaje w galerii przez opis", p.descriptionHeld(all, [F, B], d.actions), []);
  check("opis wyłączony: oba stare zostaną w galerii (Allegro)", p.descriptionHeld(all, [F, B]), [F, B]);

  const two = p.planGallery([F, B], { mode: "replace-all" }, N2, O);
  check("opis/replace-all 2 nowe: 1→1, 2→2 (po pozycji w galerii, nie w opisie)", p.planDescription(two, [B, F]).after, ["new:1", "new:0"]);

  // Opis ma TYLKO stary tył (bez odpowiednika) — nie zostawiamy opisu bez zdjęcia: dostaje nowe główne.
  check("opis/replace-all: jedyne zdjęcie opisu bez odpowiednika → nowe główne", p.planDescription(all, [B]).after, ["new:0"]);

  // Ten sam plik w innym rozmiarze / z inną nazwą = to samo zdjęcie.
  const variant = F.replace("/original/", "/s720/") + "/inna-nazwa";
  check("opis: kopia po pliku, nie po adresie", p.planDescription(all, [variant]).after, ["new:0"]);

  const main = p.planGallery([F, B, u(3)], { mode: "replace-main" }, N1, O);
  const dm = p.planDescription(main, [F, B]);
  check("opis/replace-main: stare główne → nowe, tył zostaje (zostaje też w galerii)", dm.after, ["new:0", B]);
  check("opis/replace-main: bez zmian, gdy opis nie ma starego głównego", p.planDescription(main, [B, u(3)]).actions, []);
  check("opis/replace-main wyłączony: stare główne zostanie w galerii", p.descriptionHeld(main, [F]), [F]);
  check("opis/replace-main: zdjęcie spoza opisu znika normalnie", p.descriptionHeld(main, [B]), []);

  const at = p.planGallery([F, B, u(3)], { mode: "replace-at", targetImageId: "12/a202" }, N1, O);
  check("opis/replace-at: podmienione zdjęcie → nowe w opisie", p.planDescription(at, [B, F]).after, ["new:0", F]);

  const ins = p.planGallery([F, B], { mode: "insert-at", position: 1 }, N1, O);
  check("opis/insert-at: nic nie znika — opis bez zmian", p.planDescription(ins, [F, B]).actions, []);
  check("opis: plan z błędem — opis bez zmian", p.planDescription(p.planGallery([F], { mode: "replace-main" }, [], O), [F]).actions, []);
  check("opis: pusty opis", p.planDescription(all, []).actions, []);

  // Duplikat głównego w galerii: plik nadal jest w galerii po zmianie → opisu nie ruszamy.
  const dup = p.planGallery([F, B, F], { mode: "replace-main" }, N1, O);
  check("opis: plik zostaje w galerii (kopia) → opis bez zmian", p.planDescription(dup, [F]).actions, []);

  const s = p.summarizePlans([
    { accountId: "A", selected: true, plan: all, description: d, held: [] },
    { accountId: "B", selected: true, plan: all, description: null, held: [F, B] },
  ]);
  check("podsumowanie: zdjęcia trzymane przez opis nie liczą się do „zniknie”", [s.removedImages, s.heldImages, s.descriptions], [2, 2, 1]);
}

// ---- plik ------------------------------------------------------------------------------------------------------------
check("plik: JPEG 1000×1000 ok", p.checkUploadFile("image/jpeg", 1000, 1000).ok, true);
check("plik: GIF odrzucony", p.checkUploadFile("image/gif", 1000, 1000).ok, false);
check("plik: 399 px odrzucony", p.checkUploadFile("image/png", 399, 300).ok, false);
check("plik: 400 px na dłuższym boku ok (zasada Allegro, M11)", p.checkUploadFile("image/png", 300, 400).ok, true);
{
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "allegro-image-rules.json"), "utf8"));
  check("plik: minimum i Mpx z konfiguracji Allegro", [p.UPLOAD_MIN_LONGER_PX, p.UPLOAD_MAX_MEGAPIXELS], [rules.allegro.image.longerSideMinPx, rules.allegro.image.maxMegapixels]);
  check("plik: minimum = 400 px", p.UPLOAD_MIN_LONGER_PX, 400);
}

// ---- plik z BAJTÓW (M11 audytu 06/08, 08.12) ----------------------------------------------------------------------------
{
  const pngBytes = (w, h) => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    b.set([0, 0, 0, 13], 8);
    b.set([0x49, 0x48, 0x44, 0x52], 12);
    new DataView(b.buffer).setUint32(16, w, false);
    new DataView(b.buffer).setUint32(20, h, false);
    return b;
  };
  const jpegBytes = (w, h) =>
    new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0xe8, 0x03, 0xe8, 0x03, 0, 0, 0]);
  const ok = p.checkUploadBytes(jpegBytes(800, 600));
  check("bajty: JPEG 800×600 ok z typem i wymiarami", [ok.ok, ok.type, ok.width, ok.height], [true, "image/jpeg", 800, 600]);
  check("bajty: PNG rozpoznany z zawartości", p.checkUploadBytes(pngBytes(1000, 1000)).type, "image/png");
  const small = p.checkUploadBytes(pngBytes(300, 200));
  check("bajty: 300×200 → za małe", [small.ok, small.code], [false, "image_bad_dimensions"]);
  check("bajty: komunikat o minimum 400 px", /min. 400 px/.test(small.error), true);
  check("bajty: 400 px na dłuższym boku ok", p.checkUploadBytes(jpegBytes(400, 100)).ok, true);
  check("bajty: 27 Mpx → za duże", p.checkUploadBytes(pngBytes(6000, 4500)).code, "image_bad_dimensions");
  const notImage = p.checkUploadBytes(new Uint8Array(2048).fill(0xff));
  check("bajty: nie-obraz → nieobsługiwany typ", [notImage.ok, notImage.code], [false, "image_unsupported_type"]);
  check("bajty: komunikat nie-obrazu mówi o zawartości", /nierozpoznana zawartość/.test(notImage.error), true);
  check("bajty: GIF → nieobsługiwany typ", p.checkUploadBytes(gifBytes).code, "image_unsupported_type");
  check("bajty: pusty plik → nieobsługiwany typ", p.checkUploadBytes(new Uint8Array(0)).code, "image_unsupported_type");
}
check("plik: 27 Mpx odrzucony", p.checkUploadFile("image/webp", 6000, 4500).ok, false);
check("plik: wymiary 0 odrzucone", p.checkUploadFile("image/jpeg", 0, 0).ok, false);
check("plik: > 2560 px — uwaga o skalowaniu", p.checkUploadFile("image/jpeg", 3000, 2000).notes.length, 1);

// ---- replace-picked: dowolne zdjęcia wybrane kliknięciem (03.12) --------------------------------------------------------
{
  const id = (n) => `1${n}/a${n}0${n}`; // imageId z u(n)
  const G5 = [u(1), u(2), u(3), u(4), u(5)];
  const N3 = [{ sha256: "s1" }, { sha256: "s2" }, { sha256: "s3" }];
  const pick = (picked) => ({ mode: "replace-picked", picked });
  check("wybrane: zakres 0..∞", p.newImagesRange("replace-picked"), { min: 0, max: null });
  check("wybrane: tryb jest na liście", p.PHOTO_MODES.includes("replace-picked"), true);

  // Jedno zdjęcie → trzy nowe na jego miejscu.
  const one = p.planGallery(G5, pick([id(3)]), N3, O);
  check("wybrane: 1 → 3 nowe na miejscu wybranego", one.after, [u(1), u(2), "new:0", "new:1", "new:2", u(4), u(5)]);
  check("wybrane: znika tylko wybrane", one.removed, [u(3)]);
  check("wybrane: miniatura bez zmian", one.mainChanged, false);
  check("wybrane: pary", one.pairs, { [id(3)]: "new:0" });

  // Dwa wybrane, dwa nowe — każde na swoim miejscu, w kolejności klikania.
  const two = p.planGallery(G5, pick([id(5), id(2)]), N2, O);
  check("wybrane: 2 → 2 w kolejności klikania", two.after, [u(1), "new:1", u(3), u(4), "new:0"]);
  check("wybrane: 2 → 2 pary", two.pairs, { [id(5)]: "new:0", [id(2)]: "new:1" });

  // Więcej wybranych niż nowych — nadmiar znika.
  const more = p.planGallery(G5, pick([id(3), id(2), id(5)]), N1, O);
  check("wybrane: 3 wybrane, 1 nowe — reszta znika", more.after, [u(1), "new:0", u(4)]);
  check("wybrane: z galerii schodzą wszystkie wybrane", more.removed, [u(2), u(3), u(5)]);
  check("wybrane: pary z null", more.pairs, { [id(3)]: "new:0", [id(2)]: null, [id(5)]: null });

  // Zero nowych = samo usunięcie (także głównego).
  const del = p.planGallery(G5, pick([id(1), id(4)]), [], O);
  check("wybrane: bez nowych — samo usunięcie", del.after, [u(2), u(3), u(5)]);
  check("wybrane: usunięcie głównego zmienia miniaturę", del.mainChanged, true);
  check("wybrane: usunięcie ok", del.ok, true);

  // Nadmiar nowych za OSTATNIM KLIKNIĘTYM, nie za ostatnim w galerii.
  const order = p.planGallery(G5, pick([id(4), id(2)]), N3, O);
  check("wybrane: dodatkowe za ostatnim klikniętym", order.after, [u(1), "new:1", "new:2", u(3), "new:0", u(5)]);

  check("wybrane: brak wyboru → odmowa", codes(p.planGallery(G5, pick([]), N1, O)), ["no_picks"]);
  check("wybrane: brak wyboru (null) → odmowa", codes(p.planGallery(G5, { mode: "replace-picked" }, N1, O)), ["no_picks"]);
  check("wybrane: zdjęcia nie ma w ofercie → odmowa", codes(p.planGallery(G5, pick([id(9)]), N1, O)), ["target_missing"]);
  check("wybrane: brak części wybranych → odmowa (bez cichego dopasowania)", codes(p.planGallery(G5, pick([id(2), id(9)]), N2, O)), ["target_missing"]);
  check("wybrane: wszystko usunięte → odmowa", codes(p.planGallery([u(1), u(2)], pick([id(1), id(2)]), [], O)), ["empty_result"]);
  check("wybrane: limit galerii", codes(p.planGallery(G5, pick([id(1)]), N3, { maxImages: 6 })), ["over_limit"]);
  check("wybrane: ten sam plik dwa razy w wyborze liczy się raz", p.planGallery(G5, pick([id(2), id(2)]), N1, O).after, [u(1), "new:0", u(3), u(4), u(5)]);
  check("wybrane: duplikat nowych plików → odmowa", codes(p.planGallery(G5, pick([id(2)]), [{ sha256: "x" }, { sha256: "x" }], O)), ["duplicate_new"]);

  // Opis paruje po wyborze, nie po pozycji (pozycje po usunięciu się przesuwają).
  const swap = p.planGallery(G5, pick([id(3), id(2)]), N1, O); // u3 → new:0, u2 znika
  check("wybrane opis: galeria", swap.after, [u(1), "new:0", u(4), u(5)]);
  const dSwap = p.planDescription(swap, [u(2), u(3)]);
  check("wybrane opis: wybrane 1 → N1, wybrane 2 znika", dSwap.after, [null, "new:0"]);
  check("wybrane opis: liczniki", [dSwap.replaced, dSwap.removed], [1, 1]);
  const dOne = p.planDescription(one, [u(3), u(4)]);
  check("wybrane opis: 1 → 3 nowe — w opisie N1, reszta opisu bez zmian", dOne.after, ["new:0", u(4)]);
  // Opis straciłby wszystkie zdjęcia, a główne zostaje stare → pierwsze dostaje główne z galerii (jak serwer).
  const dDel = p.planDescription(p.planGallery(G5, pick([id(4)]), [], O), [u(4)]);
  check("wybrane opis: pusty opis → pierwsze zdjęcie galerii", dDel.after, [u(1)]);
  check("wybrane opis: akcja z adresem", dDel.actions, [{ oldId: id(4), newToken: u(1) }]);
  check("wybrane opis: liczony jako podmieniony", [dDel.replaced, dDel.removed], [1, 0]);
  check("wybrane opis: zdjęcie spoza wyboru nietknięte", p.planDescription(del, [u(2)]).actions, []);
  check("wybrane opis: zatrzymane przez opis bez zmiany", p.descriptionHeld(del, [u(4)]), [u(4)]);
  // Pozostałe tryby bez par — dawne zachowanie.
  check("inne tryby: bez par", p.planGallery(G, { mode: "replace-main" }, N1, O).pairs, undefined);
}

// ---- czystość ----------------------------------------------------------------------------------------------------------
const compiled = fs.readFileSync(path.join(__dirname, "out", "lib", "ean-photo-plan.js"), "utf8");
check("ean-photo-plan: bez fetch", /\bfetch\(/.test(compiled), false);
check("ean-photo-plan: bez Allegro/magazynu/AI", /lib\/(allegro|storage|anthropic|ean-index-store|ean-index-search)/.test(compiled), false);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`ean-photo-plan: ${pass} testów OK`);
