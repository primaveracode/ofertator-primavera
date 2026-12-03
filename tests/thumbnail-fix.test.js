/*
 * Testy czystej logiki „Poprawy miniatur" — ETAP 2 (propozycje poprawek):
 *  - skalowanie (lib/image-resample.ts),
 *  - maski: silnik bez modelu (wypełnienie od krawędzi), kanał alfa, matowanie
 *    modelu, doprecyzowanie krawędzi, cień, składowe i sprzątanie (lib/thumbnail-mask.ts),
 *  - kompozycja: płótno 85%, skala 1:1, biel, pas krawędzi bez obwódki (lib/thumbnail-compose.ts),
 *  - kontrola jakości przed i po kompresji (lib/thumbnail-qc.ts),
 *  - potok i kolejność silników (lib/thumbnail-process.ts),
 *  - plan poprawek A/B/C i raport (lib/thumbnail-fix-plan.ts, lib/thumbnail-report.ts),
 *  - opis modelu segmentacji (lib/thumbnail-segmentation.ts) — m.in. zgodność
 *    wersji onnxruntime-web z package.json,
 *  - zestaw prawdziwych zdjęć z tests/fixtures/thumbnails (wariant 128 px).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/thumbnail-fix.test.js
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};

const rs = require(path.join(OUT, "image-resample.js"));
const mk = require(path.join(OUT, "thumbnail-mask.js"));
const cp = require(path.join(OUT, "thumbnail-compose.js"));
const qc = require(path.join(OUT, "thumbnail-qc.js"));
const pr = require(path.join(OUT, "thumbnail-process.js"));
const fp = require(path.join(OUT, "thumbnail-fix-plan.js"));
const rp = require(path.join(OUT, "thumbnail-report.js"));
const sg = require(path.join(OUT, "thumbnail-segmentation.js"));
const heur = require(path.join(OUT, "thumbnail-heuristics.js"));
const cfg = require(path.join(OUT, "thumbnail-config.js"));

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

// ---- obrazy syntetyczne ----
function solid(w, h, rgba) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { data, width: w, height: h };
}
function rect(img, x0, y0, x1, y1, rgba) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data.set(rgba, (y * img.width + x) * 4);
  return img;
}
function px(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}
const GRAY = [242, 242, 244, 255];
const PINK = [245, 218, 229, 255];
const PRODUCT = [91, 42, 31, 255];
const WHITE = [255, 255, 255, 255];

const QC = cfg.QC_CONFIG;
const HEUR = cfg.HEURISTICS_CONFIG;
const LIMITS = { longerSideMinPx: 400, maxMegapixels: 26 };
const ctx = (img, overrides = {}) => {
  const stats = heur.analyzeBackground(img, HEUR);
  return {
    stats,
    ctx: {
      composition: { ...cfg.COMPOSITION_CONFIG, ...(overrides.composition ?? {}) },
      qc: QC,
      heuristics: HEUR,
      limits: overrides.limits ?? LIMITS,
      bgClass: stats.bgClass,
      medianRgb: stats.medianRgb,
      candidateHasOverlay: overrides.overlay ?? false,
    },
  };
};
/** Produkt 300×600 na tle 600×800 — mieści się w skali 1:1 (płótno 706 px). */
function productOn(bg, product = PRODUCT) {
  return rect(solid(600, 800, bg), 150, 100, 450, 700, product);
}

/* =========================================================================
 * KONFIGURACJA — decyzje użytkownika z pliku, nie z kodu
 * ========================================================================= */
{
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "allegro-image-rules.json"), "utf8"));
  const c = rules.ofertator.composition;
  check("konfiguracja: wypełnienie 0,85 (P-5 A)", cfg.COMPOSITION_CONFIG.fill, 0.85);
  check("konfiguracja: wypełnienie z pliku", cfg.COMPOSITION_CONFIG.fill, c.targetFillLongerSide.value);
  check("konfiguracja: minimum Allegro 400 px", cfg.COMPOSITION_CONFIG.minSide, rules.allegro.image.longerSideMinPx);
  check("konfiguracja: JPEG 95 (11.8-2 A)", [c.outputFormat.value, cfg.COMPOSITION_CONFIG.jpegQuality], ["image/jpeg", 0.95]);
  check("konfiguracja: pełna galeria → zastąp oryginał (11.8-1 A)", c.fullGallery.value, "replace_original");
  check("konfiguracja: mały produkt → powiększ (11.8-3 A)", c.smallProduct.value, "upscale_low_confidence");
  check("konfiguracja: wyniki tylko w sesji (11.8-6 A)", c.resultCache.value, "session");
  check("konfiguracja: limit zdjęć 16", cfg.MAX_OFFER_IMAGES, 16);
  check("konfiguracja: produkt piksel w piksel (0)", cfg.QC_CONFIG.maxProductPixelDiff, 0);
  check("konfiguracja: margines JPEG z pliku", cfg.QC_CONFIG.jpegMarginPx, rules.ofertator.qualityControl.jpegMarginPx.value);
}

/* =========================================================================
 * SKALOWANIE
 * ========================================================================= */
{
  const img = solid(10, 6, [10, 20, 30, 255]);
  const same = rs.resizeRgba(img, 10, 6);
  check("skalowanie: ten sam rozmiar = kopia", Array.from(same.data.slice(0, 4)), [10, 20, 30, 255]);
  checkTrue("skalowanie: kopia, nie ten sam bufor", same.data !== img.data);
  const down = rs.resizeRgba(solid(100, 100, [200, 100, 50, 255]), 33, 17);
  checkTrue("skalowanie: jednolity kolor zostaje jednolity", down.data.every((v, i) => v === [200, 100, 50, 255][i % 4]));
  const two = rect(solid(2, 1, [0, 0, 0, 255]), 1, 0, 2, 1, [200, 200, 200, 255]);
  check("skalowanie: 2→1 = średnia", px(rs.resizeRgba(two, 1, 1), 0, 0), [100, 100, 100]);
  const up = rs.resizeRgba(two, 4, 1);
  checkTrue("skalowanie: powiększenie monotoniczne", px(up, 0, 0)[0] <= px(up, 1, 0)[0] && px(up, 1, 0)[0] <= px(up, 2, 0)[0]);
  check("skalowanie: wpisanie w 4096", rs.fitWithin(6000, 3000, 4096), { width: 4096, height: 2048 });
  check("skalowanie: mniejsze bez zmian", rs.fitWithin(1000, 800, 4096), { width: 1000, height: 800 });
  const ch = rs.resizeChannel(new Uint8Array([0, 255]), 2, 1, 1, 1);
  check("skalowanie kanału: średnia", Math.round(ch[0]), 128);
  checkThrows("skalowanie: zły rozmiar → wyjątek", () => rs.resizeRgba(img, 0, 5));
}

