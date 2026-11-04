/*
 * Testy czystej logiki „Poprawy miniatur" (etap 1 — wykrywanie):
 *  - heurystyki tła na ZESTAWIE TESTOWYM 59 zdjęć (43 prawdziwe z Allegro,
 *    16 syntetycznych) — tests/fixtures/thumbnails, budowa:
 *    scripts/thumbnails/build-fixtures.js,
 *  - hash percepcyjny (pHash),
 *  - kontrakt odpowiedzi modelu (każde odstępstwo = błąd całej odpowiedzi),
 *  - werdykt oferty (OK / ZŁA_KOLEJNOŚĆ / DO_OBRÓBKI / BRAK_PACKSHOTU),
 *    w tym oferta wzorcowa 18982111806 i zasady kategorii Erotyka.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/thumbnail-logic.test.js
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const heur = require(path.join(OUT, "thumbnail-heuristics.js"));
const cfgMod = require(path.join(OUT, "thumbnail-config.js"));
const ph = require(path.join(OUT, "image-phash.js"));
const ct = require(path.join(OUT, "thumbnail-contract.js"));
const vd = require(path.join(OUT, "thumbnail-verdict.js"));
const rp = require(path.join(OUT, "thumbnail-report.js"));
const mp = require(path.join(OUT, "thumbnail-multipack.js"));
const CFG = cfgMod.HEURISTICS_CONFIG;

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}
function checkTrue(name, cond, detail) {
  if (cond) pass++;
  else failures.push(`${name}${detail ? `\n    ${detail}` : ""}`);
}
function checkThrows(name, fn) {
  try {
    fn();
    failures.push(`${name}\n    oczekiwano wyjątku`);
  } catch {
    pass++;
  }
}

/** Obraz jednolity w×h w kolorze [r,g,b,a]. */
function solid(w, h, rgba) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { data, width: w, height: h };
}
/** Prostokąt (x0,y0)-(x1,y1) w kolorze rgba. */
function rect(img, x0, y0, x1, y1, rgba) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data.set(rgba, (y * img.width + x) * 4);
  return img;
}
const WHITE = [255, 255, 255, 255];
const PRODUCT = [91, 42, 31, 255];

/* =========================================================================
 * KONFIGURACJA — progi z config/allegro-image-rules.json, nie z kodu
 * ========================================================================= */
{
  const rules = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "config", "allegro-image-rules.json"), "utf8"),
  );
  const h = rules.ofertator.heuristics;
  check("konfiguracja: pas krawędzi z pliku", CFG.edgeBandPercent, h.edgeBandPercent.value);
  check("konfiguracja: próg bieli z pliku", CFG.whiteMinChannel, h.whiteMinChannel.value);
  check("konfiguracja: udział tła z pliku", CFG.backgroundDominantShare, h.backgroundDominantShare.value);
  check("zasada Allegro: wymagane RGB tła", rules.allegro.thumbnail.background.requiredRgb, [255, 255, 255]);
  check("zasada Allegro: Uroda bez wyjątku od białego tła", rules.allegro.thumbnail.background.otherBackgroundExceptions.beautyHasException, false);
  check("zasada Allegro: dłuższy bok min. 400 px", rules.allegro.image.longerSideMinPx, 400);
  check("wariant analizy", cfgMod.ANALYSIS_VARIANT, "s80");
  check("publikacja automatyczna domyślnie wyłączona", rules.ofertator.publishing.autoPublish.value, false);
}

