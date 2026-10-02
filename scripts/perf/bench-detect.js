const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "..", "..", "tests", "out-server");
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...rest) { return orig.call(this, r.startsWith("@/") ? path.join(OUT, r.slice(2)) : r, ...rest); };
const { generateAccount, productOfferPayload } = require("../../tests/helpers/dedup-perf-data");
const { offerToDedupInput } = require(path.join(OUT, "lib/dedup-fetch.js"));
const detect = require(path.join(OUT, "lib/dedup-detect.js"));
const ms = (f) => { const t = process.hrtime.bigint(); const r = f(); return [Number(process.hrtime.bigint() - t) / 1e6, r]; };
for (const n of [100, 1000, 5000, 10000]) {
  const inputs = generateAccount(n).map((o) => offerToDedupInput(productOfferPayload(o), { includeDescription: true }));
  ms(() => detect.buildDedupReport(inputs)); // rozgrzewka JIT
  const [one, rep] = ms(() => detect.buildDedupReport(inputs));
  // Tak jak robi to UI podczas skanu: raport od zera po KAŻDEJ porcji 200 ofert.
  let cumulative = 0, rebuilds = 0;
  for (let k = 200; k < inputs.length + 200; k += 200) { cumulative += ms(() => detect.buildDedupReport(inputs.slice(0, k)))[0]; rebuilds++; }
  // Rozbicie: sygnały zestawu vs podobieństwo tytułów (tylko oferty w grupach).
  const inGroups = rep.groups.flatMap((g) => g.offers.map((o) => inputs.find((i) => i.id === o.offerId)));
  const [sig] = ms(() => inGroups.forEach((o) => detect.detectSetSignals(o)));
  const [sim] = ms(() => rep.groups.forEach((g) => g.offers.forEach((a) => g.offers.forEach((b) => a !== b && detect.titleSimilarity(a.name, b.name)))));
  const descKB = inputs.reduce((s, i) => s + (i.descriptionText?.length ?? 0), 0) / 1024;
  console.log(JSON.stringify({ n, groups: rep.groups.length, inGroups: inGroups.length, oneBuildMs: +one.toFixed(1), rebuildsDuringScan: rebuilds, cumulativeMs: +cumulative.toFixed(0), setSignalsMs: +sig.toFixed(1), titleSimMs: +sim.toFixed(1), descriptionTextMB: +(descKB / 1024).toFixed(1) }));
}
