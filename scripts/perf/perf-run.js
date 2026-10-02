/**
 * Pomiar wydajności ofertatora (Playwright + CDP, lokalny Chrome).
 *   node perf-run.js <etykieta> [rozmiary=100,1000,5000] [--others]
 * Wynik: results/<etykieta>.json
 *
 * Mierzone dla Duplikatów (skan całego konta z atrapy):
 *  - czas od kliknięcia „Skanuj całe konto" do końca skanu i raportu,
 *  - czas do załadowania wszystkich miniatur,
 *  - long tasks (> 50 ms): najdłuższy, liczba, suma blokowania (TBT),
 *  - najdłuższa przerwa między klatkami (rAF),
 *  - sterta JS po wymuszonym GC: start, po wynikach, po 5× wyjściu i powrocie,
 *  - węzły DOM, liczba <img>, bajty obrazów, żądania /api i ich bajty,
 *  - koszt kliknięcia checkboxa (czas do następnej klatki).
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
const path = require("path");

const APP = "http://localhost:3000";
const MOCK = "http://127.0.0.1:4479";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const IMG = Object.fromEntries(
  [1600, 80, 128, 256, 360, 512].map((px) => [px, fs.readFileSync(path.join(__dirname, "img", `${px}.jpg`))]),
);

const label = process.argv[2] || "run";
const sizes = (process.argv[3] || "100,1000,5000").split(",").map(Number);
const withOthers = process.argv.includes("--others");

const INIT = () => {
  window.__lt = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  window.__gaps = { max: 0, last: 0, on: false };
  // ⚠️ Pętla rAF jest WYŁĄCZONA domyślnie: sama wymusza przeliczenie stylów
  // w każdej klatce (zmierzone: 600 w 10 s na bezczynnej stronie zamiast 17)
  // i zawyżała pomiar przy dużej stronie. Przerwy pokazują long tasks.
  if (window.__measureFrameGaps) {
    const loop = (t) => {
      const g = window.__gaps;
      if (g.on && g.last) g.max = Math.max(g.max, t - g.last);
      g.last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
};

async function newPage(browser, counters) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("https://a.allegroimg.com/**", (route) => {
    const m = route.request().url().match(/allegroimg\.com\/(original|s(\d+))\//);
    const px = m && m[2] ? Number(m[2]) : 1600;
    const body = IMG[px] ?? IMG[1600];
    counters.imgReq++;
    counters.imgBytes += body.length;
    counters.imgVariants[px] = (counters.imgVariants[px] || 0) + 1;
    route.fulfill({ status: 200, body, headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000" } });
  });
  const page = await context.newPage();
  if (process.env.PERF_FRAME_GAPS === "1") await page.addInitScript(() => { window.__measureFrameGaps = true; });
  await page.addInitScript(INIT);
  page.on("requestfinished", async (req) => {
    if (!req.url().startsWith(APP + "/api/")) return;
    counters.apiReq++;
    try {
      const s = await req.sizes();
      counters.apiBytes += s.responseBodySize + s.responseHeadersSize;
    } catch {}
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  return { context, page, cdp };
}

/** Liczniki pracy renderera z CDP (narastające od startu strony). */
async function rendererCounters(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const get = (n) => metrics.find((m) => m.name === n)?.value ?? 0;
  return {
    recalcStyleCount: get("RecalcStyleCount"),
    recalcStyleMs: get("RecalcStyleDuration") * 1000,
    layoutCount: get("LayoutCount"),
    layoutMs: get("LayoutDuration") * 1000,
    scriptMs: get("ScriptDuration") * 1000,
    taskMs: get("TaskDuration") * 1000,
  };
}
const diffCounters = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, Math.round(b[k] - a[k])]));

async function heapMB(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const used = metrics.find((m) => m.name === "JSHeapUsedSize").value;
  return Math.round((used / 1048576) * 10) / 10;
}

