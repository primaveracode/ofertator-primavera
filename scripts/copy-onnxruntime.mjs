// Kopiuje silnik onnxruntime-web (model segmentacji tła w „Poprawie miniatur")
// z node_modules do public/ort/<wersja>/ — uruchamiane automatycznie przed
// `npm run build` i `npm run dev` (skrypty prebuild/predev w package.json).
//
// Dlaczego nie przez webpack: Next.js 14 pakuje Workery jako klasyczne skrypty,
// a paczka ORT to moduł ES z `import.meta` — build się wywraca („'import.meta'
// cannot be used outside of module code"). Worker ładuje więc ORT natywnym
// `import()` z naszej domeny (lib/thumbnail-fix-worker.ts). Pliki są w
// .gitignore — powstają z zainstalowanej, przypiętej wersji paczki.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(root, "node_modules", "onnxruntime-web");
const version = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
const out = path.join(root, "public", "ort", version);
const FILES = ["ort.webgpu.bundle.min.mjs", "ort-wasm-simd-threaded.asyncify.wasm"];

fs.mkdirSync(out, { recursive: true });
for (const f of FILES) {
  const src = path.join(pkgDir, "dist", f);
  const dst = path.join(out, f);
  const same = fs.existsSync(dst) && fs.statSync(dst).size === fs.statSync(src).size;
  if (!same) fs.copyFileSync(src, dst);
}
console.log(`onnxruntime-web ${version} → public/ort/${version}/`);
