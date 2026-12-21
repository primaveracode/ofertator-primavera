/**
 * Pomiar wydajności WSZYSTKICH narzędzi (15.12.2026), dwa profile komputera — rdzeń: scripts/perf/harness.js.
 *
 *   node scripts/perf/suite.js --label base --profile weak --tool dup --size 5000 [--runs 3]
 *   node scripts/perf/suite.js --label base --profile strong --tool session --size 5000   # długa sesja
 *
 * Narzędzia: titles, copy, disable, cleanup, descriptions, dup, blocks, thumbs, thumbmodel, ean, republish, session.
 * Wynik: scripts/perf/results/<label>/<tool>-<profile>-<size>.json (przebiegi + mediana); eksporty
 * (CSV/XLSX) do porównania przed/po: scripts/perf/results/<label>/exports/.
 *
 * Wymaga: build produkcyjny na :3000 z izolacją (README), atrapa `perf-mock.js` na :4479, obrazy `gen-images.js`,
 * PLAYWRIGHT_CORE, dla `thumbmodel`/`ean` także PERF_MODEL_FILE (lokalny plik modelu IS-Net — SHA-256 sprawdza aplikacja).
 * AI wyłącznie przez atrapy w przeglądarce (page.route) — zero połączeń z Anthropic.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const H = require("./harness");
const { generateAccount } = require("../../tests/helpers/dedup-perf-data");

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const LABEL = arg("label", "run");
const PROFILE = arg("profile", "strong");
const TOOL = arg("tool", "dup");
const SIZE = Number(arg("size", 1000));
const RUNS = Number(arg("runs", 3));
if (arg("profile-step")) process.env.PERF_PROFILE = arg("profile-step");
if (arg("trace-step")) process.env.PERF_TRACE = arg("trace-step");
if (process.argv.includes("--watch-scan")) process.env.PERF_WATCH_SCAN = "1";
const OUT = path.join(__dirname, "results", LABEL);
fs.mkdirSync(path.join(OUT, "exports"), { recursive: true });

let CURRENT_STEP = "";
const log = (...a) => {
  const m = /^  krok (\w+)/.exec(String(a[0]));
  if (m) CURRENT_STEP = m[1];
  console.log(new Date().toISOString().slice(11, 19), ...a);
};
/**
 * PERF_PROFILE=<krok> (np. main, fillIds): profil CPU (próbkowanie V8, 200 µs) tylko tego kroku.
 * Zapis: results/<label>/profile-<narzędzie>-<profil>-<rozmiar>-<krok>.json — czas własny wg funkcji
 * z miejscem w kawałku JS i fragmentem kodu wokół (build jest zminifikowany).
 */