/* =========================================================================
 * HEURYSTYKI — przypadki syntetyczne w pamięci
 * ========================================================================= */
{
  const white = rect(solid(100, 100, WHITE), 40, 20, 60, 80, PRODUCT);
  check("biel + produkt w środku → white", heur.analyzeBackground(white, CFG).bgClass, "white");

  const touching = rect(solid(100, 100, WHITE), 45, 0, 55, 100, PRODUCT);
  check("produkt dotyka góry i dołu → nadal white", heur.analyzeBackground(touching, CFG).bgClass, "white");

  const off = rect(solid(100, 100, [245, 244, 244, 255]), 40, 20, 60, 80, PRODUCT);
  const offStats = heur.analyzeBackground(off, CFG);
  check("złamana biel 245 → near_white (dla Allegro to NIE białe)", offStats.bgClass, "near_white");
  check("poziom tła złamanej bieli", offStats.backgroundLevel, 244);

  const jpegNoise = solid(100, 100, WHITE);
  for (let i = 0; i < jpegNoise.data.length; i += 4) {
    const v = 250 + ((i / 4) % 6); // 250..255 — szum kompresji
    jpegNoise.data[i] = v;
    jpegNoise.data[i + 1] = v;
    jpegNoise.data[i + 2] = v;
  }
  check("biel z szumem JPEG 250–255 → white", heur.analyzeBackground(jpegNoise, CFG).bgClass, "white");

  check("249 → near_white (granica progu)", heur.analyzeBackground(solid(50, 50, [249, 249, 249, 255]), CFG).bgClass, "near_white");
  check("jasnoszare 232 → near_white", heur.analyzeBackground(solid(50, 50, [232, 232, 232, 255]), CFG).bgClass, "near_white");
  check("szare 200 → uniform_color (za ciemne na „prawie białe”)", heur.analyzeBackground(solid(50, 50, [200, 200, 200, 255]), CFG).bgClass, "uniform_color");
  check("róż → uniform_color", heur.analyzeBackground(solid(50, 50, [245, 218, 229, 255]), CFG).bgClass, "uniform_color");
  check("czarne → dark", heur.analyzeBackground(solid(50, 50, [15, 15, 18, 255]), CFG).bgClass, "dark");
  check("przezroczyste → transparent", heur.analyzeBackground(rect(solid(60, 60, [0, 0, 0, 0]), 20, 10, 40, 50, PRODUCT), CFG).bgClass, "transparent");

  // Pół na pół: góra biała, dół brązowy blat → tło < 85% pasa, niejednolite.
  const scene = rect(solid(100, 100, WHITE), 0, 50, 100, 100, [120, 82, 52, 255]);
  check("pół biel, pół blat → mixed", heur.analyzeBackground(scene, CFG).bgClass, "mixed");

  // Ramka 6 px przy krawędziach (pas 4 px) → pas to sama ramka.
  const framed = rect(rect(solid(100, 100, [184, 134, 11, 255]), 6, 6, 94, 94, WHITE), 40, 20, 60, 80, PRODUCT);
  check("ramka przy krawędziach → nie white", heur.analyzeBackground(framed, CFG).bgClass === "white", false);

  check("pas: 4% z 128 px = 5 px", heur.edgeBandPx(128, 128, 4), 5);
  check("pas: co najmniej 1 px", heur.edgeBandPx(10, 10, 4), 1);
  check("pas wąskiego zdjęcia liczony z krótszego boku", heur.edgeBandPx(30, 128, 4), 1);
  checkThrows("uszkodzone dane → wyjątek, nie wynik", () =>
    heur.analyzeBackground({ data: new Uint8ClampedArray(10), width: 10, height: 10 }, CFG),
  );
  checkThrows("zerowe wymiary → wyjątek", () =>
    heur.analyzeBackground({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, CFG),
  );

  check("wymiary 1000×1000 — zgodne", heur.checkImageSize(1000, 1000, { longerSideMinPx: 400, maxMegapixels: 26 }), []);
  check(
    "wymiary 300×399 — za małe",
    heur.checkImageSize(300, 399, { longerSideMinPx: 400, maxMegapixels: 26 }).map((i) => i.code),
    ["too_small"],
  );
  check(
    "wymiary 6000×5000 — za dużo Mpx",
    heur.checkImageSize(6000, 5000, { longerSideMinPx: 400, maxMegapixels: 26 }).map((i) => i.code),
    ["too_many_megapixels"],
  );
}

/* =========================================================================
 * HEURYSTYKI — ZESTAW TESTOWY (prawdziwe zdjęcia z Allegro + syntetyczne)
 * ========================================================================= */
const FIX = path.join(__dirname, "fixtures", "thumbnails");
const manifest = JSON.parse(fs.readFileSync(path.join(FIX, "manifest.json"), "utf8"));
const fixtureImages = new Map();
function loadFixture(name) {
  if (!fixtureImages.has(name)) {
    const f = manifest.fixtures.find((x) => x.name === name);
    const data = zlib.gunzipSync(fs.readFileSync(path.join(FIX, `${name}.rgba.gz`)));
    fixtureImages.set(name, { data, width: f.width, height: f.height });
  }
  return fixtureImages.get(name);
}
{
  checkTrue("zestaw testowy ma co najmniej 20 zdjęć", manifest.fixtures.length >= 20, `jest ${manifest.fixtures.length}`);
  const real = manifest.fixtures.filter((f) => f.kind === "real").length;
  checkTrue("w zestawie są prawdziwe zdjęcia z Allegro", real >= 20, `prawdziwych: ${real}`);
  const classes = new Set(manifest.fixtures.map((f) => f.expected));
  for (const c of ["white", "near_white", "transparent", "dark", "uniform_color", "mixed"]) {
    checkTrue(`zestaw zawiera klasę tła „${c}”`, classes.has(c));
  }
  for (const f of manifest.fixtures) {
    checkTrue(`zestaw: ${f.name} ma etykietę człowieka`, typeof f.expected === "string");
    const img = loadFixture(f.name);
    const got = heur.analyzeBackground(img, CFG).bgClass;
    check(`zestaw: ${f.name} (${f.note || f.source}) → ${f.expected}`, got, f.expected);
  }
}

/* =========================================================================
 * HASH PERCEPCYJNY
 * ========================================================================= */
/** Zmniejszenie obrazu średnią z bloków 2×2 (inny „wariant” tego samego zdjęcia). */
function halve(img) {
  const w = Math.floor(img.width / 2);
  const h = Math.floor(img.height / 2);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) s += img.data[((2 * y + dy) * img.width + 2 * x + dx) * 4 + c];
        data[(y * w + x) * 4 + c] = Math.round(s / 4);
      }
  return { data, width: w, height: h };
}
{
  const a = loadFixture("essence-1-konturowka");
  const hash = ph.perceptualHash(a);
  checkTrue("pHash ma 16 znaków szesnastkowych", /^[0-9a-f]{16}$/.test(hash), hash);
  check("pHash deterministyczny", ph.perceptualHash(a), hash);
  const d1 = ph.hammingDistance(hash, ph.perceptualHash(halve(a)));
  checkTrue("to samo zdjęcie w mniejszym wariancie → odległość ≤ 6", d1 <= 6, `odległość ${d1}`);
  const brighter = { ...a, data: Uint8ClampedArray.from(a.data, (v, i) => (i % 4 === 3 ? v : Math.min(255, v + 6))) };
  const d2 = ph.hammingDistance(hash, ph.perceptualHash(brighter));
  checkTrue("lekka zmiana jasności → odległość ≤ 6", d2 <= 6, `odległość ${d2}`);
  const d3 = ph.hammingDistance(hash, ph.perceptualHash(loadFixture("essence-2-usta")));
  checkTrue("konturówka vs usta → odległość ≥ 16", d3 >= 16, `odległość ${d3}`);
  const d4 = ph.hammingDistance(ph.perceptualHash(loadFixture("cloud-1")), ph.perceptualHash(loadFixture("vinyl-4")));
  checkTrue("różne zdjęcia z różnych ofert → odległość ≥ 16", d4 >= 16, `odległość ${d4}`);
  check("Hamming: identyczne", ph.hammingDistance("ffff0000ffff0000", "ffff0000ffff0000"), 0);
  check("Hamming: wszystkie bity", ph.hammingDistance("0000000000000000", "ffffffffffffffff"), 64);
  check("Hamming: jeden bit", ph.hammingDistance("0000000000000000", "0000000000000001"), 1);
  checkThrows("Hamming: różne długości → wyjątek", () => ph.hammingDistance("ab", "abc"));
  // Przezroczystość nakładamy na biel — PNG z alfą = to samo co ten produkt na białym.
  const onWhite = rect(solid(64, 64, WHITE), 24, 8, 40, 56, PRODUCT);
  const onAlpha = rect(solid(64, 64, [0, 0, 0, 0]), 24, 8, 40, 56, PRODUCT);
  check("pHash: przezroczystość = biel", ph.perceptualHash(onAlpha), ph.perceptualHash(onWhite));
}