/* =========================================================================
 * MASKI — silnik bez modelu
 * ========================================================================= */
const FILL = { bgTolerance: 10, bgGlobalTolerance: 32, fgTolerance: 48, featherPx: 2 };
{
  const img = productOn(GRAY);
  const r = mk.fillBackgroundMask(img, [242, 242, 244], FILL);
  const m = (x, y) => r.mask.data[y * img.width + x];
  check("wypełnienie: tło przy krawędzi = 0", m(5, 5), 0);
  check("wypełnienie: tło obok produktu = 0", m(140, 400), 0);
  check("wypełnienie: rdzeń produktu = 255", m(300, 400), 255);
  check("wypełnienie: krawędź ostrego produktu = 255 (brak mieszania)", m(150, 400), 255);
  check("wypełnienie: brak prześwitów", r.enclosedBackgroundPixels, 0);
}
{
  // Prześwit: tło zamknięte w produkcie (np. pierścień) zostaje, liczony osobno.
  const img = rect(productOn(GRAY), 250, 300, 350, 400, GRAY);
  const r = mk.fillBackgroundMask(img, [242, 242, 244], FILL);
  check("wypełnienie: zamknięte tło NIE jest usuwane (piksele produktu nietknięte)", r.mask.data[350 * 600 + 300], 255);
  check("wypełnienie: prześwit policzony", r.enclosedBackgroundPixels, 100 * 100);
}
{
  // Biały nadruk na produkcie (małe litery w kolorze bliskim tłu) to NIE prześwit.
  const img = productOn(GRAY);
  for (let k = 0; k < 6; k++) rect(img, 180 + k * 40, 380, 192 + k * 40, 400, [246, 246, 247, 255]);
  const r = mk.fillBackgroundMask(img, [242, 242, 244], FILL);
  check("wypełnienie: małe jasne litery na produkcie nie liczą się jako prześwit", r.enclosedBackgroundPixels, 0);
  check("wypełnienie: litery zostają częścią produktu", r.mask.data[390 * 600 + 185], 255);
}
{
  // Łagodny gradient tła (240 → 214) — wypełnienie idzie po ciągłości.
  const img = solid(400, 400, [0, 0, 0, 255]);
  for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) {
    const v = Math.round(240 - (26 * x) / 399);
    img.data.set([v, v, v, 255], (y * 400 + x) * 4);
  }
  rect(img, 150, 100, 250, 300, PRODUCT);
  const r = mk.fillBackgroundMask(img, [227, 227, 227], FILL);
  check("wypełnienie: gradient tła usunięty w całości (lewo)", r.mask.data[200 * 400 + 5], 0);
  check("wypełnienie: gradient tła usunięty w całości (prawo)", r.mask.data[200 * 400 + 395], 0);
  check("wypełnienie: produkt zostaje", r.mask.data[200 * 400 + 200], 255);
}
{
  // Pas antyaliasingu: piksel 50% produktu / 50% tła → alfa ≈ 128.
  const img = productOn(GRAY);
  const mix = [Math.round((91 + 242) / 2), Math.round((42 + 242) / 2), Math.round((31 + 244) / 2), 255];
  for (let y = 100; y < 700; y++) img.data.set(mix, (y * 600 + 149) * 4);
  const r = mk.fillBackgroundMask(img, [242, 242, 244], FILL);
  const a = r.mask.data[400 * 600 + 149];
  checkTrue("wypełnienie: pół na pół → alfa około połowy", a > 100 && a < 156, `alfa ${a}`);
}
{
  const img = rect(solid(50, 50, [0, 0, 0, 0]), 10, 10, 40, 40, PRODUCT);
  const m = mk.maskFromAlpha(img);
  check("alfa: przezroczyste = 0, produkt = 255", [m.data[0], m.data[25 * 50 + 25]], [0, 255]);
  const matte = new Float32Array([0, 0.05, 0.5, 0.95]);
  const mm = mk.matteToMask(matte, 4, 1, 4, 1, { lo: 0.1, hi: 0.9 });
  check("matowanie: rozciągnięcie progów", Array.from(mm.data), [0, 0, 128, 255]);
}
{
  // Matowanie to PEWNOŚĆ, nie przezroczystość (23.10 „nie przejaśniaj tych zdjęć”):
  // środek produktu twardy, miękka alfa tylko w pasie krawędzi, niepewne dziury wypełnione.
  const W = 60;
  const H = 40;
  const m = { data: new Uint8Array(W * H), width: W, height: H };
  const set = (x0, y0, x1, y1, v) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m.data[y * W + x] = v;
  };
  set(0, 0, W, H, 40); // słaby szum modelu w tle (pewność ok. 20%)
  set(10, 5, 50, 35, 166); // produkt, model pewny w ok. 62%
  set(20, 12, 30, 22, 255); // pewny rdzeń
  set(34, 9, 40, 15, 60); // niepewna „dziura” w produkcie — bez pewnego tła
  set(34, 21, 44, 29, 60); // prawdziwy prześwit…
  set(37, 24, 41, 27, 0); // …z pewnym tłem w środku
  const r = mk.hardenModelMask(m, 2);
  const at = (x, y) => r.mask.data[y * W + x];
  check("utwardzenie: niepewny środek produktu → 255 (piksele bez zmian)", at(15, 20), 255);
  check("utwardzenie: szum modelu daleko od produktu → 0", at(3, 3), 0);
  check("utwardzenie: pas krawędzi po stronie produktu zostaje miękki", at(10, 20), 166);
  check("utwardzenie: pas krawędzi po stronie tła zostaje miękki", at(9, 20), 40);
  check("utwardzenie: za pasem krawędzi tło → 0", at(7, 20), 0);
  check("utwardzenie: niepewna dziura w produkcie → produkt", at(36, 11), 255);
  check("utwardzenie: prześwit z pewnym tłem zostaje tłem", at(39, 25), 0);
  let kept = 0;
  for (let p = 0; p < m.data.length; p++) if (r.mask.data[p] === 255 && m.data[p] <= 191) kept++;
  check("utwardzenie: liczniki (zostawione = niepewne → 255, w tym dziura 36 px)", [r.unsureKept, r.unsureCut], [kept, 0]);
  checkTrue("utwardzenie: dziura policzona jako zostawiona", kept >= 36 + 500, `${kept}`);
}
{
  // Niepewny fragment połączony z tłem (np. cień, model ok. 40%) → tło, policzony jako usunięty.
  const W = 50;
  const H = 30;
  const m = { data: new Uint8Array(W * H), width: W, height: H };
  for (let y = 5; y < 25; y++) for (let x = 5; x < 45; x++) m.data[y * W + x] = x < 25 ? 230 : 96;
  const r = mk.hardenModelMask(m, 2);
  check("utwardzenie: niepewny fragment przy produkcie (ok. 40%) → tło", r.mask.data[15 * W + 40], 0);
  check("utwardzenie: pewny produkt (ok. 88%) → 255", r.mask.data[15 * W + 15], 255);
  let cut = 0;
  for (let p = 0; p < m.data.length; p++) if (r.mask.data[p] === 0 && m.data[p] >= 64 && m.data[p] <= 191) cut++;
  check("utwardzenie: usunięte niepewne piksele policzone", [r.unsureCut, r.unsureKept], [cut, 0]);
  checkTrue("utwardzenie: usunięto większość niepewnego fragmentu", cut > 300, `${cut}`);
}
{
  // Ostra krawędź na ciemnym tle, model niepewny tuż przy niej: piksel w 100% produkt → alfa 255.
  const W = 40;
  const H = 20;
  const img = rect(solid(W, H, [40, 44, 52, 255]), 15, 0, 40, 20, [205, 98, 38, 255]);
  for (let y = 0; y < H; y++) img.data.set([123, 71, 45, 255], (y * W + 14) * 4); // pół na pół z tłem
  const mask = { data: new Uint8Array(W * H), width: W, height: H };
  const edge = { 13: 60, 14: 150, 15: 180, 16: 200 };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) mask.data[y * W + x] = x >= 17 ? 255 : edge[x] ?? 0;
  const f = mk.firmProductEdge(img, mask, { bgTolerance: 10, fgTolerance: 48, bandPx: 2 });
  check("krawędź: piksele w 100% produkt przy krawędzi → 255", [f.data[10 * W + 15], f.data[10 * W + 16]], [255, 255]);
  check("krawędź: piksel zmieszany z tłem zostaje półprzezroczysty", f.data[10 * W + 14], 150);
  check("krawędź: strona tła nietknięta", [f.data[10 * W + 13], f.data[10 * W + 5]], [60, 0]);
  let lowered = 0;
  for (let p = 0; p < mask.data.length; p++) if (f.data[p] < mask.data[p]) lowered++;
  check("krawędź: nigdy nie obniża alfy", lowered, 0);
}
{
  // Model „zagarnął" 3 px tła — doprecyzowanie kolorem je zdejmuje, produktu nie rusza.
  const img = productOn(PINK);
  const mask = { data: new Uint8Array(600 * 800), width: 600, height: 800 };
  for (let y = 97; y < 703; y++) for (let x = 147; x < 453; x++) mask.data[y * 600 + x] = 255;
  const ref = mk.refineMaskEdges(img, mask, { bgTolerance: 10, fgTolerance: 48 });
  check("doprecyzowanie: obwódka tła zdjęta (1 px od tła)", ref.data[400 * 600 + 147], 0);
  check("doprecyzowanie: rdzeń produktu nietknięty", ref.data[400 * 600 + 300], 255);
  check("doprecyzowanie: krawędź produktu nietknięta", ref.data[400 * 600 + 150], 255);
  let raised = 0;
  for (let p = 0; p < mask.data.length; p++) if (ref.data[p] > mask.data[p]) raised++;
  check("doprecyzowanie: nigdy nie podnosi alfy", raised, 0);
}
{
  const bg = [232, 232, 232];
  checkTrue("cień: ciemniejsza szarość na szarym = cień", mk.shadowLike([170, 170, 170], 0, bg));
  checkTrue("cień: brąz produktu ≠ cień", !mk.shadowLike([91, 42, 31], 0, bg));
  checkTrue("cień: kolor tła ≠ cień (za jasno)", !mk.shadowLike([230, 230, 230], 0, bg));
  checkTrue("cień: prawie czarny ≠ cień", !mk.shadowLike([40, 40, 40], 0, bg));
  checkTrue("cień: przyciemniony róż na różu = cień", mk.shadowLike([196, 174, 183], 0, [245, 218, 229]));
}
{
  // Składowe i sprzątanie
  const m = { data: new Uint8Array(100 * 100), width: 100, height: 100 };
  const fill = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m.data[y * 100 + x] = 255; };
  fill(20, 20, 60, 90); // produkt 40×70
  fill(65, 30, 72, 50); // nakrętka obok (7×20) — poza obrysem
  fill(90, 90, 91, 91); // drobinka 1 px
  const comps = mk.maskComponents(m).components;
  check("składowe: 3 części", comps.length, 3);
  const c1 = mk.cleanMask(m, { dropDetached: false });
  check("sprzątanie: drobinka usunięta, nakrętka zostaje", [c1.kept.length, c1.droppedArea, c1.detachedArea], [2, 1, 0]);
  const c2 = mk.cleanMask(m, { dropDetached: true });
  check("sprzątanie (napis wg modelu): odłączona mała część usunięta", [c2.kept.length, c2.detachedArea], [1, 140]);
  check("obrys maski", mk.maskBBox(c2.mask), { minX: 20, minY: 20, maxX: 59, maxY: 89 });
  const bin = new Uint8Array(25);
  bin[12] = 1;
  check("dylatacja r=1: 9 pikseli", Array.from(mk.dilateBinary(bin, 5, 5, 1)).reduce((a, b) => a + b, 0), 9);
  check("erozja odwraca dylatację pojedynczego bloku", Array.from(mk.erodeBinary(mk.dilateBinary(bin, 5, 5, 1), 5, 5, 1)).reduce((a, b) => a + b, 0), 1);
}

