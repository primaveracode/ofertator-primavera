/**
 * Wspólny rdzeń pomiarów (15.12.2026): profile komputera, liczniki w stronie, pamięć procesów Chrome.
 * Używany przez scripts/perf/suite.js. Nie jest częścią aplikacji ani buildu.
 *
 * Profile:
 *  - strong: bez spowolnienia, okno 1920×1080, WebGPU (jeśli karta je ma),
 *  - weak:   CPU 4× (CDP Emulation.setCPUThrottlingRate — TYLKO główny wątek), okno 1366×768,
 *            navigator.hardwareConcurrency = 4 i deviceMemory = 4, bez WebGPU (obróbka przez WASM).
 *
 * Miary w stronie (bez pętli rAF — ta sama zawyżała wyniki, docs/PERFORMANCE_AUDIT.md §6):
 *  - Long Tasks API (> 50 ms): najdłuższe, liczba, TBT,
 *  - Long Animation Frames (LoAF): najdłuższa klatka = najdłuższa przerwa między klatkami,
 *  - Event Timing: czas od wejścia (klik, klawisz) do następnej klatki — tylko zdarzenia zaufane
 *    (Playwright wysyła je przez CDP Input, więc się liczą).
 * Pamięć: sterta JS po wymuszonym GC (CDP), węzły DOM (CDP Memory.getDOMCounters i drzewo dokumentu),
 * prywatna pamięć procesów Chrome (CDP SystemInfo.getProcessInfo → PID → Get-Process).
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const APP = process.env.PERF_APP || "http://localhost:3000";
const MOCK = "http://127.0.0.1:4479";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const IMG_DIR = path.join(__dirname, "img");
const MODEL_FILE = process.env.PERF_MODEL_FILE || "";
// Model (178 MB) przez route.fulfill przekracza limit kanału CDP (100 MB) i zrywa połączenie z Chrome —
// podajemy go z lokalnego serwera, a adres HF przekierowujemy tam (ten sam plik, SHA-256 sprawdza aplikacja).
let modelServer = null;
const MODEL_PORT = 4480;
function ensureModelServer() {
  if (modelServer || !MODEL_FILE || !fs.existsSync(MODEL_FILE)) return;
  modelServer = require("http")
    .createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream", "access-control-allow-origin": "*", "content-length": fs.statSync(MODEL_FILE).size });
      fs.createReadStream(MODEL_FILE).pipe(res);
    })
    .listen(MODEL_PORT, "127.0.0.1");
  modelServer.unref();
}

const PROFILES = {
  strong: { viewport: { width: 1920, height: 1080 }, cpu: 1, cores: null, memory: null, webgpu: true },
  weak: { viewport: { width: 1366, height: 768 }, cpu: 4, cores: 4, memory: 4, webgpu: false },
};

// ---------- obrazy atrapy ----------
const IMG = {};
for (const f of fs.existsSync(IMG_DIR) ? fs.readdirSync(IMG_DIR) : []) {
  const m = f.match(/^(white|gray|scene)-(\d+)\.jpg$/);
  if (m) (IMG[m[1]] ??= {})[Number(m[2])] = fs.readFileSync(path.join(IMG_DIR, f));
}
/** Rodzaj tła z adresu (deterministycznie): pierwsze zdjęcie oferty — 50 % biel, 30 % szare, 20 % scena. */
function kindOf(url) {
  const m = url.match(/\/(\d{11})-(\d+)/);
  if (!m) return "white";
  const id = Number(m[1].slice(-4));
  const n = Number(m[2]);
  if (n !== 1) return n % 3 === 0 ? "scene" : "white";
  const r = (id * 2654435761) % 10;
  return r < 5 ? "white" : r < 8 ? "gray" : "scene";
}
function imageFor(url) {
  const m = url.match(/allegroimg\.com\/(original|s(\d+))\//);
  const want = m && m[2] ? Number(m[2]) : 1600;
  const set = IMG[kindOf(url)] ?? IMG.white;
  // najbliższy wariant nie mniejszy niż żądany (jak CDN Allegro)
  const sizes = Object.keys(set).map(Number).sort((a, b) => a - b);
  const px = sizes.find((s) => s >= want) ?? sizes[sizes.length - 1];
  return set[px];
}

// ---------- skrypt startowy strony ----------
function initScript(profile) {
  return `(() => {
    ${profile.cores ? `Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => ${profile.cores}, configurable: true });` : ""}
    ${profile.memory ? `Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => ${profile.memory}, configurable: true });` : ""}
    ${profile.webgpu ? "" : `try { Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true }); } catch {}`}
    const P = (window.__perf = { lt: [], loaf: [], ev: [] });
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lt.push(e.duration); }).observe({ type: "longtask", buffered: true }); } catch {}
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.loaf.push({ d: e.duration, b: e.blockingDuration }); }).observe({ type: "long-animation-frame", buffered: true }); } catch {}
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.ev.push({ n: e.name, d: e.duration, id: e.interactionId || 0 }); }).observe({ type: "event", durationThreshold: 16, buffered: true }); } catch {}
  })();`;
}

