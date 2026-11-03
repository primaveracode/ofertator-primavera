// 💰 PŁATNE (Haiku 5.5 ~$0,0004, Sonnet 5.5 ~$0,008 za przebieg). Uruchomienie: npx tsc -p tests/tsconfig.server.json && node scripts/thumbnails/measure-case-eveline.js "$PWD" claude-haiku-5-5
// Pomiar 03.11.2026: galeria oferty 18979934061 (Eveline gąbka) przez prawdziwy classifyGallery + decideOffer.
// Klucz z .env.local (nie wypisywany). Cache w pustym katalogu tymczasowym (każde uruchomienie = świeże oceny).
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const REPO = process.argv[2];
const MODEL = process.argv[3];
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
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "eveline-")));
fs.mkdirSync(".data", { recursive: true });

const cls = require(path.join(OUT, "lib/thumbnail-classify.js"));
const ct = require(path.join(OUT, "lib/thumbnail-contract.js"));
const vd = require(path.join(OUT, "lib/thumbnail-verdict.js"));

const title = "EVELINE COSMETICS Better Than Perfect gąbka do makijażu";
const paths = [
  "115c0a/23b966b54c719c9931ffcf024486", "112239/47db8817495fac99f94bd0f5f54d", "11c030/50cf6553410ab85808f450e69368",
  "11260d/4b67631b4add9437e7eced8aed44", "116d35/cd33855c4f33b8dad2890c8c9d34", "1104ff/93fc52aa4d90baef360070794574",
];
// Piksele z przeglądarki (sito 08): 1–5 fioletowe tło, 6 białe.
const bgs = ["uniform_color", "uniform_color", "uniform_color", "uniform_color", "mixed", "white"];
(async () => {
  const res = await cls.classifyGallery({
    title,
    images: paths.map((p) => ({ url: `https://a.allegroimg.com/original/${p}`, phash: null })),
    model: MODEL,
    apiKey: process.env.ANTHROPIC_API_KEY,
  });
  const codes = res.images.map((im) => (im.ai ? ct.encodeImageClass(im.ai) : `BRAK(${im.error})`));
  const d = vd.decideOffer(
    res.images.map((im, i) => ({ url: im.url, bg: bgs[i], ai: im.ai })),
    { erotica: false },
  );
  console.log(JSON.stringify({ model: MODEL, codes, verdict: d.state, candidate: d.candidateIndex, low: d.lowConfidence, reasons: d.reasons, costUsd: Number(res.costUsd.toFixed(5)) }));
})();