/* =========================================================================
 * KOMPOZYCJA
 * ========================================================================= */
{
  const rules = { fill: 0.85, minSide: 400, maxSide: 2560 };
  const p = cp.planCanvas({ minX: 150, minY: 100, maxX: 449, maxY: 699 }, rules);
  check("płótno: skala 1:1, bok = ceil(600/0,85)", [p.scale, p.side, p.upscaled, p.downscaled], [1, 706, false, false]);
  check("płótno: produkt wyśrodkowany", [p.offsetX, p.offsetY], [203, 53]);
  check("płótno: dłuższy bok produktu ≈ 85%", Math.round((600 / p.side) * 100), 85);
  const small = cp.planCanvas({ minX: 0, minY: 0, maxX: 99, maxY: 199 }, rules);
  check("płótno: mały produkt → powiększony do 400 px", [small.side, small.upscaled, small.productHeight], [400, true, 340]);
  const big = cp.planCanvas({ minX: 0, minY: 0, maxX: 2999, maxY: 2999 }, rules);
  check("płótno: wielki produkt → zmniejszony do 2560", [big.side, big.downscaled, big.productWidth], [2560, true, 2176]);
  checkThrows("płótno: wypełnienie > 1 → wyjątek", () => cp.planCanvas({ minX: 0, minY: 0, maxX: 9, maxY: 9 }, { ...rules, fill: 1.2 }));
}
{
  // Decontaminacja: I = a·P + (1−a)·B → na bieli a·P + (1−a)·255.
  const img = solid(3, 1, [242, 242, 244, 255]);
  const a = 0.4;
  img.data.set([Math.round(a * 91 + (1 - a) * 242), Math.round(a * 42 + (1 - a) * 242), Math.round(a * 31 + (1 - a) * 244), 255], 4);
  const mask = { data: new Uint8Array([0, Math.round(a * 255), 255]), width: 3, height: 1 };
  img.data.set(PRODUCT, 8);
  const out = cp.onWhite(img, mask, 1, { kind: "uniform", rgb: [242, 242, 244] });
  const want = [a * 91 + (1 - a) * 255, a * 42 + (1 - a) * 255, a * 31 + (1 - a) * 255];
  checkTrue("kompozycja: pas krawędzi bez szarej obwódki (±2)", out.every((v, i) => Math.abs(v - want[i]) <= 2), `${out} vs ${want.map(Math.round)}`);
  check("kompozycja: tło → 255", cp.onWhite(img, mask, 0, { kind: "uniform", rgb: [242, 242, 244] }), [255, 255, 255]);
  check("kompozycja: produkt → bez zmian", cp.onWhite(img, mask, 2, { kind: "uniform", rgb: [242, 242, 244] }), [91, 42, 31]);
  const none = cp.onWhite(img, { data: new Uint8Array([0, 128, 255]), width: 3, height: 1 }, 1, { kind: "none" });
  checkTrue("kompozycja: przezroczystość = zwykłe nałożenie na biel", none[0] > 200);
}
{
  // Brak tła w pobliżu (miękka alfa w środku produktu): bez mieszania z bielą (23.10).
  const img = solid(20, 20, [205, 98, 38, 255]);
  const mask = { data: new Uint8Array(400).fill(255), width: 20, height: 20 };
  mask.data[210] = 200;
  check("kompozycja: miękki piksel produktu bez tła w pobliżu → bez zmian", cp.onWhite(img, mask, 210, { kind: "local" }), [205, 98, 38]);
  mask.data[210] = 60;
  const faint = cp.onWhite(img, mask, 210, { kind: "local" });
  checkTrue("kompozycja: piksel po stronie tła bez tła w pobliżu → nadal ku bieli", faint[1] > 200, `${faint}`);
}

