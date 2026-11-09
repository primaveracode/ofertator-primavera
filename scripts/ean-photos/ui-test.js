/**
 * Test UI zakładki 09 „Zmiana zdjęć po EAN” w izolacji — pełny serwer `next dev` na atrapie Allegro
 * (`scripts/ean-photos/ui-mock.js`, reguła „zdjęcie z opisu zostaje w galerii” włączona). Sprawdza
 * poprawkę z 09.11: „Zastąp całą galerię” jednym nowym zdjęciem przy przodzie i tyle w galerii
 * i w opisie → galeria = tylko nowe zdjęcie, w opisie przód podmieniony, tył usunięty, tekst
 * nietknięty; ostrzeżenie „zostanie w galerii” po wyłączeniu opcji; historia i „Cofnij” (galeria
 * + opis razem); widok 375 px. Trwa ok. 2 min.
 *
 * Najprościej całość (atrapa, serwer, test, sprzątanie) jednym poleceniem:
 *   bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <katalog>/node_modules/playwright-core
 * Ręcznie: izolacja z docs/TESTY_UI.md + nagłówek `ui-mock.js` (atrapa z `--write-accounts`),
 * `npm run dev`, `playwright-core` zainstalowany POZA repo, potem (Git Bash):
 *   ATRAPA="http://127.0.0.1:PORT" PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" OUT_DIR="<zrzuty>" \
 *     node scripts/ean-photos/ui-test.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie. Po teście sprzątanie z docs/TESTY_UI.md.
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
const items = (offer) => (offer.description?.sections ?? []).flatMap((s) => s.items ?? []);
const descImgs = (offer) => items(offer).filter((i) => i.type === "IMAGE").map((i) => i.url);
const descTexts = (offer) => items(offer).filter((i) => i.type === "TEXT").map((i) => i.content);
const gallery = (offer) => (offer.images ?? []).map((i) => (typeof i === "string" ? i : i.url));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 60_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });
const countText = (page, text) => page.evaluate((t) => document.body.innerText.split(t).length - 1, text);

(async () => {
  if (!MOCK) throw new Error("Brak ATRAPA=http://127.0.0.1:PORT");
  const beforeA = await mockOffer(A);
  const beforeB = await mockOffer(B);

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  try {
    // Plik „nowy przód”: 800×800, białe tło (bez podpowiedzi o tle).
    const imgPage = await browser.newPage({ viewport: { width: 800, height: 800 } });
    await imgPage.setContent(
      '<body style="margin:0;background:#fff"><div style="position:absolute;left:250px;top:150px;width:300px;height:500px;background:#c0392b;border-radius:40px"></div></body>',
    );
    const png = await imgPage.screenshot({ type: "png" });
    await imgPage.close();

    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.getByText("Zmiana zdjęć po EAN", { exact: true }).first().click();

    // Krok 1: indeks obu kont.
    await page.getByRole("button", { name: /Zbuduj \/ dokończ indeks|Synchronizuj zmiany/ }).click();
    await waitText(page, "Synchronizuj zmiany", 120_000);
    check(true, "indeks obu kont zbudowany");

    // Krok 2: wyszukiwanie po ofercie → ten sam EAN na dwóch kontach.
    await page.getByPlaceholder(/Numer oferty albo link/).fill(A.id);
    await page.getByRole("button", { name: "Szukaj" }).first().click();
    const change = page.getByRole("button", { name: /Zmień zdjęcia/ }).first();
    await change.waitFor({ timeout: 60_000 });
    await change.click();

    // Krok 3: odczyt na żywo obu ofert.
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria przed zmianą"]').length >= 2, null, { timeout: 60_000 });
    const descRows0 = await page.locator('[aria-label="Zdjęcia w opisie"]').allInnerTexts();
    check(descRows0.length === 2, "podgląd pokazuje zdjęcia z opisu przy obu ofertach", descRows0);

    await page.getByRole("radio", { name: "Zastąp całą galerię" }).click();
    await page.setInputFiles('input[type="file"]', { name: "nowy-przod.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Galeria po zmianie"]').length >= 2, null, { timeout: 60_000 });

    const descToggle = page.getByRole("checkbox", { name: /Zmień też zdjęcia w/ });
    check((await descToggle.getAttribute("aria-checked")) === "true" || (await descToggle.getAttribute("data-state")) === "checked", "opcja „Zmień też zdjęcia w opisie” domyślnie włączona");

    const descRows = await page.locator('[aria-label="Zdjęcia w opisie"]').allInnerTexts();
    check(descRows.some((t) => t.includes("opis: podmienione 1, usunięte 1")), "oferta A: w opisie przód podmieniony, tył usunięty", descRows);
    check(descRows.some((t) => /opis: podmienione 1(?!,)/.test(t)), "oferta B: w opisie przód podmieniony", descRows);
    check(!(await bodyText(page)).includes("w galeriach (pieczątka"), "przy włączonej opcji brak ostrzeżenia „zostanie w galerii”");
    await page.screenshot({ path: path.join(OUT, "ean-podglad.png"), fullPage: true });

    // Opcja wyłączona → podgląd uczciwie pokazuje, co Allegro zostawi.
    await descToggle.click();
    await waitText(page, "3 usuwane zdjęcia zostaną w galeriach");
    const t1 = await bodyText(page);
    check(t1.includes("2 usuwane zdjęcia zostaną w galerii"), "wyłączona: oferta A — 2 zdjęcia zostaną (pieczątka „O”)");
    check(t1.includes("1 usuwane zdjęcie zostanie w galerii"), "wyłączona: oferta B — 1 zdjęcie zostanie");
    check(true, "wyłączona: ostrzeżenie zbiorcze „3 usuwane zdjęcia zostaną w galeriach”");
    await descToggle.click();
    await page.waitForFunction(() => !document.body.innerText.includes("w galeriach (pieczątka"), null, { timeout: 10_000 });

    // Krok 4: publikacja.
    const publish = page.getByRole("button", { name: /^Opublikuj \(2\)/ });
    await publish.waitFor({ timeout: 10_000 });
    await publish.click();
    await waitText(page, "Opublikować zmianę zdjęć w 2 ofertach?");
    const dialog = page.getByRole("dialog");
    const dlg = await dialog.innerText();
    check(dlg.includes("Opis zmieni się w 2 ofertach"), "dialog: opis zmieni się w 2 ofertach", dlg);
    check(dlg.includes("zdjęć zniknie z galerii: 5"), "dialog: zdjęć zniknie z galerii: 5", dlg);
    await dialog.getByRole("button", { name: /^Opublikuj 2 oferty/ }).click();
    await page.waitForFunction(() => document.body.innerText.split("Opis zmieniony razem z galerią.").length - 1 >= 2, null, { timeout: 120_000 });
    check(true, "publikacja: obie oferty „potwierdzone odczytem”, opis razem z galerią");

    const afterA = await mockOffer(A);
    const afterB = await mockOffer(B);
    check(gallery(afterA).length === 1 && /\/nowe$/.test(gallery(afterA)[0]), "Allegro A: galeria = tylko nowe zdjęcie", gallery(afterA));
    check(JSON.stringify(descImgs(afterA)) === JSON.stringify(gallery(afterA)), "Allegro A: w opisie tylko nowe zdjęcie", descImgs(afterA));
    check(JSON.stringify(descTexts(afterA)) === JSON.stringify(descTexts(beforeA)), "Allegro A: tekst opisu nietknięty", descTexts(afterA));
    check(gallery(afterB).length === 1 && /\/nowe$/.test(gallery(afterB)[0]), "Allegro B: galeria = tylko nowe zdjęcie", gallery(afterB));
    check(JSON.stringify(descImgs(afterB)) === JSON.stringify(gallery(afterB)), "Allegro B: w opisie nowe zdjęcie", descImgs(afterB));
    check(JSON.stringify(descTexts(afterB)) === JSON.stringify(descTexts(beforeB)), "Allegro B: tekst opisu nietknięty", descTexts(afterB));

    // Historia i „Cofnij” oferty A (galeria + opis razem).
    const opRow = page.getByRole("button", { name: /kont: 2/ }).first();
    await opRow.waitFor({ timeout: 30_000 });
    if (!(await bodyText(page)).includes("Cofnij całą operację")) await opRow.click();
    await waitText(page, "Opis: zmieniony razem z galerią — podmienione zdjęcia: 1, usunięte z opisu: 1.", 30_000);
    check(true, "historia: opis oferty A — podmienione 1, usunięte 1");

    const itemA = page.locator("div.rounded-lg", { hasText: A.id }).filter({ has: page.getByRole("button", { name: "Cofnij", exact: true }) }).last();
    await itemA.getByRole("button", { name: "Cofnij", exact: true }).click();
    await waitText(page, `Cofnąć zmianę zdjęć w ofercie ${A.id}?`);
    await page.getByRole("dialog").getByRole("button", { name: /Sprawdź bez zapisu/ }).click();
    await page.waitForFunction(() => !!document.querySelector('[role="dialog"] p.rounded-lg'), null, { timeout: 30_000 });
    const dry = await page.locator('[role="dialog"] p.rounded-lg').innerText();
    console.log(`     sprawdzenie bez zapisu: ${dry}`);
    const stillA = await mockOffer(A);
    check(JSON.stringify(gallery(stillA)) === JSON.stringify(gallery(afterA)), "„Sprawdź bez zapisu” niczego nie zmienia w Allegro");
    await page.getByRole("dialog").getByRole("button", { name: "Cofnij", exact: true }).click();
    await waitText(page, "Przywrócono galerię i opis sprzed zmiany", 60_000);
    check(true, "„Cofnij”: komunikat „Przywrócono galerię i opis sprzed zmiany”");

    const undoneA = await mockOffer(A);
    check(JSON.stringify(gallery(undoneA)) === JSON.stringify(gallery(beforeA)), "Allegro A po „Cofnij”: galeria jak przed zmianą", gallery(undoneA));
    check(JSON.stringify(descImgs(undoneA)) === JSON.stringify(descImgs(beforeA)), "Allegro A po „Cofnij”: zdjęcia opisu jak przed zmianą", descImgs(undoneA));
    check(JSON.stringify(descTexts(undoneA)) === JSON.stringify(descTexts(beforeA)), "Allegro A po „Cofnij”: tekst opisu jak przed zmianą");
    const stillB = await mockOffer(B);
    check(JSON.stringify(gallery(stillB)) === JSON.stringify(gallery(afterB)), "oferta B nietknięta przez „Cofnij” oferty A");

    // 375 px: bez przewijania w poziomie.
    await page.setViewportSize({ width: 375, height: 900 });
    await page.waitForTimeout(600);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    check(sw <= 375, "375 px bez przewijania w poziomie", `scrollWidth ${sw}`);
    await page.screenshot({ path: path.join(OUT, "ean-375.png"), fullPage: false });

    check(errors.length === 0, "brak błędów strony", errors);
  } catch (err) {
    failed++;
    console.log(`FAIL przerwane: ${err && err.message ? err.message.split("\n")[0] : err}`);
    try {
      const pages = browser.contexts().flatMap((c) => c.pages());
      const p = pages[pages.length - 1];
      if (p) {
        await p.screenshot({ path: path.join(OUT, "ean-blad.png"), fullPage: true });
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
