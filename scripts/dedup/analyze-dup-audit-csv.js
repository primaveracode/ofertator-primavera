// Analiza eksportu „Duble na wszystkich kontach" (CSV ; z BOM). Uruchomienie: node analyze-csv.js <plik.csv>
const fs = require("fs");
const text = fs.readFileSync(process.argv[2], "utf8").replace(/^﻿/, "");

function parseCsv(s) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ";") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const [header, ...data] = parseCsv(text).filter((r) => r.length > 1);
const H = Object.fromEntries(header.map((h, i) => [h, i]));
const recs = data.map((r) => ({
  kind: r[H["Rodzaj"]], basis: r[H["Podstawa"]], acc: r[H["Konto"]], ean: r[H["EAN"]], id: r[H["ID oferty"]],
  title: r[H["Tytuł"]], status: r[H["Status (indeks)"]], created: r[H["Utworzona"]], sig: r[H["Sygnatura"]],
  gap: r[H["Najkrótszy odstęp w grupie (min)"]], reason: r[H["Uzasadnienie"]],
}));

// Grupy = kolejne wiersze z tymi samymi polami grupy.
const groups = [];
for (const r of recs) {
  const key = [r.kind, r.basis, r.acc, r.ean, r.gap, r.reason].join("|");
  const last = groups[groups.length - 1];
  if (last && last.key === key) last.offers.push(r);
  else groups.push({ key, kind: r.kind, basis: r.basis, acc: r.acc, ean: r.ean, offers: [r] });
}

const BUCKETS = [
  ["< 10 s", 10e3], ["10–60 s", 60e3], ["1–10 min", 600e3], ["10–60 min", 3600e3], ["1–24 h", 86400e3],
  ["1–7 dni", 7 * 86400e3], ["7–30 dni", 30 * 86400e3], ["30–180 dni", 180 * 86400e3], ["> 180 dni", Infinity],
];
const bucketOf = (ms) => (ms == null ? "brak dat" : BUCKETS.find(([, max]) => ms < max)[0]);

const out = { wiersze: recs.length, grupy: groups.length, rodzaje: {}, };
const stats = {};
const pairSig = {};
const monthNewest = {};
const hourNewest = {};
const titleSame = { tak: 0, nie: 0 };
const sample = { szybkie: [], sygnaturaTaSama: [] };
for (const g of groups) {
  out.rodzaje[g.kind] = (out.rodzaje[g.kind] ?? 0) + 1;
  const dated = g.offers.filter((o) => o.created && Number.isFinite(Date.parse(o.created))).map((o) => ({ ...o, t: Date.parse(o.created) })).sort((a, b) => a.t - b.t);
  let min = null;
  for (let i = 1; i < dated.length; i++) min = Math.min(min ?? Infinity, dated[i].t - dated[i - 1].t);
  const b = bucketOf(dated.length >= 2 ? min : null);
  const s = (stats[g.kind] ??= {});
  s[b] = (s[b] ?? 0) + 1;
  if (g.kind !== "twardy" || dated.length < 2) continue;
  const newest = dated[dated.length - 1], oldest = dated[0];
  const k = `starsza ${oldest.sig ? "z" : "bez"} sygn. → nowsza ${newest.sig ? "z" : "bez"} sygn.`;
  pairSig[k] = (pairSig[k] ?? 0) + 1;
  if (newest.sig && oldest.sig && newest.sig.replace(/\s/g, "").toLowerCase() === oldest.sig.replace(/\s/g, "").toLowerCase()) {
    pairSig["  w tym ta sama sygnatura"] = (pairSig["  w tym ta sama sygnatura"] ?? 0) + 1;
    if (sample.sygnaturaTaSama.length < 5) sample.sygnaturaTaSama.push(`${g.acc} ${oldest.id}/${newest.id} ${oldest.sig}`);
  }
  const m = newest.created.slice(0, 7);
  monthNewest[m] = (monthNewest[m] ?? 0) + 1;
  const h = new Date(newest.t).toLocaleString("pl-PL", { hour: "2-digit", hour12: false, timeZone: "Europe/Warsaw" });
  hourNewest[h] = (hourNewest[h] ?? 0) + 1;
  if (newest.title.trim().toLowerCase() === oldest.title.trim().toLowerCase()) titleSame.tak++; else titleSame.nie++;
  if (min < 600e3 && sample.szybkie.length < 8) sample.szybkie.push(`${g.acc} ${dated.map((o) => `${o.id}@${o.created}${o.sig ? "/" + o.sig : ""}`).join(" ")}`);
}
const order = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
console.log(JSON.stringify({ ...out, odstepy: stats, sygnatury: pairSig, tytulIdentyczny: titleSame, miesiacNowszej: order(monthNewest), godzinaNowszej: order(hourNewest), probki: sample }, null, 1));

// Per konto: odstępy twardych
const perAcc = {};
for (const g of groups.filter((x) => x.kind === "twardy")) {
  const d = g.offers.map((o) => Date.parse(o.created)).filter(Number.isFinite).sort((a, b) => a - b);
  let min = null;
  for (let i = 1; i < d.length; i++) min = Math.min(min ?? Infinity, d[i] - d[i - 1]);
  const b = bucketOf(d.length >= 2 ? min : null);
  (perAcc[g.acc] ??= {})[b] = (perAcc[g.acc][b] ?? 0) + 1;
}
console.log(JSON.stringify(perAcc, null, 1));
