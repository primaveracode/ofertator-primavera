/**
 * Porównanie dwóch etykiet: node scripts/perf/compare.js <przed> <po>
 * Na każdy krok: reakcja / najdłuższe zadanie — wszystkie przebiegi i mediana; pamięć karty, sterta; skróty eksportów (muszą być równe).
 */
const fs = require("fs");
const path = require("path");
const [A, B] = process.argv.slice(2);
const dir = (l) => path.join(__dirname, "results", l);
const med = (xs) => {
  const a = xs.filter((x) => typeof x === "number").sort((p, q) => p - q);
  return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
};
const read = (l, f) => JSON.parse(fs.readFileSync(path.join(dir(l), f), "utf8")).runs;
for (const f of fs.readdirSync(dir(A)).filter((x) => /-(strong|weak)-\d+\.json$/.test(x) && fs.existsSync(path.join(dir(B), x)))) {
  const ra = read(A, f);
  const rb = read(B, f);
  console.log(`\n## ${f} (n ${ra.length} / ${rb.length})`);
  const line = (name, get) => {
    const a = ra.map(get);
    const b = rb.map(get);
    const ma = med(a);
    const mb = med(b);
    if (ma == null || mb == null) return;
    const d = ma ? Math.round(((mb - ma) / ma) * 100) : 0;
    console.log(`${name.padEnd(26)} ${String(ma).padStart(7)} → ${String(mb).padStart(7)}  ${d > 0 ? "+" : ""}${d} %   [${a.join(", ")}] → [${b.join(", ")}]`);
  };
  const cyc = (r) => (r.cycles || []).filter((c) => c && c.heapMB != null);
  for (const k of Object.keys(ra[0]).filter((x) => ra[0][x] && typeof ra[0][x] === "object" && !Array.isArray(ra[0][x]))) {
    line(`${k}: reakcja ms`, (r) => r[k]?.interactionMs ?? r[k]?.maxInteractionMs);
    line(`${k}: zadanie ms`, (r) => r[k]?.longestTaskMs);
    if (ra[0][k].procMB) line(`${k}: karta MB`, (r) => r[k]?.procMB?.total);
    if (ra[0][k].peakProcMB) line(`${k}: szczyt karty MB`, (r) => r[k]?.peakProcMB?.total);
    if (/main|ai|process|white|index/.test(k)) line(`${k}: czas s`, (r) => (r[k]?.ms ? Math.round(r[k].ms / 100) / 10 : null));
    const sha = (rs) => [...new Set(rs.map((r) => r[k]?.sha256).filter(Boolean))].join(",");
    if (sha(ra)) console.log(`${(k + ": plik").padEnd(26)} ${sha(ra) === sha(rb) ? "identyczny" : "RÓŻNY"} ${sha(ra)} / ${sha(rb)}`);
  }
  line("powrót: reakcja ms", (r) => med(cyc(r).map((c) => c.switchInteractionMs)));
  line("powrót: zadanie ms", (r) => med(cyc(r).map((c) => c.switchLongestTaskMs)));
  line("powrót: pełna lista ms", (r) => med(cyc(r).map((c) => c.fullMs)));
  line("po 5 wyjściach: sterta MB", (r) => cyc(r).at(-1)?.heapMB);
  line("po 5 wyjściach: DOM", (r) => cyc(r).at(-1)?.domNodes);
}
