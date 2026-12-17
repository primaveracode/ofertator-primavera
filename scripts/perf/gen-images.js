/**
 * Testowe JPEG-i do pomiarów (scripts/perf/img/, ignorowane przez git).
 * Trzy rodzaje tła, każdy w rozmiarze oryginału (1600 px) i w wariantach sNNN:
 *  - `white` — produkt na czystej bieli (miniatura w porządku),
 *  - `gray`  — produkt na jednolitym szarym tle (obróbka bez modelu),
 *  - `scene` — gradient z szumem (scena — obróbka modelem).
 * Stare nazwy `<px>.jpg` (= `scene`) zostają dla zgodności ze starszymi skryptami.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
const path = require("path");
const DIR = path.join(__dirname, "img");
fs.mkdirSync(DIR, { recursive: true });
const SIZES = [1600, 80, 128, 256, 320, 360, 512, 1024, 1440];
const KINDS = ["white", "gray", "scene"];
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const p = await b.newPage();
  for (const kind of KINDS) {
    for (const px of SIZES) {
      const data = await p.evaluate(
        ({ px, kind }) => {
          const c = document.createElement("canvas");
          c.width = c.height = px;
          const g = c.getContext("2d");
          if (kind === "white") g.fillStyle = "#ffffff";
          else if (kind === "gray") g.fillStyle = "#cfd2d6";
          else {
            const grad = g.createLinearGradient(0, 0, px, px);
            grad.addColorStop(0, "#f6efe9");
            grad.addColorStop(1, "#c9a86a");
            g.fillStyle = grad;
          }
          g.fillRect(0, 0, px, px);
          // „Produkt": flakon z korkiem.
          g.fillStyle = "#7a3b69";
          g.fillRect(px * 0.35, px * 0.3, px * 0.3, px * 0.5);
          g.fillStyle = "#2b2b2b";
          g.fillRect(px * 0.44, px * 0.18, px * 0.12, px * 0.12);
          if (kind === "scene") {
            const img = g.getImageData(0, 0, px, px);
            let s = 7;
            for (let i = 0; i < img.data.length; i += 4) {
              s = (s * 1103515245 + 12345) & 0x7fffffff;
              const n = (s % 23) - 11;
              img.data[i] += n;
              img.data[i + 1] += n;
              img.data[i + 2] += n;
            }
            g.putImageData(img, 0, 0);
          }
          return c.toDataURL("image/jpeg", 0.9);
        },
        { px, kind },
      );
      const buf = Buffer.from(data.split(",")[1], "base64");
      fs.writeFileSync(path.join(DIR, `${kind}-${px}.jpg`), buf);
      if (kind === "scene") fs.writeFileSync(path.join(DIR, `${px}.jpg`), buf);
      console.log(kind, px, buf.length);
    }
  }
  await b.close();
})();
