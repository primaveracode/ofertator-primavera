/**
 * Test UI zakładki 09 „Zmiana zdjęć po EAN” — podwójne kliknięcie i stany (audyt 10.12.2026, T4).
 * Pełny serwer `next dev` na atrapie Allegro (`scripts/ean-photos/ui-mock.js`), bez podstawiania tras.
 *
 * Sprawdza:
 *  1) „Anuluj” w dialogu publikacji: zero zapisów (żadnego uploadu ani `apply` z `dryRun: false`),
 *  2) „Opublikuj 2 oferty” podwójnym kliknięciem: każda oferta wysłana do zapisu DOKŁADNIE raz, jedna
 *     operacja w historii, w Allegro galeria = jedno nowe zdjęcie (bez dubla),
 *  3) w trakcie publikacji przycisk „Opublikuj” zablokowany,
 *  4) „Cofnij” w historii podwójnym kliknięciem: jedno żądanie cofnięcia, galeria jak przed zmianą,
 *  5) konsola bez błędów.
 *
 * Uruchomienie (atrapa, serwer, test, sprzątanie jednym poleceniem, Git Bash):
 *   UI_PORT=3006 bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <katalog>/node_modules/playwright-core ui-test-double-click.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const MOCK = process.env.ATRAPA;
const BASE = process.env.APP_URL || "http://localhost:3000";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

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
const gallery = (offer) => (offer.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

(async () => {
  if (!MOCK) throw new Error("Brak ATRAPA=http://127.0.0.1:PORT");
  const beforeA = await mockOffer(A);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  try {
    const imgPage = await browser.newPage({ viewport: { width: 800, height: 800 } });
    await imgPage.setContent(
      '<body style="margin:0;background:#fff"><div style="position:absolute;left:250px;top:150px;width:300px;height:500px;background:#2e86c1;border-radius:40px"></div></body>',
    );
    const png = await imgPage.screenshot({ type: "png" });
    await imgPage.close();

    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    // Atrapa zwraca adresy nowych zdjęć, których nie ma w sieci (`a.allegroimg.com/…/nowe`) — ich pobranie
    // kończy się CORS / ERR_FAILED. To artefakt atrapy, nie aplikacji; każdy inny błąd konsoli oblewa test.
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      if (t.includes("a.allegroimg.com") || t === "Failed to load resource: net::ERR_FAILED") return;
      errors.push(t);
    });

    // Zapisy wychodzące z przeglądarki (tylko `dryRun: false`).
    const uploads = [];
    const applies = [];
    const undos = [];
    page.on("request", (rq) => {
      if (rq.method() !== "POST") return;
      const url = rq.url();
      if (url.includes("/api/ean-photos/upload") && url.includes("dryRun=false")) uploads.push(url);
      if (url.includes("/api/ean-photos/apply") || url.includes("/api/ean-photos/undo")) {
        let body = {};
        try {
          body = JSON.parse(rq.postData() || "{}");
        } catch {
          /* nie-JSON */
        }
        if (body.dryRun === false) (url.includes("/apply") ? applies : undos).push(body);
      }
    });

    await page.goto(BASE, { waitUntil: "networkidle", timeout: 180_000 });
    await page.getByText("Zmiana zdjęć po EAN", { exact: true }).first().click();
    await page.getByRole("button", { name: /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/ }).click();
    await waitText(page, "Synchronizuj zmiany", 120_000);
    await page.getByPlaceholder(/Numer oferty albo link/).fill(A.id);
    await page.getByRole("button", { name: "Szukaj" }).first().click();
    const change = page.getByRole("button", { name: /Zmień zdjęcia/ }).first();
    await change.waitFor({ timeout: 60_000 });
    await change.click();
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria przed zmianą"]').length >= 2, null, { timeout: 60_000 });
    await page.getByRole("radio", { name: "Zastąp całą galerię" }).click();
    await page.setInputFiles('input[type="file"]', { name: "nowy-przod.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria po zmianie"]').length >= 2, null, { timeout: 60_000 });

    const publish = page.getByRole("button", { name: /^Opublikuj \(2\)/ });
    await publish.waitFor({ timeout: 10_000 });
    const dialog = page.getByRole("dialog");

    // ---- 1) Anuluj = zero zapisów ----
    await publish.click();
    await waitText(page, "Opublikować zmianę zdjęć w 2 ofertach?");
    await dialog.getByRole("button", { name: "Anuluj" }).click();
    await page.waitForTimeout(1500);
    check(uploads.length === 0 && applies.length === 0, "1) „Anuluj”: zero wgranych plików i zero zapisów", { uploads: uploads.length, applies: applies.length });

    // ---- 2) i 3) publikacja podwójnym kliknięciem ----
    await publish.click();
    await waitText(page, "Opublikować zmianę zdjęć w 2 ofertach?");
    await dialog.getByRole("button", { name: /^Opublikuj 2 oferty/ }).dblclick();
    await page.waitForTimeout(150);
    const busyNow = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll("button")).find((x) => /^Opublikuj/.test(x.innerText.trim()) && !x.closest("[role=dialog]"));
      return b ? b.disabled : null;
    });
    check(busyNow === true, "3) w trakcie publikacji przycisk „Opublikuj” zablokowany", `disabled=${busyNow}`);
    await page.waitForFunction(() => document.body.innerText.split("Opis zmieniony razem z galerią.").length - 1 >= 2, null, { timeout: 120_000 });
    await page.waitForTimeout(1500);

    const sent = applies.flatMap((b) => (b.items ?? []).map((it) => String(it.offerId)));
    const opIds = new Set(applies.map((b) => b.op?.id).filter(Boolean));
    check(sent.filter((id) => id === A.id).length === 1 && sent.filter((id) => id === B.id).length === 1, "2) podwójne kliknięcie: każda oferta wysłana do zapisu dokładnie raz", sent);
    check(opIds.size === 1, "2) jedna operacja publikacji", [...opIds]);
    check(uploads.length <= 2, "2) plik wgrany najwyżej raz na konto", `wgrań: ${uploads.length}`);
    const afterA = await mockOffer(A);
    check(gallery(afterA).length === 1, "2) Allegro A: galeria = jedno nowe zdjęcie (bez dubla)", gallery(afterA));
    const ops = await page.getByRole("button", { name: /kont: 2/ }).count();
    check(ops === 1, "2) historia: jedna operacja", `operacji: ${ops}`);

    // ---- 4) Cofnij podwójnym kliknięciem ----
    const opRow = page.getByRole("button", { name: /kont: 2/ }).first();
    if (!(await bodyText(page)).includes("Cofnij całą operację")) await opRow.click();
    await waitText(page, "Cofnij całą operację", 30_000);
    const itemA = page.locator("div.rounded-lg", { hasText: A.id }).filter({ has: page.getByRole("button", { name: "Cofnij", exact: true }) }).last();
    await itemA.getByRole("button", { name: "Cofnij", exact: true }).click();
    await waitText(page, `Cofnąć zmianę zdjęć w ofercie ${A.id}?`);
    await dialog.getByRole("button", { name: "Cofnij", exact: true }).dblclick();
    await waitText(page, "Przywrócono galerię i opis sprzed zmiany", 60_000);
    await page.waitForTimeout(1500);
    check(undos.length === 1, "4) podwójne kliknięcie „Cofnij”: jedno żądanie cofnięcia", `żądań: ${undos.length}`);
    const undoneA = await mockOffer(A);
    check(JSON.stringify(gallery(undoneA)) === JSON.stringify(gallery(beforeA)), "4) Allegro A po „Cofnij”: galeria jak przed zmianą", gallery(undoneA));

    await page.screenshot({ path: path.join(OUT, "09-podwojne.png"), fullPage: false });
    check(errors.length === 0, "5) konsola i strona bez błędów", errors.slice(0, 3));
  } catch (err) {
    failed++;
    console.log(`FAIL przerwane: ${err && err.message ? err.message.split("\n")[0] : err}`);
    try {
      const p = browser.contexts().flatMap((c) => c.pages()).pop();
      if (p) {
        await p.screenshot({ path: path.join(OUT, "09-blad.png"), fullPage: true });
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
