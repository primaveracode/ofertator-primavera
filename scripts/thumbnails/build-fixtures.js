/**
 * Buduje zestaw testowy zdjęć dla „Poprawy miniatur" (tests/fixtures/thumbnails).
 *
 * Nie jest częścią aplikacji ani buildu. Dekodowanie JPEG/PNG robi lokalny
 * Chrome (w projekcie nie ma biblioteki graficznej — i nie chcemy jej tylko
 * dla testów). Wynik to surowe piksele RGBA (gzip) wariantu `s80` — DOKŁADNIE
 * tego, który analizuje aplikacja — plus manifest z oczekiwaną klasą tła.
 *
 * Źródła:
 *  - prawdziwe, publiczne zdjęcia z serwera Allegro (lista REAL niżej),
 *  - syntetyczne, rysowane w canvas (przypadki graniczne, których trudno
 *    szukać na żywych ofertach: przezroczystość, ramka, znak wodny…).
 *
 * Uruchomienie (playwright-core spoza projektu, jak w scripts/perf):
 *   npx tsc -p tests/tsconfig.json
 *   PLAYWRIGHT_CORE=<ścieżka>/node_modules/playwright-core node scripts/thumbnails/build-fixtures.js [--sheet <plik.png>]
 *
 * Oczekiwane klasy (`expected`) wpisuje CZŁOWIEK w manifeście po obejrzeniu
 * arkusza podglądu (--sheet). Ponowne uruchomienie zachowuje wpisane etykiety.
 */
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(ROOT, "tests", "fixtures", "thumbnails");
const MANIFEST = path.join(OUT, "manifest.json");
const CHROME =
  process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