/** PERF_TRACE=<krok>: ślad Chrome kroku — czas zdarzeń głównego wątku wg nazwy (styl, układ, malowanie, skrypty). */
async function withTrace(ctx, fn) {
  await ctx.browser.startTracing(ctx.page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink"] });
  try {
    return await fn();
  } finally {
    const ev = JSON.parse((await ctx.browser.stopTracing()).toString()).traceEvents;
    const byTid = {};
    for (const e of ev) if (e.name === "FunctionCall" && e.ph === "X") byTid[`${e.pid}:${e.tid}`] = (byTid[`${e.pid}:${e.tid}`] || 0) + e.dur;
    const main = Object.entries(byTid).sort((a, b) => b[1] - a[1])[0]?.[0];
    const sum = {};
    const counts = {};
    for (const e of ev) {
      if (e.ph !== "X" || !e.dur || `${e.pid}:${e.tid}` !== main) continue;
      sum[e.name] = (sum[e.name] || 0) + e.dur / 1000;
      counts[e.name] = (counts[e.name] || 0) + 1;
    }
    const ult = ev.filter((e) => e.name === "UpdateLayoutTree" && e.ph === "X" && `${e.pid}:${e.tid}` === main);
    const big = ult.filter((e) => (e.args?.elementCount ?? 0) >= 1000).length;
    const rows = Object.entries(sum).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${Math.round(v)} ms × ${counts[k]} ${k}`);
    const out = path.join(OUT, `trace-${TOOL}-${PROFILE}-${SIZE}-${CURRENT_STEP}.json`);
    fs.writeFileSync(out, JSON.stringify({ rows, updateLayoutTree: ult.length, updateLayoutTreeOver1000Elements: big }, null, 1));
    log("  ślad zapisany:", out);
  }
}
async function withProfile(ctx, fn) {
  if (process.env.PERF_TRACE && process.env.PERF_TRACE.split(",").includes(CURRENT_STEP)) return withTrace(ctx, fn);
  if (!process.env.PERF_PROFILE || !process.env.PERF_PROFILE.split(",").includes(CURRENT_STEP)) return fn();
  await ctx.cdp.send("Profiler.enable");
  await ctx.cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await ctx.cdp.send("Profiler.start");
  try {
    return await fn();
  } finally {
    const { profile } = await ctx.cdp.send("Profiler.stop");
    const dt = (profile.endTime - profile.startTime) / profile.samples.length / 1000;
    const hits = new Map();
    for (const id of profile.samples) hits.set(id, (hits.get(id) || 0) + 1);
    const byFn = new Map();
    for (const node of profile.nodes) {
      const n = hits.get(node.id) || 0;
      if (!n) continue;
      const cf = node.callFrame;
      const key = `${cf.functionName || "(anon)"} @ ${(cf.url || "").split("/").pop()}:${cf.lineNumber}:${cf.columnNumber}`;
      const e = byFn.get(key) || { ms: 0, url: cf.url, line: cf.lineNumber, col: cf.columnNumber };
      e.ms += n * dt;
      byFn.set(key, e);
    }
    const top = [...byFn.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 25);
    const src = {};
    for (const [, e] of top) {
      if (!e.url || !e.url.startsWith("http") || src[e.url]) continue;
      src[e.url] = await (await fetch(e.url)).text().catch(() => "");
    }
    const rows = top.map(([k, e]) => {
      const text = src[e.url] ? src[e.url].split("\n")[e.line] || "" : "";
      return { ms: Math.round(e.ms), fn: k, around: text.slice(Math.max(0, e.col - 60), e.col + 140) };
    });
    const out = path.join(OUT, `profile-${TOOL}-${PROFILE}-${SIZE}-${CURRENT_STEP}.json`);
    fs.writeFileSync(out, JSON.stringify({ total: Math.round(profile.samples.length * dt), rows }, null, 1));
    log("  profil zapisany:", out);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- dane atrapy (te same co w perf-mock.js) ----------
let OFFERS = [];
let BY_ID = new Map();
function loadData(size) {
  OFFERS = generateAccount(size);
  BY_ID = new Map(OFFERS.map((o) => [o.id, o]));
}
const activeIds = () => OFFERS.filter((o) => o.status === "ACTIVE").map((o) => o.id);

// ---------- pomocnicze ----------
const btnText = (page, re, opts = {}) =>
  page.waitForFunction(
    ({ src, flags, gone }) => {
      const re = new RegExp(src, flags);
      const has = [...document.querySelectorAll("button")].some((b) => re.test(b.textContent.trim()) && b.offsetParent !== null);
      return gone ? !has : has;
    },
    { src: re.source, flags: re.flags, gone: !!opts.gone },
    { polling: opts.polling ?? 250, timeout: opts.timeout ?? 60000 },
  );
const textOnPage = (page, re, timeout = 60000) =>
  page.waitForFunction(({ src, flags }) => new RegExp(src, flags).test(document.body.innerText), { src: re.source, flags: re.flags }, { polling: 500, timeout });
/** Klik zaufany (CDP Input) w pierwszy widoczny przycisk o tekście. */
async function clickBtn(page, re) {
  // nazwa dostępna (przycięta) — tekst z ikoną ma wiodącą spację, więc /^…$/ na textContent nie trafia
  const loc = page.getByRole("button", { name: re }).first();
  await loc.click({ timeout: 30000 });
}
/** Wklejenie tekstu tak jak użytkownik: zaznacz wszystko, usuń, Ctrl+V ze schowka; czeka na treść w polu. */
async function pasteText(page, locator, text) {
  const el = typeof locator === "string" ? page.locator(locator) : locator;
  await el.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await page.keyboard.press("Control+V");
  const last = text.trim().split("\n").pop().split("\t")[0];
  await el.evaluate((node, l) => new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => (node.value.includes(l) ? res() : Date.now() - t0 > 120000 ? rej(new Error("wklejenie: brak treści")) : setTimeout(tick, 50));
    tick();
  }), last);
}
async function measureStep(ctx, fn) {
  await H.resetPerf(ctx.page);
  const sampler = H.memorySampler(ctx.browserCdp, 3000, ctx.cdp);
  const t = Date.now();
  let error = null;
  try {
    await withProfile(ctx, fn);
  } catch (e) {
    error = String(e.message || e).split("\n")[0];
    log("  BŁĄD kroku:", error);
  }
  await H.nextFrame(ctx.page).catch(() => {});
  const ms = Date.now() - t;
  const perf = await H.readPerf(ctx.page).catch(() => ({}));
  const peakMem = await sampler.stop();
  return { ms, ...perf, peakProcMB: peakMem, ...(error ? { error } : {}) };
}
/** Przewijanie arkusza narzędzia kółkiem myszy (~4 s): najdłuższa klatka i zadania. */
/** Kółko myszy potrafi zawisnąć w Playwright (16.12: 50 min przy bezczynnej karcie) — limit 60 s na całe przewijanie. */
async function scrollTest(ctx) {
  let timer;
  return Promise.race([
    scrollTestInner(ctx),
    new Promise((res) => {
      timer = setTimeout(() => res({ error: "przewijanie: przekroczony czas (Playwright)" }), 60000);
    }),
  ]).finally(() => clearTimeout(timer));
}
async function scrollTestInner(ctx) {
  const { page } = ctx;
  await H.resetPerf(page);
  const vp = page.viewportSize();
  await page.mouse.move(vp.width * 0.6, vp.height * 0.6);
  const top0 = await page.evaluate(() => document.querySelector("#tresc")?.scrollTop ?? scrollY);
  let maxTop = top0;
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 350);
    await sleep(50);
  }
  maxTop = await page.evaluate(() => document.querySelector("#tresc")?.scrollTop ?? scrollY);
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, -350);
    await sleep(50);
  }
  await H.nextFrame(page);
  const p = await H.readPerf(page);
  return { scrolledPx: Math.round(maxTop - top0), maxFrameMs: p.maxFrameMs, longestTaskMs: p.longestTaskMs, longTasks: p.longTasks };
}
/** Pojedyncza interakcja (klik) → czas do następnej klatki z Event Timing. */
async function interaction(ctx, fn) {
  await H.resetPerf(ctx.page);
  const t = Date.now();
  try {
    await withProfile(ctx, fn);
  } catch (e) {
    return { error: String(e.message).split("\n")[0] };
  }
  await H.nextFrame(ctx.page);
  await settle(ctx.page);
  const p = await H.readPerf(ctx.page);
  return { wallMs: Date.now() - t, interactionMs: p.maxInteractionMs, longestTaskMs: p.longestTaskMs };
}
/** Pobranie eksportu (CSV/XLSX): czas reakcji + plik do porównania przed/po. */
async function exportFile(ctx, re, tag) {
  const { page } = ctx;
  const btn = page.locator("button:visible", { hasText: re }).first();
  if (!(await btn.count())) return { skipped: "brak przycisku" };
  await H.resetPerf(page);
  const t = Date.now();
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), btn.click()]);
  const file = path.join(OUT, "exports", `${TOOL}-${PROFILE}-${SIZE}-${tag}-${ctx.run}${path.extname(dl.suggestedFilename()) || ""}`);
  await dl.saveAs(file);
  const p = await H.readPerf(page);
  const buf = fs.readFileSync(file);
  return { ms: Date.now() - t, longestTaskMs: p.longestTaskMs, interactionMs: p.maxInteractionMs, bytes: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16) };
}
/** Czeka na warunek w stronie, co 10 s loguje stan (tekst wokół „tło”, pamięć procesów, pobrania modelu). */
async function watchUntil(ctx, pred, timeoutMs, textRe = "[^\\n]{0,60}(tło|model|Obrabiam|Przygotow)[^\\n]{0,60}") {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await ctx.page.evaluate(pred).catch(() => false)) return;
    await sleep(10000);
    const txt = await ctx.page.evaluate((src) => (document.body.innerText.match(new RegExp(src, "gi")) || []).slice(0, 4).join(" | "), textRe).catch((e) => "? " + e.message.slice(0, 60));
    const m = await H.processMemory(ctx.browserCdp).catch(() => null);
    log(`    ${Math.round((Date.now() - t0) / 1000)} s: karta ${m?.total} MB (renderer ${m?.renderer}, GPU ${m?.gpu}), model ${ctx.net.modelReq}× — ${txt.slice(0, 220)}`);
  }
  throw new Error("przekroczony czas oczekiwania");
}
/**
 * --heap-snapshot: zrzut sterty strony po cyklach wyjść (tylko na atrapie; plik nie jest zapisywany — tylko zestawienie):
 * rozmiar własny wg typu/konstruktora, łączny rozmiar długich napisów i ich próbki (co trzyma pamięć).
 */
async function heapSnapshotSummary(ctx) {
  const chunks = [];
  const onChunk = (e) => chunks.push(e.chunk);
  ctx.cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
  await ctx.cdp.send("HeapProfiler.collectGarbage");
  await ctx.cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  ctx.cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
  const snap = JSON.parse(chunks.join(""));
  chunks.length = 0;
  const m = snap.snapshot.meta;
  const F = m.node_fields.length;
  const types = m.node_types[0];
  const iType = m.node_fields.indexOf("type");
  const iName = m.node_fields.indexOf("name");
  const iSize = m.node_fields.indexOf("self_size");
  const by = {};
  let longStr = 0;
  let longN = 0;
  const samples = [];
  for (let i = 0; i < snap.nodes.length; i += F) {
    const t = types[snap.nodes[i + iType]];
    const name = snap.strings[snap.nodes[i + iName]];
    const size = snap.nodes[i + iSize];
    const key = t === "object" || t === "closure" ? `${t}:${name}` : t;
    by[key] = (by[key] || 0) + size;
    if (t === "string" && size > 2000) {
      longStr += size;
      longN++;
      if (samples.length < 5) samples.push(name.slice(0, 90));
    }
  }
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${(v / 1048576).toFixed(1)} MB ${k}`);
  return { totalMB: Math.round(Object.values(by).reduce((a, b) => a + b, 0) / 1048576), top, longStringsMB: Math.round(longStr / 1048576), longStrings: longN, samples };
}
async function snapshot(ctx) {
  const heapMB = await H.heapMB(ctx.cdp); // najpierw GC — inaczej licznik DOM liczy też odłączone węzły czekające na GC
  return { heapMB, ...(await H.domStats(ctx.page, ctx.cdp)), procMB: await H.processMemory(ctx.browserCdp) };
}
/**
 * Czeka, aż arkusz przestanie rosnąć (400 ms bez zmian, najwyżej 20 s) — listy dokładane są partiami, więc bez
 * tego pomiar nie obejmował zadań po pierwszej partii. Zwraca ms do ostatniej zmiany liczby elementów.
 */
async function settle(page) {
  return page.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const n = () => document.querySelector("#tresc")?.getElementsByTagName("*").length ?? 0;
    let last = n();
    let changed = t0;
    const id = setInterval(() => {
      const now = performance.now();
      const v = n();
      if (v !== last) { last = v; changed = now; }
      if (now - changed > 400 || now - t0 > 20000) { clearInterval(id); res(Math.round(changed - t0)); }
    }, 50);
  }));
}
/** 5 wyjść z narzędzia i powrotów: sterta po GC i DOM po każdym cyklu. */
async function cycles(ctx, railName, readyRe) {
  if (ctx.noCycles) return null;
  const out = [];
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    await H.rail(ctx.page, "Optymalizacja tytułów").click();
    await sleep(200);
    await H.resetPerf(ctx.page);
    const back = async () => {
      await H.rail(ctx.page, railName).click();
      if (readyRe) await textOnPage(ctx.page, readyRe, 30000).catch(() => {});
    };
    if (i === 0) await withProfile(ctx, back);
    else await back();
    await H.nextFrame(ctx.page);
    const fullMs = await settle(ctx.page);
    const p = await H.readPerf(ctx.page);
    const heapMB = await H.heapMB(ctx.cdp);
    out.push({ backMs: Date.now() - t, fullMs, switchInteractionMs: p.maxInteractionMs, switchLongestTaskMs: p.longestTaskMs, heapMB, ...(await H.domStats(ctx.page, ctx.cdp)) });
  }
  out.push({ procMB: await H.processMemory(ctx.browserCdp) });
  return out;
}
async function enterTool(ctx, railName, readyRe) {
  return interaction(ctx, async () => {
    await H.rail(ctx.page, railName).click();
    if (readyRe) await textOnPage(ctx.page, readyRe, 30000);
  });
}