/* =========================================================================
 * POTOK + KONTROLA JAKOŚCI
 * ========================================================================= */
function attempt(img, overrides = {}, engine = "fill") {
  const { stats, ctx: c } = ctx(img, overrides);
  const raw = overrides.raw ?? pr.rawMaskFor(engine, img, stats, cfg.FILL_CONFIG, 2);
  return pr.finishAttempt(engine, img, raw, c);
}
{
  const img = productOn(GRAY);
  const a = attempt(img);
  check("potok: szary 242 → kontrola przeszła", [a.qc.passed, a.qc.failures.map((f) => f.code)], [true, []]);
  check("potok: piksele produktu bez zmian (0)", a.qc.metrics.productMaxDiff, 0);
  check("potok: płótno kwadratowe 706 px", [a.canvas.width, a.canvas.height], [706, 706]);
  check("potok: piksel produktu na płótnie = oryginał", px(a.canvas, 353, 353), [91, 42, 31]);
  check("potok: róg płótna biały", px(a.canvas, 0, 0), [255, 255, 255]);
  check("potok: detektor z etapu 1 widzi białe tło", heur.analyzeBackground(a.canvas, HEUR).bgClass, "white");
  check("potok: brak obwódki", a.qc.metrics.haloShare, 0);
}
{
  const a = attempt(productOn(PINK));
  check("potok: róż → przeszło, produkt nietknięty", [a.qc.passed, a.qc.metrics.productMaxDiff], [true, 0]);
}
{
  const a = attempt(productOn([20, 20, 26, 255], [201, 160, 107, 255]));
  check("potok: ciemne tło → przeszło", a.qc.passed, true);
}
{
  // Mały produkt → powiększenie i ostrzeżenie (niska pewność).
  const img = rect(solid(200, 200, GRAY), 80, 40, 120, 160, PRODUCT);
  const a = attempt(img);
  check("potok: mały produkt → powiększony, przeszło z ostrzeżeniem", [a.qc.passed, a.plan.upscaled, a.qc.warnings.some((w) => w.code === "upscaled")], [true, true, true]);
  check("potok: po powiększeniu rdzeń = oryginał przeskalowany tą samą funkcją", a.qc.metrics.productMaxDiff, 0);
}
{
  // Halo: maska z modelu za szeroka na różowym tle i BEZ doprecyzowania → obwódka.
  const img = productOn(PINK);
  const wide = { data: new Uint8Array(600 * 800), width: 600, height: 800 };
  for (let y = 94; y < 706; y++) for (let x = 144; x < 456; x++) wide.data[y * 600 + x] = 255;
  const a = attempt(img, { raw: { mask: wide, bg: { kind: "local" }, enclosedBackgroundPixels: 0 } }, "model");
  check("kontrola: za szeroka maska na różu → obwódka (halo)", a.qc.failures.some((f) => f.code === "halo"), true);
  const refined = pr.modelRawMask(img, Float32Array.from(wide.data, (v) => v / 255), 600, 800, cfg.FILL_CONFIG);
  const b = attempt(img, { raw: refined }, "model");
  check("kontrola: po doprecyzowaniu kolorem obwódka znika", b.qc.failures.map((f) => f.code), []);
}
{
  // 23.10 „nie przejaśniaj tych zdjęć”: model pewny w ok. 62% na większości produktu.
  // Wcześniej ten fragment dostawał 38% bieli (średnio +49 poziomów); teraz piksele bez zmian.
  const img = productOn(GRAY);
  const matte = new Float32Array(600 * 800);
  for (let y = 100; y < 700; y++) {
    for (let x = 150; x < 450; x++) matte[y * 600 + x] = x >= 200 && x < 400 && y >= 150 && y < 300 ? 0.97 : 0.62;
  }
  const a = attempt(img, { raw: pr.modelRawMask(img, matte, 600, 800, cfg.FILL_CONFIG) }, "model");
  check("potok (model niepewny): kontrola przeszła, produkt nietknięty", [a.qc.passed, a.qc.metrics.productMaxDiff], [true, 0]);
  check("potok (model niepewny): niepewna część produktu = oryginał (bez bieli)", px(a.canvas, 353, 453), [91, 42, 31]);
  check("potok (model niepewny): ostrzeżenie do ręcznej oceny", a.qc.warnings.some((w) => w.code === "model_unsure"), true);
  checkTrue("potok (model niepewny): udział niepewnych > 5%", a.qc.metrics.unsureShare > 0.05, `${a.qc.metrics.unsureShare}`);
}
{
  // Model pewny (matowanie 0/1) → bez ostrzeżenia „model niepewny”.
  const img = productOn(PINK);
  const matte = new Float32Array(600 * 800);
  for (let y = 100; y < 700; y++) for (let x = 150; x < 450; x++) matte[y * 600 + x] = 1;
  const a = attempt(img, { raw: pr.modelRawMask(img, matte, 600, 800, cfg.FILL_CONFIG) }, "model");
  check("potok (model pewny): bez ostrzeżenia, udział niepewnych 0", [a.qc.warnings.some((w) => w.code === "model_unsure"), a.qc.metrics.unsureShare], [false, 0]);
  check("potok (silnik bez modelu): udział niepewnych nie dotyczy", attempt(productOn(GRAY)).qc.metrics.unsureShare, null);
}
{
  // Ciemne tło, ostra krawędź, model niepewny tuż przy niej → bez jasnej obwódki.
  const img = productOn([30, 32, 40, 255], [205, 98, 38, 255]);
  const matte = new Float32Array(600 * 800);
  for (let y = 100; y < 700; y++) {
    for (let x = 147; x < 453; x++) {
      const d = Math.min(x - 150, 449 - x); // odległość od krawędzi produktu (ujemna — poza nim)
      matte[y * 600 + x] = d >= 3 ? 0.99 : d >= 0 ? 0.55 + 0.14 * d : Math.max(0, 0.45 + 0.13 * (d + 1));
    }
  }
  const a = attempt(img, { raw: pr.modelRawMask(img, matte, 600, 800, cfg.FILL_CONFIG) }, "model");
  check("potok (ciemne tło): krawędź produktu = oryginał (bez jasnej obwódki)", [px(a.canvas, 203, 400), px(a.canvas, 204, 400)], [[205, 98, 38], [205, 98, 38]]);
  check("potok (ciemne tło): kontrola przeszła", [a.qc.passed, a.qc.metrics.productMaxDiff], [true, 0]);
}
{
  // Ucięcie: maska pomija dolną część produktu (wyraźnie inną niż tło).
  const img = productOn(GRAY);
  const m = { data: new Uint8Array(600 * 800), width: 600, height: 800 };
  for (let y = 100; y < 500; y++) for (let x = 150; x < 450; x++) m.data[y * 600 + x] = 255;
  const a = attempt(img, { raw: { mask: m, bg: { kind: "local" }, enclosedBackgroundPixels: 0 } }, "model");
  check("kontrola: maska ucina produkt → product_cut", a.qc.failures.some((f) => f.code === "product_cut"), true);
}
{
  // Cień przy produkcie: silnik bez modelu zostawia cień → shadow_kept; cień pominięty przez maskę ≠ ucięcie.
  const img = productOn(GRAY);
  rect(img, 150, 700, 450, 760, [170, 170, 171, 255]);
  const a = attempt(img);
  check("kontrola: cień zostawiony przy produkcie → shadow_kept", a.qc.failures.some((f) => f.code === "shadow_kept"), true);
  const m = { data: new Uint8Array(600 * 800), width: 600, height: 800 };
  for (let y = 100; y < 700; y++) for (let x = 150; x < 450; x++) m.data[y * 600 + x] = 255;
  const b = attempt(img, { raw: { mask: m, bg: { kind: "local" }, enclosedBackgroundPixels: 0 } }, "model");
  check("kontrola: cień pominięty przez maskę NIE jest ucięciem", b.qc.failures.map((f) => f.code), []);
}
{
  // Rozdrobnienie: 10 osobnych „produktów".
  const img = solid(800, 800, GRAY);
  for (let k = 0; k < 10; k++) rect(img, 40 + k * 75, 300, 80 + k * 75, 500, PRODUCT);
  const a = attempt(img);
  check("kontrola: 10 części → maska rozdrobniona", a.qc.failures.some((f) => f.code === "mask_fragmented"), true);
}
{
  // Napis wg modelu galerii, którego nie da się oddzielić → wymaga zdjęcia.
  const a = attempt(productOn(GRAY), { overlay: true });
  check("kontrola: napis nieoddzielony → overlay_not_removed", a.qc.failures.some((f) => f.code === "overlay_not_removed"), true);
  check("plan: overlay_not_removed → wymaga zdjęcia", fp.statusFromQc(a.qc, []).status, "NEEDS_PHOTO");
  // Napis obok produktu (osobna mała część) → usunięty, ostrzeżenie.
  const img = productOn(GRAY);
  rect(img, 500, 40, 560, 70, [208, 2, 27, 255]);
  const b = attempt(img, { overlay: true });
  check("kontrola: napis obok produktu usunięty → przeszło z ostrzeżeniem", [b.qc.passed, b.qc.warnings.some((w) => w.code === "removed_elements")], [true, true]);
  check("kontrola: usunięty napis nie trafił na płótno", px(b.canvas, b.canvas.width - 5, 5), [255, 255, 255]);
  // Napis PRZEZ produkt: fragmenty liter poza produktem stykają się z nim → wymaga zdjęcia.
  const across = productOn(GRAY);
  rect(across, 120, 380, 146, 420, [255, 212, 0, 255]); // fragment litery tuż obok produktu
  rect(across, 200, 380, 400, 420, [255, 212, 0, 255]); // reszta napisu na produkcie
  const c = attempt(across, { overlay: true });
  check("kontrola: napis przechodzący przez produkt → overlay_not_removed", c.qc.failures.some((f) => f.code === "overlay_not_removed"), true);
  check("plan: napis przez produkt → wymaga zdjęcia", fp.statusFromQc(c.qc, []).status, "NEEDS_PHOTO");
  const cl = mk.cleanMask({ data: new Uint8Array(100 * 100), width: 100, height: 100 }, { dropDetached: true });
  check("sprzątanie: pusta maska — nic przy produkcie", cl.detachedNearProduct, false);
}
{
  // Pusta maska → brak wyniku, nie „OK".
  const a = attempt(solid(300, 300, GRAY));
  check("potok: brak produktu → nie przeszło, bez płótna", [a.qc.passed, a.canvas], [false, null]);
}
{
  // Wymiary: limit Allegro wyższy niż płótno → błąd „size".
  const a = attempt(productOn(GRAY), { limits: { longerSideMinPx: 2000, maxMegapixels: 26 } });
  check("kontrola: za małe wg zasad → size", a.qc.failures.some((f) => f.code === "size"), true);
}
{
  // Kontrola pliku po kompresji.
  const a = attempt(productOn(GRAY));
  const exact = qc.encodedCheck(a.canvas, a.canvas, a.canvasMask, QC, HEUR);
  check("plik: identyczny z kompozycją → bez błędów", exact.failures, []);
  check("plik: biel 100%", exact.metrics.exactWhiteShare, 1);
  const noisy = { data: Uint8ClampedArray.from(a.canvas.data), width: a.canvas.width, height: a.canvas.height };
  for (let i = 0; i < noisy.data.length; i += 4 * 37) if (noisy.data[i] === 255) noisy.data[i] = 252;
  check("plik: szum w tle → jpeg_background", qc.encodedCheck(noisy, a.canvas, a.canvasMask, QC, HEUR).failures.some((f) => f.code === "jpeg_background"), true);
  const shifted = { data: Uint8ClampedArray.from(a.canvas.data), width: a.canvas.width, height: a.canvas.height };
  for (let p = 0; p < a.canvasMask.data.length; p++) if (a.canvasMask.data[p] === 255) shifted.data[p * 4] += 20;
  check("plik: produkt zmieniony → jpeg_product", qc.encodedCheck(shifted, a.canvas, a.canvasMask, QC, HEUR).failures.some((f) => f.code === "jpeg_product"), true);
  const wrong = qc.encodedCheck(solid(10, 10, WHITE), a.canvas, a.canvasMask, QC, HEUR);
  check("plik: inny rozmiar → błąd, bez metryk", [wrong.failures.length, wrong.metrics], [1, null]);
}
{
  check("silniki: tło jednolite auto → bez modelu, potem model", pr.engineOrder("near_white", "auto", true), ["fill", "model"]);
  check("silniki: bez zgody na model → tylko bez modelu", pr.engineOrder("uniform_color", "auto", false), ["fill"]);
  check("silniki: scena auto → tylko model", pr.engineOrder("mixed", "auto", true), ["model"]);
  check("silniki: scena bez modelu → nic", pr.engineOrder("mixed", "fill", true), []);
  check("silniki: przezroczystość → alfa", pr.engineOrder("transparent", "model", true), ["alpha"]);
  check("silniki: tylko model bez zgody → nic", pr.engineOrder("dark", "model", false), []);
  const ok = attempt(productOn(GRAY));
  const bad = attempt(solid(300, 300, GRAY));
  check("silniki: lepsza próba = ta, która przeszła", pr.betterAttempt(bad, ok) === ok, true);
}

