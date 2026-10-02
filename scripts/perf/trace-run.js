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
  if (process.argv.includes("--cpu4")) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  await page.goto("http://localhost:3000", { waitUntil: "networkidle" });
  await page.locator('nav[aria-label="Narzędzia"] button', { hasText: "Duplikaty ofert" }).click();
  await page.getByRole("button", { name: /Skanuj całe konto/ }).waitFor();
  await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8"] });
  await page.getByRole("button", { name: /Skanuj całe konto/ }).click();
  // Czekamy na koniec skanu BEZ Playwrightowego getByRole: jego domyślne
  // sprawdzanie w każdej klatce liczy drzewo dostępności (getComputedStyle),
  // co wymusza przeliczenie stylów strony ~60×/s i zawyża pomiar.
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 100, timeout: 30000 });
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 500, timeout: 900000 });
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
  // Najdłuższe pojedyncze zadania głównego wątku i co w nich było.
  const tasks = events.filter((e) => e.ph === "X" && e.name === "RunTask" && `${e.pid}:${e.tid}` === main && e.dur > 100000);
  const top = tasks.sort((a, b) => b.dur - a.dur).slice(0, 5).map((t) => {
    const inside = {};
    for (const e of events) {
      if (e.ph !== "X" || `${e.pid}:${e.tid}` !== main || e.ts < t.ts || e.ts + e.dur > t.ts + t.dur || e === t) continue;
      const label = NAMES[e.name];
      if (label) inside[label] = (inside[label] || 0) + Math.round(e.dur / 1000);
    }
    return { ms: Math.round(t.dur / 1000), inside };
  });
  console.log(JSON.stringify({ longTasksOver100ms: tasks.length, top }));
  if (process.argv.includes("--detail")) {
    // Przeliczenia stylów: ile elementów naraz.
    const ult = events.filter((e) => e.name === "UpdateLayoutTree" && e.ph === "X" && `${e.pid}:${e.tid}` === main);
    const buckets = {};
    for (const e of ult) {
      const n = e.args?.elementCount ?? -1;
      const k = n < 0 ? "?" : n < 100 ? "<100" : n < 1000 ? "100-999" : n < 5000 ? "1000-4999" : ">=5000";
      buckets[k] = buckets[k] || { count: 0, ms: 0 };
      buckets[k].count++;
      buckets[k].ms += Math.round(e.dur / 1000);
    }
    console.log("UpdateLayoutTree wg liczby elementów:", JSON.stringify(buckets));
    // Wnętrze najdłuższego zadania: wszystkie nazwy zdarzeń X (sumy).
    const t = tasks[0];
    if (t) {
      const names = {};
      for (const e of events) {
        if (e.ph !== "X" || `${e.pid}:${e.tid}` !== main || e.ts < t.ts || e.ts + e.dur > t.ts + t.dur || e === t) continue;
        names[e.name] = (names[e.name] || 0) + Math.round(e.dur / 1000);
      }
      console.log("najdłuższe zadanie", Math.round(t.dur / 1000), "ms:", JSON.stringify(Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 15)));
    }
  }
  console.log(JSON.stringify({ size, mainThread: sum, imageDecodeAllThreads: { ms: Math.round(allDecode.ms), events: allDecode.n } }));
})().catch((e) => { console.error(e); process.exit(1); });
