// Podgląd wyniku: node scripts/perf/show.js <plik.json> [przebieg]
const r = require(require("path").resolve(process.argv[2]));
const run = process.argv[3] ? r.runs[Number(process.argv[3]) - 1] : r.median;
console.log(JSON.stringify(run, (k, v) => (k === "apiByPath" || k === "perPath" ? undefined : v)));