// Alias `@/` → skompilowane moduły w tests/out (jak w testach).
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(ROOT, "tests", "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const heur = require(path.join(ROOT, "tests", "out", "lib", "thumbnail-heuristics.js"));
const { HEURISTICS_CONFIG } = require(path.join(ROOT, "tests", "out", "lib", "thumbnail-config.js"));

/** Prawdziwe zdjęcia: [nazwa, ścieżka po /original/, opis]. */
const REAL = [
  // Oferta wzorcowa 18982111806 (ESSENCE Poutline 04 Cocoa) — kolejność z danych strony.
  ["essence-1-konturowka", "11c58c/dad169e549bfbd2e4700c55b2ea1", "18982111806 poz.1"],
  ["essence-2-usta", "11b8cc/ba2c79044b5e9c70d961da6b40c2", "18982111806 poz.2"],
  ["essence-3-piec-kredek-roz", "11798a/5266988f483fbe7fbc1a4c189c78", "18982111806 poz.3"],
  ["essence-4-konturowka-szare", "115481/0da3eb284cbe881259acd1e5cff2", "18982111806 poz.4"],
  ["essence-5-modelka", "11b89a/06d6b6e9456587e5a6b33d124258", "18982111806 poz.5"],
  ["essence-6-dwie-kredki-roz", "116808/1bcd0b5e4bc29d8da4339165b060", "18982111806 poz.6"],
  // 14835583804 — Maybelline Vinyl Ink 130
  ["vinyl-1", "11256f/a32913e1409bbc1502cc947c321a", "14835583804 poz.1"],
  ["vinyl-2", "11a39a/e4b65d854e8883b2e9e6e363ee48", "14835583804 poz.2"],
  ["vinyl-3", "113c5b/5d86fabb460cb505a7f9a824891f", "14835583804 poz.3"],
  ["vinyl-4", "11fb29/a06f3d5a464ab4f741fb8a2a573c", "14835583804 poz.4"],
  ["vinyl-5", "114055/d46cf6c547b68d4a023cd4786d51", "14835583804 poz.5"],
  ["vinyl-6", "11aae3/0842aa204b58ae6f1b630b00e60a", "14835583804 poz.6"],
  ["vinyl-7", "110f2b/6c743a0b471a9e12d835ce858c2f", "14835583804 poz.7"],
  ["vinyl-8", "11d3b8/63901243431b8118b1af375c2056", "14835583804 poz.8"],
  // 17476385218 — Golden Rose Crayon 10 (e.allegroimg.com)
  ["crayon-1", "e:013e6b/09c0631d4570b9ef32c9160ceaae", "17476385218 poz.1"],
  // 18015192493 — Max Factor Colour Elixir 050
  ["maxfactor-1", "1125eb/95cb18764cd9b5f78954c8d87a55", "18015192493 poz.1"],
  ["maxfactor-2", "11d679/2f57e86541f48a38c42f9b58c13a", "18015192493 poz.2"],
  // 18358155577 — Maybelline Cloudtopia 08
  ["cloud-1", "1193ac/ce5d830b4e03b9cfac0a9bb1b06b", "18358155577 poz.1"],
  ["cloud-2", "11da72/0a8160d443deae352740c3393b3d", "18358155577 poz.2"],
  ["cloud-3", "11a0c4/a6d49f9f4b469d163fc661c4d953", "18358155577 poz.3"],
  ["cloud-4", "112144/4a413cba4bb9b4f4ae95a468d83f", "18358155577 poz.4"],
  ["cloud-5", "11622f/d8f1c3c840abac07993a22bfc51b", "18358155577 poz.5"],
  ["cloud-6", "116c28/7eca975c411299381ba18f42be3f", "18358155577 poz.6"],
  ["cloud-7", "1151c7/fe6feb764fd1b6f7b69402c74f2b", "18358155577 poz.7"],
  ["cloud-8", "11c97a/daead9a34921860cbe81593837f4", "18358155577 poz.8"],
  ["cloud-9", "11d210/012fdaa6452bbc1efc246724f61a", "18358155577 poz.9"],
  ["cloud-10", "11425b/3e378c9e42b1a23af0bc48a17559", "18358155577 poz.10"],
  ["cloud-11", "11d282/1e08453046d089801d3a4221a802", "18358155577 poz.11"],
  ["cloud-12", "119ec3/b209d2624873af9d5a9539399f15", "18358155577 poz.12"],
  // 18744602362 — L'Oréal Color Riche 550
  ["loreal-1", "11cac1/4c84c92543f5a2d32c8f497d4999", "18744602362 poz.1"],
  ["loreal-2", "111726/aa89b95f40399d36e965f3b62944", "18744602362 poz.2"],
  ["loreal-3", "11d88b/718230084658bbd2ec03a3e223be", "18744602362 poz.3"],
  ["loreal-4", "110f07/e6d667d046579f6a0007a6d62160", "18744602362 poz.4"],
  ["loreal-5", "1116f6/a09a1f634b9d9a8dcc2dcc2c9b50", "18744602362 poz.5"],
  ["loreal-6", "11adcd/f3ba603c44d7ad5a27a1754c5e20", "18744602362 poz.6"],
  ["loreal-7", "11d50e/d6fd678549b4b6a31b7e2dfa3c3a", "18744602362 poz.7"],
  ["loreal-8", "11ca81/0f4022224085af9216ea9bb9cd90", "18744602362 poz.8"],
  ["loreal-9", "114da7/811a0bda479188b422002add5837", "18744602362 poz.9"],
  ["loreal-10", "11f55c/7f767add455bbf3db50c020efe75", "18744602362 poz.10"],
  // 18919135263 — Dior Lip Maximizer 001
  ["dior-1", "117703/95712ced47679b1eaf33e8b96021", "18919135263 poz.1"],
  ["dior-2", "03cece/f8389b4b4a028e6f655ebbc77745", "18919135263 poz.2"],
  ["dior-3", "2548be/bc9ee7254c34a686ea41f7833e0b", "18919135263 poz.3"],
  ["dior-4", "2548f0/ecc489d54de68f7536d06eb77687", "18919135263 poz.4"],
];

function realUrl(p, variant) {
  const host = p.startsWith("e:") ? "e.allegroimg.com" : "a.allegroimg.com";
  return `https://${host}/${variant}/${p.replace(/^e:/, "")}/x`;
}

/**
 * Przypadki syntetyczne — rysowane w przeglądarce. Każdy przechodzi tę samą
 * drogę co zdjęcie z Allegro: 1000 px → JPEG → zmniejszenie do 80 px → JPEG
 * (poza przezroczystym, który zostaje PNG, żeby zachować kanał alfa).
 */
const SYNTHETIC = [
  "syn-white-packshot",
  "syn-white-touching-edges",
  "syn-offwhite-245",
  "syn-lightgray-232",
  "syn-cream",
  "syn-pink",
  "syn-dark",
  "syn-gradient",
  "syn-transparent-png",
  "syn-white-product-on-white",
  "syn-text-overlay-center",
  "syn-frame",
  "syn-watermark",
  "syn-jpeg-q50",
  "syn-soft-shadow",
  "syn-scene",
];

async function main() {
  const args = process.argv.slice(2);
  const sheetIdx = args.indexOf("--sheet");
  const sheetPath = sheetIdx >= 0 ? args[sheetIdx + 1] : null;

  fs.mkdirSync(OUT, { recursive: true });
  const previous = fs.existsSync(MANIFEST)
    ? JSON.parse(fs.readFileSync(MANIFEST, "utf8"))
    : { fixtures: [] };
  const prevByName = new Map(previous.fixtures.map((f) => [f.name, f]));

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.goto("about:blank");

  // ---- pomocnicze w przeglądarce ----
  await page.evaluate(() => {
    window.__toB64 = (u8) => {
      let s = "";
      for (let i = 0; i < u8.length; i += 0x8000) {
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      }
      return btoa(s);
    };
    window.__decode = async (blob) => {
      const bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, bmp.width, bmp.height);
      return { width: d.width, height: d.height, b64: window.__toB64(new Uint8Array(d.data.buffer)) };
    };
    window.__fetchDecode = async (url) => {
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      const blob = await res.blob();
      const out = await window.__decode(blob);
      out.bytes = blob.size;
      return out;
    };
  });

  const fixtures = [];
  const sheet = [];
  const save = (name, img, meta) => {
    const raw = Buffer.from(img.b64, "base64");
    fs.writeFileSync(path.join(OUT, `${name}.rgba.gz`), zlib.gzipSync(raw, { level: 9 }));
    const stats = heur.analyzeBackground(
      { data: raw, width: img.width, height: img.height },
      HEURISTICS_CONFIG,
    );
    const prev = prevByName.get(name);
    fixtures.push({
      name,
      width: img.width,
      height: img.height,
      ...meta,
      expected: prev?.expected ?? null,
      note: prev?.note ?? meta.note ?? "",
      computed: stats.bgClass,
    });
    return stats;
  };

  for (const [name, p, source] of REAL) {
    const s80 = await page.evaluate((u) => window.__fetchDecode(u), realUrl(p, "s80"));
    const stats80 = save(name, s80, { kind: "real", source, url: realUrl(p, "original") });
    const s360 = await page.evaluate((u) => window.__fetchDecode(u), realUrl(p, "s360"));
    const raw360 = Buffer.from(s360.b64, "base64");
    const stats360 = heur.analyzeBackground(
      { data: raw360, width: s360.width, height: s360.height },
      HEURISTICS_CONFIG,
    );
    const agree = stats80.bgClass === stats360.bgClass;
    console.log(
      `${agree ? "  " : "≠ "}${name.padEnd(30)} s80 ${s80.width}x${s80.height} ${String(s80.bytes).padStart(6)} B → ${stats80.bgClass.padEnd(14)} tło ${(stats80.backgroundShare * 100).toFixed(0).padStart(3)}% biel ${(stats80.whiteShareOfBackground * 100).toFixed(0).padStart(3)}% poziom ${String(stats80.backgroundLevel).padStart(4)} | s360 ${String(s360.bytes).padStart(7)} B → ${stats360.bgClass}`,
    );
    sheet.push({ name, src: realUrl(p, "s360"), label: `${name} → ${stats80.bgClass}` });
  }

  const synth = await page.evaluate(async (names) => {
    const out = {};
    const W = 1000;
    const product = (g, color = "#5b2a1f") => {
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(420, 220, 160, 560, 30);
      g.fill();
      g.fillStyle = "#d8b07a";
      g.fillRect(440, 170, 120, 60);
    };
    const jpeg = async (canvas, q) => canvas.convertToBlob({ type: "image/jpeg", quality: q });
    const shrinkTo80 = async (blob, keepPng) => {
      const bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(80, 80);
      const g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(bmp, 0, 0, 80, 80);
      return keepPng ? c.convertToBlob({ type: "image/png" }) : jpeg(c, 0.85);
    };
    for (const name of names) {
      const c = new OffscreenCanvas(W, W);
      const g = c.getContext("2d");
      let q = 0.9;
      let png = false;
      const bg = (color) => {
        g.fillStyle = color;
        g.fillRect(0, 0, W, W);
      };
      switch (name) {
        case "syn-white-packshot": bg("#ffffff"); product(g); break;
        case "syn-white-touching-edges":
          bg("#ffffff");
          g.fillStyle = "#6b2d22";
          g.fillRect(470, 0, 60, W);
          break;
        case "syn-offwhite-245": bg("rgb(245,244,244)"); product(g); break;
        case "syn-lightgray-232": bg("rgb(232,232,232)"); product(g); break;
        case "syn-cream": bg("rgb(250,240,222)"); product(g); break;
        case "syn-pink": bg("rgb(245,218,229)"); product(g); break;
        case "syn-dark": bg("rgb(20,20,26)"); product(g, "#c9a26b"); break;
        case "syn-gradient": {
          const gr = g.createLinearGradient(0, 0, 0, W);
          gr.addColorStop(0, "rgb(246,205,222)");
          gr.addColorStop(1, "#ffffff");
          g.fillStyle = gr;
          g.fillRect(0, 0, W, W);
          product(g);
          break;
        }
        case "syn-transparent-png": g.clearRect(0, 0, W, W); product(g); png = true; break;
        case "syn-white-product-on-white":
          bg("#ffffff");
          g.fillStyle = "#fdfdfd";
          g.strokeStyle = "#e4e4e4";
          g.lineWidth = 6;
          g.beginPath();
          g.roundRect(380, 200, 240, 600, 40);
          g.fill();
          g.stroke();
          break;
        case "syn-text-overlay-center":
          bg("#ffffff");
          product(g);
          g.fillStyle = "#d0021b";
          g.font = "bold 90px sans-serif";
          g.fillText("-30%", 620, 300);
          break;
        case "syn-frame":
          bg("#ffffff");
          product(g);
          g.strokeStyle = "#b8860b";
          g.lineWidth = 60;
          g.strokeRect(30, 30, W - 60, W - 60);
          break;
        case "syn-watermark":
          bg("#ffffff");
          product(g);
          g.save();
          g.translate(W / 2, W / 2);
          g.rotate(-Math.PI / 6);
          g.fillStyle = "rgba(120,120,120,0.25)";
          g.font = "bold 110px sans-serif";
          g.textAlign = "center";
          g.fillText("SKLEP-XYZ", 0, 0);
          g.restore();
          break;
        case "syn-jpeg-q50": bg("#ffffff"); product(g); q = 0.5; break;
        case "syn-soft-shadow": {
          bg("#ffffff");
          const sh = g.createRadialGradient(500, 820, 10, 500, 820, 260);
          sh.addColorStop(0, "rgba(0,0,0,0.35)");
          sh.addColorStop(1, "rgba(0,0,0,0)");
          g.fillStyle = sh;
          g.fillRect(200, 700, 600, 260);
          product(g);
          break;
        }
        case "syn-scene": {
          // Ściana + blat + rekwizyty: kilka różnych kolorów przy krawędziach.
          bg("rgb(214,196,170)");
          g.fillStyle = "rgb(120,82,52)";
          g.fillRect(0, 640, W, 360);
          g.fillStyle = "rgb(84,120,92)";
          g.beginPath();
          g.arc(120, 520, 160, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = "rgb(236,236,240)";
          g.fillRect(760, 0, 240, 420);
          product(g);
          break;
        }
      }
      const big = png ? await c.convertToBlob({ type: "image/png" }) : await jpeg(c, q);
      const small = await shrinkTo80(big, png);
      const decoded = await window.__decode(small);
      const sheetBlob = await (async () => {
        const s = new OffscreenCanvas(150, 150);
        const sg = s.getContext("2d");
        sg.fillStyle = "#7f7f7f"; // szare pod spodem: przezroczystość widać na arkuszu
        sg.fillRect(0, 0, 150, 150);
        sg.drawImage(await createImageBitmap(big), 0, 0, 150, 150);
        const b = await s.convertToBlob({ type: "image/png" });
        return window.__toB64(new Uint8Array(await b.arrayBuffer()));
      })();
      out[name] = { ...decoded, sheet: "data:image/png;base64," + sheetBlob };
    }
    return out;
  }, SYNTHETIC);

  for (const name of SYNTHETIC) {
    const img = synth[name];
    const stats = save(name, img, { kind: "synthetic", source: "canvas" });
    console.log(`  ${name.padEnd(30)} → ${stats.bgClass.padEnd(14)} tło ${(stats.backgroundShare * 100).toFixed(0).padStart(3)}% biel ${(stats.whiteShareOfBackground * 100).toFixed(0).padStart(3)}% jednolite ${(stats.uniformShare * 100).toFixed(0)}% przezr. ${(stats.transparentShare * 100).toFixed(0)}%`);
    sheet.push({ name, src: img.sheet, label: `${name} → ${stats.bgClass}` });
  }

  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(
      {
        "//": "Zestaw testowy „Poprawy miniatur”. Piksele: wariant s80 (RGBA, gzip). `expected` wpisuje człowiek po obejrzeniu zdjęcia; `computed` = wynik heurystyk przy budowie zestawu (informacyjnie). Budowa: scripts/thumbnails/build-fixtures.js.",
        builtAt: new Date().toISOString().slice(0, 10),
        fixtures,
      },
      null,
      2,
    ) + "\n",
  );

  if (sheetPath) {
    const html = `<html><body style="margin:0;background:#888;font:11px sans-serif">
      <div style="display:grid;grid-template-columns:repeat(8,160px);gap:6px;padding:6px">
      ${sheet
        .map(
          (s, i) =>
            `<div style="background:#fff;padding:4px"><img src="${s.src}" style="width:150px;height:150px;object-fit:contain;background:#7f7f7f;display:block"><div>${i + 1}. ${s.label}</div></div>`,
        )
        .join("")}
      </div></body></html>`;
    await page.setViewportSize({ width: 1340, height: 900 });
    await page.setContent(html, { waitUntil: "networkidle" });
    await page.screenshot({ path: sheetPath, fullPage: true });
    console.log(`Arkusz podglądu: ${sheetPath}`);
  }

  await browser.close();
  console.log(`Zapisano ${fixtures.length} zdjęć do ${path.relative(ROOT, OUT)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
