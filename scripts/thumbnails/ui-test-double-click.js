/**
 * Test UI zakładki 08 „Poprawa miniatur” — podwójne kliknięcie i stany publikacji (audyt 10.12.2026, T4).
 * Playwright na serwerze dev z atrapą Allegro (scripts/thumbnails/ui-mock.js). Uruchamia go
 * `UI_TEST=scripts/thumbnails/ui-test-double-click.js UI_PORT=3006 bash scripts/thumbnails/run-ui-test-0608-b.sh …`
 * (izolacja i sprzątanie z docs/TESTY_UI.md w jednym poleceniu; potrzebny internet — zdjęcia atrapy są publiczne).
 *
 * Ocena modelem PODSTAWIONA w przeglądarce (`page.route`) — zero zapytań do Anthropic; obróbka zdjęć prawdziwa
 * (Worker w przeglądarce). Sprawdza:
 *  1) „Anuluj” w dialogu publikacji: zero zapisów (żadnego `apply` z `dryRun: false`),
 *  2) „Opublikuj N” podwójnym kliknięciem: każda oferta wysłana do zapisu DOKŁADNIE raz, jedna operacja,
 *  3) w trakcie publikacji „Opublikuj zaznaczone” zablokowane i widać „Przerwij”,
 *  4) po publikacji „Opublikowano w tej sesji: N” = liczba zaznaczonych; konsola bez błędów.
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
const readyCount = (page) =>
  page.evaluate(() => {
    const m = document.body.innerText.match(/Zaznacz wszystkie gotowe \((\d+)\)/);
    return m ? Number(m[1]) : 0;
  });

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // Ocena modelem podstawiona: miniatura = scena, reszta = packshoty (jak ui-test-manual-approval.js).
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
          only && !only.has(url) ? { url, code: null, source: "skipped" } : { url, code: url === gallery[0] ? "S S 0 0 0 9" : "P W 0 1 0 9", source: "model" },
        ),
      });
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, model: req.model, costUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0 }),
    });
  });

  // Zapisy wychodzące z przeglądarki (tylko `dryRun: false`).
  const applies = [];
  page.on("request", (rq) => {
    if (rq.method() !== "POST" || !rq.url().includes("/api/ean-photos/apply")) return;
    let body = {};
    try {
      body = JSON.parse(rq.postData() || "{}");
    } catch {
      /* nie-JSON */
    }
    if (body.dryRun === false) applies.push(body);
  });

  await page.goto(BASE, { waitUntil: "networkidle", timeout: 180000 });
  await page.getByRole("button", { name: "Poprawa miniatur" }).first().click();
  await waitText(page, "Skanuj (bez kosztów)");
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
  await page.waitForFunction(() => !document.body.innerText.includes("w toku"), null, { timeout: 300000 }).catch(() => {});

  // Gotowe do publikacji; gdy wszystko czeka na ręczną weryfikację — zatwierdzamy (jak zespół).
  if ((await readyCount(page)) === 0) {
    const review = page.getByRole("button", { name: /^Do ręcznej weryfikacji \(\d+\)/i }).first();
    if (await review.count()) await review.click();
    const approve = page.getByRole("button", { name: "Zatwierdź mimo kontroli" });
    for (let i = await approve.count(); i > 0; i--) {
      await approve.first().click();
      await page.waitForTimeout(300);
    }
  }
  const ready = await readyCount(page);
  check("przygotowanie: są poprawki gotowe do publikacji", ready > 0, `gotowych: ${ready}`);
  if (ready === 0) throw new Error("brak gotowych poprawek — nie ma czego publikować");

  await page.getByRole("button", { name: /^Zaznacz wszystkie gotowe/ }).click();
  const publishSel = page.getByRole("button", { name: /^Opublikuj zaznaczone/ });
  const dialog = page.getByRole("dialog");

  // ---- 1) Anuluj ----
  await publishSel.click();
  await waitText(page, "Opublikować");
  await dialog.getByRole("button", { name: "Anuluj" }).click();
  await page.waitForTimeout(1500);
  check("1) „Anuluj”: zero zapisów", applies.length === 0, `zapisów: ${applies.length}`);

  // ---- 2) i 3) publikacja podwójnym kliknięciem ----
  await publishSel.click();
  await waitText(page, "Opublikować");
  const typed = page.locator("#thumb-pub-typed");
  if (await typed.count()) await typed.fill(String(ready));
  await dialog.getByRole("button", { name: /^Opublikuj \d+/ }).dblclick();
  await page.waitForTimeout(150);
  const busy = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll("button"));
    const sel = btns.find((b) => /^Opublikuj zaznaczone/.test(b.innerText.trim()));
    return { disabled: sel ? sel.disabled : null, stop: btns.some((b) => b.innerText.trim() === "Przerwij") };
  });
  check("3) w trakcie: „Opublikuj zaznaczone” zablokowane, widać „Przerwij”", busy.disabled === true && busy.stop, JSON.stringify(busy));
  await waitText(page, "Opublikowano w tej sesji", 300000);
  await noStop(page, 300000);
  await page.waitForTimeout(1500);

  const sent = applies.flatMap((b) => (b.items ?? []).map((it) => String(it.offerId)));
  const dup = sent.filter((id, i) => sent.indexOf(id) !== i);
  const opIds = new Set(applies.map((b) => b.op?.id).filter(Boolean));
  check("2) podwójne kliknięcie: każda oferta wysłana do zapisu dokładnie raz", dup.length === 0 && new Set(sent).size === ready, `wysłanych: ${sent.length}, różnych: ${new Set(sent).size}, gotowych: ${ready}, duble: ${dup.join(",")}`);
  check("2) jedna operacja publikacji", opIds.size === 1, [...opIds].join(","));
  const pub = (await bodyText(page)).match(/Opublikowano w tej sesji: (\d+)/);
  check("4) „Opublikowano w tej sesji” = liczba zaznaczonych", pub && Number(pub[1]) === ready, pub ? pub[0] : "brak");
  await page.screenshot({ path: path.join(OUT, "08-podwojne.png"), fullPage: false }).catch(() => {});
  check("4) konsola i strona bez błędów", errors.length === 0, errors.slice(0, 3).join(" | "));

  await browser.close();
  console.log(log.join("\n"));
  const fails = log.filter((l) => l.startsWith("FAIL")).length;
  console.log(`\nui-test-double-click (08): ${log.length - fails} OK, ${fails} FAIL`);
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.log(log.join("\n"));
  console.error("BŁĄD TESTU:", e);
  process.exit(1);
});
