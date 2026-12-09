/**
 * Test UI ręcznego zatwierdzenia poprawki „do ręcznej weryfikacji” (zakładka 08, 09.12.2026) —
 * Playwright na serwerze dev z atrapą Allegro (scripts/thumbnails/ui-mock.js). Uruchamia go
 * `UI_TEST=scripts/thumbnails/ui-test-manual-approval.js bash scripts/thumbnails/run-ui-test-0608-b.sh …`
 * (izolacja i sprzątanie z docs/TESTY_UI.md w jednym poleceniu).
 *
 * Ocena modelem PODSTAWIONA w przeglądarce (`page.route`) — zero zapytań do Anthropic: miniatura =
 * scena, reszta = packshoty, więc packshoty na szarym idą ścieżką B (obróbka w Workerze, prawdziwa
 * kontrola jakości). Sprawdza:
 *  1) oferta „do ręcznej weryfikacji” ma „Zatwierdź mimo kontroli”, nie ma pola „do publikacji”,
 *  2) po zatwierdzeniu: znacznik „zatwierdzone ręcznie”, wynik kontroli nadal „nie przeszła”,
 *     oferta wolna do publikacji, licznik gotowych +1, karta nie znika z filtra,
 *  3) „Cofnij zatwierdzenie” przywraca stan i licznik,
 *  4) dialog publikacji mówi „Zatwierdzone ręcznie mimo kontroli jakości: 1”, publikacja próbna
 *     wysyła tę ofertę z `dryRun: true`,
 *  5) CSV ma „(zatwierdzone ręcznie)”, 375 px, konsola.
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
const noStop = (page, timeout = 240000) =>
  page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).some((b) => b.innerText.trim() === "Przerwij"), null, { timeout });

async function galleryOf(offerId) {
  const r = await fetch(`${MOCK}/sale/product-offers/${offerId}`, { headers: { Authorization: "Bearer x" } });
  const j = await r.json();
  return (j.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
}

/** Liczba z „Zaznacz wszystkie gotowe (N)” (brak przycisku = 0). */
const readyCount = (page) =>
  page.evaluate(() => {
    const m = document.body.innerText.match(/Zaznacz wszystkie gotowe \((\d+)\)/);
    return m ? Number(m[1]) : 0;
  });

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

  await page.route("**/api/thumbnails/classify", async (route) => {
    const req = JSON.parse(route.request().postData() || "{}");
    const results = [];
    for (const o of req.offers ?? []) {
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
            : { url, code: url === gallery[0] ? "S S 0 0 0 9" : "P W 0 1 0 9", source: "model" },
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

  // ---- skan, ocena (podstawiona), przygotowanie poprawek ----
  await page.getByRole("button", { name: "Skanuj (bez kosztów)" }).click();
  await waitText(page, "Podsumowanie", 120000);
  await noStop(page);
  await page.getByText("Włącz płatne funkcje").click();
  await page.getByRole("button", { name: "Oceń modelem…" }).click();
  await page.getByRole("button", { name: /^Oceń \d+/ }).click();
  await page.waitForFunction(() => /Przygotuj poprawki \(\d+\)/.test(document.body.innerText), null, { timeout: 180000 });
  await noStop(page);
  await page.getByRole("button", { name: /^Przygotuj poprawki \(\d+\)/ }).click();
  await page.waitForTimeout(1500);
  await noStop(page, 300000);
  // Worker kończy obróbkę po zniknięciu „Przerwij” — czekamy, aż nie ma poprawek „w toku”.
  await page.waitForFunction(() => !document.body.innerText.includes("w toku"), null, { timeout: 300000 }).catch(() => {});

  let text = await bodyText(page);
  const reviewChip = text.match(/do ręcznej weryfikacji \((\d+)\)/i);
  const reviewN = reviewChip ? Number(reviewChip[1]) : 0;
  check("po obróbce są oferty „do ręcznej weryfikacji”", reviewN > 0, `do ręcznej weryfikacji: ${reviewN}`);
  if (reviewN === 0) throw new Error("brak ofert REVIEW — nie ma czego testować");

  await page.getByRole("button", { name: /^Do ręcznej weryfikacji \(\d+\)/i }).first().click();
  await page.waitForTimeout(500);
  const approveBtns = page.getByRole("button", { name: "Zatwierdź mimo kontroli" });
  const approveN = await approveBtns.count();
  check("1) każda oferta „do ręcznej weryfikacji” ma „Zatwierdź mimo kontroli”", approveN === reviewN, `${approveN} / ${reviewN}`);

  const card0 = page.locator("article", { has: approveBtns.first() }).first();
  const offerId = (await card0.innerText()).match(/\b\d{11}\b/)?.[0];
  const card = page.locator("article", { hasText: offerId }).first();
  check("1) karta REVIEW bez pola „do publikacji”", (await card.getByText("do publikacji", { exact: true }).count()) === 0, offerId);
  const ready0 = await readyCount(page);

  // ---- 2) zatwierdzenie ----
  await card.getByRole("button", { name: "Zatwierdź mimo kontroli" }).click();
  await page.waitForTimeout(600);
  let ct = await card.innerText();
  check("2) znacznik „zatwierdzone ręcznie” i status „gotowe do akceptacji”", ct.includes("zatwierdzone ręcznie") && ct.includes("gotowe do akceptacji"));
  check("2) wynik kontroli nadal „nie przeszła”, powód widoczny", /Kontrola jakości:\s*nie przeszła/.test(ct));
  check("2) karta zostaje w filtrze, z „Cofnij zatwierdzenie”", (await card.getByRole("button", { name: "Cofnij zatwierdzenie" }).count()) === 1);
  check("2) pole „do publikacji” na karcie", (await card.getByText("do publikacji", { exact: true }).count()) === 1);
  const ready1 = await readyCount(page);
  check("2) gotowych do publikacji +1", ready1 === ready0 + 1, `${ready0} → ${ready1}`);

  // ---- 3) cofnięcie ----
  await card.getByRole("button", { name: "Cofnij zatwierdzenie" }).click();
  await page.waitForTimeout(600);
  ct = await card.innerText();
  check("3) po cofnięciu: z powrotem „do ręcznej weryfikacji”, bez znacznika", ct.includes("do ręcznej weryfikacji") && !ct.includes("zatwierdzone ręcznie"));
  check("3) po cofnięciu znów „Zatwierdź mimo kontroli”", (await card.getByRole("button", { name: "Zatwierdź mimo kontroli" }).count()) === 1);
  const ready2 = await readyCount(page);
  check("3) licznik gotowych wraca", ready2 === ready0, `${ready0} → ${ready2}`);

  // ---- 4) zatwierdzenie i publikacja próbna ----
  await card.getByRole("button", { name: "Zatwierdź mimo kontroli" }).click();
  await page.waitForTimeout(600);
  const applyBodies = [];
  page.on("request", (rq) => rq.url().includes("/api/ean-photos/apply") && applyBodies.push(JSON.parse(rq.postData() || "{}")));
  await page.getByRole("button", { name: /^Zaznacz wszystkie gotowe/ }).click();
  await page.getByRole("button", { name: /^Opublikuj zaznaczone/ }).click();
  await waitText(page, "Opublikować");
  const dlg = await page.evaluate(() => document.querySelector("[role=dialog]")?.innerText ?? "");
  check("4) dialog: „Zatwierdzone ręcznie mimo kontroli jakości: 1”", /Zatwierdzone ręcznie mimo kontroli jakości:\s*1\b/.test(dlg), dlg.replace(/\n/g, " ").slice(0, 300));
  await page.getByRole("button", { name: "Sprawdź bez zapisu" }).click();
  await waitText(page, "Próba bez zapisu", 120000);
  const items = applyBodies.flatMap((b) => b.items ?? []);
  check(
    "4) publikacja próbna: zatwierdzona oferta wysłana, wszystko dryRun",
    applyBodies.length > 0 && applyBodies.every((b) => b.dryRun === true) && items.some((it) => String(it.offerId) === offerId),
    `żądań: ${applyBodies.length}, pozycji: ${items.length}`,
  );
  text = await bodyText(page);
  check("4) nic nie zmienione w Allegro", text.includes("Nic nie zostało zmienione w Allegro"));

  // ---- 5) CSV, 375 px, konsola ----
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV", exact: true }).click()]);
  const csvPath = path.join(OUT, "poprawa-miniatur-zatwierdzenie.csv");
  await dl.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, "utf8");
  check("5) CSV: „gotowe do akceptacji (zatwierdzone ręcznie)” przy ofercie", csv.split("\r\n").some((l) => l.includes(offerId) && l.includes("gotowe do akceptacji (zatwierdzone ręcznie)")));

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(800);
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  check("375 px: bez poziomego przewijania", sw <= 375, `scrollWidth=${sw}`);
  await card.screenshot({ path: path.join(OUT, "karta-375.png") }).catch(() => {});
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.waitForTimeout(500);
  await card.screenshot({ path: path.join(OUT, "karta.png") }).catch(() => {});
  check("konsola przeglądarki bez błędów", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  await browser.close();
  console.log(log.join("\n"));
  const fails = log.filter((l) => l.startsWith("FAIL")).length;
  console.log(`\nui-test-manual-approval: ${log.length - fails} OK, ${fails} FAIL`);
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.log(log.join("\n"));
  console.error("BŁĄD TESTU:", e);
  process.exit(1);
});