/* =========================================================================
 * KONTRAKT ODPOWIEDZI MODELU
 * ========================================================================= */
{
  const ok = ct.parseClassifyAnswer('{"zdjecia":{"1":"S S 0 0 0 9","2":"P W 0 1 0 8"}}', 2);
  check("poprawna odpowiedź", ok.ok, true);
  check("zdjęcie 1: swatch", ok.images[0].type, "swatch");
  check("zdjęcie 1: nie widać produktu", ok.images[0].shows_offered_product, false);
  check("zdjęcie 2: packshot", ok.images[1].type, "packshot");
  check("zdjęcie 2: tło białe", ok.images[1].background, "white");
  check("pewność 8/9", Math.round(ok.images[1].confidence * 9), 8);

  const unordered = ct.parseClassifyAnswer('{"zdjecia":{"2":"P W 0 1 0 8","1":"M S 0 1 0 7"}}', 2);
  check("klucze w innej kolejności → oceny trafiają po numerach", unordered.ok && unordered.images.map((i) => i.type), ["model", "packshot"]);

  const fenced = ct.parseClassifyAnswer('Oto wynik:\n```json\n{"zdjecia":{"1":"I W 1 1 0 9"}}\n```', 1);
  check("JSON w bloku kodu z prozą", fenced.ok && fenced.images[0].type, "infographic");
  check("nakładka = 1", fenced.ok && fenced.images[0].has_text_or_logo_overlay, true);

  const unknown = ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 ? 1 4"}}', 1);
  check("PRODUKT „?” → null", unknown.ok && unknown.images[0].shows_offered_product, null);
  check("WIELE = 1", unknown.ok && unknown.images[0].multiple, true);

  check("mało ocen → wrong_count", ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 1 0 8"}}', 2).code, "wrong_count");
  check("za dużo ocen → wrong_count", ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 1 0 8","2":"P W 0 1 0 8","3":"P W 0 1 0 8"}}', 2).code, "wrong_count");
  check("numer spoza zakresu → bad_index", ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 1 0 8","3":"P W 0 1 0 8"}}', 2).code, "bad_index");
  check("numer 0 → bad_index", ct.parseClassifyAnswer('{"zdjecia":{"0":"P W 0 1 0 8","1":"P W 0 1 0 8"}}', 2).code, "bad_index");
  check("obca litera typu → bad_code", ct.parseClassifyAnswer('{"zdjecia":{"1":"Q W 0 1 0 8"}}', 1).code, "bad_code");
  check("za mało pól → bad_code", ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 1 0"}}', 1).code, "bad_code");
  check("pewność 10 → bad_code", ct.parseClassifyAnswer('{"zdjecia":{"1":"P W 0 1 0 10"}}', 1).code, "bad_code");
  check("wartość nie-tekst → bad_code", ct.parseClassifyAnswer('{"zdjecia":{"1":5}}', 1).code, "bad_code");
  check("brak obiektu zdjecia → not_object", ct.parseClassifyAnswer('{"oceny":{"1":"P W 0 1 0 8"}}', 1).code, "not_object");
  check("tablica zamiast obiektu → not_object", ct.parseClassifyAnswer('{"zdjecia":["P W 0 1 0 8"]}', 1).code, "not_object");
  check("proza bez JSON → not_json", ct.parseClassifyAnswer("Nie mogę ocenić tych zdjęć.", 1).code, "not_json");
  check("małe litery w kodzie są przyjmowane", ct.parseClassifyAnswer('{"zdjecia":{"1":"p w 0 1 0 8"}}', 1).ok, true);
  checkTrue("błąd niesie podpowiedź do korekty", !!ct.parseClassifyAnswer('{"zdjecia":{}}', 1).retryHint);

  for (const code of ["P W 0 1 0 9", "S S 0 0 0 8", "M C 1 ? 1 3", "O T 0 1 0 0", "X D 1 0 1 5", "L S 0 1 1 7", "I W 1 1 0 9", "R W 0 1 0 9"]) {
    check(`kod „${code}” → ocena → kod`, ct.encodeImageClass(ct.parseImageCode(code)), code);
  }

  checkTrue("prompt systemowy jest stały", ct.buildClassifySystemPrompt() === ct.buildClassifySystemPrompt());
  checkTrue("prompt nie zawiera tytułu (tytuł idzie w wiadomości)", !ct.buildClassifySystemPrompt().includes("Tytuł oferty:"));
  const instr = ct.buildClassifyUserInstruction("ESSENCE  Poutline\n04 Cocoa", 6);
  checkTrue("instrukcja: tytuł oferty", instr.includes("ESSENCE Poutline 04 Cocoa"), instr);
  checkTrue("instrukcja: liczba zdjęć", instr.includes("od 1 do 6"), instr);
  check("etykieta zdjęcia", ct.classifyImageLabel(0), "Zdjęcie 1:");
  check("limit tokenów rośnie przy ponowieniu", ct.classifyMaxTokens(6, 1), 2 * ct.classifyMaxTokens(6, 0));

  const key = (o) => ct.classifyCacheSource({ url: "https://a.allegroimg.com/original/x/1", model: "m", ...o });
  checkTrue("klucz cache: ten sam hash i tytuł → ten sam klucz (kopie ofert)", key({ phash: "0123456789abcdef", title: "A B" }) === key({ phash: "0123456789abcdef", title: "a  b", url: "inny-adres" }));
  checkTrue("klucz cache: inny tytuł → inny klucz (warianty 03/04)", key({ phash: "0123456789abcdef", title: "Kredka 03" }) !== key({ phash: "0123456789abcdef", title: "Kredka 04" }));
  checkTrue("klucz cache: inny model → inny klucz", key({ phash: "0123456789abcdef", title: "A" }) !== key({ phash: "0123456789abcdef", title: "A", model: "n" }));
  checkTrue("klucz cache: bez hasha → adres", key({ phash: null, title: "A" }).includes("u:https://"));
  checkTrue("klucz cache: śmieciowy hash → adres", key({ phash: "zzz", title: "A" }).includes("u:https://"));
}

/* =========================================================================
 * WERDYKT OFERTY
 * ========================================================================= */
const A = (code) => ct.parseImageCode(code);
const img = (bg, code, extra = {}) => ({ url: `u-${Math.random()}`, bg, ai: code === undefined ? undefined : code === null ? null : A(code), ...extra });
const plain = { erotica: false };
const erotica = { erotica: true };
{
  check("sito: białe → OK", vd.sieveThumbnail("white"), "OK");
  for (const c of ["near_white", "transparent", "dark", "uniform_color", "mixed"]) {
    check(`sito: ${c} → CHECK`, vd.sieveThumbnail(c), "CHECK");
  }
  check("sito: nieodczytane → CHECK (nie OK)", vd.sieveThumbnail(null), "CHECK");

  // Bez modelu
  let d = vd.decideOffer([img("white")], plain);
  check("bez modelu: biała miniatura → OK z pikseli", [d.state, d.source], ["OK", "heuristic"]);
  d = vd.decideOffer([img("near_white"), img("white")], plain);
  check("bez modelu: miniatura nie-biała → DO_KLASYFIKACJI", d.state, "DO_KLASYFIKACJI");
  d = vd.decideOffer([img(null)], plain);
  check("bez modelu: nieczytelna miniatura → DO_KLASYFIKACJI (nie OK)", d.state, "DO_KLASYFIKACJI");
  check("brak zdjęć → NIE_SPRAWDZONO", vd.decideOffer([], plain).state, "NIE_SPRAWDZONO");

  // 13.10, DrogeriaPrymulka 18468013442 (szampon L’Oréal, saszetka): miniatura = front na
  // scenie z napisem, zdjęcie 2 = TYŁ saszetki (skład, kod kreskowy). W kontrakcie v1 tył był
  // „samym opakowaniem” i trafił na miniaturę jako „gotowe do akceptacji”.
  check("kod R = tył opakowania", ct.parseImageCode("R S 0 1 0 9").type, "back");
  checkTrue("prompt opisuje typ R (tył opakowania)", ct.buildClassifySystemPrompt().includes("R = TYŁ"));
  checkTrue("klucz cache: kontrakt v2 (oceny v1 nie znały tyłu opakowania)", ct.classifyCacheSource({ phash: null, url: "u", title: "t", model: "m" }).startsWith("c2|"));
  d = vd.decideOffer([img("mixed", "P S 1 1 0 9"), img("mixed", "R S 0 1 0 9")], plain);
  checkTrue("tył opakowania NIGDY nie jest kandydatem na miniaturę", d.candidateIndex !== 1, JSON.stringify(d));
  check("…front na scenie też nie (03.11: nie wycinamy ze sceny) → brak packshotu", [d.state, d.candidateIndex], ["BRAK_PACKSHOTU", null]);
  d = vd.decideOffer([img("uniform_color", "P C 1 1 0 9"), img("mixed", "R S 0 1 0 9")], plain);
  check("…kandydatem do obróbki zostaje front na jednolitym tle (miniatura), nie tył", [d.state, d.candidateIndex], ["DO_OBROBKI", 0]);

  // 03.11, TagoMago 18979934061 (Eveline gąbka): 5 aranżacji na fiolecie + packshot na bieli (zdjęcie 6).
  // Kody z pomiaru prawdziwym kodem (scripts/thumbnails/measure-case-eveline.js).
  const eveBg = ["uniform_color", "uniform_color", "uniform_color", "uniform_color", "mixed", "white"];
  const eve = (codes) => codes.map((c, i) => img(eveBg[i], c));
  d = vd.decideOffer(eve(["L C 0 1 1 8", "L C 0 1 1 8", "L C 0 1 1 7", "L C 0 1 1 8", "L C 1 1 1 8", "P W 0 1 0 9"]), plain);
  check("Eveline, oceny Sonneta → zła kolejność, zdjęcie 6", [d.state, d.candidateIndex], ["ZLA_KOLEJNOSC", 5]);
  d = vd.decideOffer(eve(["S S 0 1 0 8", "P S 0 1 1 8", "S S 0 1 1 8", "P S 0 1 0 7", "L S 1 1 1 9", "P W 1 1 0 9"]), plain);
  checkTrue("Eveline, błędne oceny Haiku (przebieg 1): aranżacja na scenie NIE jest kandydatem", d.candidateIndex === 5, JSON.stringify([d.state, d.candidateIndex]));
  d = vd.decideOffer(eve(["P S 0 1 0 8", "L C 0 1 1 9", "L C 0 1 1 8", "P C 0 1 1 7", "L C 1 1 1 8", "P W 1 1 0 9"]), plain);
  checkTrue("Eveline, błędne oceny Haiku (przebieg 3): kilka sztuk w kadrze NIE jest kandydatem", d.candidateIndex !== 3, JSON.stringify([d.state, d.candidateIndex]));
  check("B: packshot na jednolitym tle, kilka sztuk w kadrze → brak packshotu", vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("uniform_color", "P C 0 1 1 9")], plain).state, "BRAK_PACKSHOTU");
  check("A: packshot na białym, „nie da się ocenić, czy to produkt” → nie trafia na miniaturę", vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("white", "P W 0 ? 0 9")], plain).candidateIndex, null);
  check("processableCandidate: scena → nie", vd.processableCandidate(img("mixed", "P S 0 1 0 9")), false);
  check("processableCandidate: jednolite tło, jedna sztuka → tak", vd.processableCandidate(img("uniform_color", "P C 0 1 0 9")), true);
  d = vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("white", "R W 0 1 0 9")], plain);
  checkTrue("tył na białym tle nie daje „złej kolejności”", d.state !== "ZLA_KOLEJNOSC", JSON.stringify(d));
  d = vd.decideOffer([img("white", "R W 0 1 0 9"), img("white", "P W 0 1 0 9")], plain);
  check("tył na miniaturze → nie OK, front przeniesiony na 1. miejsce", [d.state, d.candidateIndex], ["ZLA_KOLEJNOSC", 1]);
  checkTrue("opis kandydata nie brzmi jak „to samo opakowanie”", !d.reasons.join(" ").includes(" to samo opakowanie"), d.reasons.join(" | "));

  // Oferta wzorcowa 18982111806: usta na 1. miejscu (przypadek ze zlecenia).
  const wzorzec = [
    img("mixed", "S S 0 0 0 9"), //           usta
    img("white", "P W 0 1 0 9", { whiteShare: 0.99 }), // konturówka na białym
    img("uniform_color", "L C 0 1 1 8"), // 5 kredek na różu
    img("near_white", "P W 0 1 0 9"), //       konturówka na jasnoszarym 247
    img("mixed", "M W 0 1 0 8"), //            modelka
    img("uniform_color", "L C 0 1 1 8"), // dwie kredki na różu
  ];
  d = vd.decideOffer(wzorzec, plain);
  check("wzorzec: usta na 1. miejscu → ZŁA_KOLEJNOŚĆ", d.state, "ZLA_KOLEJNOSC");
  check("wzorzec: kandydat = konturówka na białym (zdjęcie 2)", d.candidateIndex, 1);
  checkTrue("wzorzec: uzasadnienie mówi o swatchu na miniaturze", d.reasons[0].includes("próbka"), d.reasons[0]);
  checkTrue("wzorzec: NIE wybiera konturówki na szarym (247 ≠ 255)", d.candidateIndex !== 3);

  // Kolejność z publicznej strony (konturówka pierwsza) → OK.
  d = vd.decideOffer([wzorzec[1], wzorzec[0], wzorzec[2], wzorzec[3]], plain);
  check("wzorzec w kolejności ze strony: konturówka 1. → OK", [d.state, d.source], ["OK", "model"]);

  // Jedyny packshot na jasnoszarym → ścieżka B.
  d = vd.decideOffer([wzorzec[0], wzorzec[3], wzorzec[4]], plain);
  check("tylko packshot na szarym → DO_OBRÓBKI", d.state, "DO_OBROBKI");
  check("DO_OBRÓBKI: kandydat = packshot na szarym", d.candidateIndex, 1);
  check("DO_OBRÓBKI: bez nakładki", d.candidateHasOverlay, false);

  // Miniatura sama jest packshotem na szarym → kandydat = miniatura.
  d = vd.decideOffer([wzorzec[3], wzorzec[0]], plain);
  check("packshot na szarym jako miniatura → DO_OBRÓBKI, kandydat 1", [d.state, d.candidateIndex], ["DO_OBROBKI", 0]);

  // Brak packshotu.
  d = vd.decideOffer([wzorzec[0], wzorzec[2], wzorzec[4]], plain);
  check("same swatche, aranżacje i modelka → BRAK_PACKSHOTU", d.state, "BRAK_PACKSHOTU");
  check("BRAK_PACKSHOTU bez kandydata", d.candidateIndex, null);

  // Wybór między kandydatami ścieżki B: bez nakładki i łatwiejsze tło wygrywa.
  d = vd.decideOffer(
    [img("mixed", "S S 0 0 0 9"), img("white", "P W 1 1 0 9"), img("uniform_color", "P C 0 1 0 9"), img("near_white", "P W 0 1 0 7")],
    plain,
  );
  check("B: packshot bez nakładki na jasnoszarym wygrywa z nakładką na białym", d.candidateIndex, 3);
  d = vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("white", "P W 1 1 0 9")], plain);
  check("B: jedyny kandydat ma nakładkę → DO_OBRÓBKI z flagą", [d.state, d.candidateHasOverlay], ["DO_OBROBKI", true]);
  checkTrue("B: nakładka opisana w uzasadnieniu", d.reasons.some((r) => r.includes("wymaga zdjęcia")));

  // Wybór między kandydatami ścieżki A.
  d = vd.decideOffer(
    [img("mixed", "S S 0 0 0 9"), img("white", "P W 0 1 1 9"), img("white", "P W 0 1 0 6"), img("white", "O W 0 1 0 9")],
    plain,
  );
  check("A: pojedynczy packshot wygrywa z kolażem i samym opakowaniem", d.candidateIndex, 2);

  // Miniatura OK w różnych wariantach.
  check("modelka z produktem na białym → OK (Allegro dopuszcza)", vd.decideOffer([img("white", "M W 0 1 0 8")], plain).state, "OK");
  check("modelka bez widocznego produktu → nie OK", vd.decideOffer([img("white", "M W 0 0 0 8")], plain).state === "OK", false);
  check("packshot z nakładką na białym → nie OK", vd.decideOffer([img("white", "P W 1 1 0 9")], plain).state, "DO_OBROBKI");
  check("packshot innego produktu → nie OK", vd.decideOffer([img("white", "P W 0 0 0 9"), img("white", "P W 0 1 0 9")], plain).state, "ZLA_KOLEJNOSC");
  check("infografika na białym → nie OK", vd.decideOffer([img("white", "I W 1 1 0 9"), img("white", "P W 0 1 0 9")], plain).candidateIndex, 1);
  d = vd.decideOffer([img("white", "P W 0 1 0 3")], plain);
  check("OK z niską pewnością → oznaczone do ręcznej oceny", [d.state, d.lowConfidence], ["OK", true]);
  d = vd.decideOffer([img(null, "P W 0 1 0 9")], plain);
  check("OK, gdy piksele nieodczytane, ale model widzi biel → niska pewność", [d.state, d.lowConfidence], ["OK", true]);

  // Erotyka (zasady Allegro od 14.04.2025).
  check("Erotyka: osoba na miniaturze → nie OK", vd.decideOffer([img("white", "M W 0 1 0 9")], erotica).state === "OK", false);
  check("Erotyka: kilka ujęć → nie OK", vd.decideOffer([img("white", "P W 0 1 1 9")], erotica).state === "OK", false);
  check("Erotyka: sam produkt, jedno ujęcie → OK", vd.decideOffer([img("white", "P W 0 1 0 9")], erotica).state, "OK");
  d = vd.decideOffer([img("white", "M W 0 1 0 9"), img("white", "P W 0 1 1 9"), img("white", "P W 0 1 0 8")], erotica);
  check("Erotyka: kandydat = jedno ujęcie, nie kolaż", [d.state, d.candidateIndex], ["ZLA_KOLEJNOSC", 2]);
  checkTrue("Erotyka: uzasadnienie wymienia zakaz osób", d.reasons[0].includes("Erotyce"), d.reasons[0]);

  // Awarie nie udają wyniku.
  d = vd.decideOffer([img("mixed", null), img("white", "P W 0 1 0 9")], plain);
  check("model nie ocenił miniatury (nie-białej) → NIE_SPRAWDZONO", d.state, "NIE_SPRAWDZONO");
  d = vd.decideOffer([img("white", null)], plain);
  check("model nie ocenił miniatury, ale jest biała → OK z niską pewnością", [d.state, d.lowConfidence], ["OK", true]);
  d = vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("white", null), img("near_white", "P W 0 1 0 9")], plain);
  check("zdjęcie bez oceny nie zostaje kandydatem", [d.state, d.candidateIndex], ["DO_OBROBKI", 2]);
  checkTrue("liczba zdjęć bez oceny w uzasadnieniu", d.reasons.some((r) => r.includes("bez oceny")));
  d = vd.decideOffer([img("mixed", "S S 0 0 0 9"), img("white", null)], plain);
  check("jedyny packshot bez oceny → BRAK_PACKSHOTU z niską pewnością", [d.state, d.lowConfidence], ["BRAK_PACKSHOTU", true]);

  check("Erotyka po nazwie kategorii", vd.isEroticaCategoryPath(["Zdrowie", "Erotyka", "Gadżety erotyczne"]), true);
  check("Uroda to nie Erotyka", vd.isEroticaCategoryPath(["Uroda", "Makijaż", "Usta"]), false);
  check("etykiety stanów", vd.STATE_LABEL.ZLA_KOLEJNOSC, "zła kolejność");
}

