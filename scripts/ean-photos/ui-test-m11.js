/**
 * Test UI zakładki 09 — M11 audytu 06/08 (08.12.2026): plik zdjęcia sprawdzany z BAJTÓW, minimum 400 px.
 * Ta sama izolacja co `ui-test.js` (atrapa Allegro `ui-mock.js`, `next dev`), bez zapisu do ofert:
 *  - plik „.jpg”, który nie jest obrazem → błąd przy kaflu od razu (wcześniej przechodził do zapisu),
 *  - PNG nazwany „.jpg” → przyjęty jako PNG,
 *  - 450×300 → przyjęty (wcześniej odrzucany przy błędnym minimum 500 px), 300×200 → „min. 400 px”,
 *  - napis w polu upuszczania: „min. 400 px”,
 *  - trasa `/api/ean-photos/upload` (tryb próbny): nie-obraz z nagłówkiem JPEG → 415, 300×200 → 422.
 *
 * Uruchomienie: bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <…/playwright-core> ui-test-m11.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const MOCK = process.env.ATRAPA;
const BASE = process.env.APP_URL || "http://localhost:3000";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const OFFER_A = "70100000001";

let failed = 0;
function check(cond, name, extra) {
  if (cond) console.log(`OK   ${name}`);
  else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ` — ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`);
  }
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

async function shot(browser, w, h) {
  const p = await browser.newPage({ viewport: { width: w, height: h } });
  await p.setContent(
    `<body style="margin:0;background:#fff"><div style="position:absolute;left:${Math.round(w / 4)}px;top:${Math.round(h / 4)}px;width:${Math.round(w / 2)}px;height:${Math.round(h / 2)}px;background:#2c7be5"></div></body>`,
  );
  const png = await p.screenshot({ type: "png" });
  await p.close();
  return png;
}

(async () => {
  if (!MOCK) throw new Error("Brak ATRAPA=http://127.0.0.1:PORT");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  try {
    const png450 = await shot(browser, 450, 300);
    const png300 = await shot(browser, 300, 200);
    const png800 = await shot(browser, 800, 800);
    const notImage = Buffer.from("To nie jest zdjęcie, tylko tekst z rozszerzeniem .jpg\n".repeat(40));

    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.getByText("Zmiana zdjęć po EAN", { exact: true }).first().click();

    await page.getByRole("button", { name: /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/ }).click();
    await waitText(page, "Synchronizuj zmiany", 120_000);
    await page.getByPlaceholder(/Numer oferty albo link/).fill(OFFER_A);
    await page.getByRole("button", { name: "Szukaj" }).first().click();
    const change = page.getByRole("button", { name: /Zmień zdjęcia/ }).first();
    await change.waitFor({ timeout: 60_000 });
    await change.click();
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria przed zmianą"]').length >= 1, null, { timeout: 60_000 });

    check((await bodyText(page)).includes("min. 400 px na dłuższym boku"), "pole upuszczania: „min. 400 px na dłuższym boku”");

    await page.setInputFiles('input[type="file"]', [
      { name: "udawany.jpg", mimeType: "image/jpeg", buffer: notImage },
      { name: "png-jako.jpg", mimeType: "image/jpeg", buffer: png800 },
      { name: "srednie-450.png", mimeType: "image/png", buffer: png450 },
      { name: "male-300.png", mimeType: "image/png", buffer: png300 },
    ]);
    await waitText(page, "male-300.png", 30_000);
    await page.waitForTimeout(1500);
    const t = await bodyText(page);
    check(t.includes("nierozpoznana zawartość pliku"), "plik .jpg, który nie jest obrazem → błąd przy kaflu od razu");
    check(/Za małe zdjęcie: 300×200 px\. Wymagane min\. 400 px/.test(t), "300×200 → „Za małe zdjęcie … min. 400 px”");
    check(!/Za małe zdjęcie: 450×300/.test(t), "450×300 przyjęte (minimum 400 px, nie 500)");
    check((t.match(/Nieobsługiwany format/g) ?? []).length === 1, "PNG nazwany .jpg przyjęty — tylko jeden błąd formatu (nie-obraz)", t.match(/Nieobsługiwany format[^\n]*/g));
    await page.screenshot({ path: path.join(OUT, "ean-m11-pliki.png"), fullPage: true });

    // Trasa wgrywania — tryb próbny (bez dryRun=false nic nie leci do Allegro).
    const post = async (buf, type) => {
      const r = await page.request.post(`${BASE}/api/ean-photos/upload?accountId=atrapa-a`, { headers: { "Content-Type": type }, data: buf });
      return { status: r.status(), body: await r.json().catch(() => ({})) };
    };
    const r1 = await post(notImage, "image/jpeg");
    check(r1.status === 415 && r1.body.code === "image_unsupported_type", "trasa: nie-obraz z nagłówkiem JPEG → 415", r1);
    const r2 = await post(png300, "image/png");
    check(r2.status === 422 && r2.body.code === "image_bad_dimensions", "trasa: 300×200 → 422 z wymiarami", r2);
    const r3 = await post(png450, "image/jpeg");
    check(r3.status === 200 && r3.body.dryRun === true && r3.body.width === 450, "trasa: PNG 450×300 z nagłówkiem JPEG → tryb próbny OK, wymiary z pliku", r3);

    await page.setViewportSize({ width: 375, height: 900 });
    await page.waitForTimeout(600);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    check(sw <= 375, "375 px bez przewijania w poziomie", `scrollWidth ${sw}`);
    check(errors.length === 0, "brak błędów strony", errors);
  } catch (err) {
    failed++;
    console.log(`FAIL przerwane: ${err && err.message ? err.message.split("\n")[0] : err}`);
    try {
      const pages = browser.contexts().flatMap((c) => c.pages());
      const p = pages[pages.length - 1];
      if (p) {
        await p.screenshot({ path: path.join(OUT, "ean-m11-blad.png"), fullPage: true });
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
