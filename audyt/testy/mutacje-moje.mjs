#!/usr/bin/env node
/**
 * Czy testy z audyt/testy/audyt-trasy.test.js łapią usterki, które przeżyły `npm test`?
 * Działa na KOPII (bez .git). Wzorzec = lista czerwonych przypadków na kodzie niezmienionym;
 * usterka „złapana”, gdy pojawi się NOWY czerwony przypadek.
 * Użycie: node mutacje-moje.mjs <kopia> <wynik.json> id,id,...
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const ids = new Set(process.argv[4].split(","));
if (fs.existsSync(path.join(root, ".git"))) throw new Error("odmawiam: .git w katalogu");
const here = path.dirname(fileURLToPath(import.meta.url));
fs.mkdirSync(path.join(root, "audyt", "testy"), { recursive: true });
for (const f of ["audyt-trasy.test.js", "tsconfig.audyt.json"]) fs.copyFileSync(path.join(here, f), path.join(root, "audyt", "testy", f));

const src = fs.readFileSync(path.join(here, "mutacje.mjs"), "utf8");
const MUT = (await import("data:text/javascript," + encodeURIComponent(src.replace(/^#!.*\n/, "").replace(/const root[\s\S]*?const DRY/, "const DRY").replace(/function countMatches[\s\S]*$/, "export default MUTATIONS;")))).default;

const sh = (cmd) => spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8", maxBuffer: 64 << 20 });
function run() {
  const c1 = sh("npx tsc -p tests/tsconfig.server.json && npx tsc -p audyt/testy/tsconfig.audyt.json");
  if (c1.status !== 0) return { compile: false, fails: [], out: (c1.stdout + c1.stderr).slice(0, 800) };
  const r = sh(`"${process.execPath}" audyt/testy/audyt-trasy.test.js`);
  return { compile: true, fails: (r.stdout ?? "").split(/\r?\n/).filter((l) => l.startsWith("  FAIL")).map((l) => l.slice(7)) };
}
const results = [];
const base = run();
results.push({ id: "WZORZEC", fails: base.fails });
console.log("wzorzec:", base.fails.length, "czerwonych");
for (const m of MUT.filter((x) => ids.has(x.id))) {
  const orig = new Map();
  for (const s of m.subs) {
    const p = path.join(root, s.file);
    if (!orig.has(p)) orig.set(p, fs.readFileSync(p, "utf8"));
    const t = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, typeof s.find === "string" ? t.split(s.find).join(s.repl) : t.replace(new RegExp(s.find.source, "g"), s.repl));
  }
  const r = run();
  for (const [p, t] of orig) fs.writeFileSync(p, t);
  const nowe = r.fails.filter((f) => !base.fails.includes(f));
  results.push({ id: m.id, desc: m.desc, compile: r.compile, zlapane: nowe.length > 0, nowe });
  console.log(`${m.id}: ${nowe.length ? "ZŁAPANE" : "NIE"} ${nowe.join(" | ").slice(0, 300)}`);
  fs.writeFileSync(out, JSON.stringify(results, null, 2));
}
console.log("KONIEC");