/* =========================================================================
 * RAPORT — kategorie, kolejne kroki skanu, szacunek kosztu
 * ========================================================================= */
{
  const base = { key: "k:1", accountId: "k", accountLabel: "Konto", offerId: "1", title: "T", thumbUrl: "u0", categoryId: null };
  check("raport: zakaz NIVEA → pominięte", rp.offerBucket({ ...base, excluded: "zakaz" }).bucket, "POMINIETE");
  check("raport: błąd bez galerii → błąd", rp.offerBucket({ ...base, error: "x" }).bucket, "BLAD");
  check("raport: nic jeszcze nie policzone → w toku", rp.offerBucket(base).bucket, "W_TOKU");
  check("raport: biała miniatura z sita → OK", rp.offerBucket({ ...base, thumb: { bg: "white" } }).bucket, "OK");
  check("raport: niebiała miniatura bez galerii → w toku (czeka na galerię)", rp.offerBucket({ ...base, thumb: { bg: "near_white" } }).bucket, "W_TOKU");
  const gal = (images, extra = {}) => ({ images, catalogImages: [], usesCatalogImages: false, erotica: false, productId: null, ean: null, ...extra });
  check("raport: zdjęcia z karty produktu → osobna kategoria", rp.offerBucket({ ...base, gallery: gal([], { usesCatalogImages: true }) }).bucket, "KATALOG");
  check("raport: piksele galerii w toku → w toku", rp.offerBucket({ ...base, gallery: gal([{ url: "a" }]) }).bucket, "W_TOKU");
  check("raport: galeria bez modelu, miniatura szara → do oceny modelem", rp.offerBucket({ ...base, gallery: gal([{ url: "a", bg: "near_white" }, { url: "b", bg: "white" }]) }).bucket, "DO_KLASYFIKACJI");
  const classified = { ...base, classified: true, gallery: gal([{ url: "a", bg: "mixed", code: "S S 0 0 0 9" }, { url: "b", bg: "white", code: "P W 0 1 0 9" }]) };
  const r = rp.offerBucket(classified);
  check("raport: po ocenie → zła kolejność, kandydat 2", [r.bucket, r.decision.candidateIndex], ["ZLA_KOLEJNOSC", 1]);
  check("raport: Erotyka z galerii trafia do werdyktu", rp.offerBucket({ ...base, classified: true, gallery: gal([{ url: "a", bg: "white", code: "M W 0 1 0 9" }], { erotica: true }) }).bucket === "OK", false);

  // Sprawdzenie treści białej miniatury (03.11).
  const white = { ...base, thumb: { bg: "white" } };
  check("sprawdzenie: biała miniatura bez sprawdzenia → do sprawdzenia", rp.needsScreen(white, false), true);
  check("sprawdzenie: niebiała miniatura → nie (idzie do galerii)", rp.needsScreen({ ...base, thumb: { bg: "mixed" } }, false), false);
  check("sprawdzenie: NIVEA → nigdy", rp.needsScreen({ ...white, excluded: "z" }, false), false);
  check("sprawdzenie: tryb dokładny → nie (sędzia oceni całą galerię)", rp.needsScreen({ ...white, gallery: gal([{ url: "a", bg: "white" }]) }, true), false);
  const byIds = { ...base, thumbUrl: "a", gallery: gal([{ url: "a", bg: "white" }, { url: "b", bg: "mixed" }]) };
  check("sprawdzenie: tryb „Wybrane oferty” (galeria bez ocen, biała miniatura) → tak", rp.needsScreen(byIds, false), true);
  check("sprawdzenie: galeria już oceniona → nie", rp.needsScreen({ ...byIds, gallery: gal([{ url: "a", bg: "white", code: "P W 0 1 0 9" }]) }, false), false);
  check("sprawdzenie: galeria z białą miniaturą, zgodna → OK z modelu", rp.offerBucket({ ...byIds, screen: { code: "P W 0 1 0 9" } }).decision.source, "model");
  check("sprawdzenie: galeria, zastrzeżenie → do oceny sędzią", rp.offerBucket({ ...byIds, screen: { code: "S W 0 1 0 9" } }).bucket, "DO_KLASYFIKACJI");
  const screenOk = { ...white, screen: { code: "P W 0 1 0 9" } };
  check("sprawdzenie: zgodna → OK z modelu, koniec", [rp.offerBucket(screenOk).bucket, rp.offerBucket(screenOk).decision.source, rp.needsScreen(screenOk, false), rp.needsGallery(screenOk, false)], ["OK", "model", false, false]);
  const screenBad = { ...white, screen: { code: "L W 0 1 1 8" } };
  check("sprawdzenie: aranżacja na bieli → zastrzeżenie, galeria, w toku", [rp.screenFlagged(screenBad), rp.needsGallery(screenBad, false), rp.offerBucket(screenBad).bucket], [true, true, "W_TOKU"]);
  const screenBadGal = { ...screenBad, gallery: gal([{ url: "a", bg: "white" }, { url: "b", bg: "white" }]) };
  check("sprawdzenie: zastrzeżenie + galeria bez ocen → do oceny modelem (nie „OK z pikseli”)", [rp.offerBucket(screenBadGal).bucket, rp.needsClassification(screenBadGal, false)], ["DO_KLASYFIKACJI", true]);
  const judged = { ...screenBadGal, classified: true, gallery: gal([{ url: "a", bg: "white", code: "P W 0 1 0 9" }, { url: "b", bg: "white", code: "P W 0 1 0 9" }]) };
  check("sprawdzenie: sędzia uznał miniaturę → OK (decyduje galeria, nie sprawdzenie)", rp.offerBucket(judged).bucket, "OK");
  const screenFail = { ...white, screen: { code: null, error: "x" } };
  check("sprawdzenie: awaria → nadal OK z pikseli i do ponowienia", [rp.offerBucket(screenFail).decision.source, rp.needsScreen(screenFail, false)], ["heuristic", true]);
  check("sprawdzenie: Erotyka z odpowiedzi trasy — osoba na miniaturze to zastrzeżenie", rp.screenFlagged({ ...white, screen: { code: "M W 0 1 0 9", erotica: true } }), true);
  check("eksport: treść miniatury ze sprawdzenia", rp.reportRow(screenBad)[8], "aranżacja");
  checkTrue("szacunek sprawdzenia: 1000 miniatur Haiku 5.5 poniżej $1", rp.estimateScreenCostUsd(1000, "claude-haiku-5-5") < 1, String(rp.estimateScreenCostUsd(1000, "claude-haiku-5-5")));

  check("krok: biała miniatura — bez galerii", rp.needsGallery({ ...base, thumb: { bg: "white" } }, false), false);
  check("krok: biała miniatura w trybie dokładnym — galeria", rp.needsGallery({ ...base, thumb: { bg: "white" } }, true), true);
  check("krok: niebiała miniatura — galeria", rp.needsGallery({ ...base, thumb: { bg: "mixed" } }, false), true);
  check("krok: NIVEA — nigdy galeria", rp.needsGallery({ ...base, excluded: "z", thumb: { bg: "mixed" } }, true), false);
  check("krok: sito jeszcze nie skończone — bez galerii", rp.needsGallery(base, false), false);
  const waiting = { ...base, gallery: gal([{ url: "a", bg: "near_white" }]) };
  check("krok: galeria czeka na model", rp.needsClassification(waiting, false), true);
  check("krok: po ocenie — nie czeka", rp.needsClassification({ ...waiting, classified: true }, false), false);
  check("krok: piksele w toku — nie wysyłamy do modelu", rp.needsClassification({ ...base, gallery: gal([{ url: "a" }]) }, false), false);
  check("krok: biała miniatura w galerii — model tylko w trybie dokładnym", [rp.needsClassification({ ...base, gallery: gal([{ url: "a", bg: "white" }]) }, false), rp.needsClassification({ ...base, gallery: gal([{ url: "a", bg: "white" }]) }, true)], [false, true]);

  // Fale: kopie (ten sam pHash + tytuł) nie mogą iść równolegle z oryginałem.
  const mk = (key, acc, title, hashes) => ({ ...base, key, accountId: acc, title, gallery: gal(hashes.map((h, i) => ({ url: `${key}-${i}`, bg: "mixed", phash: h }))) });
  const waves = rp.planClassifyWaves([
    mk("a:1", "a", "Kredka 04", ["h1", "h2"]),
    mk("b:1", "b", "Kredka 04", ["h1", "h2"]), // kopia na innym koncie
    mk("a:2", "a", "Kredka 03", ["h1", "h3"]), // ten sam pHash, INNY tytuł — nie koliduje
    mk("a:3", "a", "Kredka 04", ["h2", "h9"]), // dzieli h2 z a:1
    mk("c:1", "c", "Kredka 04", ["h1", "h2"]), // druga kopia
  ]);
  check("fale: oryginał i oferty bez wspólnych zdjęć w 1. fali", waves[0].map((o) => o.key), ["a:1", "a:2"]);
  check("fale: wszystkie kopie w 2. fali (ich zdjęcia są już w cache)", waves.slice(1).map((w) => w.map((o) => o.key)), [["b:1", "a:3", "c:1"]]);
  const chain = rp.planClassifyWaves([mk("p:1", "p", "T", ["n1"]), mk("p:2", "p", "T", ["n1", "n2"]), mk("p:3", "p", "T", ["n2", "n3"])]);
  check("fale: oferta, której zdjęcia ocenią inne oferty, czeka i przechodzi z cache", chain.map((w) => w.map((o) => o.key)), [["p:1", "p:3"], ["p:2"]]);
  check("fale: każda oferta dokładnie raz", waves.flat().length, 5);
  check("fale: brak ofert → brak fal", rp.planClassifyWaves([]), []);
  const noHash = rp.planClassifyWaves([mk("x:1", "x", "T", [null]), mk("y:1", "y", "T", [null])]);
  check("fale: bez pHash kluczem jest adres (różne adresy = jedna fala)", noHash.length, 1);

  const haiku6 = rp.estimateClassifyCostUsd([6], "claude-haiku-4-5-20251001");
  checkTrue("szacunek Haiku, 6 zdjęć ≈ $0,0043 (pomiar: ~$0,0032 — szacunek ma być wyżej)", Math.abs(haiku6 - 0.0043272) < 0.0001, String(haiku6));
  checkTrue("szacunek Sonnet 5 ~2× Haiku", Math.abs(rp.estimateClassifyCostUsd([6], "claude-sonnet-5") / haiku6 - 2) < 0.01);
  check("szacunek: brak ofert = 0", rp.estimateClassifyCostUsd([], "claude-haiku-4-5-20251001"), 0);
  check("eksport: liczba kolumn = liczba nagłówków", rp.reportRow(classified).length, rp.REPORT_HEADERS.length);
  check("eksport: kandydat podany jako pozycja (od 1)", rp.reportRow(classified)[4], 2);
}