// ---------- atrapy AI i stanu klucza ----------
function stubAnthropicConfigured(context) {
  return context.route("**/api/settings/anthropic-key", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ configured: true, source: "env", masked: "sk-…atrapa" }) })
      : route.continue(),
  );
}
const gallery = (o) => o.images;
function cleanupResult(o) {
  const g = gallery(o);
  const viol = Number(o.id.slice(-1)) % 3 === 0 ? [2, 3] : [];
  return {
    offerId: o.id,
    name: o.name,
    status: o.status,
    thumbnail: g[0],
    imageCount: g.length,
    violationCount: viol.length,
    uncertainCount: 0,
    failedCount: 0,
    maxConfidence: viol.length ? 1 : 0,
    images: g.map((url, i) => ({ url, position: i + 1, isThumbnail: i === 0, verdict: viol.includes(i + 1) ? "VIOLATION" : "CLEAN", categories: viol.includes(i + 1) ? ["INFOGRAPHIC"] : [], reason: "atrapa", confidence: viol.includes(i + 1) ? 1 : 0, source: "cache", analysisMode: "infographic" })),
    catalogOnly: false,
    catalogImages: [],
    descriptionImages: [],
  };
}
async function stubAI(context) {
  await stubAnthropicConfigured(context);
  await context.route("**/api/optimize", (route) => {
    const b = JSON.parse(route.request().postData() || "{}");
    const t = `${String(b.title || "").slice(0, 60)} oryginał`;
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ title: t, charCount: t.length }) });
  });
  await context.route("**/api/cleanup/analyze", (route) => {
    const b = JSON.parse(route.request().postData() || "{}");
    const results = (b.offerIds || []).map((id) => BY_ID.get(String(id))).filter(Boolean).map(cleanupResult);
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results, analyzedImages: 0, cachedImages: results.length * 6, failedImages: 0 }) });
  });
  await context.route("**/api/thumbnails/classify", (route) => {
    const b = JSON.parse(route.request().postData() || "{}");
    const results = (b.offers || []).map((req) => {
      const o = BY_ID.get(String(req.offerId));
      const g = o ? gallery(o) : [];
      const only = req.only ? new Set(req.only) : null;
      return {
        offerId: req.offerId,
        source: req.source ?? "gallery",
        ok: true,
        title: o?.name ?? "",
        costUsd: 0,
        // Pierwsze zdjęcie = packshot na tle do wymiany (ścieżka B), reszta — aranżacje.
        images: g.map((url, i) => (only && !only.has(url) ? { url, code: null, source: "skipped" } : { url, code: i === 0 ? "P C 0 1 0 9" : "L S 0 1 0 8", source: "model" })),
      };
    });
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results, model: "claude-haiku-5-5", costUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0 }) });
  });
}

