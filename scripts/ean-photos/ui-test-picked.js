/**
 * Test UI zakładki 09 — tryb „Wybierz zdjęcia kliknięciem” (03.12) w izolacji, na atrapie Allegro
 * (`scripts/ean-photos/ui-mock.js`, reguła „zdjęcie z opisu zostaje w galerii” włączona).
 *
 * Sprawdza: klik w zdjęcie galerii włącza tryb i znacznik W1; samo usunięcie (bez nowych plików) razem
 * z opisem; „Ten sam wybór w zaznaczonych ofertach”; wybór i odznaczenie zdjęcia kliknięciem w OPISIE;
 * jedno zdjęcie → dwa nowe; publikacja (galeria i opis w atrapie), wyczyszczenie wyboru po zapisie; 375 px.
 * Z `MOCK_ARGS=--many=N` (atrapa z N dodatkowymi ofertami) mierzy zamiast tego czas kliknięcia przy
 * wszystkich wierszach na ekranie i CPU spowolnionym 4× (jak w PERFORMANCE_AUDIT §8).
 *
 * Uruchomienie (atrapa, serwer, test, sprzątanie jednym poleceniem, Git Bash):
 *   bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <katalog>/node_modules/playwright-core ui-test-picked.js
 *   bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <katalog>/node_modules/playwright-core ui-test-picked.js --many=150
 */
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const MOCK = process.env.ATRAPA;
const BASE = process.env.APP_URL || "http://localhost:3000";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const MANY = Number((/--many=(\d+)/.exec(process.env.MOCK_ARGS || "") || [])[1] || 0);

const A = { id: "70100000001", token: "tok-a" };
const B = { id: "70200000001", token: "tok-b" };

let failed = 0;
function check(cond, name, extra) {
  if (cond) console.log(`OK   ${name}`);
  else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ` — ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`);
  }
}

