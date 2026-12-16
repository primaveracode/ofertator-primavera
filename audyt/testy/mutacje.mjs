#!/usr/bin/env node
/**
 * Faza 4 audytu: celowe usterki. Działa WYŁĄCZNIE na kopii plików podanej jako
 * pierwszy argument (np. kopia z `git archive` w scratchpadzie) — nigdy na repo.
 * Każda usterka: podmiana tekstu (sprawdzana liczba trafień), `node scripts/run-tests.mjs`
 * (cały zestaw albo grupa), zapis wyniku, przywrócenie pliku z kopii w pamięci.
 *
 * Użycie: node mutacje.mjs <katalog-kopii> <plik-wyniku.json> [id,id,...]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(process.argv[2] ?? "");
const outFile = path.resolve(process.argv[3] ?? "mutacje-wynik.json");
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
if (!fs.existsSync(path.join(root, "scripts", "run-tests.mjs"))) throw new Error("to nie jest kopia projektu: " + root);
if (fs.existsSync(path.join(root, ".git"))) throw new Error("odmawiam: katalog ma .git — mutacje tylko na kopii bez repo");

const DRY = (file, expr = "body?.dryRun !== false") => ({ file, find: expr, repl: expr.replace("!== false", "=== true"), count: 1 });

/** id, opis, podmiany, grupa testów ("" = całość) */
const MUTATIONS = [
  { id: "M1-copy", desc: "dryRun === true w /api/allegro/copy", subs: [DRY("app/api/allegro/copy/route.ts")], group: "--server" },
  { id: "M1-publication", desc: "dryRun === true w /api/allegro/publication", subs: [DRY("app/api/allegro/publication/route.ts")], group: "--server" },
  { id: "M1-save", desc: "dryRun === true w /api/allegro/save", subs: [DRY("app/api/allegro/save/route.ts")], group: "--server" },
  { id: "M1-blocks-apply", desc: "dryRun === true w /api/blocks/apply", subs: [DRY("app/api/blocks/apply/route.ts")], group: "--server" },
  { id: "M1-blocks-remove", desc: "dryRun === true w /api/blocks/remove", subs: [DRY("app/api/blocks/remove/route.ts")], group: "--server" },
  { id: "M1-blocks-update", desc: "dryRun === true w /api/blocks/update", subs: [DRY("app/api/blocks/update/route.ts")], group: "--server" },
  { id: "M1-cleanup-backups", desc: "dryRun === true w /api/cleanup/backups", subs: [DRY("app/api/cleanup/backups/route.ts")], group: "--server" },
  { id: "M1-cleanup-remove", desc: "dryRun === true w /api/cleanup/remove", subs: [DRY("app/api/cleanup/remove/route.ts")], group: "--server" },
  { id: "M1-dedup-end", desc: "dryRun === true w /api/dedup/end", subs: [DRY("app/api/dedup/end/route.ts", "const dryRun = body.dryRun !== false")], group: "--server" },
  { id: "M1-dedup-restore", desc: "dryRun === true w /api/dedup/restore", subs: [DRY("app/api/dedup/restore/route.ts")], group: "--server" },
  { id: "M1-desc-apply", desc: "dryRun === true w /api/descriptions/apply", subs: [DRY("app/api/descriptions/apply/route.ts")], group: "--server" },
  { id: "M1-desc-restore", desc: "dryRun === true w /api/descriptions/restore", subs: [DRY("app/api/descriptions/restore/route.ts")], group: "--server" },
  { id: "M1-ean-apply", desc: "dryRun === true w /api/ean-photos/apply", subs: [DRY("app/api/ean-photos/apply/route.ts")], group: "--server" },
  { id: "M1-ean-undo", desc: "dryRun === true w /api/ean-photos/undo", subs: [DRY("app/api/ean-photos/undo/route.ts")], group: "--server" },
  {
    id: "M2", desc: "brak odczytu kontrolnego po END = CLOSE_CONFIRMED (classifyCloseOutcome)",
    subs: [{ file: "lib/publication-outcome.ts", find: /(if \(verification\.ended === null\) \{\s*return \{\s*state: )"VERIFICATION_PENDING"/, repl: '$1"CLOSE_CONFIRMED"', count: 2 }], group: "",
  },
  {
    id: "M3", desc: "5xx na PUT polecenia publikacji = przyjęte (runOfferCommand)",
    subs: [{ file: "lib/allegro.ts", find: "if (!putRes.ok) {", repl: "if (!putRes.ok && putRes.status < 500) {", count: 1 }], group: "",
  },
  {
    id: "M3b", desc: "5xx / brak odpowiedzi na PUT polecenia publikacji liczone wprost jako sukces (runOfferCommand)",
    subs: [{ file: "lib/allegro.ts", find: /(if \(unknown\) \{[\s\S]*?)pending \+= batch\.length;/, repl: "$1success += batch.length;", count: 1 }], group: "",
  },
  {
    id: "M4-publication", desc: "usunięty pułap ofert w /api/allegro/publication",
    subs: [{ file: "app/api/allegro/publication/route.ts", find: "if (offerIds.length > MAX_OFFERS_PER_REQUEST) {", repl: "if (false) {", count: 1 }], group: "",
  },
  {
    id: "M4-dedup-end", desc: "usunięty pułap ofert w /api/dedup/end",
    subs: [{ file: "app/api/dedup/end/route.ts", find: "if (uniqueIds.size > DEDUP_MAX_PER_RUN) {", repl: "if (false) {", count: 1 }], group: "",
  },
  {
    id: "M4-dedup-oba", desc: "usunięty pułap ofert w 06: trasa /api/dedup/end i oba sprawdzenia w lib/dedup-apply",
    subs: [
      { file: "app/api/dedup/end/route.ts", find: "if (uniqueIds.size > DEDUP_MAX_PER_RUN) {", repl: "if (false) {", count: 1 },
      { file: "lib/dedup-apply.ts", find: "if (ids.length > DEDUP_MAX_PER_RUN) {", repl: "if (false) {", count: 2 },
    ], group: "",
  },
  {
    id: "M4-copy", desc: "usunięty pułap ofert w /api/allegro/copy",
    subs: [{ file: "app/api/allegro/copy/route.ts", find: "if (offerIds.length > COPY_MAX_OFFERS_PER_REQUEST) {", repl: "if (false) {", count: 1 }], group: "",
  },
  {
    id: "M5", desc: "limit tytułu 75 → 80 (lib/title.ts)",
    subs: [{ file: "lib/title.ts", find: "export const TITLE_MAX_LENGTH = 75;", repl: "export const TITLE_MAX_LENGTH = 80;", count: 1 }], group: "",
  },
  {
    id: "M6", desc: "wyłączona ochrona zestawów w 06 (dedup-apply)",
    subs: [{ file: "lib/dedup-apply.ts", find: 'r.kind === "ZESTAW" && !allowUnsure', repl: "false", count: 2 }], group: "",
  },
  {
    id: "M7", desc: "usunięty zakaz NIVEA w /api/cleanup/analyze",
    subs: [{ file: "app/api/cleanup/analyze/route.ts", find: "const exclusion = analysisExclusionFor(info.name);", repl: "const exclusion = null as ReturnType<typeof analysisExclusionFor>;", count: 1 }], group: "",
  },
  {
    id: "M8", desc: "cron bez sprawdzenia CRON_SECRET",
    subs: [
      { file: "app/api/cron/ean-index/route.ts", find: "if (!secret) {", repl: "if (false) {", count: 1 },
      { file: "app/api/cron/ean-index/route.ts", find: "if (!timingSafeEqual(", repl: "if (false && !timingSafeEqual(", count: 1 },
    ], group: "",
  },
];

function countMatches(text, find) {
  if (typeof find === "string") return text.split(find).length - 1;
  const g = new RegExp(find.source, find.flags.includes("g") ? find.flags : find.flags + "g");
  return (text.match(g) ?? []).length;
}

function applySub(text, s) {
  if (typeof s.find === "string") return text.split(s.find).join(s.repl);
  return text.replace(new RegExp(s.find.source, s.find.flags.includes("g") ? s.find.flags : s.find.flags + "g"), s.repl);
}

if (process.env.AUDYT_TYLKO_SPRAWDZ) {
  for (const m of MUTATIONS) for (const s of m.subs) {
    const n = countMatches(fs.readFileSync(path.join(root, s.file), "utf8"), s.find);
    console.log(`${n === s.count ? "ok " : "ZLE"} ${m.id} ${s.file} ${n}/${s.count}`);
  }
  process.exit(0);
}

const results = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : [];
for (const m of MUTATIONS) {
  if (only && !only.has(m.id)) continue;
  if (results.some((r) => r.id === m.id)) continue;
  const originals = new Map();
  let applied = true;
  for (const s of m.subs) {
    const p = path.join(root, s.file);
    const cur = originals.get(p) ?? fs.readFileSync(p, "utf8");
    if (!originals.has(p)) originals.set(p, cur);
    const n = countMatches(fs.readFileSync(p, "utf8"), s.find);
    if (n !== s.count) { applied = false; console.error(`${m.id}: ${s.file} trafień ${n}, oczekiwano ${s.count}`); break; }
    fs.writeFileSync(p, applySub(fs.readFileSync(p, "utf8"), s));
  }
  let rec;
  if (!applied) {
    rec = { id: m.id, desc: m.desc, status: "NIE ZASTOSOWANO" };
  } else {
    const t0 = Date.now();
    const args = [path.join("scripts", "run-tests.mjs"), ...(m.group ? [m.group] : [])];
    const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const failedFiles = out.split(/\r?\n/).filter((l) => l.startsWith("✗")).map((l) => l.replace(/ — .*/, "").slice(2));
    const compileError = /KOMPILACJA .*BŁĄD/.test(out);
    rec = {
      id: m.id, desc: m.desc, group: m.group || "całość", exit: r.status,
      wynik: r.status === 0 ? "ZIELONY (dziura w testach)" : compileError ? "CZERWONY — ale przez błąd kompilacji" : "CZERWONY (złapane)",
      failedFiles, sekundy: Math.round((Date.now() - t0) / 1000),
      fragment: compileError ? out.slice(0, 1500) : out.split(/\r?\n/).filter((l) => /✗|NIE PRZESZ|AssertionError|assert/i.test(l)).slice(0, 12).join("\n"),
    };
  }
  for (const [p, txt] of originals) fs.writeFileSync(p, txt);
  // Kontrola przywrócenia
  for (const [p, txt] of originals) if (fs.readFileSync(p, "utf8") !== txt) throw new Error("NIE PRZYWRÓCONO " + p);
  results.push(rec);
  fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`${rec.id}: ${rec.wynik ?? rec.status} ${rec.failedFiles ? "[" + rec.failedFiles.join(", ") + "]" : ""} ${rec.sekundy ?? ""}s`);
}
console.log("KONIEC");
