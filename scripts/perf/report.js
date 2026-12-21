/**
 * Tabela wyników (mediana z przebiegów) z oznaczeniem przekroczeń budżetu (zlecenie 15.12.2026 §3).
 *   node scripts/perf/report.js <etykieta> [--md]
 * Budżety: reakcja i najdłuższe zadanie ≤ 100 ms (mocny) / ≤ 200 ms (słaby), przewijanie bez klatki > 100/200 ms,
 * po 5 wyjściach sterta i DOM ±10 % względem pierwszego powrotu.
 */
const fs = require("fs");
const path = require("path");
const label = process.argv[2] || "base";
const DIR = path.join(__dirname, "results", label);
const BUDGET = { strong: 100, weak: 200 };
const files = fs.readdirSync(DIR).filter((f) => /^[a-z]+-(strong|weak)-\d+\.json$/.test(f));
const ORDER = ["titles", "descriptions", "blocks", "cleanup", "thumbs", "thumbmodel", "ean", "copy", "disable", "dup", "republish", "session"];
const NAMES = { titles: "01 Tytuły", copy: "02 Kopiowanie", disable: "03 Wyłączanie", cleanup: "04 Zaśmiecone", descriptions: "05 Opisy", dup: "06 Duplikaty", blocks: "07 Akapity", thumbs: "08 Miniatury (skan)", thumbmodel: "08 Miniatury (model 32 zdj.)", ean: "09 Zdjęcia po EAN", republish: "10 Wznawianie", session: "Długa sesja" };
const rows = files
  .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")))
  .sort((a, b) => ORDER.indexOf(a.tool) - ORDER.indexOf(b.tool) || a.profile.localeCompare(b.profile) || a.size - b.size);

const flag = (v, lim) => (v == null ? "—" : v > lim ? `**${v}** ✗` : String(v));
const max = (...xs) => Math.max(...xs.filter((x) => typeof x === "number"), 0);
const out = [];
out.push("| Narzędzie | Profil | Ofert | n | Główna operacja s | Najdł. zadanie ms | Zadań >50 | TBT ms | Najdł. klatka ms | Maks. reakcja ms | Przewijanie: klatka ms | Sterta start/szczyt/po wyjściach MB | DOM po/5 cykli | Karta szczyt / koniec MB | API żądań / MB |");
out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const m = r.median || {};
  const lim = BUDGET[r.profile];
  const main = m.main || m.ai || m.process || m.index || m.white || {};
  const steps = Object.values(m).filter((v) => v && typeof v === "object" && ("interactionMs" in v || "maxInteractionMs" in v));
  const react = max(...steps.map((s) => s.interactionMs ?? s.maxInteractionMs), ...(m.cycles || []).filter(Boolean).map((c) => c.switchInteractionMs));
  const longest = max(...Object.values(m).filter((v) => v && typeof v === "object" && "longestTaskMs" in v && !("scrolledPx" in v)).map((s) => s.longestTaskMs));
  const cyc = (m.cycles || []).filter((c) => c && c.heapMB != null);
  const heapPeak = max(...Object.values(m).filter((v) => v && v.peakProcMB).map((v) => v.peakProcMB.heapPeakMB));
  const procPeak = max(...Object.values(m).filter((v) => v && v.peakProcMB).map((v) => v.peakProcMB.total));
  const procEnd = (m.cycles || []).find((c) => c && c.procMB)?.procMB?.total ?? m.afterIdle65s?.procMB?.total ?? m.afterMain?.procMB?.total;
  const heapCyc = cyc.length ? `${cyc[0].heapMB}→${cyc[cyc.length - 1].heapMB}` : "—";
  const domCyc = cyc.length ? `${m.afterMain?.domNodes ?? "—"} / ${cyc[0].domNodes}→${cyc[cyc.length - 1].domNodes}` : "—";
  const cycOk = cyc.length && cyc[cyc.length - 1].heapMB <= cyc[0].heapMB * 1.1 && cyc[cyc.length - 1].domNodes <= cyc[0].domNodes * 1.1;
  out.push(
    `| ${NAMES[r.tool] || r.tool} | ${r.profile === "strong" ? "mocny" : "słaby"} | ${r.size} | ${r.runs.length} | ${main.ms != null ? (main.ms / 1000).toFixed(1) : "—"} | ${flag(longest, lim)} | ${main.longTasks ?? "—"} | ${main.tbtMs ?? "—"} | ${flag(main.maxFrameMs, lim)} | ${flag(react, lim)} | ${flag(m.scroll?.maxFrameMs, lim)} | ${m.start?.heapMB ?? "—"} / ${heapPeak || "—"} / ${heapCyc}${cyc.length && !cycOk ? " ✗" : ""} | ${domCyc} | ${procPeak || "—"} / ${procEnd ?? "—"} | ${m.net?.apiReq ?? "—"} / ${m.net ? (m.net.apiBytes / 1048576).toFixed(1) : "—"} |`,
  );
}
console.log(out.join("\n"));
if (process.argv.includes("--steps")) {
  // Reakcja (Event Timing) i najdłuższe zadanie każdego kroku — skąd przekroczenie.
  for (const r of rows) {
    const m = r.median || {};
    const parts = [];
    for (const [k, v] of Object.entries(m)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      const i = v.interactionMs ?? v.maxInteractionMs;
      if (i == null && v.longestTaskMs == null) continue;
      parts.push(`${k}: ${i ?? "—"}/${v.longestTaskMs ?? "—"}`);
    }
    const cyc = (m.cycles || []).filter((c) => c && c.switchInteractionMs != null);
    if (cyc.length) parts.push(`powrót: ${cyc.map((c) => c.switchInteractionMs).join(",")}`);
    console.log(`${NAMES[r.tool] || r.tool} ${r.profile} ${r.size}: ${parts.join(" · ")}`);
  }
}
