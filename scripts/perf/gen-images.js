const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
fs.mkdirSync(require("path").join(__dirname, "img"), { recursive: true });
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const p = await b.newPage();
  for (const px of [1600, 80, 128, 256, 360, 512]) {
    const data = await p.evaluate((px) => {
      const c = document.createElement("canvas"); c.width = c.height = px;
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, px, px); grad.addColorStop(0, "#f6efe9"); grad.addColorStop(1, "#c9a86a");
      g.fillStyle = grad; g.fillRect(0, 0, px, px);
      g.fillStyle = "#7a3b69"; g.fillRect(px * 0.35, px * 0.2, px * 0.3, px * 0.6);
      const img = g.getImageData(0, 0, px, px); let s = 7;
      for (let i = 0; i < img.data.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; const n = (s % 23) - 11; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
      g.putImageData(img, 0, 0);
      return c.toDataURL("image/jpeg", 0.88);
    }, px);
    const buf = Buffer.from(data.split(",")[1], "base64");
    fs.writeFileSync(require("path").join(__dirname, "img", `${px}.jpg`), buf);
    console.log(px, buf.length);
  }
  await b.close();
})();