// ---------- scenariusze ----------
const SCENARIOS = {};

SCENARIOS.dup = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Duplikaty ofert", /Skanuj całe konto/);
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Skanuj całe konto/);
    await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 });
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  r.groups = await ctx.page.locator("text=/^EAN \\d+/").count();
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok checkbox");
  r.checkbox = await interaction(ctx, () => ctx.page.locator('button[role="checkbox"][aria-label^="Zaznacz ofertę"]').first().click());
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Duplikaty ofert", /Skanuj całe konto/);
  return r;
};

SCENARIOS.cleanup = async (ctx) => {
  const r = {};
  const ids = activeIds();
  log("  krok enter");
  r.enter = await enterTool(ctx, "Analiza zaśmieconych ofert", /ID ofert do analizy/);
  log("  krok fillIds");
  r.fillIds = await interaction(ctx, async () => {
    await pasteText(ctx.page, "#cleanup-ids", ids.join("\n"));
  });
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /^Analizuj oferty$/);
    const dlg = ctx.page.getByRole("button", { name: /^Analizuj \d+ / });
    await dlg.waitFor({ timeout: 30000 });
    await dlg.click();
    await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 }).catch(() => {});
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
    await textOnPage(ctx.page, /Wyniki analizy/, 60000);
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok expand");
  r.expand = await interaction(ctx, () => clickBtn(ctx.page, /Szczegóły/));
  log("  krok checkbox");
  r.checkbox = await interaction(ctx, () => ctx.page.locator('button[role="checkbox"]:visible').nth(2).click());
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  if (SIZE <= 5000) {
    log("  krok loadImages");
    r.loadImages = await measureStep(ctx, async () => {
      await clickBtn(ctx.page, /Wczytaj zdjęcia \(bez analizy\)/);
      await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 }).catch(() => {});
      await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
    });
    log("  krok afterLoad");
    r.afterLoad = await snapshot(ctx);
    log("  krok scrollAfterLoad");
    r.scrollAfterLoad = await scrollTest(ctx);
  }
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Analiza zaśmieconych ofert", /ID ofert do analizy/);
  return r;
};

