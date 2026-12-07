/**
 * Test UI pakietu B audytu 06/08 z 07.12.2026 (zakładka 08) — Playwright na serwerze dev
 * z atrapą Allegro (scripts/thumbnails/ui-mock.js). Uruchamia go `scripts/thumbnails/run-ui-test-0608-b.sh`
 * (izolacja i sprzątanie z docs/TESTY_UI.md w jednym poleceniu).
 *
 * Ocena modelem jest PODSTAWIONA w przeglądarce (`page.route`) — zero zapytań do Anthropic:
 *  1) awaria modelu (`source: "failed"`) → oferty zostają „do oceny modelem” z powodem, ostrzeżenie
 *     „Nie udało się ocenić … można ponowić”, przycisk oceny nadal dostępny (M4),
 *  2) ponowienie BEZ nowego skanu z udaną oceną → liczba „do oceny” spada (M4),
 *  3) tekst panelu publikacji o pełnej galerii (M1), eksport CSV, 375 px, konsola.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = `http://localhost:${process.env.UI_PORT || 3000}`;
const MOCK = fs.readFileSync(path.join(os.tmpdir(), "ofertator-ui-mock-origin.txt"), "utf8").trim();
const OUT = process.env.OUT_DIR || os.tmpdir();

const log = [];
const check = (name, cond, extra = "") => log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

/** Galeria oferty z atrapy Allegro (ta sama, którą widzi serwer). */
async function galleryOf(offerId) {
  const r = await fetch(`${MOCK}/sale/product-offers/${offerId}`, { headers: { Authorization: "Bearer x" } });
  const j = await r.json();
  return (j.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
}

/** Liczba ofert czekających na ocenę modelem — z banera nad raportem (brak banera = 0). */
const stat = (page) =>
  page.evaluate(() => {
    const m = document.body.innerText.match(/(\d+) \S+ \(\d+ zdjęć\) czeka na ocenę modelem/);
    return m ? Number(m[1]) : 0;
  });

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

  let classifyMode = "fail";
  let classifyCalls = 0;
  /** Ile razy każda oferta poszła do oceny w przebiegu z awarią. */
  const sentInFail = new Map();
  await page.route("**/api/thumbnails/classify", async (route) => {
    classifyCalls++;
    const req = JSON.parse(route.request().postData() || "{}");
    const results = [];
    for (const o of req.offers ?? []) {
      if (classifyMode === "fail") sentInFail.set(o.offerId, (sentInFail.get(o.offerId) ?? 0) + 1);
      const gallery = await galleryOf(o.offerId);
      const only = o.only ? new Set(o.only) : null;
      results.push({
        offerId: o.offerId,
        source: o.source ?? "gallery",
        ok: true,
        title: "",
        costUsd: 0,
        images: gallery.map((url) =>
          only && !only.has(url)
            ? { url, code: null, source: "skipped" }
            : classifyMode === "fail"
              ? { url, code: null, source: "failed", error: "Atrapa: model przeciążony (529)" }
              : // Udana ocena: scena na miniaturze, packshoty dalej → „zła kolejność” (poprawka A bez obróbki).
                { url, code: url === gallery[0] ? "S S 0 0 0 9" : "P W 0 1 0 9", source: "model" },
        ),
      });
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, model: req.model, costUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0 }),
    });
  });

  await page.goto(BASE, { waitUntil: "networkidle", timeout: 180000 });
  await page.getByRole("button", { name: "Poprawa miniatur" }).first().click();
  await waitText(page, "Skanuj (bez kosztów)");

  // ---- skan (darmowy, atrapa Allegro) ----
  await page.getByRole("button", { name: "Skanuj (bez kosztów)" }).click();
  await waitText(page, "Podsumowanie", 120000);
  await page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).some((b) => b.innerText.trim() === "Przerwij"), null, { timeout: 240000 });
  const toClassify0 = await stat(page);
  check("skan: są oferty do oceny modelem", (toClassify0 ?? 0) > 0, `do oceny: ${toClassify0}`);

  // ---- 1) ocena z awarią modelu ----
  await page.getByText("Włącz płatne funkcje").click();
  await page.getByRole("button", { name: "Oceń modelem…" }).click();
  await page.getByRole("button", { name: /^Oceń \d+/ }).click();
  await waitText(page, "Nie udało się ocenić", 120000);
  let text = await bodyText(page);
  check("M4: ostrzeżenie „Nie udało się ocenić … można ponowić”", /Nie udało się ocenić \d+ .*można ponowić/.test(text));
  const toasts = await page.evaluate(() => Array.from(document.querySelectorAll("[data-sonner-toast]")).map((t) => t.innerText.trim()));
  check(
    "M4: żaden komunikat nie mówi o samym sukcesie",
    toasts.length > 0 && !toasts.some((t) => /^Ocena zakończona\. Koszt: \S+\.$/.test(t)),
    toasts.join(" | "),
  );
  const toClassify1 = await stat(page);
  check("M4: oferty z awarią nadal „do oceny modelem”", toClassify1 === toClassify0, `${toClassify0} → ${toClassify1}`);
  check("M4: przycisk oceny nadal dostępny (ponowienie bez skanu)", await page.getByRole("button", { name: "Oceń modelem…" }).isEnabled());
  check("M4: powód awarii przy ofercie", text.includes("Model nie ocenił") && text.includes("Atrapa: model przeciążony (529)"));
  check("M4: zdjęcia oznaczone „bez oceny”", /bez oceny/i.test(text));
  const maxSent = Math.max(0, ...sentInFail.values());
  check("M4: awaria nie powtarza się sama w tym samym przebiegu (każda oferta raz)", sentInFail.size > 0 && maxSent === 1, `ofert: ${sentInFail.size}, maks. wysłań: ${maxSent}, żądań: ${classifyCalls}`);

  // ---- 2) ponowienie bez nowego skanu ----
  classifyMode = "ok";
  await page.getByRole("button", { name: "Oceń modelem…" }).click();
  await page.getByRole("button", { name: /^Oceń \d+/ }).click();
  let toClassify2 = null;
  for (let i = 0; i < 120; i++) {
    await page.waitForTimeout(1000);
    toClassify2 = await stat(page);
    if (toClassify2 !== null && toClassify2 < toClassify0) break;
  }
  check("M4: po ponowieniu oferty ocenione (mniej „do oceny”)", toClassify2 !== null && toClassify2 < toClassify0, `${toClassify0} → ${toClassify2}`);
  text = await bodyText(page);
  check("M4: po udanym ponowieniu bez powodu awarii", !text.includes("Atrapa: model przeciążony (529)"));

  // ---- 3) poprawki, panel publikacji, publikacja próbna (trasa /api/ean-photos/apply na atrapie) ----
  await page.getByRole("button", { name: /^Przygotuj poprawki \(\d+\)/ }).click();
  await page.waitForFunction(() => /Zaznacz wszystkie gotowe \(\d+\)/.test(document.body.innerText), null, { timeout: 180000 });
  await page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).some((b) => b.innerText.trim() === "Przerwij"), null, { timeout: 240000 });
  text = await bodyText(page);
  check("M1: panel publikacji mówi o pełnej galerii i opisie", text.includes("chyba że galeria jest pełna") && text.includes("także w opisie oferty"));
  const ready = Number((text.match(/Zaznacz wszystkie gotowe \((\d+)\)/) ?? [])[1] ?? 0);
  check("poprawki gotowe do akceptacji", ready > 0, `gotowe: ${ready}`);
  if (ready > 0) {
    const applyBodies = [];
    page.on("request", (rq) => rq.url().includes("/api/ean-photos/apply") && applyBodies.push(JSON.parse(rq.postData() || "{}")));
    await page.getByRole("button", { name: /^Zaznacz wszystkie gotowe/ }).click();
    await page.getByRole("button", { name: /^Opublikuj zaznaczone/ }).click();
    await waitText(page, "Opublikować");
    const dlg = await page.evaluate(() => document.querySelector("[role=dialog]")?.innerText ?? "");
    check(
      "M1: dialog bez pełnych galerii — „oryginał zostaje w galerii”",
      dlg.includes("oryginał zostaje w galerii") && !dlg.includes("Pełna galeria:"),
      dlg.slice(0, 200).replace(/\n/g, " "),
    );
    await page.getByRole("button", { name: "Sprawdź bez zapisu" }).click();
    await waitText(page, "Próba bez zapisu", 120000);
    text = await bodyText(page);
    check("publikacja próbna: wynik bez zapisu", /Próba bez zapisu: \d+ do opublikowania/.test(text) && text.includes("Nic nie zostało zmienione w Allegro"));
    check(
      "publikacja próbna: dryRun, ścieżka A bez zmiany opisu",
      applyBodies.length > 0 && applyBodies.every((b) => b.dryRun === true && b.items.every((it) => !("description" in it))),
      `żądań: ${applyBodies.length}`,
    );
  }

  // ---- 4) CSV, 375 px ----
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV", exact: true }).click()]);
  const csvPath = path.join(OUT, "poprawa-miniatur.csv");
  await dl.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, "utf8").replace(/^\uFEFF/, "").split("\r\n");
  check("M7: CSV pobrany (nagłówek + wiersze)", csv.length > 1, `${csv.length} wierszy`);
  check("M7: żadna komórka CSV nie zaczyna się od =, +, @", !csv.some((l) => l.split(";").some((c) => /^[=+@]/.test(c))));

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(800);
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  check("375 px: bez poziomego przewijania", sw <= 375, `scrollWidth=${sw}`);
  check("konsola przeglądarki bez błędów", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  await browser.close();
  console.log(log.join("\n"));
  const fails = log.filter((l) => l.startsWith("FAIL")).length;
  console.log(`\nui-test-0608-b: ${log.length - fails} OK, ${fails} FAIL`);
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.log(log.join("\n"));
  console.error("BŁĄD TESTU:", e);
  process.exit(1);
});