/* =========================================================================
 * ZESTAW PRAWDZIWYCH ZDJĘĆ (128 px) — regresja
 * ========================================================================= */
{
  const M = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "thumbnails", "manifest.json"), "utf8"));
  const load = (name) => {
    const f = M.fixtures.find((x) => x.name === name);
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "fixtures", "thumbnails", `${name}.rgba.gz`)));
    return { data: new Uint8ClampedArray(raw), width: f.width, height: f.height };
  };
  const small = { composition: { minSide: 100 }, limits: { longerSideMinPx: 100, maxMegapixels: 26 } };
  for (const name of ["essence-4-konturowka-szare", "syn-offwhite-245", "syn-lightgray-232", "syn-cream", "syn-pink", "syn-dark", "essence-6-dwie-kredki-roz"]) {
    const a = attempt(load(name), small);
    check(`zestaw: ${name} → bez modelu przechodzi`, [a.qc.passed, a.qc.failures.map((f) => f.code)], [true, []]);
    check(`zestaw: ${name} → produkt nietknięty`, a.qc.metrics.productMaxDiff, 0);
  }
  for (const name of ["syn-scene", "syn-gradient", "essence-2-usta", "loreal-9"]) {
    const img = load(name);
    check(`zestaw: ${name} → tło niejednolite, bez modelu nie próbujemy`, pr.engineOrder(heur.analyzeBackground(img, HEUR).bgClass, "auto", false), []);
  }
  const t = attempt(load("syn-transparent-png"), small, "alpha");
  check("zestaw: PNG z przezroczystością → nałożenie na biel przechodzi", t.qc.passed, true);
  const logo = attempt(load("cloud-6"), small);
  check("zestaw: samo logo na czarnym → maska rozdrobniona (do ręcznej weryfikacji)", logo.qc.failures.some((f) => f.code === "mask_fragmented"), true);
}

