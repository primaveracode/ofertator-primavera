/**
 * Profil CPU (próbkowanie V8) podczas skanu Duplikatów: czas własny wg pliku
 * skryptu (React vs kod zakładki vs reszta). Nazwy funkcji w buildzie są
 * zminifikowane, ale pliki kawałków jasno dzielą odpowiedzialność.
 *   node scripts/perf/cpu-profile.js 5000 [--cpu4]
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
const path = require("path");
const size = Number(process.argv[2] || 1000);
const ACCOUNTS = path.join(__dirname, "..", "..", ".data", "allegro-accounts.json");

(async () => {
  fs.writeFileSync(ACCOUNTS, JSON.stringify({ accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: `p-${Date.now()}`, refreshToken: "x", expiresAt: 99999999999999 }], activeId: "atrapa" }));
  await fetch(`http://127.0.0.1:4479/__size?n=${size}`);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route("https://a.allegroimg.com/**", (r) => r.fulfill({ status: 200, body: "", headers: { "content-type": "image/jpeg" } }));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (process.argv.includes("--cpu4")) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto("http://localhost:3000", { waitUntil: "networkidle" });
  await page.locator('nav[aria-label="Narzędzia"] button', { hasText: "Duplikaty ofert" }).click();
  await page.getByRole("button", { name: /Skanuj całe konto/ }).waitFor();
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
  await cdp.send("Profiler.start");
  await page.getByRole("button", { name: /Skanuj całe konto/ }).click();
  // Czekamy na koniec skanu BEZ Playwrightowego getByRole: jego domyślne
  // sprawdzanie w każdej klatce liczy drzewo dostępności (getComputedStyle),
  // co wymusza przeliczenie stylów strony ~60×/s i zawyża pomiar.
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 100, timeout: 30000 });
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 500, timeout: 900000 });
  const { profile } = await cdp.send("Profiler.stop");
  await browser.close();

  // Czas własny węzła = liczba próbek × średni odstęp.
  const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
  const hits = new Map();
  for (const id of profile.samples) hits.set(id, (hits.get(id) || 0) + 1);
  const byFile = {};
  const byFn = {};
  for (const node of profile.nodes) {
    const n = hits.get(node.id) || 0;
    if (!n) continue;
    const url = node.callFrame.url || `(${node.callFrame.functionName || "program"})`;
    const file = url.split("/").pop();
    byFile[file] = (byFile[file] || 0) + n * dt;
    const fn = `${node.callFrame.functionName || "(anon)"} @ ${file}:${node.callFrame.lineNumber}`;
    byFn[fn] = (byFn[fn] || 0) + n * dt;
  }
  const top = (o, k) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([name, ms]) => `${Math.round(ms)} ms  ${name}`);
  console.log(`Skan ${size} ofert — czas własny wg pliku:`);
  console.log(top(byFile, 10).join("\n"));
  console.log("\nNajcięższe funkcje:");
  console.log(top(byFn, 15).join("\n"));
})().catch((e) => { console.error(e); process.exit(1); });
