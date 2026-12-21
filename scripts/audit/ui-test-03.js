/**
 * Test UI zakładki 03 „Wyłączanie ofert” (audyt 10.12.2026, T4) — Playwright na pełnym serwerze `next dev`
 * z atrapą Allegro (`scripts/audit/ui-mock-03.js`). Bez podstawiania tras: działa prawdziwy łańcuch
 * trasa → polecenia Allegro → odczyt kontrolny → historia.
 *
 * Sprawdza stany i podwójne kliknięcie (do tej pory tylko ręcznie):
 *  1) „Zakończ oferty” → „Anuluj”: zero zapisów (żadnego żądania z `dryRun: false`, żadnego polecenia w atrapie),
 *  2) „Zakończ” podwójnym kliknięciem: JEDNO żądanie zapisu i JEDNO polecenie END; w trakcie wszystkie
 *     przyciski akcji zablokowane; wynik „Potwierdzone: 3”,
 *  3) „Przywróć oferty”: podgląd (tryb próbny) „Przywróć (3)”, podwójne kliknięcie → jedno polecenie ACTIVATE,
 *  4) „Trwałe wyłączenie” podwójnym kliknięciem → jedno zerowanie stanu i jedno END,
 *  5) „Przywróć stany magazynowe” podwójnym kliknięciem → jedno polecenie ilości (stan wraca do 7),
 *  6) historia: cztery operacje; 375 px bez przewijania w poziomie; konsola bez błędów.
 *
 * Uruchomienie (atrapa, serwer, test, sprzątanie jednym poleceniem, Git Bash):
 *   UI_PORT=3006 bash scripts/audit/run-ui-test-03.sh <katalog-wyników> <katalog>/node_modules/playwright-core
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.APP_URL || `http://localhost:${process.env.UI_PORT || 3000}`;
const OUT = process.env.OUT_DIR || os.tmpdir();
const CALLS = process.env.MOCK_CALLS_FILE;

const IDS_A = ["80000000001", "80000000002", "80000000003"];
const IDS_B = ["80000000004", "80000000005"];
const ACTIONS = ["Zakończ oferty", "Przywróć oferty", "Trwałe wyłączenie", "Przywróć stany magazynowe"];

let failed = 0;
function check(cond, name, extra) {
  if (cond) console.log(`OK   ${name}`);
  else {
    failed++;
    console.log(`FAIL ${name}${extra !== undefined ? ` — ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

/** Polecenia zapisane przez atrapę (plik odświeżany co 300 ms). */
async function mockPuts() {
  await sleep(800);
  let calls = null;
  for (let i = 0; i < 10 && !calls; i++) {
    try {
      calls = JSON.parse(fs.readFileSync(CALLS, "utf8"));
    } catch {
      await sleep(100); // plik akurat podmieniany — następna próba
    }
  }
  if (!calls) throw new Error("nie udało się odczytać dziennika atrapy");
  const count = (frag) => calls.filter((c) => c.method === "PUT" && c.path.includes(frag)).length;
  return { publication: count("/sale/offer-publication-commands/"), quantity: count("/sale/offer-quantity-change-commands/") };
}

/** Stan przycisków akcji: ile zablokowanych. */
const disabledActions = (page) =>
  page.evaluate(
    (names) =>
      Array.from(document.querySelectorAll("main button")).filter((b) => names.includes(b.innerText.trim()) && b.disabled).length,
    ACTIONS,
  );
const waitIdle = (page) =>
  page.waitForFunction(
    (names) => {
      const btns = Array.from(document.querySelectorAll("main button")).filter((b) => names.includes(b.innerText.trim()));
      return btns.length === names.length && btns.every((b) => !b.disabled);
    },
    ACTIONS,
    { timeout: 90_000 },
  );