/* =========================================================================
 * PLAN POPRAWEK
 * ========================================================================= */
{
  check("ścieżki: zła kolejność → A", fp.fixPathFor("ZLA_KOLEJNOSC"), "A");
  check("ścieżki: do obróbki → B", fp.fixPathFor("DO_OBROBKI"), "B");
  check("ścieżki: brak packshotu → C", fp.fixPathFor("BRAK_PACKSHOTU"), "C");
  check("ścieżki: OK / do oceny → brak", [fp.fixPathFor("OK"), fp.fixPathFor("DO_KLASYFIKACJI"), fp.fixPathFor("NIE_SPRAWDZONO")], [null, null, null]);
  const g = ["usta", "konturowka", "5kredek", "szara", "modelka", "roz"];
  check("A: oferta wzorcowa — konturówka na 1., reszta w tej samej kolejności", fp.planReorder(g, 1), ["konturowka", "usta", "5kredek", "szara", "modelka", "roz"]);
  check("A: kandydat dalej w galerii", fp.planReorder(g, 4), ["modelka", "usta", "konturowka", "5kredek", "szara", "roz"]);
  check("A: kandydat 0 → bez zmian", fp.planReorder(g, 0), g);
  check("A: powtórzone adresy zachowane", fp.planReorder(["a", "b", "a"], 2), ["a", "a", "b"]);
  checkThrows("A: indeks spoza galerii → wyjątek", () => fp.planReorder(g, 6));
  checkThrows("A: indeks ułamkowy → wyjątek", () => fp.planReorder(g, 1.5));
  const ins = fp.planInsertNew(["a", "b"], { newImage: fp.NEW_IMAGE, originalIndex: 1, catalogCount: 3, maxImages: 16 });
  check("B: miejsce w galerii → nowa na 1., oryginał zostaje (P-4)", ins, { ok: true, order: [fp.NEW_IMAGE, "a", "b"], replaced: null });
  const full = Array.from({ length: 13 }, (_, i) => `z${i}`);
  const rep = fp.planInsertNew(full, { newImage: fp.NEW_IMAGE, originalIndex: 4, catalogCount: 3, maxImages: 16 });
  check("B: pełna galeria → nowa zastępuje swój oryginał (11.8-1 A)", [rep.ok, rep.order.length, rep.order[0], rep.replaced, rep.order.includes("z4")], [true, 13, fp.NEW_IMAGE, "z4", false]);
  check("C: pełna galeria → decyzja człowieka", fp.planInsertNew(full, { newImage: "kat", originalIndex: null, catalogCount: 3, maxImages: 16 }).ok, false);
  const W = (type, extra = {}) => ({ url: type, bg: extra.bg ?? "white", ai: { type, background: "white", has_text_or_logo_overlay: !!extra.overlay, shows_offered_product: true, multiple: !!extra.multiple, confidence: 0.9 } });
  check("C: packshot na białym → użyj", fp.chooseCatalogImage([W("swatch"), W("packshot")], false), { kind: "use", index: 1 });
  check("C: packshot na szarym → obróbka", fp.chooseCatalogImage([W("swatch"), W("packshot", { bg: "near_white" })], false), { kind: "process", index: 1 });
  check("C: packshot z napisem → nie bierzemy", fp.chooseCatalogImage([W("packshot", { bg: "near_white", overlay: true })], false).kind, "none");
  check("C: same próbki i aranżacje → wymaga zdjęcia", fp.chooseCatalogImage([W("swatch"), W("lifestyle")], false).kind, "none");
  check("C: modelka Z produktem na białym → dozwolona (zasada Allegro, poza Erotyką)", fp.chooseCatalogImage([W("swatch"), W("model")], false).kind, "use");
  check("C: modelka w Erotyce → odpada", fp.chooseCatalogImage([W("model")], true).kind, "none");
  check("C: Erotyka — kilka ujęć odpada", fp.chooseCatalogImage([W("packshot", { multiple: true })], true).kind, "none");
  check("C: brak zdjęć", fp.chooseCatalogImage([], false).kind, "none");
  check("status: błędy → do ręcznej weryfikacji", fp.statusFromQc({ failures: [{ code: "halo", message: "x" }], warnings: [] }, []).status, "REVIEW");
  check("status: błąd tylko po kompresji → do ręcznej weryfikacji", fp.statusFromQc({ failures: [], warnings: [] }, [{ code: "jpeg_background", message: "x" }]).status, "REVIEW");
  check("status: same ostrzeżenia → gotowe, niska pewność", fp.statusFromQc({ failures: [], warnings: [{ code: "upscaled", message: "x" }] }, []), { status: "READY", lowConfidence: true, reasons: ["x"] });
}