/** Uruchamia CZYSTĄ przeglądarkę (profil tymczasowy, bez rozszerzeń) w danym profilu komputera. */
async function launch(profileName, opts = {}) {
  const profile = PROFILES[profileName];
  // ⚠️ JEDNO --disable-features: przy dwóch Chrome bierze pierwsze (17.12: profil słaby miał przez to WebGPU w wątku
  // obróbki). Słaby: navigator.gpu jest, ale bez adaptera — jak laptop bez obsługi WebGPU; ORT idzie przez WASM.
  const args = ["--enable-precise-memory-info", "--disable-extensions"];
  if (profile.webgpu) args.push("--enable-unsafe-webgpu", "--disable-features=CalculateNativeWinOcclusion");
  else args.push("--disable-features=WebGPU,WebGPUService,CalculateNativeWinOcclusion");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args });
  const context = await browser.newContext({ viewport: profile.viewport, deviceScaleFactor: 1 });
  const net = { apiReq: 0, apiBytes: 0, apiByPath: {}, imgReq: 0, imgBytes: 0, jsBytes: 0, modelReq: 0 };
  await context.route("https://a.allegroimg.com/**", (route) => {
    const body = imageFor(route.request().url());
    net.imgReq++;
    net.imgBytes += body.length;
    route.fulfill({ status: 200, body, headers: { "content-type": "image/jpeg", "access-control-allow-origin": "*", "cache-control": "public, max-age=31536000" } });
  });
  // Model segmentacji: z pliku lokalnego (ten sam plik — SHA-256 sprawdza aplikacja), bez połączeń z HF.
  await context.route("https://huggingface.co/**", (route) => {
    net.modelReq++;
    (net.modelAt ??= []).push(new Date().toISOString().slice(11, 19));
    ensureModelServer();
    if (!modelServer) return route.fulfill({ status: 404, body: "brak modelu w pomiarze" });
    route.fulfill({ status: 302, headers: { location: `http://127.0.0.1:${MODEL_PORT}/isnet.onnx`, "access-control-allow-origin": "*" } });
  });
  // Każde inne wyjście poza localhost — zablokowane (izolacja).
  await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1|a\.allegroimg\.com|huggingface\.co)/, (route) => {
    net.blocked = (net.blocked || 0) + 1;
    route.abort();
  });
  // Prawdziwe wklejanie (Ctrl+V) potrzebuje schowka. ⚠️ NIE używać locator.fill() dla długich list:
  // Chrome wstawia wtedy tekst wiersz po wierszu (TypingCommand::InsertText, koszt kwadratowy —
  // 3 000 wierszy ≈ 30 s), czego użytkownik wklejający z Excela nigdy nie doświadcza (15.12.2026).
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  if (opts.stubs) await opts.stubs(context);
  await context.addInitScript(initScript(profile));
  const page = await context.newPage();
  page.on("requestfinished", async (req) => {
    const url = req.url();
    try {
      const s = await req.sizes();
      const bytes = s.responseBodySize + s.responseHeadersSize;
      if (url.startsWith(APP + "/api/")) {
        net.apiReq++;
        net.apiBytes += bytes;
        const p = new URL(url).pathname;
        const e = (net.apiByPath[p] ??= { n: 0, bytes: 0 });
        e.n++;
        e.bytes += bytes;
      } else if (url.startsWith(APP) && /\.m?js(\?|$)/.test(url)) net.jsBytes += s.responseBodySize;
    } catch {}
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const browserCdp = await browser.newBrowserCDPSession();
  if (profile.cpu > 1) {
    // ⚠️ Tylko główny wątek: dla wątków roboczych Chrome odpowiada „Operation is only supported
    // for pages, not workers” (sprawdzone 15.12.2026) — czas obróbki w wątku jest w profilu słabym zaniżony.
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });
  }
  return { browser, context, page, cdp, browserCdp, net, profile, profileName };
}

// ---------- miary ----------
async function resetPerf(page) {
  await page.evaluate(() => {
    const P = window.__perf;
    P.lt.length = 0;
    P.loaf.length = 0;
    P.ev.length = 0;
  });
}
async function readPerf(page) {
  return page.evaluate(() => {
    const P = window.__perf;
    const max = (a) => a.reduce((m, x) => Math.max(m, x), 0);
    const inter = {};
    for (const e of P.ev) if (e.id) inter[e.id] = Math.max(inter[e.id] || 0, e.d);
    const keys = P.ev.filter((e) => /key|input/.test(e.n)).map((e) => e.d);
    return {
      longestTaskMs: Math.round(max(P.lt)),
      longTasks: P.lt.length,
      tbtMs: Math.round(P.lt.reduce((s, d) => s + Math.max(0, d - 50), 0)),
      maxFrameMs: Math.round(max(P.loaf.map((f) => f.d))),
      maxInteractionMs: Math.round(max(Object.values(inter))),
      interactions: Object.keys(inter).length,
      maxKeyMs: Math.round(max(keys)),
    };
  });
}