/* =========================================================================
 * ETAPOWANIE OCENY MODELEM (oszczędność, 07.10) — wynik bez zmian
 * ========================================================================= */
{
  const gal = (images, extra = {}) => ({ images, catalogImages: [], usesCatalogImages: false, erotica: false, productId: null, ean: null, ...extra });
  const offer = (images, extra = {}) => ({ key: "s:1", accountId: "s", accountLabel: "S", offerId: "1", title: "T", thumbUrl: "u0", categoryId: null, gallery: gal(images, extra) });
  const imgs = (spec) => spec.map(([bg, code], i) => ({ url: `u${i}`, bg, ...(code === undefined ? {} : { code }) }));

  // Tura 1: miniatura + białe + nieczytelne piksele; szare i sceny czekają.
  const o1 = offer(imgs([["mixed"], ["near_white"], ["white"], [null], ["dark"]]));
  check("etapy: tura 1 = miniatura + białe + nieczytelne", rp.nextClassifyUrls(o1), ["u0", "u2", "u3"]);
  check("etapy: liczniki tury 1 i całości", rp.classifyImageCounts(o1), { first: 3, all: 5 });

  // Po turze 1 jest dobry packshot na białym → ZŁA KOLEJNOŚĆ, reszty nie wysyłamy.
  const a = offer(imgs([["mixed", "S S 0 0 0 9"], ["near_white"], ["white", "P W 0 1 0 9"]]));
  check("etapy: tura 1 dała ZŁĄ KOLEJNOŚĆ → koniec (szare zdjęcie nie idzie do modelu)", rp.nextClassifyUrls(a), null);
  // Po turze 1 brak dobrego zdjęcia → tura 2 z resztą galerii.
  const b = offer(imgs([["mixed", "S S 0 0 0 9"], ["near_white"], ["white", "I W 1 1 0 9"]]));
  check("etapy: tura 1 bez kandydata → tura 2 z pozostałymi", rp.nextClassifyUrls(b), ["u1"]);
  check("etapy: werdykt z części galerii nie jest pokazywany jako wynik", rp.offerBucket(b).bucket, "DO_KLASYFIKACJI");
  check("etapy: przerwana między turami → nadal do oceny (także bez trybu dokładnego)", rp.needsClassification(b, false), true);
  // Miniatura OK (tryb dokładny) → reszta galerii zbędna.
  const ok = offer(imgs([["white", "P W 0 1 0 9"], ["dark"], ["mixed"]]));
  check("etapy: miniatura zgodna → koniec po turze 1", rp.nextClassifyUrls(ok), null);
  // Miniatura bez oceny (awaria) i niebiała → nie płacimy dalej.
  const fail = offer(imgs([["mixed", null], ["dark"]]));
  check("etapy: awaria oceny niebiałej miniatury → bez tury 2", rp.nextClassifyUrls(fail), null);
  // Piksele nieznane (oferta zmieniła się od skanu) → bez etapowania.
  check("etapy: nieznane piksele → wszystkie nieocenione naraz", rp.nextClassifyUrls(offer([{ url: "u0", bg: "mixed", code: "S S 0 0 0 9" }, { url: "n1" }, { url: "n2", bg: "dark" }])), ["n1", "n2"]);
  check("etapy: wszystko ocenione → null", rp.nextClassifyUrls(offer(imgs([["white", "P W 0 1 0 9"]]))), null);

  // Własność: tury dają TEN SAM werdykt i kandydata co ocena całej galerii (losowo, ziarno stałe).
  let seed = 20261007;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const BGS = ["white", "white", "white", "near_white", "transparent", "dark", "uniform_color", "mixed", null];
  const randomCode = () => {
    if (rnd() < 0.05) return null;
    return [pick(["P", "P", "O", "S", "L", "M", "I", "X"]), pick(["W", "W", "T", "D", "C", "S"]), rnd() < 0.25 ? 1 : 0, pick(["1", "1", "0", "?"]), rnd() < 0.2 ? 1 : 0, pick([3, 5, 7, 9])].join(" ");
  };
  let mismatches = 0;
  let sentStaged = 0;
  let sentFull = 0;
  const examples = [];
  for (let t = 0; t < 5000; t++) {
    const n = 1 + Math.floor(rnd() * 8);
    const truth = Array.from({ length: n }, (_, i) => ({ url: `u${i}`, bg: pick(BGS), code: randomCode() }));
    const erotica = rnd() < 0.15;
    const full = offer(truth.map((x) => ({ ...x })), { erotica });
    full.classified = true;
    const staged = offer(truth.map(({ url, bg }) => ({ url, bg })), { erotica });
    for (let round = 0; round < 3; round++) {
      const urls = rp.nextClassifyUrls(staged);
      if (!urls) break;
      for (const u of urls) staged.gallery.images.find((x) => x.url === u).code = truth.find((x) => x.url === u).code;
      sentStaged += urls.length;
    }
    if (rp.nextClassifyUrls(staged) === null) staged.classified = true;
    sentFull += n;
    const A = rp.offerBucket(full).decision;
    const B = rp.offerBucket(staged).decision;
    const same = A.state === B.state && A.candidateIndex === B.candidateIndex && A.candidateHasOverlay === B.candidateHasOverlay && A.lowConfidence === B.lowConfidence;
    if (!same) {
      mismatches++;
      if (examples.length < 3) examples.push(JSON.stringify({ truth, erotica, full: [A.state, A.candidateIndex], staged: [B.state, B.candidateIndex] }));
    }
  }
  check("etapy: 5000 losowych galerii — werdykt, kandydat i pewność jak przy ocenie całości", mismatches, 0);
  if (mismatches) console.error(examples.join("\n"));
  checkTrue(`etapy: wysłano mniej zdjęć (${sentStaged} zamiast ${sentFull})`, sentStaged < sentFull);
}