async function resetLt(page) {
  await page.evaluate(() => {
    window.__lt = [];
    window.__gaps.max = 0;
    window.__gaps.last = 0;
    window.__gaps.on = true;
  });
}
async function readLt(page) {
  return page.evaluate(() => {
    const lt = window.__lt;
    const max = lt.reduce((m, e) => Math.max(m, e.dur), 0);
    const tbt = lt.reduce((s, e) => s + Math.max(0, e.dur - 50), 0);
    return { longestTaskMs: Math.round(max), longTasks: lt.length, tbtMs: Math.round(tbt), maxFrameGapMs: Math.round(window.__gaps.max) };
  });
}
async function domStats(page) {
  return page.evaluate(() => ({
    domNodes: document.getElementsByTagName("*").length,
    imgElements: document.images.length,
  }));
}
const rail = (page, name) => page.locator('nav[aria-label="Narzędzia"] button', { hasText: name }).first();

const ACCOUNTS = path.join(__dirname, "..", "..", ".data", "allegro-accounts.json");
/**
 * Next.js 14 zapamiętuje fetch z tras GET (Data Cache, revalidate = rok), a kluczem
 * jest m.in. nagłówek Authorization. Nowy token atrapy = gwarancja, że lista ofert
 * przyjdzie z atrapy, a nie z pamięci poprzedniego przebiegu.
 */
function freshToken(tag) {
  fs.writeFileSync(ACCOUNTS, JSON.stringify({ accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: `x-${tag}-${Date.now()}`, refreshToken: "x", expiresAt: 99999999999999 }], activeId: "atrapa" }));
}