async function heapMB(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  return Math.round((usedSize / 1048576) * 10) / 10;
}
async function domStats(page, cdp) {
  const live = await page.evaluate(() => {
    const all = document.getElementsByTagName("*").length;
    const main = document.querySelector("#tresc");
    // Węzły poza arkuszem narzędzia (portale dialogów, powiadomienia) — skąd rośnie DOM między cyklami.
    return { domNodes: all, imgElements: document.images.length, outsideMainNodes: main ? all - main.getElementsByTagName("*").length : null };
  });
  try {
    const c = await cdp.send("Memory.getDOMCounters");
    live.domNodesAll = c.nodes;
    live.jsListeners = c.jsEventListeners;
  } catch {}
  return live;
}

/** Prywatna pamięć procesów Chrome tej przeglądarki (MB): renderery, GPU, reszta. */
async function processMemory(browserCdp) {
  const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
  const ids = processInfo.map((p) => p.id).filter(Boolean);
  if (!ids.length) return null;
  let rows = [];
  try {
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64,WorkingSet64 | ConvertTo-Json -Compress`],
      { encoding: "utf8", timeout: 20000 },
    );
    rows = JSON.parse(out || "[]");
    if (!Array.isArray(rows)) rows = [rows];
  } catch {
    return null;
  }
  const byId = new Map(rows.map((r) => [r.Id, r]));
  const sum = { renderer: 0, gpu: 0, other: 0, total: 0, rendererWS: 0 };
  for (const p of processInfo) {
    const r = byId.get(p.id);
    if (!r) continue;
    const mb = r.PrivateMemorySize64 / 1048576;
    const k = p.type === "renderer" ? "renderer" : p.type === "GPU" ? "gpu" : "other";
    sum[k] += mb;
    sum.total += mb;
    if (k === "renderer") sum.rendererWS += r.WorkingSet64 / 1048576;
  }
  for (const k of Object.keys(sum)) sum[k] = Math.round(sum[k]);
  return sum;
}

/** Próbkuje pamięć procesów co `everyMs` aż do stop(); zwraca szczyt. */
function memorySampler(browserCdp, everyMs = 3000, cdp = null) {
  let peak = null;
  let heapPeak = 0;
  let stopped = false;
  const tick = async () => {
    while (!stopped) {
      const m = await processMemory(browserCdp).catch(() => null);
      if (m && (!peak || m.total > peak.total)) peak = m;
      if (cdp) {
        const h = await cdp.send("Runtime.getHeapUsage").catch(() => null);
        if (h) heapPeak = Math.max(heapPeak, h.usedSize);
      }
      await new Promise((r) => setTimeout(r, everyMs));
    }
  };
  const running = tick();
  return {
    async stop() {
      stopped = true;
      await running;
      return peak ? { ...peak, heapPeakMB: Math.round(heapPeak / 1048576) } : null;
    },
  };
}

/** Czeka na klatkę po bieżącej pracy (koniec renderu po zmianie stanu). */
const nextFrame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));

const rail = (page, name) => page.locator('nav[aria-label="Narzędzia"] button', { hasText: name }).first();

const ACCOUNTS = path.join(__dirname, "..", "..", ".data", "allegro-accounts.json");
/** Nowe konto-atrapa z nowym tokenem (świeży klucz, nic nie przychodzi z pamięci poprzedniego przebiegu). */
function freshAccount(tag) {
  // Czysty magazyn lokalny (indeks EAN, bloki, kopie) — każdy przebieg niezależny od poprzedniego.
  fs.rmSync(path.dirname(ACCOUNTS), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(ACCOUNTS), { recursive: true });
  fs.writeFileSync(
    ACCOUNTS,
    JSON.stringify({ accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: `x-${tag}-${Date.now()}`, refreshToken: "x", expiresAt: 99999999999999 }], activeId: "atrapa" }),
  );
}
async function setMockSize(n) {
  return (await fetch(`${MOCK}/__size?n=${n}`)).json();
}
async function mockStats() {
  return (await fetch(`${MOCK}/__stats`)).json();
}

const median = (xs) => {
  const a = xs.filter((x) => typeof x === "number" && !Number.isNaN(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round(((a[m - 1] + a[m]) / 2) * 10) / 10;
};
/** Mediana po kluczach (zagnieżdżone obiekty liczb) z kilku przebiegów. */
function medianDeep(runs) {
  const first = runs.find((r) => r != null);
  if (first == null || typeof first !== "object") return typeof first === "number" ? median(runs) : first;
  if (Array.isArray(first)) return first.map((_, i) => medianDeep(runs.map((r) => r?.[i])));
  const out = {};
  for (const k of Object.keys(first)) out[k] = medianDeep(runs.map((r) => r?.[k]));
  return out;
}

module.exports = {
  APP,
  MOCK,
  PROFILES,
  launch,
  resetPerf,
  readPerf,
  heapMB,
  domStats,
  processMemory,
  memorySampler,
  nextFrame,
  rail,
  freshAccount,
  setMockSize,
  mockStats,
  median,
  medianDeep,
};
