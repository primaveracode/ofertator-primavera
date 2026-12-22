#!/usr/bin/env node
/**
 * `npm test` — wszystkie testy projektu bez frameworka (pakiet P6, 21.10).
 *
 * Dwie kompilacje (czysta logika: tests/tsconfig.json; warstwa serwerowa na
 * atrapach: tests/tsconfig.server.json), potem każdy plik testów osobnym
 * procesem Node. To JEDYNA lista plików testów — nowy plik dopisz tutaj.
 * `dedup-regression` musi przejść BEZ `--update`.
 *
 * Opcje: `--pure` / `--server` uruchamiają tylko jedną grupę.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PURE_TESTS = [
  "description-logic",
  "dedup-logic",
  "dedup-suggest",
  "dedup-ai",
  "dedup-candidates",
  "content-blocks",
  "image-cost",
  "image-dimensions",
  "image-ruleset",
  "image-infographic",
  "image-restore-plan",
  "catalog-locked-images",
  "cleanup-description",
  "allegro-thumbnail",
  "thumbnail-logic",
  "thumbnail-fix",
  "changelog",
  "ean-index",
  "ean-search",
  "ean-photo-plan",
  "ean-photo-publish",
  "thumbnail-publish",
  "export-cleanup",
  "write-reports",
  "publication-outcome",
  "republish-offers",
  "anthropic-key-check",
  "audit-a1",
  "audit-0608-b",
  "audit-0608-c",
  "collect-offer-ids",
];

export const SERVER_TESTS = [
  "dedup-end",
  "blocks-gallery",
  "blocks-apply",
  "description-restore-blocks",
  "audit-partia4",
  "audit-partia5",
  "audit-partia6",
  "dedup-set-consent",
  "infographic-analysis",
  "analyze-exclusion",
  "cleanup-remove",
  "thumbnail-routes",
  "optimize-route",
  "dedup-regression",
  "ean-index-sync",
  "ean-index-search",
  "ean-photo-prepare",
  "ean-photo-apply",
  "speedup",
  "storage-cache",
  "storage-local-file",
  "descriptions-write",
  "title-save",
  "stock-restore",
  "copy-offers",
  "copy-verify",
  "auth-login",
  "security-b",
  "republish-search",
  "dedup-fetch",
  "audit-d",
  "audit-e",
  "audit-f",
  "token-refresh-lock",
  "dedup-ai-routes",
  "audit-0608-d",
  "publication-verify",
];

function run(cmd, args) {
  // Powłoka tylko dla `npx` (na Windowsie to plik .cmd); `node` wołamy wprost —
  // jego ścieżka bywa ze spacją („Program Files”).
  const shell = cmd === "npx" && process.platform === "win32";
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", shell });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function lastLine(text) {
  return text.trim().split(/\r?\n/).filter((l) => !l.includes("UWAGA: API Allegro podstawione")).pop() ?? "";
}

function group(tsconfig, files) {
  const c = run("npx", ["tsc", "-p", tsconfig]);
  if (c.code !== 0) {
    console.error(`KOMPILACJA ${tsconfig}: BŁĄD\n${c.out}`);
    return false;
  }
  let ok = true;
  for (const f of files) {
    const r = run(process.execPath, [path.join("tests", `${f}.test.js`)]);
    console.log(`${r.code === 0 ? "✓" : "✗"} ${f} — ${lastLine(r.stdout)}`);
    if (r.code !== 0) {
      ok = false;
      console.error(r.out.split(/\r?\n/).filter((l) => /NIE PRZESZ|Error|assert/i.test(l)).slice(0, 20).join("\n"));
    }
  }
  return ok;
}

const only = process.argv.slice(2);
let ok = true;
if (!only.includes("--server")) ok = group("tests/tsconfig.json", PURE_TESTS) && ok;
if (!only.includes("--pure")) ok = group("tests/tsconfig.server.json", SERVER_TESTS) && ok;
console.log(ok ? "\nWSZYSTKIE TESTY PRZESZŁY" : "\nSĄ NIEUDANE TESTY");
process.exit(ok ? 0 : 1);