async function mockOffer(o) {
  const res = await fetch(`${MOCK}/sale/product-offers/${o.id}`, { headers: { Authorization: `Bearer ${o.token}` } });
  return res.json();
}
const items = (offer) => (offer.description?.sections ?? []).flatMap((s) => s.items ?? []);
const descImgs = (offer) => items(offer).filter((i) => i.type === "IMAGE").map((i) => i.url);
const descTexts = (offer) => items(offer).filter((i) => i.type === "TEXT").map((i) => i.content);
const gallery = (offer) => (offer.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

async function pngFile(browser, color, radius) {
  const p = await browser.newPage({ viewport: { width: 800, height: 800 } });
  await p.setContent(
    `<body style="margin:0;background:#fff"><div style="position:absolute;left:250px;top:150px;width:300px;height:500px;background:${color};border-radius:${radius}px"></div></body>`,
  );
  const png = await p.screenshot({ type: "png" });
  await p.close();
  return png;
}

async function openEditor(page) {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByText("Zmiana zdjęć po EAN", { exact: true }).first().click();
  await page.getByRole("button", { name: /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/ }).click();
  await waitText(page, "Synchronizuj zmiany", 180_000);
  await page.getByPlaceholder(/Numer oferty albo link/).fill(A.id);
  await page.getByRole("button", { name: "Szukaj" }).first().click();
  const change = page.getByRole("button", { name: /Zmień zdjęcia/ }).first();
  await change.waitFor({ timeout: 60_000 });
  await change.click();
}

/** Klik w kafel (selektor CSS + indeks) i czas do następnej klatki — w tym render Reacta. */
async function timedClick(page, selector, index, markText) {
  return page.evaluate(
    async ({ selector, index, markText }) => {
      const el = document.querySelectorAll(selector)[index];
      if (!el) return { ms: -1, mark: false };
      const t0 = performance.now();
      el.click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      const ms = performance.now() - t0;
      const now = document.querySelectorAll(selector)[index];
      return { ms, mark: markText ? (now?.innerText ?? "").includes(markText) : true };
    },
    { selector, index, markText },
  );
}

async function perf(browser, page) {
  await openEditor(page);
  const total = MANY + 2;
  await page.waitForFunction((n) => document.querySelectorAll('[aria-label="Galeria przed zmianą"]').length >= Math.min(n, 40), total, {
    timeout: 120_000,
  });
  // Wszystkie wiersze na ekranie — najgorszy przypadek (domyślnie 40 na stronę).
  for (let i = 0; i < 20; i++) {
    const more = page.getByRole("button", { name: /^Pokaż kolejne/ });
    if ((await more.count()) === 0) break;
    await more.click();
  }
  const rowsShown = await page.locator('[aria-label="Galeria przed zmianą"]').count();
  check(rowsShown === total, `wydajność: wszystkie ${total} oferty na ekranie`, rowsShown);
  const tiles = await page.locator('[aria-label="Galeria przed zmianą"] button').count();
  console.log(`     kafli galerii na ekranie: ${tiles}`);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const sel = '[aria-label="Galeria przed zmianą"] button';
  const times = [];
  const works = [];
  // Pierwszy klik przełącza tryb (przerysowuje wszystkie wiersze raz) — mierzony osobno.
  const first = await timedClick(page, sel, 1, "W1");
  console.log(`     klik 1 (włącza tryb „wybrane zdjęcia”): ${first.ms.toFixed(0)} ms`);
  check(first.mark, "wydajność: pierwszy klik pokazuje W1");
  await cdp.send("Performance.enable");
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  // Punkt odniesienia: klik w nagłówek, który niczego nie zmienia — ile trwa sama „następna klatka” na tej stronie.
  const base = [];
  for (let i = 0; i < 5; i++) base.push((await timedClick(page, "h1", 0, null)).ms);
  console.log(`     odniesienie (klik bez zmiany, CPU 4×): ${base.map((t) => t.toFixed(0)).join(", ")} ms`);
  for (const idx of [9, 2, 17, 8 * 60 + 3, 8 * 120 + 5, 8 * 140 + 1, 8 * 60 + 3]) {
    const m0 = await metrics();
    const r = await timedClick(page, sel, Math.min(idx, tiles - 1), null);
    const m1 = await metrics();
    const d = (k) => ((m1[k] - m0[k]) * 1000).toFixed(0);
    console.log(
      `     klik: ${r.ms.toFixed(0)} ms (skrypt ${d("ScriptDuration")}, style ${d("RecalcStyleDuration")}, układ ${d("LayoutDuration")}, wątek główny razem ${d("TaskDuration")}, węzły DOM ${m1.Nodes})`,
    );
    times.push(r.ms);
    works.push((m1.ScriptDuration - m0.ScriptDuration + m1.RecalcStyleDuration - m0.RecalcStyleDuration + m1.LayoutDuration - m0.LayoutDuration) * 1000);
  }
  const baseMax = Math.max(...base);
  const workMax = Math.max(...works);
  if (process.env.TRACE) {
    // Diagnostyka: ślad osi czasu jednego kliknięcia w widoczny wiersz (pierwszy wybór w nim) — suma czasu zdarzeń.
    const events = [];
    cdp.on("Tracing.dataCollected", (e) => events.push(...e.value));
    const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
    await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
    const r = await timedClick(page, sel, 8 * 4 + 1, null);
    await page.waitForTimeout(300);
    await cdp.send("Tracing.end");
    await done;
    const main = events.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain");
    const sum = new Map();
    for (const e of events) {
      if (main && (e.pid !== main.pid || e.tid !== main.tid)) continue;
      if (e.ph !== "X" || !e.dur) continue;
      sum.set(e.name, (sum.get(e.name) ?? 0) + e.dur / 1000);
    }
    console.log(`     ślad: klik ${r.ms.toFixed(0)} ms`);
    for (const [k, ms] of [...sum.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18)) console.log(`     ślad: ${ms.toFixed(1)} ms  ${k}`);
  }
  if (process.env.PROFILE) {
    // Diagnostyka: profil CPU jednego kliknięcia, czas własny funkcji (top 20).
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
    await timedClick(page, sel, 8 * 30 + 2, null);
    const { profile } = await cdp.send("Profiler.stop");
    const self = new Map();
    const dt = profile.timeDeltas;
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, i) => {
      const n = byId.get(id);
      const cf = n.callFrame;
      const k = `${cf.functionName || "(anon)"} ${(cf.url || "").split("/").pop()}:${cf.lineNumber}`;
      self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
    });
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
    for (const [k, ms] of top) console.log(`     profil: ${ms.toFixed(1)} ms  ${k}`);
  }
  const max = Math.max(...times);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(`     kolejne kliki (CPU 4×): średnio ${avg.toFixed(0)} ms, najdłużej ${max.toFixed(0)} ms — ${times.map((t) => t.toFixed(0)).join(", ")}`);
  // Kryteria: praca strony na klik (skrypt + style + układ — to, za co odpowiada nasz kod) < 100 ms przy CPU 4×;
  // czas do klatki bez dławienia < 150 ms. Czas do klatki przy dławieniu zależy od „Commit” kompozytora w Chrome
  // bez okna (renderowanie programowe; ślad 03.12: 337 z 406 ms) — wypisujemy go, ale nie oceniamy.
  check(workMax < 100, "wydajność: praca strony na klik < 100 ms (CPU 4×)", `${workMax.toFixed(0)} ms`);
  console.log(`     (odniesienie przy CPU 4×: ${baseMax.toFixed(0)} ms; najdłuższy klik ${max.toFixed(0)} ms)`);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const fast = [];
  // Pierwszy wybór w kolejnych WIDOCZNYCH wierszach — najcięższy przypadek dla prawdziwego kliknięcia.
  for (const row of [5, 6, 7, 1, 2]) fast.push((await timedClick(page, sel, 8 * row + 2, null)).ms);
  const fastMax = Math.max(...fast);
  console.log(`     kliki w widoczne wiersze bez dławienia (CPU 1×): ${fast.map((t) => t.toFixed(0)).join(", ")} ms`);
  check(fastMax < 150, "wydajność: klik w widoczny wiersz < 150 ms (CPU 1×, 152 oferty na ekranie)", `${fastMax.toFixed(0)} ms`);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

  const copy = page.getByRole("button", { name: "Ten sam wybór w zaznaczonych ofertach" }).first();
  const c0 = await metrics();
  const t0 = Date.now();
  await copy.click();
  await waitText(page, "Ten sam wybór w", 30_000);
  const c1 = await metrics();
  const cd = (k) => ((c1[k] - c0[k]) * 1000).toFixed(0);
  console.log(
    `     „Ten sam wybór w zaznaczonych ofertach” (${total - 1} ofert, CPU 4×): ${Date.now() - t0} ms (skrypt ${cd("ScriptDuration")}, style ${cd("RecalcStyleDuration")}, układ ${cd("LayoutDuration")}, wątek główny ${cd("TaskDuration")})`,
  );
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.screenshot({ path: path.join(OUT, "ean-wybrane-wydajnosc.png"), fullPage: false });
}