/* =========================================================================
 * RAPORT (etap 2)
 * ========================================================================= */
{
  const IMGS = ["usta", "konturowka", "kredki", "szara"].map((n) => `https://a.allegroimg.com/original/aa/${n}`);
  const code = (c) => c;
  const offer = (codes, bgs, extra = {}) => ({
    key: "k:1",
    accountId: "k",
    accountLabel: "Konto",
    offerId: "18982111806",
    title: "ESSENCE Poutline 04 Cocoa",
    thumbUrl: IMGS[0],
    categoryId: "1",
    gallery: {
      images: IMGS.slice(0, codes.length).map((url, i) => ({ url, bg: bgs[i], code: code(codes[i]), phash: `p${i}` })),
      catalogImages: extra.catalogImages ?? [],
      usesCatalogImages: false,
      erotica: false,
      productId: null,
      ean: null,
    },
    classified: true,
  });
  // Oferta wzorcowa: usta (swatch) na 1., konturówka na białym na 2. → A.
  const o = offer(["S S 0 0 0 9", "P W 0 1 0 9", "L C 0 0 1 9", "P W 0 1 0 9"], ["mixed", "white", "uniform_color", "near_white"]);
  const fpth = rp.fixPathOf(o);
  check("raport: oferta wzorcowa → ścieżka A", fpth.path, "A");
  const fixA = rp.reorderFix(o, fpth.decision);
  check("raport A: gotowe, konturówka na 1.", [fixA.status, fixA.order[0], fixA.order[1], fixA.newImage], ["READY", IMGS[1], IMGS[0], IMGS[1]]);
  o.fix = fixA;
  check("raport: po przygotowaniu → kategoria „gotowe do akceptacji”", rp.offerBucket(o).bucket, "FIX_READY");
  check("raport: przygotowana oferta nie czeka na ocenę galerii", rp.needsClassification(o, true), false);
  check("raport: etykieta kategorii", rp.BUCKET_LABEL.FIX_READY, "gotowe do akceptacji");
  check("raport: wiersz eksportu ma tyle kolumn co nagłówek", rp.reportRow(o).length, rp.REPORT_HEADERS.length);
  check("raport: eksport — status poprawki", rp.reportRow(o)[rp.REPORT_HEADERS.indexOf("Poprawka — status")], "gotowe do akceptacji");

  // B: packshot tylko na szarym → obróbka; wynik z QC → gotowe; pełna galeria → zastąpienie.
  const ob = offer(["S S 0 0 0 9", "P W 0 1 0 9"], ["mixed", "near_white"]);
  const pb = rp.fixPathOf(ob);
  check("raport: packshot na szarym → ścieżka B, kandydat 2", [pb.path, pb.decision.candidateIndex], ["B", 1]);
  const processed = {
    previewUrl: "blob:x",
    sourceUrl: IMGS[1],
    width: 1177,
    height: 1177,
    bytes: 36000,
    engine: "fill",
    tried: ["fill"],
    qc: { passed: true, failures: [], warnings: [] },
    encodedFailures: [],
    ms: 200,
    fromCache: false,
  };
  const fixB = rp.processedFix(ob, "B", 1, processed, { maxImages: 16, candidateHasOverlay: false });
  check("raport B: gotowe, nowa na 1., oryginał zostaje", [fixB.status, fixB.order, fixB.replaced], ["READY", [fp.NEW_IMAGE, IMGS[0], IMGS[1]], null]);
  // 03.12.2026: mały podgląd do kart (pełny plik zostaje do publikacji); bez niego — pole nieobecne.
  const fixBsmall = rp.processedFix(ob, "B", 1, { ...processed, smallUrl: "blob:maly" }, { maxImages: 16, candidateHasOverlay: false });
  check("raport B: mały podgląd obok pełnego pliku", [fixBsmall.processed.previewUrl, fixBsmall.processed.smallUrl], ["blob:x", "blob:maly"]);
  check("raport B: bez małego podglądu — brak pola", "smallUrl" in fixB.processed, false);
  const fixBfull = rp.processedFix(ob, "B", 1, processed, { maxImages: 2, candidateHasOverlay: false });
  check("raport B: pełna galeria → zastępuje oryginał", [fixBfull.status, fixBfull.order, fixBfull.replaced], ["READY", [fp.NEW_IMAGE, IMGS[0]], IMGS[1]]);
  const fixBovl = rp.processedFix(ob, "B", 1, processed, { maxImages: 16, candidateHasOverlay: true });
  check("raport B: napis wg modelu → niska pewność", [fixBovl.status, fixBovl.lowConfidence], ["READY", true]);
  const fixBbad = rp.processedFix(ob, "B", 1, { ...processed, qc: { passed: false, failures: [{ code: "halo", message: "obwódka" }], warnings: [] } }, { maxImages: 16, candidateHasOverlay: false });
  check("raport B: kontrola nie przeszła → do ręcznej weryfikacji", [fixBbad.status, fixBbad.processed.qcPassed], ["REVIEW", false]);
  ob.fix = fixBbad;
  check("raport: kategoria „do ręcznej weryfikacji”", rp.offerBucket(ob).bucket, "FIX_REVIEW");

  // C: karta produktu
  const oc = offer(["S S 0 0 0 9", "M S 0 1 0 9"], ["mixed", "mixed"]);
  check("raport: same próbki i modelka → ścieżka C", rp.fixPathOf(oc).path, "C");
  const cat = (status, images = [], extra = {}) => ({ status, source: "gtin", productId: "prod-1", productName: "Produkt", images, candidates: extra.candidates ?? [], message: "m", classified: extra.classified });
  oc.fix = { ...rp.failedFix("C", "x"), status: "PENDING", catalog: cat("ambiguous", [], { candidates: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }) };
  check("raport C: kilka produktów pod EAN → wymaga decyzji", rp.catalogStep(oc, 16).fix.status, "NEEDS_DECISION");
  oc.fix.catalog = cat("not_found");
  check("raport C: brak produktu → wymaga zdjęcia", rp.catalogStep(oc, 16).fix.status, "NEEDS_PHOTO");
  oc.fix.catalog = cat("no_permission");
  check("raport C: brak uprawnień → błąd (do ponowienia)", rp.catalogStep(oc, 16).fix.status, "FAILED");
  const K = "https://a.allegroimg.com/original/kk/karta";
  oc.fix.catalog = cat("found", [{ url: K, bg: undefined }]);
  check("raport C: piksele w toku → czekaj", rp.catalogStep(oc, 16).kind, "wait");
  oc.fix.catalog.images[0].bg = "white";
  oc.fix.catalog.images[0].phash = "ff";
  check("raport C: czeka na ocenę modelem", [rp.catalogStep(oc, 16).kind, rp.needsCatalogClassification(oc)], ["wait", true]);
  oc.fix.catalog.images[0].code = "P W 0 1 0 9";
  oc.fix.catalog.classified = true;
  const st = rp.catalogStep(oc, 16);
  check("raport C: packshot na białym z karty → gotowe, istniejący adres na 1.", [st.fix.status, st.fix.newImage, st.fix.order[0]], ["READY", K, K]);
  oc.fix.catalog.images[0].bg = "near_white";
  check("raport C: packshot z karty na szarym → obróbka", rp.catalogStep(oc, 16), { kind: "process", url: K });
  oc.fix.catalog.images[0].code = "S S 0 0 0 9";
  check("raport C: karta bez packshotu → wymaga zdjęcia", rp.catalogStep(oc, 16).fix.status, "NEEDS_PHOTO");

  // Fale oceny kart produktu: kopia z tym samym zdjęciem karty i tytułem → druga fala.
  const c1 = { ...offer(["S S 0 0 0 9"], ["mixed"]), key: "a:1", fix: { catalog: { images: [{ url: K, phash: "abc" }] } } };
  const c2 = { ...offer(["S S 0 0 0 9"], ["mixed"]), key: "b:1", fix: { catalog: { images: [{ url: K + "2", phash: "abc" }] } } };
  const waves = rp.planClassifyWaves([c1, c2], (x) => x.fix.catalog.images);
  check("raport: fale oceny kart — kopia w kolejnej fali (cache zamiast płacić 2×)", waves.map((w) => w.length), [1, 1]);
}