/* =========================================================================
 * ZESTAWY (04.11) — zdjęcia zestawów zostają bez zmian
 * ========================================================================= */
{
  const sets = [
    "Gillette Blue3 maszynki 4x", "ZESTAW Maybelline tusz + kredka", "Tampony o.b. 4 sztuki", "Krem 2 x 50 ml",
    "Mydło x3 Nesti Dante", "Chusteczki WaterWipes 18x60", "Szampon 2-pack", "Perfumy 100 ml + krem",
    "Kosmetyczka w komplecie z kremem", "Gift Set Hugo Boss", "Dwupak pomadek", "Krem 50 ml GRATIS serum", "Maseczki 10 szt",
  ];
  for (const t of sets) checkTrue(`zestaw: »${t}«`, mp.multipackReason(t) !== null);
  const singles = [
    "EVELINE Better Than Perfect gąbka do makijażu", "Szampon 2w1 Head & Shoulders 400 ml", "Eveline Gold Lift 50+ krem-serum",
    "Krem SPF 50+ do twarzy", "Paleta cieni do powiek CATRICE 9 g", "Setting spray NYX", "Pomadka 1 szt.", "CK One EDT 200ml",
    "Variete Lashes Show X tusz", "",
  ];
  for (const t of singles) check(`nie zestaw: »${t}«`, mp.multipackReason(t), null);
  checkTrue("wykluczenie 08: NIVEA dalej pierwsza", /NIVEA/.test(mp.thumbnailExclusionFor("NIVEA krem 2x50 ml").reason));
  checkTrue("wykluczenie 08: zestaw z powodem", /zestaw/i.test(mp.thumbnailExclusionFor("Szampon 4x").reason));
  check("wykluczenie 08: zwykła oferta → brak", mp.thumbnailExclusionFor("Szampon 400 ml"), null);
}

/* =========================================================================
 * CZYSTOŚĆ — moduły bez sieci i bez Allegro/Anthropic
 * ========================================================================= */
for (const file of ["thumbnail-heuristics.js", "thumbnail-verdict.js", "thumbnail-contract.js", "image-phash.js", "thumbnail-config.js", "thumbnail-report.js"]) {
  const compiled = fs.readFileSync(path.join(OUT, file), "utf8");
  checkTrue(`${file}: nie wywołuje fetch`, !/\bfetch\s*\(/.test(compiled));
  checkTrue(`${file}: nie importuje Allegro ani Anthropic`, !/lib\/(allegro|anthropic|image-analysis)/.test(compiled));
}

/* ---------- Podsumowanie ---------- */
console.log(`\nthumbnail-logic: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