async function functional(browser, page) {
  const beforeA = await mockOffer(A);
  const beforeB = await mockOffer(B);
  const n1 = await pngFile(browser, "#c0392b", 40);
  const n2 = await pngFile(browser, "#2c7be5", 160);

  await openEditor(page);
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria przed zmianą"]').length >= 2, null, { timeout: 60_000 });
  const rowA = page.locator("div.inset-surface", { hasText: A.id });
  const rowB = page.locator("div.inset-surface", { hasText: B.id });
  const before = (row) => row.locator('[aria-label="Galeria przed zmianą"] button');
  const afterTiles = (row) => row.locator('[aria-label="Galeria po zmianie"] > *');
  const descBtns = (row) => row.locator('[aria-label="Zdjęcia w opisie"] button');

  // 1. Klik w 2. zdjęcie galerii oferty A (tył) — tryb włącza się sam, znacznik W1.
  await before(rowA).nth(1).click();
  const radio = page.getByRole("radio", { name: "Wybierz zdjęcia kliknięciem" });
  check((await radio.getAttribute("aria-checked")) === "true", "klik w zdjęcie włącza tryb „Wybierz zdjęcia kliknięciem”");
  check((await before(rowA).nth(1).innerText()).includes("W1"), "oferta A: tył ma znacznik W1");
  check((await before(rowA).nth(1).getAttribute("aria-pressed")) === "true", "oferta A: kafel wybrany (aria-pressed)");
  await rowA.getByText("Wybrane: 1 — znikną (brak nowych zdjęć)").waitFor({ timeout: 10_000 });
  check(true, "oferta A: bez nowych plików — wybrane zdjęcie zniknie");

  // 2. Samo usunięcie: galeria A = tylko przód, tył znika też z opisu.
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria po zmianie"]').length >= 1, null, { timeout: 10_000 });
  check((await afterTiles(rowA).count()) === 1, "oferta A: po usunięciu 1 zdjęcie w galerii", await afterTiles(rowA).count());
  const descA0 = await rowA.locator('[aria-label="Zdjęcia w opisie"]').innerText();
  check(descA0.includes("opis: podmienione 0, usunięte 1"), "oferta A: tył znika z opisu", descA0);

  // 3. Ten sam wybór w zaznaczonych ofertach → B (ten sam plik tyłu).
  await rowA.getByRole("button", { name: "Ten sam wybór w zaznaczonych ofertach" }).click();
  await waitText(page, "Ten sam wybór w 1 ofercie.");
  check((await before(rowB).nth(1).innerText()).includes("W1"), "oferta B: wybór skopiowany (tył = W1)");
  check((await afterTiles(rowB).count()) === 2, "oferta B: po usunięciu 2 zdjęcia (przód, trzecie)", await afterTiles(rowB).count());

  // 4. Wybór kliknięciem w OPISIE oferty B (przód) i odznaczenie.
  await descBtns(rowB).first().click();
  check((await before(rowB).nth(0).innerText()).includes("W2"), "oferta B: klik w zdjęcie opisu wybiera ten sam plik w galerii (W2)");
  await rowB.getByText("Wybrane: 2").waitFor({ timeout: 5_000 });
  await descBtns(rowB).first().click();
  await rowB.getByText("Wybrane: 1").waitFor({ timeout: 5_000 });
  check(!(await before(rowB).nth(0).innerText()).includes("W2"), "oferta B: drugi klik w opisie odznacza");

  // 5. Dwa nowe pliki: jedno wybrane zdjęcie → dwa nowe na jego miejscu.
  await page.setInputFiles('input[type="file"]', [
    { name: "nowy-tyl-1.png", mimeType: "image/png", buffer: n1 },
    { name: "nowy-tyl-2.png", mimeType: "image/png", buffer: n2 },
  ]);
  await rowA.getByText("Wybrane: 1 → nowe: 1 + 1 dodatkowe za W1").waitFor({ timeout: 30_000 });
  check(true, "oferta A: „Wybrane: 1 → nowe: 1 + 1 dodatkowe za W1”");
  check((await afterTiles(rowA).count()) === 3, "oferta A: galeria po = przód + 2 nowe", await afterTiles(rowA).count());
  check((await afterTiles(rowB).count()) === 4, "oferta B: galeria po = przód + 2 nowe + trzecie", await afterTiles(rowB).count());
  const descA1 = await rowA.locator('[aria-label="Zdjęcia w opisie"]').innerText();
  check(/opis: podmienione 1(?!,)/.test(descA1), "oferta A: w opisie tył → N1", descA1);
  await page.screenshot({ path: path.join(OUT, "ean-wybrane-podglad.png"), fullPage: true });

  // 6. Publikacja.
  const publish = page.getByRole("button", { name: /^Opublikuj \(2\)/ });
  await publish.waitFor({ timeout: 10_000 });
  await publish.click();
  const dialog = page.getByRole("dialog");
  await waitText(page, "Opublikować zmianę zdjęć w 2 ofertach?");
  const dlg = await dialog.innerText();
  check(dlg.includes("Wybierz zdjęcia kliknięciem") && dlg.includes("nowych zdjęć: 2"), "dialog: tryb i liczba nowych zdjęć", dlg);
  check(dlg.includes("Opis zmieni się w 1 ofercie"), "dialog: opis zmieni się w 1 ofercie", dlg);
  await dialog.getByRole("button", { name: /^Opublikuj 2 oferty/ }).click();
  await waitText(page, "Ostatnia publikacja: 2 / 2", 120_000);
  const t = await bodyText(page);
  check(/zmieniono 2/.test(t), "publikacja: zmieniono 2", t.match(/Ostatnia publikacja:[^\n]*/)?.[0]);

  const afterA = await mockOffer(A);
  const afterB = await mockOffer(B);
  const gA = gallery(afterA);
  const gB = gallery(afterB);
  check(gA.length === 3 && gA[0] === gallery(beforeA)[0] && /\/nowe$/.test(gA[1]) && /\/nowe$/.test(gA[2]) && gA[1] !== gA[2], "Allegro A: galeria = przód, N1, N2", gA);
  check(JSON.stringify(descImgs(afterA)) === JSON.stringify([gA[0], gA[1]]), "Allegro A: opis = przód, N1", descImgs(afterA));
  check(JSON.stringify(descTexts(afterA)) === JSON.stringify(descTexts(beforeA)), "Allegro A: tekst opisu nietknięty");
  check(
    gB.length === 4 && gB[0] === gallery(beforeB)[0] && /\/nowe$/.test(gB[1]) && /\/nowe$/.test(gB[2]) && gB[3] === gallery(beforeB)[2],
    "Allegro B: galeria = przód, N1, N2, trzecie",
    gB,
  );
  check(JSON.stringify(descImgs(afterB)) === JSON.stringify(descImgs(beforeB)), "Allegro B: opis bez zmian", descImgs(afterB));
  check(!gA.includes(gallery(beforeA)[1]) && !gB.includes(gallery(beforeB)[1]), "Allegro: stary tył zniknął z obu galerii");

  await waitText(page, "Nic jeszcze nie wybrano", 30_000);
  check(true, "po zapisie wybór zmienionych ofert wyczyszczony");

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(600);
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  check(sw <= 375, "375 px bez przewijania w poziomie", `scrollWidth ${sw}`);
  await page.screenshot({ path: path.join(OUT, "ean-wybrane-375.png"), fullPage: false });
}

(async () => {
  if (!MOCK) throw new Error("Brak ATRAPA=http://127.0.0.1:PORT");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    if (MANY > 0) await perf(browser, page);
    else await functional(browser, page);
    check(errors.length === 0, "brak błędów strony", errors);
  } catch (err) {
    failed++;
    console.log(`FAIL przerwane: ${err && err.message ? err.message.split("\n")[0] : err}`);
    try {
      const pages = browser.contexts().flatMap((c) => c.pages());
      const p = pages[pages.length - 1];
      if (p) {
        await p.screenshot({ path: path.join(OUT, "ean-wybrane-blad.png"), fullPage: true });
        console.log((await p.evaluate(() => document.body.innerText)).slice(0, 3000));
      }
    } catch {
      /* zrzut best-effort */
    }
  } finally {
    await browser.close();
  }
  console.log(failed === 0 ? "WSZYSTKO OK" : `NIE PRZESZŁO: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
