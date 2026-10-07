// Otwiera stronę harnessu w Chrome (headless) i czeka na window.__done; wypisuje konsolę.
const { chromium } = require(process.env.PW);
(async () => {
  const headless = process.env.HEADED ? false : true;
  const b = await chromium.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless,
    args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=d3d11", "--ignore-gpu-blocklist"],
  });
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  p.on("console", (m) => console.log("[page]", m.text()));
  p.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await p.goto(process.argv[2]);
  const timeout = Number(process.env.TIMEOUT || 600000);
  await p.waitForFunction(() => window.__done === true, null, { timeout, polling: 500 });
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT, fullPage: true });
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