async function measureDedup(browser, size) {
  freshToken(size);
  const sz = await (await fetch(`${MOCK}/__size?n=${size}`)).json();
  const counters = { imgReq: 0, imgBytes: 0, imgVariants: {}, apiReq: 0, apiBytes: 0 };
  const { context, page, cdp } = await newPage(browser, counters);
  // --cpu4: wolniejszy komputer (CPU 4×); sieć bez ograniczeń, żeby skan nie trwał wieki.
  if (process.argv.includes("--cpu4")) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  await page.goto(APP, { waitUntil: "networkidle" });
  const heapStart = await heapMB(cdp);

  await resetLt(page);
  let t = Date.now();
  await rail(page, "Duplikaty ofert").click();
  await page.getByRole("button", { name: /Skanuj całe konto/ }).waitFor();
  const enterMs = Date.now() - t;
  const enter = await readLt(page);

  // --- Skan
  counters.imgReq = counters.imgBytes = counters.apiReq = counters.apiBytes = 0;
  counters.imgVariants = {};
  await resetLt(page);
  t = Date.now();
  const countersBeforeScan = await rendererCounters(cdp);
  await page.getByRole("button", { name: /Skanuj całe konto/ }).click();
  // Czekamy na koniec skanu BEZ Playwrightowego getByRole: jego domyślne
  // sprawdzanie w każdej klatce liczy drzewo dostępności (getComputedStyle),
  // co wymusza przeliczenie stylów strony ~60×/s i zawyża pomiar.
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 100, timeout: 30000 });
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), null, { polling: 500, timeout: 900000 });
  // Raport jest gotowy, gdy React skończy render po ostatniej porcji.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
  const scanMs = Date.now() - t;
  const scanLt = await readLt(page);
  const rendererDuringScan = diffCounters(countersBeforeScan, await rendererCounters(cdp));
  const groups = await page.locator("text=/^EAN \\d+/").count();
  // Wszystkie miniatury załadowane (z limitem 120 s).
  // Czekamy na obrazy W WIDOKU — leniwe poza ekranem świadomie się nie ładują.
  await page
    .waitForFunction(
      () =>
        [...document.images].every((i) => {
          const r = i.getBoundingClientRect();
          const visible = r.bottom > 0 && r.top < innerHeight && r.width > 0;
          return !visible || i.complete;
        }),
      null,
      { timeout: 120000, polling: 250 },
    )
    .catch(() => {});
  const imagesMs = Date.now() - t;
  const afterLt = await readLt(page);
  const dom = await domStats(page);
  const heapAfter = await heapMB(cdp);
  const net = { ...counters };

  // --- Interakcja: zaznaczenie jednej oferty
  let toggleMs = null;
  if (groups > 0) {
    await resetLt(page);
    toggleMs = await page.evaluate(async () => {
      const cb = document.querySelector('button[role="checkbox"][aria-label^="Zaznacz ofertę"]');
      const t0 = performance.now();
      cb.click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return Math.round(performance.now() - t0);
    });
  }
  const toggleLt = groups > 0 ? await readLt(page) : null;

  // --- „Pokaż kolejne" (paginacja grup), jeśli jest
  let showMore = null;
  const more = page.getByRole("button", { name: /Pokaż kolejne/ });
  if (await more.count()) {
    await resetLt(page);
    const ms = await page.evaluate(async () => {
      const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Pokaż kolejne"));
      const t0 = performance.now();
      btn.click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return Math.round(performance.now() - t0);
    });
    showMore = { ms, groupsAfter: await page.locator("text=/^EAN \\d+/").count(), longestTaskMs: (await readLt(page)).longestTaskMs };

    // Rozwinięcie do 500 grup i kliknięcie checkboxa — koszt zaznaczania rośnie
    // z liczbą widocznych kart, jeśli każda renderuje się przy każdej zmianie.
    for (let i = 0; i < 8 && (await more.count()); i++) {
      await more.click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
    }
    await resetLt(page);
    const toggle500 = await page.evaluate(async () => {
      const boxes = document.querySelectorAll('button[role="checkbox"][aria-label^="Zaznacz ofertę"]');
      const cb = boxes[boxes.length - 1];
      const t0 = performance.now();
      cb.click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return Math.round(performance.now() - t0);
    });
    showMore.expandedGroups = await page.locator("text=/^EAN \\d+/").count();
    showMore.toggleWhenExpandedMs = toggle500;
    showMore.toggleWhenExpandedLongestTaskMs = (await readLt(page)).longestTaskMs;
  }

  // --- Wyjście i powrót 5× (wyniki znikają przy odmontowaniu — pamięć powinna wrócić)
  // Sterta po KAŻDYM cyklu: stały poziom = stan sesji trzymany celowo, wzrost
  // z cyklu na cykl = wyciek.
  const heapPerCycle = [];
  for (let i = 0; i < 5; i++) {
    await rail(page, "Optymalizacja tytułów").click();
    await page.waitForTimeout(150);
    await rail(page, "Duplikaty ofert").click();
    await page.getByRole("button", { name: /Skanuj całe konto/ }).waitFor();
    heapPerCycle.push(await heapMB(cdp));
  }
  const heapAfterCycles = heapPerCycle[heapPerCycle.length - 1];
  const domAfterCycles = await domStats(page);
  const mockStats = await (await fetch(`${MOCK}/__stats`)).json();
  await context.close();

  return {
    size,
    activeOffers: sz.active,
    groups,
    enterMs,
    enterLongestTaskMs: enter.longestTaskMs,
    scanMs,
    imagesLoadedMs: imagesMs,
    scan: scanLt,
    rendererDuringScan,
    untilImages: afterLt,
    dom,
    heapMB: { start: heapStart, afterResults: heapAfter, after5Cycles: heapAfterCycles, perCycle: heapPerCycle },
    domAfterCycles,
    network: net,
    mockAllegroCalls: mockStats,
    scannedOffers: mockStats.productOffer,
    toggleCheckboxMs: toggleMs,
    toggleLongestTaskMs: toggleLt?.longestTaskMs ?? null,
    showMore,
  };
}

