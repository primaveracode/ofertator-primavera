/**
 * Pomiar modeli na PRAWDZIWYM kodzie aplikacji (skompilowanym do tests/out-server) — użyty 08.10.2026
 * przy przejściu na Claude Haiku 5.5 (wyniki: CLAUDE.md, blok „2026-10-08 — modele”).
 *
 * 💰 PŁATNE (grosze: Haiku 5.5 ~$0,003 za przebieg miniatur, Sonnet 5 ~$0,05) — tylko za zgodą użytkownika.
 * Klucz: ANTHROPIC_API_KEY z .env.local (NIE wypisywany). Redis odcięty, magazyn w pustym katalogu
 * tymczasowym — `chdir` PRZED `require`, inaczej oceny lądują w .data/ repo i kolejny przebieg bierze je
 * z cache (koszt $0, fałszywy wynik).
 *
 * Uruchomienie (każdy przebieg w osobnym procesie):
 *   npx tsc -p tests/tsconfig.server.json
 *   TASK=thumbs|infographic|titles|desc MODEL=claude-haiku-5-5 node scripts/thumbnails/measure-models-5-5.js
 * thumbs — 43 zdjęcia z ręcznymi etykietami (typ / nakładka / produkt);
 * infographic — te same zdjęcia w trybie „tylko infografiki”, nakładka 0/1 jako wzorzec;
 * titles — 15 tytułów z promptem SEO aplikacji (długość w nawiasie, liczba zapytań = poprawki strażnika);
 * desc — jeden opis przez kontrakt JSON edycji opisów AI.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const REPO = path.join(__dirname, "..", "..");
const OUT = path.join(REPO, "tests", "out-server");
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  return orig.call(this, req.startsWith("@/") ? path.join(OUT, req.slice(2)) : req, ...rest);
};
const envText = fs.readFileSync(path.join(REPO, ".env.local"), "utf8");
const keyLine = envText.split(/\r?\n/).find((l) => l.startsWith("ANTHROPIC_API_KEY="));
process.env.ANTHROPIC_API_KEY = keyLine.slice("ANTHROPIC_API_KEY=".length).trim().replace(/^"|"$/g, "");
process.env.UPSTASH_REDIS_REST_URL = "";
process.env.UPSTASH_REDIS_REST_TOKEN = "";
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), `m2-${process.env.TASK}-`)));
fs.mkdirSync(".data", { recursive: true });

const TASK = process.env.TASK;
const MODEL = process.env.MODEL;
const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "tests/fixtures/thumbnails/manifest.json"), "utf8"));
const byName = new Map(manifest.fixtures.map((f) => [f.name, f]));

// Etykiety człowieka z scripts/thumbnails/measure-models.js: [nazwa, TYPY, PRODUKT, NAKŁADKA].
const G = [
  { title: "ESSENCE Poutline Soft Glide Lip Pencil miękka konturówka do ust 04 Cocoa", imgs: [
    ["essence-1-konturowka", "P", 1, 0], ["essence-2-usta", "S", 0, 0], ["essence-3-piec-kredek-roz", "L|P", 1, 0],
    ["essence-4-konturowka-szare", "P", 1, 0], ["essence-5-modelka", "M", "0|?", 0], ["essence-6-dwie-kredki-roz", "L|P", 1, 0]] },
  { title: "MAYBELLINE SUPERSTAY VINYL INK POMADKA 130", imgs: [
    ["vinyl-1", "P", 1, 0], ["vinyl-2", "S|M|X", "0|?", 1], ["vinyl-3", "P", 1, 0], ["vinyl-4", "S|M|X", "0|?", 1],
    ["vinyl-5", "P|I|X|O", 1, 1], ["vinyl-6", "P", 1, 0], ["vinyl-7", "S", "0|?", 0], ["vinyl-8", "P|L", 1, 0]] },
  { title: "GOLDEN ROSE Matte Lipstick Crayon POMADKA W KREDCE Nr 10", imgs: [["crayon-1", "P", 1, 0]] },
  { title: "Max Factor Colour Elixir Pomadka - 050 PINK BRANDY 4g", imgs: [["maxfactor-1", "P", 1, 0], ["maxfactor-2", "P", 1, 0]] },
  { title: "Maybelline Cloudtopia 08 Enchanted Mauve Róż do Policzków i Pomadka do Ust", imgs: [
    ["cloud-1", "P", 1, 0], ["cloud-2", "P", 1, 0], ["cloud-3", "M|I|X", "0|?|1", 1], ["cloud-4", "M|L", "1|?", 0],
    ["cloud-5", "M|X", "0|?", "0|1"], ["cloud-6", "X", "0|?", "0|1"], ["cloud-7", "P|O", 1, 0], ["cloud-8", "P|O", 1, 0],
    ["cloud-9", "P", 1, 0], ["cloud-10", "S", "0|?", 0], ["cloud-11", "P", 1, 0], ["cloud-12", "I|S|X", "0|?", 1]] },
  { title: "L'Oreal Paris Color Riche Free the Nudes Pomadka 4.7g -Nr 550", imgs: [
    ["loreal-1", "P", 1, 0], ["loreal-2", "I|L", "1|?|0", 1], ["loreal-3", "S|I|X", "0|?", "0|1"], ["loreal-4", "S|I|X", "0|?", "0|1"],
    ["loreal-5", "S|I|X", "0|?", "0|1"], ["loreal-6", "S|I|X", "0|?", "0|1"], ["loreal-7", "S|I|X", "0|?", "0|1"],
    ["loreal-8", "P", 1, 0], ["loreal-9", "L", "1|?|0", 0], ["loreal-10", "P", 1, 0]] },
  { title: "Dior Addict Lip Maximizer Błyszczyk do ust 001 Pink 6 ml", imgs: [
    ["dior-1", "P", 1, 0], ["dior-2", "P|L", 1, 0], ["dior-3", "P", 1, 0], ["dior-4", "S|M|X", "0|?|1", "0|1"]] },
];
const ok = (expected, got) => String(expected).split("|").includes(String(got));

// Przechwycenie logu zużycia (koszt liczony przez aplikację z `usage`).
let cost = 0;
const log = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && a[0].includes("zużycie tokenów") && a[1]) cost += Number(a[1].costUsd ?? 0);
};
const out = (...a) => log(...a);

async function thumbs() {
  const cls = require(path.join(OUT, "lib", "thumbnail-classify.js"));
  const ct = require(path.join(OUT, "lib", "thumbnail-contract.js"));
  let typeOk = 0, ovOk = 0, showsOk = 0, n = 0, failed = 0;
  const wrong = [];
  for (const g of G) {
    const res = await cls.classifyGallery({ title: g.title, images: g.imgs.map(([nm]) => ({ url: byName.get(nm).url, phash: null })), model: MODEL, apiKey: process.env.ANTHROPIC_API_KEY });
    res.images.forEach((im, i) => {
      const [name, eT, eS, eO] = g.imgs[i];
      if (!im.ai) { failed++; wrong.push(`${name}: BRAK (${im.error})`); return; }
      const [t, , ov, sh] = ct.encodeImageClass(im.ai).split(" ");
      n++;
      if (ok(eT, t)) typeOk++; else wrong.push(`${name}: typ ${t}`);
      if (ok(eO, ov)) ovOk++; else wrong.push(`${name}: nakładka ${ov}`);
      if (ok(eS, sh)) showsOk++; else wrong.push(`${name}: produkt ${sh}`);
    });
  }
  out(`MINIATURY ${MODEL}: typ ${typeOk}/43, nakładka ${ovOk}/43, produkt ${showsOk}/43, bez oceny ${failed}, koszt $${cost.toFixed(4)}`);
  out("  " + wrong.join(" · "));
}

async function infographic() {
  const ia = require(path.join(OUT, "lib", "image-analysis.js"));
  let tp = 0, fp = 0, fn = 0, tn = 0, unc = 0, amb = 0, failed = 0;
  const wrong = [];
  for (const g of G) {
    const urls = g.imgs.map(([nm]) => byName.get(nm).url);
    const r = await ia.analyzeOfferImages(urls, { sensitivity: "medium", criteria: { infographic: true, marketingOverlay: true, sellerBranding: true, contactData: true, logistics: true, watermark: true, collage: true, mainPhotoRules: true, prohibited: true }, skipFirstImage: false, mode: "infographic", model: MODEL });
    r.images.forEach((im, i) => {
      const [name, , , eO] = g.imgs[i];
      const v = im.verdict;
      if (v === "ANALYSIS_FAILED" || v === "IMAGE_UNAVAILABLE") { failed++; return; }
      if (v === "UNCERTAIN") { unc++; wrong.push(`${name}: N`); return; }
      const flagged = v === "VIOLATION";
      if (String(eO) !== "0" && String(eO) !== "1") { amb++; return; }
      const exp = String(eO) === "1";
      if (flagged && exp) tp++; else if (flagged && !exp) { fp++; wrong.push(`${name}: fałszywy alarm`); }
      else if (!flagged && exp) { fn++; wrong.push(`${name}: przeoczony`); } else tn++;
    });
  }
  out(`INFOGRAFIKI ${MODEL}: trafione ${tp}, przeoczone ${fn}, fałszywe alarmy ${fp}, czyste OK ${tn}, niepewne ${unc}, niejednoznaczne etykiety ${amb}, bez oceny ${failed}, koszt $${cost.toFixed(4)}`);
  out("  " + wrong.join(" · "));
}

async function titles() {
  const an = require(path.join(OUT, "lib", "anthropic.js"));
  const { DEFAULT_SYSTEM_PROMPT } = require(path.join(OUT, "lib", "prompt.js"));
  const list = [
    ...G.map((g) => g.title),
    "NIVEA Soft krem nawilżający do twarzy i ciała 200 ml",
    "Satisfyer Pro 2 Generation 3 masażer łechtaczki bezdotykowy ładowany",
    "Lancome La Vie Est Belle woda perfumowana 50ml EDP damska oryginał",
    "CeraVe krem nawilżający do skóry suchej i bardzo suchej 454g",
    "La Roche-Posay Effaclar Duo+ krem przeciw niedoskonałościom 40 ml",
    "Garnier Fructis szampon do włosów Grow Strong 400ml",
    "Eveline Cosmetics serum do twarzy z witaminą C 30 ml",
    "OPI Nail Lacquer lakier do paznokci Big Apple Red 15 ml",
  ];
  let req = 0;
  const realF = global.fetch;
  global.fetch = (u, i) => { if (String(u).includes("anthropic.com/v1/messages")) req++; return realF(u, i); };
  const t0 = Date.now();
  for (const t of list) {
    const r = await an.optimizeTitle({ title: t, model: MODEL, systemPrompt: DEFAULT_SYSTEM_PROMPT });
    out(`  [${[...r].length}] ${r}`);
  }
  out(`TYTUŁY ${MODEL}: ${list.length} tytułów, ${req} zapytań, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

async function desc() {
  const da = require(path.join(OUT, "lib", "description-ai.js"));
  const description = { sections: [
    { items: [{ type: "TEXT", content: "<h1>MAYBELLINE SuperStay Vinyl Ink 130</h1><p>Pomadka w plynie o winylowym wykonczeniu. trzyma sie do 16 godzin!!</p>" }] },
    { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/original/11256f/a32913e1409bbc1502cc947c321a/x" }, { type: "TEXT", content: "<ul><li>intensywny kolor</li><li>nie odbija sie na kubku</li><li>pojemnosc 4,2 ml</li></ul>" }] },
  ] };
  const r = await da.editDescriptionWithAi({ description, offerName: "MAYBELLINE SuperStay Vinyl Ink 130", instruction: "Popraw polskie znaki i literówki, nie zmieniaj faktów ani liczb.", model: MODEL, protectedPhrases: ["MAYBELLINE", "SuperStay Vinyl Ink", "130"] });
  out(`OPIS ${MODEL}: zmienione elementy ${r.changedItems}, tokeny we/wy ${r.inputTokens}/${r.outputTokens}, ostrzeżenia ${r.warnings.length}`);
  for (const s of r.description.sections) for (const it of s.items) if (it.type === "TEXT") out("  " + it.content);
}

({ thumbs, infographic, titles, desc })[TASK]().catch((e) => { out("BŁĄD", TASK, MODEL, e?.message ?? e); process.exitCode = 1; });