SCENARIOS.titles = async (ctx) => {
  const r = {};
  const lines = OFFERS.map((o) => `${o.id}\t${o.name}`).join("\n");
  log("  krok enter");
  r.enter = await enterTool(ctx, "Optymalizacja tytułów", /Edytuj ręcznie/);
  log("  krok fill");
  r.fill = await interaction(ctx, () => pasteText(ctx.page, ctx.page.locator("textarea").first(), lines));
  log("  krok manual");
  r.manual = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Edytuj ręcznie \(bez AI\)/);
    await H.nextFrame(ctx.page);
  });
  log("  krok typeInRow");
  r.typeInRow = await interaction(ctx, async () => {
    const inp = ctx.page.locator("table input:visible").first();
    await inp.click();
    await ctx.page.keyboard.type("ab", { delay: 30 });
  });
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /Eksport CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok ai");
  r.ai = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Optymalizuj tytuły \(AI\)/);
    const conf = ctx.page.getByRole("button", { name: /^Optymalizuj \d+ tytuł/ });
    if (await conf.waitFor({ timeout: 5000 }).then(() => true, () => false)) await conf.click();
    await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 }).catch(() => {});
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Optymalizacja tytułów", /Edytuj ręcznie/);
  return r;
};

SCENARIOS.copy = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Kopiowanie ofert", /Konto docelowe/);
  log("  krok picker");
  r.picker = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Wybierz z listy/);
    await textOnPage(ctx.page, /Dodaj zaznaczone/, 30000);
    for (let i = 0; i < 3; i++) {
      await clickBtn(ctx.page, /^Następne/);
      await sleep(400);
    }
    await ctx.page.keyboard.press("Escape");
  });
  const ids = activeIds().slice(0, 30);
  await pasteText(ctx.page, "#copy-offer-ids", ids.join("\n"));
  await ctx.page.locator("div.space-y-1\\.5", { hasText: "Konto docelowe (dokąd)" }).getByRole("combobox").click();
  await ctx.page.getByRole("option", { name: "ATRAPA B" }).click();
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Sprawdź bez kopiowania/);
    await sleep(500);
    await btnText(ctx.page, /^Przerwij/, { gone: true, timeout: 600000, polling: 500 });
    await textOnPage(ctx.page, /Eksport CSV|Wynik/, 120000).catch(() => {});
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /Eksport CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Kopiowanie ofert", /Konto docelowe/);
  return r;
};

SCENARIOS.disable = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Wyłączanie ofert", /Zakończ oferty/);
  log("  krok picker");
  r.picker = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Wybierz z listy/);
    await textOnPage(ctx.page, /Dodaj zaznaczone/, 30000);
    await ctx.page.locator('[aria-label="Zaznacz wszystko na stronie"]').first().click().catch(() => {});
    for (let i = 0; i < 3; i++) {
      await clickBtn(ctx.page, /^Następna/);
      await sleep(400);
    }
    await ctx.page.keyboard.press("Escape");
  });
  const ids = activeIds();
  log("  krok fillIds");
  r.fillIds = await interaction(ctx, () => pasteText(ctx.page, "#offer-ids", ids.join("\n")));
  log("  krok typeKey");
  r.typeKey = await interaction(ctx, async () => {
    await ctx.page.locator("#offer-ids").press("End");
    await ctx.page.keyboard.type("\n1", { delay: 30 });
    await ctx.page.keyboard.press("Backspace");
  });
  const endIds = ids.slice(0, 1000);
  await pasteText(ctx.page, "#offer-ids", endIds.join("\n"));
  await sleep(1000);
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /^Zakończ oferty/);
    const cnt = ctx.page.locator("#disable-confirm-count");
    await cnt.waitFor({ timeout: 90000 });
    await cnt.fill(String(endIds.length));
    await ctx.page.getByRole("button", { name: /^Zakończ$/ }).click({ timeout: 90000 });
    await textOnPage(ctx.page, /Eksport CSV/, 600000);
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /Eksport CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok exportXlsx");
  r.exportXlsx = await exportFile(ctx, /Eksport XLSX/, "xlsx").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Wyłączanie ofert", /Zakończ oferty/);
  return r;
};

