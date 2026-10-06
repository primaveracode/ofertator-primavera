/**
 * Pomiar klasyfikacji galerii „Poprawy miniatur” na ŻYWYM modelu: Haiku 4.5 vs Sonnet 5
 * na 7 publicznych galeriach (43 zdjęcia z tests/fixtures/thumbnails), z ręcznymi etykietami.
 * Wynik z 2026-10-06: docs/THUMBNAIL_FIX.md 10.4 (koszt pomiaru ~$0,07).
 *
 * 💰 KOSZTUJE (kilka centów) — uruchamiaj tylko za zgodą użytkownika.
 * Klucz: ANTHROPIC_API_KEY z .env.local (NIE wypisywany). Magazyn: katalog tymczasowy,
 * Redis odcięty (puste UPSTASH_*). Ponowne uruchomienie z REUSE_DIR=<katalog z poprzedniego
 * przebiegu> czyta oceny z cache — za darmo, te same wyniki.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json
 *   node scripts/thumbnails/measure-models.js > wynik.txt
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
if (!keyLine) throw new Error("Brak ANTHROPIC_API_KEY w .env.local");
process.env.ANTHROPIC_API_KEY = keyLine.slice("ANTHROPIC_API_KEY=".length).trim().replace(/^"|"$/g, "");
process.env.UPSTASH_REDIS_REST_URL = "";
process.env.UPSTASH_REDIS_REST_TOKEN = "";
const tmp = process.env.REUSE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "thumb-measure-"));
process.chdir(tmp);

const cls = require(path.join(OUT, "lib", "thumbnail-classify.js"));
const ct = require(path.join(OUT, "lib", "thumbnail-contract.js"));
const vd = require(path.join(OUT, "lib", "thumbnail-verdict.js"));
const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "tests/fixtures/thumbnails/manifest.json"), "utf8"));
const byName = new Map(manifest.fixtures.map((f) => [f.name, f]));

// Etykiety człowieka: [nazwa, dopuszczalne TYPY, PRODUKT z oferty (1/0/?), NAKŁADKA (0/1)].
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

async function run(model) {
  let cost = 0, requests = 0, inTok = 0, outTok = 0;
  let typeOk = 0, typeAll = 0, overlayOk = 0, showsOk = 0, failed = 0;
  const wrong = [];
  const perGallery = [];
  for (const g of G) {
    const urls = g.imgs.map(([n]) => byName.get(n).url);
    const res = await cls.classifyGallery({ title: g.title, images: urls.map((url) => ({ url, phash: null })), model, apiKey: process.env.ANTHROPIC_API_KEY });
    cost += res.costUsd; requests += res.usage.requests; inTok += res.usage.uncachedInputTokens; outTok += res.usage.outputTokens;
    const signals = [];
    res.images.forEach((im, i) => {
      const [name, eType, eShows, eOverlay] = g.imgs[i];
      signals.push({ name, url: im.url, bg: byName.get(name).expected, ai: im.ai });
      if (!im.ai) { failed++; wrong.push(`${name}: BRAK OCENY (${im.error})`); return; }
      const code = ct.encodeImageClass(im.ai);
      const [t, , ov, shows] = code.split(" ");
      typeAll++;
      if (ok(eType, t)) typeOk++; else wrong.push(`${name}: typ ${t} (oczek. ${eType}) "${code}"`);
      if (ok(eOverlay, ov)) overlayOk++; else wrong.push(`${name}: nakładka ${ov} (oczek. ${eOverlay}) "${code}"`);
      if (ok(eShows, shows)) showsOk++; else wrong.push(`${name}: produkt ${shows} (oczek. ${eShows}) "${code}"`);
    });
    perGallery.push(signals);
  }
  const decide = (sig) => vd.decideOffer(sig.map((s) => ({ url: s.url, bg: s.bg, ai: s.ai })), { erotica: false });
  const ess = perGallery[0];
  const cl = perGallery[4];
  const di = perGallery[6];
  const scen = {
    "kolejność ze stron (7 ofert)": perGallery.map((g) => decide(g).state).join(", "),
    "wzorzec — usta na 1.": decide([ess[1], ess[0], ess[2], ess[3], ess[4], ess[5]]),
    "wzorzec — tylko szara konturówka": decide([ess[1], ess[3], ess[4]]),
    "Cloudtopia — kolaż na 1.": decide([cl[2], ...cl.filter((_, i) => i !== 2)]),
    "Dior — kolaż + szary packshot": decide([di[3], di[2]]),
    "bez packshotu": decide([ess[1], ess[4], perGallery[5][2]]),
  };
  console.log(`\n===== ${model} =====`);
  console.log(`wywołań ${requests}, tokeny we ${inTok}, wy ${outTok}, koszt $${cost.toFixed(4)} ($${(cost / 43 * 1000).toFixed(2)}/1000 zdjęć)`);
  console.log(`typ ${typeOk}/${typeAll}, nakładka ${overlayOk}/${typeAll}, produkt ${showsOk}/${typeAll}, bez oceny ${failed}`);
  for (const [k, v] of Object.entries(scen)) {
    console.log(`${k}: ${typeof v === "string" ? v : `${v.state} kandydat ${v.candidateIndex !== null ? v.candidateIndex + 1 : "-"}`}`);
  }
  for (const w of wrong) console.log("  ✗ " + w);
  return cost;
}

(async () => {
  const log = console.log;
  let total = 0;
  for (const model of ["claude-haiku-4-5-20251001", "claude-sonnet-5"]) total += await run(model);
  log(`\nŁĄCZNY KOSZT: $${total.toFixed(4)}  (cache ocen: ${tmp})`);
})().catch((e) => { console.error(e); process.exit(1); });