async function measureOthers(browser) {
  freshToken("others");
  await fetch(`${MOCK}/__size?n=100`);
  const counters = { imgReq: 0, imgBytes: 0, imgVariants: {}, apiReq: 0, apiBytes: 0 };
  const { context, page, cdp } = await newPage(browser, counters);
  // --throttle: wolniejszy komputer (CPU 4×) i łącze 10 Mb/s, opóźnienie 40 ms.
  if (process.argv.includes("--throttle")) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 1250000, uploadThroughput: 625000 });
  }
  const t0 = Date.now();
  await page.goto(APP, { waitUntil: "networkidle" });
  const loadMs = Date.now() - t0;
  const initial = { loadMs, ...(await readLt(page)), ...(await domStats(page)), heapMB: await heapMB(cdp), apiReq: counters.apiReq };
  const tabs = ["Optymalizacja tytułów", "Kopiowanie ofert", "Wyłączanie ofert", "Analiza zaśmieconych ofert", "Edycja opisów", "Duplikaty ofert", "Dodatkowe akapity"];
  const out = { initial, tabs: {} };
  for (const name of tabs) {
    counters.apiReq = counters.apiBytes = 0;
    await resetLt(page);
    const t = Date.now();
    await rail(page, name).click();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
    out.tabs[name] = { switchMs: Date.now() - t, ...(await readLt(page)), ...(await domStats(page)), heapMB: await heapMB(cdp), apiReq: counters.apiReq, apiBytes: counters.apiBytes };
  }
  // Zakładka 04: wczytanie galerii 100 ofert bez analizy (dużo zdjęć).
  const ids = (await (await fetch(`${MOCK}/sale/offers?limit=100&publication.status=ACTIVE`)).json()).offers.map((o) => o.id);
  await rail(page, "Analiza zaśmieconych ofert").click();
  await page.locator("textarea").first().fill(ids.join("\n"));
  counters.imgReq = counters.imgBytes = counters.apiReq = counters.apiBytes = 0;
  await resetLt(page);
  const t = Date.now();
  await page.getByRole("button", { name: "Wczytaj zdjęcia (bez analizy)" }).click();
  await page.locator("text=/Przeanalizowano \\d+/").waitFor({ timeout: 300000 });
  await page.waitForLoadState("networkidle");
  const loaded = Date.now() - t;
  out.cleanupLoad100 = { offers: ids.length, ms: loaded, ...(await readLt(page)), ...(await domStats(page)), heapMB: await heapMB(cdp), apiReq: counters.apiReq, imgReq: counters.imgReq, imgBytes: counters.imgBytes, imgVariants: counters.imgVariants };
  // rozwinięcie wszystkich galerii
  await resetLt(page);
  const t2 = Date.now();
  await page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => b.textContent.includes("Szczegóły")).forEach((b) => b.click()));
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 120000, polling: 250 }).catch(() => {});
  out.cleanupExpandAll = { ms: Date.now() - t2, ...(await readLt(page)), ...(await domStats(page)), heapMB: await heapMB(cdp), imgReq: counters.imgReq, imgBytes: counters.imgBytes, imgVariants: counters.imgVariants };
  await context.close();
  return out;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--enable-precise-memory-info", "--disable-features=CalculateNativeWinOcclusion"],
  });
  const result = { label, when: new Date().toISOString(), dedup: [] };
  for (const size of sizes) {
    process.stdout.write(`Duplikaty ${size}… `);
    const r = await measureDedup(browser, size);
    result.dedup.push(r);
    console.log(JSON.stringify({ scanMs: r.scanMs, longest: r.scan.longestTaskMs, tbt: r.scan.tbtMs, heap: r.heapMB, dom: r.dom, groups: r.groups, img: r.network.imgReq, imgMB: (r.network.imgBytes / 1048576).toFixed(1), toggle: r.toggleCheckboxMs, renderer: r.rendererDuringScan }));
  }
  if (withOthers) {
    process.stdout.write("Pozostałe sekcje… ");
    result.others = await measureOthers(browser);
    console.log("ok");
  }
  await browser.close();
  fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "results", `${label}.json`), JSON.stringify(result, null, 2));
  console.log("zapisano results/" + label + ".json");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
