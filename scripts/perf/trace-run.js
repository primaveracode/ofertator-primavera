// Ślad wydajności Chrome podczas skanu Duplikatów: suma czasu wg rodzaju pracy głównego wątku.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
const path = require("path");
const size = Number(process.argv[2] || 1000);
const ACCOUNTS = path.join(__dirname, "..", "..", ".data", "allegro-accounts.json");
const IMG = Object.fromEntries([1600, 80, 128, 256, 360, 512].map((px) => [px, fs.readFileSync(path.join(__dirname, "img", `${px}.jpg`))]));
(async () => {
  fs.writeFileSync(ACCOUNTS, JSON.stringify({ accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: `t-${Date.now()}`, refreshToken: "x", expiresAt: 99999999999999 }], activeId: "atrapa" }));
  await fetch(`http://127.0.0.1:4479/__size?n=${size}`);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route("https://a.allegroimg.com/**", (r) => { const m = r.request().url().match(/\/(original|s(\d+))\//); r.fulfill({ status: 200, body: IMG[m && m[2] ? +m[2] : 1600] ?? IMG[1600], headers: { "content-type": "image/jpeg" } }); });
  const page = await ctx.newPage();
  await page.goto("http://localhost:3000", { waitUntil: "networkidle" });
  await page.locator('nav[aria-label="Narzędzia"] button', { hasText: "Duplikaty ofert" }).click();
  await page.getByRole("button", { name: /Skanuj całe konto/ }).waitFor();
  await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8"] });
  await page.getByRole("button", { name: /Skanuj całe konto/ }).click();
  await page.getByRole("button", { name: "Przerwij" }).waitFor();
  await page.getByRole("button", { name: "Przerwij" }).waitFor({ state: "detached", timeout: 900000 });
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 120000, polling: 500 }).catch(() => {});
  const buf = await browser.stopTracing();
  await browser.close();
  const events = JSON.parse(buf.toString()).traceEvents;
  // Wątek główny renderera = ten, na którym są zdarzenia RunTask z FunctionCall.
  const byTid = {};
  for (const e of events) if (e.name === "FunctionCall" && e.ph === "X") byTid[`${e.pid}:${e.tid}`] = (byTid[`${e.pid}:${e.tid}`] || 0) + e.dur;
  const main = Object.entries(byTid).sort((a, b) => b[1] - a[1])[0][0];
  const NAMES = { FunctionCall: "Skrypty (JS)", EvaluateScript: "Skrypty (JS)", TimerFire: null, "v8.callFunction": null, UpdateLayoutTree: "Przeliczenie stylów", Layout: "Układ (layout)", Paint: "Malowanie", PrePaint: "Malowanie", Layerize: "Malowanie", "Decode Image": "Dekodowanie obrazów", ImageDecodeTask: "Dekodowanie obrazów", MinorGC: "GC", MajorGC: "GC", "V8.GC_SCAVENGER": null, ParseHTML: "Parsowanie HTML", HitTest: "Inne" };
  const sum = {};
  const allDecode = { ms: 0, n: 0 };
  for (const e of events) {
    if (e.ph !== "X" || !e.dur) continue;
    if ((e.name === "Decode Image" || e.name === "ImageDecodeTask")) { allDecode.ms += e.dur / 1000; allDecode.n++; }
    if (`${e.pid}:${e.tid}` !== main) continue;
    const label = NAMES[e.name];
    if (!label) continue;
    sum[label] = (sum[label] || 0) + e.dur / 1000;
  }
  for (const k of Object.keys(sum)) sum[k] = Math.round(sum[k]);
  console.log(JSON.stringify({ size, mainThread: sum, imageDecodeAllThreads: { ms: Math.round(allDecode.ms), events: allDecode.n } }));
})().catch((e) => { console.error(e); process.exit(1); });
