/**
 * Test UI zakładki 04 „Analiza zaśmieconych ofert” w izolacji — pełny serwer `next dev` na atrapie
 * Allegro (`scripts/cleanup/ui-mock.js`, reguła „zdjęcie z opisu zostaje w galerii” włączona).
 * Sprawdza poprawkę z 10.11: infografika, która jest też w OPISIE, znika z galerii i z opisu jednym
 * zapisem (tekst zostaje); podgląd mówi, ile zniknie z opisu; „Zaznacz wszystkie”; „Przywróć” cofa
 * galerię i opis; widok 375 px.
 *
 * Analizę modelem podstawia `page.route` (werdykty z góry — bez Anthropic, bez kosztu); usuwanie
 * i przywracanie idą PRAWDZIWYMI trasami serwera do atrapy Allegro.
 *
 * Całość jednym poleceniem: `bash scripts/cleanup/run-ui-test.sh <katalog-wyników> <…>/node_modules/playwright-core`.
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const MOCK = process.env.ATRAPA;
const BASE = process.env.APP_URL || "http://localhost:3000";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const A = "70400000001";
const B = "70400000002";
const TOKEN = "tok-a";

let failed = 0;
function check(cond, name, extra) {
  if (cond) console.log(`OK   ${name}`);
  else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ` — ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`);
  }
}

async function mockOffer(id) {
  const res = await fetch(`${MOCK}/sale/product-offers/${id}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  return res.json();
}
const items = (o) => (o.description?.sections ?? []).flatMap((s) => s.items ?? []);
const descImgs = (o) => items(o).filter((i) => i.type === "IMAGE").map((i) => i.url);
const descTexts = (o) => items(o).filter((i) => i.type === "TEXT").map((i) => i.content);
const gallery = (o) => (o.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

/** Wynik „analizy” jednej oferty: naruszenia = wskazane pozycje galerii (1-indeksowane). */
function analysisResult(offer, violations) {
  const g = gallery(offer);
  const images = g.map((url, i) => {
    const v = violations.includes(i + 1);
    return {
      url,
      position: i + 1,
      isThumbnail: i === 0,
      verdict: v ? "VIOLATION" : "CLEAN",
      categories: v ? ["INFOGRAPHIC"] : [],
      reason: v ? "Plansza z tekstem." : "Zdjęcie produktu.",
      confidence: v ? 1 : 0,
      source: "cache",
      analysisMode: "infographic",
    };
  });
  return {
    offerId: String(offer.id),
    name: offer.name,
    status: "ACTIVE",
    thumbnail: g[0],
    imageCount: g.length,
    violationCount: violations.length,
    uncertainCount: 0,
    failedCount: 0,
    maxConfidence: violations.length ? 1 : 0,
    images,
    catalogOnly: false,
    catalogImages: [],
    descriptionImages: descImgs(offer),
  };
}

