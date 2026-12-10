// Fuzz XSS sanitizera opisów (audyt bezpieczeństwa 08.12.2026): wynik `normalizeDescriptionHtml` trafia do
// `dangerouslySetInnerHTML` (podgląd opisu) i `innerHTML` (edytor). Wolno w nim mieć tylko znaczniki
// h1/h2/p/ul/ol/li/b/br bez atrybutów; każdy inny `<` musi być zakodowany.
// Użycie (z katalogu repo, potrzebny `node_modules` z typescript): node scripts/security/xss.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(path.join(ROOT, "package.json"));
const ts = require("typescript");
const src = fs.readFileSync(path.join(ROOT, "lib/allegro-description-html.ts"), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ofertator-xss-"));
const out = path.join(tmp, "adh.mjs");
fs.writeFileSync(out, js);
let bad = 0;
try {
  const { normalizeDescriptionHtml } = await import(pathToFileURL(out).href);
  const payloads = [
    `<img src=x onerror=alert(1)>`,
    `<p onclick=alert(1)>x</p>`,
    `<script>alert(1)</script>`,
    `<scr<script>ipt>alert(1)</script>`,
    `<svg/onload=alert(1)>`,
    `<a href="javascript:alert(1)">x</a>`,
    `<b title="x\"><img src=x onerror=alert(1)>">y</b>`,
    `<p title='><img src=x onerror=alert(1)>'>z</p>`,
    `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
    `<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>`,
    `<!--><img src=x onerror=alert(1)>-->`,
    `<![CDATA[><img src=x onerror=alert(1)>]]>`,
    `<p>&lt;img src=x onerror=alert(1)&gt;</p>`,
    `<p>&#60;img src=x onerror=alert(1)&#62;</p>`,
    `<b<img src=x onerror=alert(1)>>`,
    `<p\nonmouseover=alert(1)>x</p>`,
    `<ul><li><img src=x onerror=alert(1)></li></ul>`,
    `<br/onload=alert(1)>`,
    `<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`,
    `<style><img src=x onerror=alert(1)></style>`,
    `<textarea><img src=x onerror=alert(1)></textarea>`,
    `<p>a</p><img src=x onerror=alert(1)`,
    `<form><button formaction=javascript:alert(1)>x`,
    `<h1 style="background:url(javascript:alert(1))">t</h1>`,
  ];
  for (const p of payloads) {
    const html = normalizeDescriptionHtml(p).html;
    const tags = html.match(/<[^>]*>/g) || [];
    const evil = tags.filter((t) => !/^<\/?(h1|h2|p|ul|ol|li|b|br)>$/.test(t));
    const unescaped = /<(?!\/?(h1|h2|p|ul|ol|li|b|br)>)/.test(html);
    if (evil.length || unescaped) {
      bad++;
      console.log("PODATNE", JSON.stringify(p), "→", JSON.stringify(html));
    }
  }
  console.log(`XSS: ${payloads.length} ładunków, podatnych ${bad}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