SCENARIOS.descriptions = async (ctx) => {
  const r = {};
  const ids = activeIds();
  log("  krok enter");
  r.enter = await enterTool(ctx, "Edycja opisów", /Podejrzyj zmiany/);
  log("  krok fillIds");
  r.fillIds = await interaction(ctx, () => pasteText(ctx.page, "#desc-ids", ids.join("\n")));
  await clickBtn(ctx.page, /Znajdź i zamień w istniejącym tekście/);
  await ctx.page.getByPlaceholder("np. Wysyłka w 48h").first().fill("zapach");
  await ctx.page.getByPlaceholder(/np\. Wysyłka w 24h/).first().fill("aromat");
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Podejrzyj zmiany/);
    await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 }).catch(() => {});
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
    await btnText(ctx.page, /Przelicz bez wysyłania/, { timeout: 60000 });
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok expand");
  r.expand = await interaction(ctx, () => clickBtn(ctx.page, /Szczegóły/));
  log("  krok checkbox");
  r.checkbox = await interaction(ctx, () => ctx.page.locator('button[role="checkbox"]:visible').nth(3).click());
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  if (SIZE <= 5000) {
    log("  krok dryRun");
    r.dryRun = await measureStep(ctx, async () => {
      await clickBtn(ctx.page, /Przelicz bez wysyłania/);
      await ctx.page.getByRole("button", { name: /^Przelicz$/ }).click();
      await textOnPage(ctx.page, /Raport CSV/, 900000);
    });
    log("  krok exportCsv");
    r.exportCsv = await exportFile(ctx, /Raport CSV/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
    log("  krok exportXlsx");
    r.exportXlsx = await exportFile(ctx, /Raport XLSX/, "xlsx").catch((e) => ({ error: e.message.split("\n")[0] }));
  }
  log("  krok afterAll");
  r.afterAll = await snapshot(ctx);
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Edycja opisów", /Podejrzyj zmiany/);
  return r;
};

SCENARIOS.blocks = async (ctx) => {
  const r = {};
  await ctx.page.evaluate(async () => {
    const res = await fetch("/api/blocks/library", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Blok pomiarowy", type: "TEXT_ONLY", defaultPosition: "BOTTOM", contentHtml: "<p>Wysyłka w 24 godziny.</p>" }),
    });
    if (!res.ok) throw new Error("blok: " + res.status + " " + (await res.text()));
  });
  log("  krok enter");
  r.enter = await enterTool(ctx, "Dodatkowe akapity", /Blok pomiarowy/);
  await clickBtn(ctx.page, /^Zastosuj$/);
  log("  krok loadAll");
  r.loadAll = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Wczytaj wszystkie aktywne oferty konta/);
    await sleep(500);
    await ctx.page.waitForLoadState("networkidle", { timeout: 300000 });
  });
  const ids = activeIds().slice(0, 500);
  await pasteText(ctx.page, ctx.page.locator("textarea:visible").first(), ids.join("\n"));
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Sprawdź bez zapisywania/);
    await sleep(500);
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
    await textOnPage(ctx.page, /XLSX/, 300000);
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /^CSV$/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok exportXlsx");
  r.exportXlsx = await exportFile(ctx, /^XLSX$/, "xlsx").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Dodatkowe akapity", /Blok pomiarowy/);
  return r;
};

SCENARIOS.thumbs = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Poprawa miniatur", /Skanuj \(bez kosztów\)/);
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Skanuj \(bez kosztów\)/);
    await btnText(ctx.page, /^Przerwij$/, { timeout: 30000, polling: 100 }).catch(() => {});
    if (process.env.PERF_WATCH_SCAN) {
      // Diagnostyka zawieszeń skanu 08 (17.12): co 10 s stan postępu i pamięć karty.
      await watchUntil(ctx, () => ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Przerwij"), 600000, "[^\\n]{0,40}(Zdjęcia|Galerie|Lista|ofert|piksel)[^\\n]{0,50}");
    }
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
    await textOnPage(ctx.page, /Podsumowanie/, 60000);
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok classify");
  r.classify = await measureStep(ctx, async () => {
    await ctx.page.getByText("Włącz płatne funkcje").first().click();
    await clickBtn(ctx.page, /Oceń modelem…/);
    await ctx.page.getByRole("button", { name: /^Oceń \d+/ }).click();
    await sleep(500);
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 500 });
  });
  log("  krok afterClassify");
  r.afterClassify = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok filter");
  r.filter = await interaction(ctx, () => ctx.page.locator('[role="tab"]:visible, button:visible', { hasText: /Do obróbki|Wszystkie/ }).first().click());
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  log("  krok exportCsv");
  r.exportCsv = await exportFile(ctx, /^CSV$/, "csv").catch((e) => ({ error: e.message.split("\n")[0] }));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Poprawa miniatur", /Skanuj \(bez kosztów\)/);
  return r;
};