(async () => {
  if (!CALLS) throw new Error("Brak MOCK_CALLS_FILE (dziennik atrapy)");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

    // Żądania zapisu z przeglądarki (`dryRun: false`). Zapis opóźniony o 1,5 s — test zdąży zobaczyć stan „w trakcie”.
    const writes = [];
    await page.route("**/api/allegro/publication", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      if (body.dryRun === false) {
        writes.push(body);
        await sleep(1500);
      }
      await route.continue();
    });

    await page.goto(BASE, { waitUntil: "networkidle", timeout: 180_000 });
    await page.getByRole("button", { name: "Wyłączanie ofert" }).first().click();
    const ids = page.locator("#offer-ids");
    await ids.waitFor({ timeout: 60_000 });
    await ids.fill(IDS_A.join("\n"));
    const dialog = page.getByRole("dialog");

    // ---- 1) Anuluj = zero zapisów ----
    await page.getByRole("button", { name: "Zakończ oferty" }).click();
    await waitText(page, "Zakończyć oferty?");
    await dialog.getByRole("button", { name: "Anuluj" }).click();
    await page.waitForTimeout(1000);
    let puts = await mockPuts();
    check(writes.length === 0 && puts.publication === 0, "1) „Anuluj”: zero żądań zapisu i zero poleceń w Allegro", { writes: writes.length, puts });

    // ---- 2) Zakończ — podwójne kliknięcie ----
    await page.getByRole("button", { name: "Zakończ oferty" }).click();
    await waitText(page, "Zakończyć oferty?");
    await dialog.getByRole("button", { name: "Zakończ", exact: true }).dblclick();
    await page.waitForTimeout(300);
    const busy = await disabledActions(page);
    check(busy === ACTIONS.length, "2) w trakcie zapisu wszystkie 4 przyciski akcji zablokowane", `zablokowanych: ${busy}`);
    await waitIdle(page);
    await waitText(page, "Wynik operacji");
    let text = await bodyText(page);
    puts = await mockPuts();
    check(writes.length === 1, "2) podwójne kliknięcie „Zakończ”: jedno żądanie zapisu", `żądań: ${writes.length}`);
    check(puts.publication === 1, "2) jedno polecenie END w Allegro", puts);
    check(text.includes("Potwierdzone: 3"), "2) wynik: „Potwierdzone: 3” (odczyt kontrolny)");

    // ---- 3) Przywróć oferty — podgląd i podwójne kliknięcie ----
    await page.getByRole("button", { name: "Przywróć oferty" }).click();
    await waitText(page, "Przywrócić oferty?");
    const restoreBtn = dialog.getByRole("button", { name: /^Przywróć \(3\)/ });
    await restoreBtn.waitFor({ timeout: 30_000 });
    check(writes.length === 1, "3) podgląd „Przywróć oferty” bez zapisu (tylko tryb próbny)", `żądań zapisu: ${writes.length}`);
    await restoreBtn.dblclick();
    await page.waitForTimeout(300);
    check((await disabledActions(page)) === ACTIONS.length, "3) w trakcie przywracania przyciski zablokowane");
    await waitIdle(page);
    text = await bodyText(page);
    puts = await mockPuts();
    check(writes.length === 2, "3) podwójne kliknięcie „Przywróć (3)”: jedno żądanie zapisu", `żądań łącznie: ${writes.length}`);
    check(puts.publication === 2, "3) jedno polecenie ACTIVATE w Allegro", puts);
    check(text.includes("Potwierdzone: 3"), "3) wynik: „Potwierdzone: 3”");

    // ---- 4) Trwałe wyłączenie — podwójne kliknięcie ----
    await ids.fill(IDS_B.join("\n"));
    await page.getByRole("button", { name: "Trwałe wyłączenie" }).click();
    await waitText(page, "Trwale wyłączyć oferty?");
    await dialog.getByRole("button", { name: "Trwale wyłącz", exact: true }).dblclick();
    await page.waitForTimeout(300);
    check((await disabledActions(page)) === ACTIONS.length, "4) w trakcie trwałego wyłączenia przyciski zablokowane");
    await waitIdle(page);
    text = await bodyText(page);
    puts = await mockPuts();
    check(writes.length === 3, "4) podwójne kliknięcie „Trwale wyłącz”: jedno żądanie zapisu", `żądań łącznie: ${writes.length}`);
    check(puts.quantity === 1 && puts.publication === 3, "4) jedno zerowanie stanu i jedno END w Allegro", puts);
    check(text.includes("Potwierdzone: 2"), "4) wynik: „Potwierdzone: 2”");

    // ---- 5) Przywróć stany magazynowe — podwójne kliknięcie ----
    await page.getByRole("button", { name: "Przywróć stany magazynowe" }).click();
    await waitText(page, "Przywrócić stany magazynowe?");
    const stockBtn = dialog.getByRole("button", { name: "Przywróć stany", exact: true });
    await stockBtn.waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => {
      const b = Array.from(document.querySelectorAll("[role=dialog] button")).find((x) => x.innerText.trim() === "Przywróć stany");
      return b && !b.disabled;
    }, null, { timeout: 30_000 });
    await stockBtn.dblclick();
    await page.waitForTimeout(300);
    check((await disabledActions(page)) === ACTIONS.length, "5) w trakcie przywracania stanów przyciski zablokowane");
    await waitIdle(page);
    text = await bodyText(page);
    puts = await mockPuts();
    check(writes.length === 4, "5) podwójne kliknięcie „Przywróć stany”: jedno żądanie zapisu", `żądań łącznie: ${writes.length}`);
    check(puts.quantity === 2, "5) jedno polecenie ilości w Allegro", puts);
    check(text.includes("Potwierdzone: 2"), "5) wynik: „Potwierdzone: 2” (stan z kopii odczytany)");

    // ---- 6) Historia, 375 px, konsola ----
    await page.getByRole("button", { name: /Pokaż historię|Odśwież historię/ }).click();
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 4, null, { timeout: 30_000 }).catch(() => {});
    const rows = await page.locator("tbody tr").count();
    check(rows === 4, "6) historia: cztery operacje (bez dubli z podwójnych kliknięć)", `wierszy: ${rows}`);

    await page.setViewportSize({ width: 375, height: 900 });
    await page.waitForTimeout(600);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    check(sw <= 375, "6) 375 px bez przewijania w poziomie", `scrollWidth ${sw}`);
    await page.screenshot({ path: path.join(OUT, "03-375.png"), fullPage: false });
    check(errors.length === 0, "6) konsola i strona bez błędów", errors.slice(0, 3));
  } catch (err) {
    failed++;
    console.log(`FAIL przerwane: ${err && err.message ? err.message.split("\n")[0] : err}`);
    try {
      const p = browser.contexts().flatMap((c) => c.pages()).pop();
      if (p) {
        await p.screenshot({ path: path.join(OUT, "03-blad.png"), fullPage: true });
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