/* =========================================================================
 * MODEL SEGMENTACJI — opis i zgodność wersji
 * ========================================================================= */
{
  const spec = sg.SEGMENTATION_MODEL;
  checkTrue("model: adres przypięty do commita (40 znaków hex)", /\/resolve\/[0-9a-f]{40}\//.test(spec.url), spec.url);
  checkTrue("model: SHA-256 (64 znaki hex)", /^[0-9a-f]{64}$/.test(spec.sha256));
  check("model: licencja Apache-2.0", spec.license, "Apache-2.0");
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  check("ORT: wersja w kodzie = wersja przypięta w package.json", sg.ORT_VERSION, pkg.dependencies["onnxruntime-web"]);
  const ortPkg = path.join(__dirname, "..", "node_modules", "onnxruntime-web");
  if (fs.existsSync(ortPkg)) {
    check("ORT: wersja w kodzie = zainstalowana", sg.ORT_VERSION, JSON.parse(fs.readFileSync(path.join(ortPkg, "package.json"), "utf8")).version);
    check("ORT: rozmiar silnika WASM (do komunikatu o pobraniu)", sg.ORT_WASM_BYTES, fs.statSync(path.join(ortPkg, "dist", "ort-wasm-simd-threaded.asyncify.wasm")).size);
  }
  check("ORT: adres modułu na naszej domenie", sg.ORT_MODULE_URL, `/ort/${sg.ORT_VERSION}/ort.webgpu.bundle.min.mjs`);
  const s = { ...spec, inputSize: 2 };
  const t = sg.modelInputFromRgba(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]), s);
  check("model: wejście NCHW, odjęta średnia", Array.from(t.slice(0, 4)).map((v) => Math.round(v * 1000) / 1000), [0.515, -0.485, -0.485, 0.515]);
  checkThrows("model: za mało pikseli → wyjątek", () => sg.modelInputFromRgba(new Uint8Array(4), s));
  check("model: min–max", Array.from(sg.normalizeMatte([2, 4, 6], spec)), [0, 0.5, 1]);
  check("model: płaskie wyjście = brak produktu", Array.from(sg.normalizeMatte([3, 3], spec)), [0, 0]);
  check("model: skrót SHA-256 hex", sg.hexDigest(new Uint8Array([0, 15, 255]).buffer), "000fff");
}

/* ========================================================================= */
console.log(`thumbnail-fix: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