/** 08: obróbka modelem ≥ 30 zdjęć (wybrane oferty: pierwsze zdjęcie = scena) + zwolnienie modelu. */
SCENARIOS.thumbmodel = async (ctx) => {
  const r = {};
  const kindScene = (o) => {
    const id = Number(o.id.slice(-4));
    return (id * 2654435761) % 10 >= 8;
  };
  const ids = OFFERS.filter((o) => o.status === "ACTIVE" && kindScene(o)).slice(0, Number(process.env.MODEL_IMAGES || 32)).map((o) => o.id);
  r.modelOffers = ids.length;
  r.procBefore = await H.processMemory(ctx.browserCdp);
  await enterTool(ctx, "Poprawa miniatur", /Skanuj \(bez kosztów\)/);
  await ctx.page.getByText("Wybrane oferty (ID)").first().click();
  await pasteText(ctx.page, ctx.page.locator("textarea:visible").first(), ids.join("\n"));
  log("  krok scan");
  r.scan = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Skanuj \(bez kosztów\)/);
    await sleep(500);
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 600000, polling: 500 });
  });
  await ctx.page.getByText("Włącz płatne funkcje").first().click();
  await clickBtn(ctx.page, /Oceń modelem…/);
  await ctx.page.getByRole("button", { name: /^Oceń \d+/ }).click();
  await sleep(500);
  await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 600000, polling: 500 });
  // Silnik: tylko model (każde zdjęcie przez IS-Net).
  await ctx.page.locator("#thumb-engine").click();
  await ctx.page.getByRole("option", { name: /Tylko model IS-Net/ }).click();
  const consent = ctx.page.locator("button:visible", { hasText: /^Włącz model…$/ });
  if (await consent.count()) {
    await consent.click();
    await ctx.page.getByRole("button", { name: /^Włącz model$/ }).click();
  }
  log("  krok process");
  r.process = await measureStep(ctx, async () => {
    await ctx.page.getByRole("button", { name: /^Przygotuj poprawki \(\d+\)/ }).click();
    await sleep(1000);
    // koniec: brak kart „w toku”
    await ctx.page.waitForFunction(() => !/Przygotowuję|w toku|Obrabiam/i.test(document.body.innerText), null, { polling: 1000, timeout: 1200000 });
  });
  log("  krok afterProcess");
  r.afterProcess = await snapshot(ctx);
  r.processedText = await ctx.page.evaluate(() => (document.body.innerText.match(/Gotowe[^\n]{0,40}|do ręcznej weryfikacji[^\n]{0,20}/gi) || []).slice(0, 6));
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  // Wyjście z narzędzia i 65 s bez obróbki: czy model zniknął z pamięci?
  await H.rail(ctx.page, "Optymalizacja tytułów").click();
  await sleep(3000);
  log("  krok afterExit");
  r.afterExit = await snapshot(ctx);
  if (!ctx.noCycles) {
    await sleep(62000);
    log("  krok afterIdle65s");
    log("  krok afterIdle65s");
    r.afterIdle65s = await snapshot(ctx);
  }
  return r;
};

/** 09: indeks EAN, wyszukanie, edytor, białe tło modelem; potem wyjście i 65 s bezczynności. */
SCENARIOS.ean = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Zmiana zdjęć po EAN", /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/);
  log("  krok index");
  r.index = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/);
    await sleep(1000);
    await btnText(ctx.page, /^Przerwij$/, { gone: true, timeout: 900000, polling: 1000 });
    await btnText(ctx.page, /Synchronizuj zmiany/, { timeout: 60000 });
  });
  log("  krok afterIndex");
  r.afterIndex = await snapshot(ctx);
  // oferta z grupy ≥ 2 pod tym samym EAN
  const counts = new Map();
  for (const o of OFFERS) if (o.ean && o.status === "ACTIVE") counts.set(o.ean, (counts.get(o.ean) || 0) + 1);
  const target = OFFERS.find((o) => o.status === "ACTIVE" && counts.get(o.ean) >= 3) || OFFERS.find((o) => o.ean);
  log("  krok search");
  r.search = await interaction(ctx, async () => {
    await ctx.page.getByPlaceholder(/Numer oferty albo link/).fill(target.id);
    await clickBtn(ctx.page, /^Szukaj$/);
    await btnText(ctx.page, /Zmień zdjęcia/, { timeout: 60000 });
  });
  log("  krok editor");
  r.editor = await measureStep(ctx, async () => {
    await clickBtn(ctx.page, /Zmień zdjęcia/);
    await ctx.page.locator('[aria-label="Galeria przed zmianą"]').first().waitFor({ timeout: 120000 });
  });
  r.procBeforeModel = await H.processMemory(ctx.browserCdp);
  const scene = fs.readFileSync(path.join(__dirname, "img", "scene-1600.jpg"));
  log("  krok white");
  r.white = await measureStep(ctx, async () => {
    await ctx.page.setInputFiles('input[type="file"]', { name: "scena.jpg", mimeType: "image/jpeg", buffer: scene });
    await btnText(ctx.page, /^Białe tło/, { timeout: 60000 });
    await clickBtn(ctx.page, /^Białe tło/);
    const ok = ctx.page.getByRole("button", { name: /Włącz model i obrób/ });
    if (await ok.waitFor({ timeout: 5000 }).then(() => true, () => false)) await ok.click();
    await watchUntil(ctx, () => /Białe tło: [^\n]*(przeszła|nie przeszła|odrzuc|błąd)/i.test(document.body.innerText), Number(process.env.WHITE_TIMEOUT || 420000));
  });
  r.whiteText = await ctx.page.evaluate(() => (document.body.innerText.match(/Białe tło: [^\n]{0,80}/) || [""])[0]).catch(() => "");
  log("  krok afterModel");
  r.afterModel = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  await H.rail(ctx.page, "Optymalizacja tytułów").click();
  await sleep(3000);
  log("  krok afterExit");
  r.afterExit = await snapshot(ctx);
  if (!ctx.noCycles) {
    await sleep(62000);
    log("  krok afterIdle65s");
    log("  krok afterIdle65s");
    r.afterIdle65s = await snapshot(ctx);
  }
  return r;
};