(async () => {
  if (!MOCK) throw new Error("Brak ATRAPA=http://127.0.0.1:PORT");
  const beforeA = await mockOffer(A);
  const beforeB = await mockOffer(B);
  const VIOL = { [A]: [2, 3, 4], [B]: [3] };

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  const removeCalls = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
    page.on("request", (r) => r.url().includes("/api/cleanup/remove") && removeCalls.push(JSON.parse(r.postData() || "{}")));
    await page.route("**/api/cleanup/analyze", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const results = [];
      for (const id of body.offerIds ?? []) results.push(analysisResult(await mockOffer(id), VIOL[id] ?? []));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ results, analyzedImages: 0, cachedImages: 7, failedImages: 0 }),
      });
    });

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.getByText("Analiza zaśmieconych ofert", { exact: true }).first().click();
    // Zakładka ładuje się dynamicznie — wpis przed podpięciem Reacta przepada („0 ofert”).
    await page.waitForLoadState("networkidle");
    const ids = page.locator("#cleanup-ids");
    for (let i = 0; i < 10; i++) {
      await ids.fill(`${A}\n${B}`);
      if ((await bodyText(page)).includes("2 oferty")) break;
      await page.waitForTimeout(1000);
    }
    await waitText(page, "2 oferty", 10_000);
    await page.getByRole("button", { name: "Analizuj oferty" }).click();
    await waitText(page, "Wyniki analizy");
    await waitText(page, "Zaznaczono 4");
    check(true, "analiza (podstawiona): 4 naruszenia w 2 ofertach zaznaczone automatycznie");

    // „Zaznacz wszystkie”
    const selectAll = page.getByRole("button", { name: /^Zaznacz wszystkie \(\d+\)$/ });
    check(await selectAll.isDisabled(), "„Zaznacz wszystkie” nieaktywne, gdy wszystko zaznaczone");
    await page.getByRole("button", { name: "Odznacz wszystko" }).click();
    await waitText(page, "Zaznaczono 0");
    check((await selectAll.textContent()).includes("(4)"), "„Zaznacz wszystkie (4)” po odznaczeniu", await selectAll.textContent());
    check(await selectAll.isEnabled(), "„Zaznacz wszystkie” aktywne po odznaczeniu");
    await selectAll.click();
    await waitText(page, "Zaznaczono 4");
    check(true, "„Zaznacz wszystkie” przywraca 4 zdjęcia w 2 ofertach");

    // Podgląd (domyślny tryb próbny)
    await page.getByRole("button", { name: "Podejrzyj zmiany" }).click();
    await page.getByRole("button", { name: "Pokaż podgląd" }).click();
    await waitText(page, "Z OPISU oferty zniknie 2 zdjęcia");
    check(true, "podgląd: „Z OPISU oferty zniknie 2 zdjęcia” przy ofercie z infografikami w opisie");
    const afterPreviewA = await mockOffer(A);
    check(JSON.stringify(gallery(afterPreviewA)) === JSON.stringify(gallery(beforeA)), "podgląd nic nie zapisał w Allegro");

    // Zapis
    await page.locator("label", { hasText: "Podgląd zmian (dry-run)" }).locator('button[role="checkbox"]').click();
    await page.getByRole("button", { name: "Usuń zaznaczone zdjęcia" }).click();
    await page.getByRole("button", { name: "Usuń zdjęcia" }).click();
    await waitText(page, "Zaznaczono 0", 90_000);
    const text = await bodyText(page);
    check(text.includes("Z opisu usunięto 2 zdjęcia"), "raport: „Z opisu usunięto 2 zdjęcia … potwierdzone odczytem”");
    const lastRemove = removeCalls[removeCalls.length - 1];
    check(lastRemove?.dryRun === false, "zapis poszedł z dryRun: false", lastRemove);

    const a = await mockOffer(A);
    const b = await mockOffer(B);
    const g0A = gallery(beforeA);
    const g0B = gallery(beforeB);
    check(JSON.stringify(gallery(a)) === JSON.stringify([g0A[0]]), "oferta A: w galerii została tylko miniatura (infografiki z opisu NIE wróciły)", gallery(a));
    check(descImgs(a).length === 0, "oferta A: obrazy zniknęły z opisu", descImgs(a));
    check(JSON.stringify(descTexts(a)) === JSON.stringify(descTexts(beforeA)), "oferta A: tekst opisu nietknięty", descTexts(a));
    check(JSON.stringify(gallery(b)) === JSON.stringify(g0B.slice(0, 2)), "oferta B: infografika usunięta, opis nietknięty", gallery(b));
    check(JSON.stringify(b.description) === JSON.stringify(beforeB.description), "oferta B: opis bez zmian");
    check(await selectAll.isDisabled(), "po usunięciu nie ma już czego zaznaczać („Zaznacz wszystkie” nieaktywne)");
    await page.screenshot({ path: path.join(OUT, "04-po-usunieciu.png"), fullPage: false });

    // Przywrócenie
    await page.getByRole("button", { name: /Przywróć poprzednie zdjęcia \(2\)/ }).click();
    const restoreBtn = page.getByRole("button", { name: /Przywróć w Allegro \(2\)/ });
    await restoreBtn.waitFor({ timeout: 60_000 });
    check((await bodyText(page)).includes("Opis też wróci"), "podgląd przywracania mówi, że wróci też opis");
    await restoreBtn.click();
    for (let i = 0; i < 60; i++) {
      const cur = await mockOffer(A);
      if (descImgs(cur).length === 2) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const ra = await mockOffer(A);
    const rb = await mockOffer(B);
    check(JSON.stringify(gallery(ra)) === JSON.stringify(g0A), "przywrócenie: galeria A jak przed", gallery(ra));
    check(JSON.stringify(descImgs(ra)) === JSON.stringify(descImgs(beforeA)), "przywrócenie: obrazy w opisie A jak przed", descImgs(ra));
    check(JSON.stringify(gallery(rb)) === JSON.stringify(g0B), "przywrócenie: galeria B jak przed", gallery(rb));

    // 375 px
    await page.setViewportSize({ width: 375, height: 800 });
    await page.waitForTimeout(500);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    check(sw <= 375, "375 px: bez poziomego przewijania", sw);
    await page.screenshot({ path: path.join(OUT, "04-375.png"), fullPage: false });
  } catch (err) {
    failed++;
    console.log(`FAIL przerwany przebieg — ${err && err.message ? err.message.split("\n").slice(0, 4).join(" | ") : err}`);
    try {
      const p = browser.contexts()[0]?.pages()[0];
      if (p) {
        await p.screenshot({ path: path.join(OUT, "04-blad.png") });
        console.log("tekst strony (fragment):", (await bodyText(p)).slice(0, 1500).replace(/\n+/g, " / "));
      }
    } catch {
      // diagnostyka best-effort
    }
  } finally {
    check(errors.length === 0, "konsola przeglądarki bez błędów", errors.slice(0, 5));
    await browser.close();
  }
  console.log(failed ? `\n${failed} BŁĘDÓW` : "\nWSZYSTKO OK");
  process.exit(failed ? 1 : 0);
})();
