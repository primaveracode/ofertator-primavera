const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "..", "..", "tests", "out-server");
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...rest) { return orig.call(this, r.startsWith("@/") ? path.join(OUT, r.slice(2)) : r, ...rest); };
const { generateAccount, productOfferPayload } = require("../../tests/helpers/dedup-perf-data");
const { offerToDedupInput } = require(path.join(OUT, "lib/dedup-fetch.js"));
const detect = require(path.join(OUT, "lib/dedup-detect.js"));
const ms = (f) => { const t = process.hrtime.bigint(); const r = f(); return [Number(process.hrtime.bigint() - t) / 1e6, r]; };
const fresh = (n) => generateAccount(n).map((o) => offerToDedupInput(productOfferPayload(o), { includeDescription: true }));
for (const n of [100, 1000, 5000, 10000]) {
  ms(() => detect.buildDedupReport(fresh(n))); // rozgrzewka JIT na INNYCH obiektach
  const inputs = fresh(n);
  // „Zimny" raport: oferty, których logika jeszcze nie widziała.
  const [cold, rep] = ms(() => detect.buildDedupReport(inputs));
  // Przebudowa po zmianie progu podobieństwa (te same oferty, inny próg).
  const [warm] = ms(() => detect.buildDedupReport(inputs, { ...detect.DEFAULT_DEDUP_CONFIG, titleSimilarityThreshold: 0.85 }));
  // Realny skan: porcje po 200 NOWYCH ofert, raport po każdej porcji (jak w UI).
  const scanInputs = fresh(n);
  let cumulative = 0, rebuilds = 0, worst = 0;
  for (let k = 200; k < scanInputs.length + 200; k += 200) {
    const [t] = ms(() => detect.buildDedupReport(scanInputs.slice(0, k)));
    cumulative += t; worst = Math.max(worst, t); rebuilds++;
  }
  const descKB = inputs.reduce((s, i) => s + (i.descriptionText?.length ?? 0), 0) / 1024;
  console.log(JSON.stringify({ n, groups: rep.groups.length, coldBuildMs: +cold.toFixed(1), thresholdChangeMs: +warm.toFixed(1), rebuildsDuringScan: rebuilds, scanCumulativeMs: +cumulative.toFixed(0), scanWorstRebuildMs: +worst.toFixed(0), descriptionTextMB: +(descKB / 1024).toFixed(1) }));
}