SCENARIOS.republish = async (ctx) => {
  const r = {};
  log("  krok enter");
  r.enter = await enterTool(ctx, "Oferty z wznawianiem", /Szukaj/);
  log("  krok main");
  r.main = await measureStep(ctx, async () => {
    const b = ctx.page.getByRole("button", { name: "Szukaj", exact: true });
    r.searchDisabled = await b.isDisabled();
    await b.click({ timeout: 120000 });
    await sleep(1000);
    await btnText(ctx.page, /Przerwij dosprawdzanie/, { gone: true, timeout: 900000, polling: 1000 });
    await btnText(ctx.page, /^Szukaj$/, { timeout: 120000 });
  });
  log("  krok afterMain");
  r.afterMain = await snapshot(ctx);
  log("  krok scroll");
  r.scroll = await scrollTest(ctx);
  log("  krok showMore");
  r.showMore = await interaction(ctx, () => clickBtn(ctx.page, /Pokaż kolejne/));
  log("  krok cycles");
  r.cycles = await cycles(ctx, "Oferty z wznawianiem", /Szukaj/);
  return r;
};

/** Długa sesja: wszystkie narzędzia po kolei na jednym koncie, bez przeładowania strony. */
SCENARIOS.session = async (ctx) => {
  const r = { steps: [] };
  const order = ["titles", "descriptions", "blocks", "cleanup", "thumbs", "ean", "copy", "disable", "dup", "republish"];
  for (const name of order) {
    const t = Date.now();
    let res;
    try {
      res = await SESSION_STEPS[name](ctx);
    } catch (e) {
      res = { error: String(e.message).split("\n")[0] };
    }
    await H.rail(ctx.page, "Optymalizacja tytułów").click();
    await sleep(1500);
    const snap = await snapshot(ctx);
    r.steps.push({ tool: name, ms: Date.now() - t, ...snap, ...(res?.error ? { error: res.error } : {}) });
    log(`  sesja: ${name} ${Math.round((Date.now() - t) / 1000)} s, sterta ${snap.heapMB} MB, karta ${snap.procMB?.total} MB, DOM ${snap.domNodesAll}`);
  }
  return r;
};
/** W długiej sesji ta sama praca, ale bez cykli wyjść (to robi sama sesja). */
const SESSION_STEPS = {};
for (const k of ["titles", "descriptions", "blocks", "cleanup", "thumbs", "ean", "copy", "disable", "dup", "republish"]) {
  SESSION_STEPS[k] = async (ctx) => {
    return SCENARIOS[k]({ ...ctx, noCycles: true });
  };
}

// ---------- przebieg ----------
async function runOnce(run) {
  H.freshAccount(`${TOOL}-${run}`);
  if (TOOL === "copy" || TOOL === "session") {
    const acc = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", ".data", "allegro-accounts.json"), "utf8"));
    acc.accounts.push({ id: "atrapa-b", label: "ATRAPA B", env: "sandbox", accessToken: `b-${Date.now()}`, refreshToken: "x", expiresAt: 99999999999999 });
    fs.writeFileSync(path.join(__dirname, "..", "..", ".data", "allegro-accounts.json"), JSON.stringify(acc));
  }
  await H.setMockSize(SIZE);
  const ctx = await H.launch(PROFILE, { stubs: stubAI });
  ctx.run = run;
  const errors = [];
  ctx.page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  ctx.page.on("crash", () => { errors.push("KARTA ULEGŁA AWARII (crash)"); log("  KARTA ULEGŁA AWARII"); });
  ctx.page.on("close", () => log("  karta zamknięta"));
  ctx.browser.on("disconnected", () => log("  przeglądarka rozłączona"));
  try {
    const t0 = Date.now();
    await ctx.page.goto(H.APP, { waitUntil: "networkidle" });
    const load = { ms: Date.now() - t0, ...(await H.readPerf(ctx.page)), jsBytesAtStart: ctx.net.jsBytes };
    const start = await snapshot(ctx);
    const res = await SCENARIOS[TOOL](ctx);
    if (process.argv.includes("--heap-snapshot")) {
      log("  krok heapSnapshot");
      res.heapSnapshot = await heapSnapshotSummary(ctx).catch((e) => ({ error: e.message }));
      log("  sterta:", JSON.stringify(res.heapSnapshot).slice(0, 900));
    }
    return { run, load, start, ...res, net: { ...ctx.net }, mock: await H.mockStats(), pageErrors: errors.slice(0, 10) };
  } finally {
    await ctx.browser.close();
  }
}

(async () => {
  loadData(SIZE);
  // --append: dopisuje przebieg do istniejącego pliku (pomiar porcjami — polecenia w tle giną po ~10 min).
  const file = path.join(OUT, `${TOOL}-${PROFILE}-${SIZE}.json`);
  const runs = process.argv.includes("--append") && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).runs : [];
  const base = runs.length;
  for (let i = 1; i <= RUNS; i++) {
    log(`${TOOL} ${PROFILE} ${SIZE} — przebieg ${i}/${RUNS}`);
    const res = await runOnce(base + i);
    runs.push(res);
    const m = res.main || res.process || res.index || {};
    log(`  główna operacja ${m.ms} ms, najdłuższe zadanie ${m.longestTaskMs} ms, TBT ${m.tbtMs} ms, klatka ${m.maxFrameMs} ms, szczyt karty ${m.peakProcMB?.total} MB`);
    fs.writeFileSync(file, JSON.stringify({ tool: TOOL, profile: PROFILE, size: SIZE, when: new Date().toISOString(), runs, median: H.medianDeep(runs) }, null, 2));
  }
  log("zapisano", path.join(OUT, `${TOOL}-${PROFILE}-${SIZE}.json`));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
