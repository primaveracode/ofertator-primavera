// Buduje harness porównania silników tła („Poprawa miniatur", etap 2) do katalogu roboczego.
// Używa TYCH SAMYCH modułów co aplikacja (lib/thumbnail-*.ts) — wynik mierzy kod produkcyjny.
//
// Uruchomienie (szczegóły: README.md obok):
//   ESBUILD=<katalog>/node_modules/esbuild/lib/main.js node scripts/thumbnails/compare-engines/build.mjs <katalog-roboczy>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(here, "..", "..", "..");
const work = path.resolve(process.argv[2] || ".");
if (!process.env.ESBUILD) {
  console.error("Ustaw ESBUILD=<ścieżka do esbuild/lib/main.js> (esbuild instalowany poza repo).");
  process.exit(1);
}
const esbuild = await import(pathToFileURL(process.env.ESBUILD).href);

fs.mkdirSync(work, { recursive: true });
await esbuild.build({
  entryPoints: [path.join(here, "harness.mts")],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: path.join(work, "harness-bundle.mjs"),
  nodePaths: [path.join(REPO, "node_modules")],
  plugins: [
    {
      name: "alias",
      setup(b) {
        b.onResolve({ filter: /^@\// }, (args) => {
          const base = path.join(REPO, args.path.slice(2));
          for (const ext of [".ts", ".tsx", ".json", ""]) if (fs.existsSync(base + ext)) return { path: base + ext };
          return { errors: [{ text: "nie znaleziono " + args.path }] };
        });
      },
    },
  ],
  logLevel: "warning",
});
// ORT szuka pliku .wasm obok paczki (import.meta.url).
fs.copyFileSync(
  path.join(REPO, "node_modules", "onnxruntime-web", "dist", "ort-wasm-simd-threaded.asyncify.wasm"),
  path.join(work, "ort-wasm-simd-threaded.asyncify.wasm"),
);
fs.copyFileSync(path.join(REPO, "tests", "fixtures", "thumbnails", "manifest.json"), path.join(work, "manifest.json"));
fs.writeFileSync(
  path.join(work, "harness.html"),
  '<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="log"></pre><script type="module" src="./harness-bundle.mjs"></script></body></html>\n',
);
console.log("ok →", work);
