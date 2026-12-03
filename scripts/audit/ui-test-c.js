/**
 * Test UI poprawek z audytu 10.11 (pakiet C, zakładka 02) w izolacji — trasy /api/allegro/status,
 * /api/allegro/copy-settings i /api/allegro/copy podstawione atrapą Playwrighta, zero kontaktu z Allegro.
 * Sprawdza:
 *   H1  — oferta o nieznanym stanie („uncertain”) nie trafia do „Ponów tylko nieudane” ani do
 *         kolejnego „Kopiuj”, dopóki użytkownik nie zaznaczy „Kopiuj ponownie mimo to”; nieczytelna
 *         odpowiedź serwera przy realnym kopiowaniu to też stan nieznany,
 *   M20 — „Przerwij” przy realnym kopiowaniu kończy bieżącą paczkę (żądanie nie jest zrywane,
 *         wynik trafia do raportu), a następna paczka nie startuje.
 *
 * Uruchomienie: przez `scripts/audit/run-ui-test-a2.sh` (izolacja z docs/TESTY_UI.md, `next dev`, sprzątanie)
 * albo ręcznie: PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/audit/ui-test-c.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const log = [];
const check = (name, cond, extra = "") => {
  log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};
const ids = (n) => Array.from({ length: n }, (_, i) => String(18484270000 + i));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const item = (offerId, over = {}) => ({ offerId, name: `Oferta ${offerId}`, ok: true, status: "ACTIVE", newOfferId: `9${offerId}`, copied: [], skipped: [], warnings: [], ...over });

/** Błędy JavaScript i konsoli ze wszystkich stron testu (bez „Failed to load resource” — atrapa celowo zwraca 504). */
const consoleErrors = [];

/** `reply(body, nr żądania)` → { results } albo { raw: { status, body } } dla nieczytelnej odpowiedzi. */
async function setup(page, calls, reply, opts = {}) {
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
  });
  await page.route("**/api/allegro/status", (route) =>
    route.fulfill({
      json: {
        configured: true,
        connected: true,
        env: "sandbox",
        accounts: [
          { id: "atrapa", label: "ATRAPA", env: "sandbox", expiresAt: 99999999999999, active: true },
          { id: "atrapa-b", label: "ATRAPA B", env: "sandbox", expiresAt: 99999999999999, active: false },
        ],
        activeId: "atrapa",
        activeLabel: "ATRAPA",
      },
    }),
  );
  await page.route("**/api/allegro/copy-settings**", (route) =>
    route.fulfill({ json: { shippingRates: [], returnPolicies: [], warranties: [], impliedWarranties: [], warnings: [] } }),
  );
  await page.route("**/api/allegro/copy", async (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (opts.delayMs) await sleep(opts.delayMs);
    const out = reply(body, calls.length);
    if (out.raw) return route.fulfill({ status: out.raw.status, contentType: "text/plain", body: out.raw.body }).catch(() => {});
    await route.fulfill({ json: { results: out.results, dryRun: body.dryRun, resolved: {}, journal: { saved: 0, missing: 0 } } }).catch(() => {});
  });
}

async function openCopy(page, count) {
  await page.goto(`http://localhost:${process.env.UI_PORT || 3000}/`, { waitUntil: "networkidle", timeout: 120000 });
  await page.getByRole("button", { name: /Kopiowanie ofert/ }).first().click({ timeout: 60000 });
  await page.waitForSelector("#copy-offer-ids", { timeout: 60000 });
  await page.locator("div.space-y-1\\.5", { hasText: "Konto docelowe (dokąd)" }).getByRole("combobox").click();
  await page.getByRole("option", { name: "ATRAPA B" }).click();
  await page.locator("#copy-offer-ids").fill(ids(count).join("\n"));
  await page.waitForSelector(`button:has-text("Kopiuj oferty (${count})")`, { timeout: 20000 });
}

async function startCopy(page, count) {
  await page.getByRole("button", { name: new RegExp(`Kopiuj oferty \\(${count}\\)`) }).click();
  await page.waitForFunction(() => /Skopiować \d+ ofert/.test(document.body.innerText), null, { timeout: 10000 });
  await page.getByRole("button", { name: /^Kopiuj$/ }).click();
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // ---------- H1: „uncertain” poza ponawianiem i poza kolejnym „Kopiuj” ----------
    const all = ids(12);
    const calls = [];
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(page, calls, (body) => ({
      results: body.offerIds.map((id) =>
        calls.length === 1 && id === all[0]
          ? item(id, { ok: false, status: "uncertain", newOfferId: undefined, message: "NIE WIADOMO, czy oferta powstała — błąd serwera Allegro (HTTP 503)." })
          : calls.length === 1 && id === all[1]
            ? item(id, { ok: false, status: "error", newOfferId: undefined, message: "atrapa: 422" })
            : item(id),
      ),
    }));
    await openCopy(page, 12);
    await startCopy(page, 12);
    await page.waitForSelector('button:has-text("Ponów tylko nieudane (1)")', { timeout: 30000 });
    const after = await bodyText(page);
    check("02 (H1): raport liczy osobno błąd i stan nieznany", /1 z błędem/.test(after) && /1 o nieznanym stanie/.test(after));
    check("02 (H1): oferta o nieznanym stanie ma własną pieczątkę", /Nie wiadomo, czy powstała/.test(after));
    check("02 (H1): pod polem ID ostrzeżenie o nieznanym stanie", /ma nieznany stan/.test(after) && /najpierw sprawdź konto docelowe/.test(after));
    check("02 (H1): kolejne „Kopiuj” obejmuje tylko zwykły błąd (1)", /Kopiuj oferty \(1\)/.test(after), (after.match(/Kopiuj oferty \(\d+\)/) || [""])[0]);

    await page.getByRole("button", { name: /Ponów tylko nieudane \(1\)/ }).click();
    await page.waitForFunction(() => /Ponowić 1 ofert/.test(document.body.innerText), null, { timeout: 10000 });
    await page.getByRole("button", { name: /^Kopiuj$/ }).click();
    await page.waitForFunction(() => /Kopiuj oferty \(0\)/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
    const retry = calls[calls.length - 1];
    check(
      "02 (H1): „Ponów tylko nieudane” wysyła wyłącznie ofertę z błędem, bez tej o nieznanym stanie",
      calls.length === 3 && retry.dryRun === false && JSON.stringify(retry.offerIds) === JSON.stringify([all[1]]),
      JSON.stringify({ n: calls.length, ids: retry.offerIds }),
    );
    const afterRetry = await bodyText(page);
    check("02 (H1): po ponowieniu nie zostaje nic do kopiowania (stan nieznany nadal pomijany)", /Kopiuj oferty \(0\)/.test(afterRetry) && /ma nieznany stan/.test(afterRetry));
    await page.locator("label", { hasText: "Kopiuj ponownie mimo to" }).getByRole("checkbox").click();
    await page.waitForFunction(() => /Kopiuj oferty \(12\)/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
    check("02 (H1): „Kopiuj ponownie mimo to” świadomie przywraca wszystkie oferty", /Kopiuj oferty \(12\)/.test(await bodyText(page)));
    // Wąski ekran: ostrzeżenia i raport z nowymi pieczątkami nie mogą rozpychać strony.
    await page.setViewportSize({ width: 375, height: 800 });
    await sleep(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check("02: 375 px — brak poziomego przewijania (ostrzeżenia + raport)", overflow <= 0, String(overflow));
    await page.close();

    // ---------- H1: nieczytelna odpowiedź serwera przy realnym kopiowaniu ----------
    const calls2 = [];
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p2, calls2, () => ({ raw: { status: 504, body: "An error occurred with your deployment" } }));
    await openCopy(p2, 2);
    await startCopy(p2, 2);
    await p2.waitForFunction(() => /2 o nieznanym stanie/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
    const lost = await bodyText(p2);
    check("02 (H1): nieczytelna odpowiedź = 2 oferty o nieznanym stanie", /2 o nieznanym stanie/.test(lost) && /NIE WIADOMO, czy oferta powstała/.test(lost));
    check("02 (H1): brak przycisku „Ponów tylko nieudane”", !/Ponów tylko nieudane/.test(lost));
    check("02 (H1): kolejne „Kopiuj” nic nie obejmuje", /Kopiuj oferty \(0\)/.test(lost), (lost.match(/Kopiuj oferty \(\d+\)/) || [""])[0]);
    await p2.close();

    // ---------- M20: „Przerwij” kończy bieżącą paczkę ----------
    const calls3 = [];
    const p3 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p3, calls3, (body) => ({ results: body.offerIds.map((id) => item(id)) }), { delayMs: 2500 });
    await openCopy(p3, 25);
    await startCopy(p3, 25);
    await p3.waitForSelector('button:has-text("Przerwij")', { timeout: 10000 });
    for (let i = 0; i < 50 && calls3.length === 0; i++) await sleep(100);
    await p3.getByRole("button", { name: /^Przerwij$/ }).click();
    await p3.waitForSelector('button:has-text("Przerwę po bieżącej paczce")', { timeout: 5000 }).catch(() => {});
    const stoppingBtn = p3.getByRole("button", { name: /Przerwę po bieżącej paczce/ });
    check("02 (M20): po „Przerwij” przycisk czeka na koniec paczki", (await stoppingBtn.count()) === 1 && (await stoppingBtn.isDisabled()));
    await p3.waitForSelector('button:has-text("Kopiuj oferty (15)")', { timeout: 30000 }).catch(() => {});
    await sleep(3500); // gdyby druga paczka mimo wszystko ruszyła, zdążyłaby się tu pojawić
    const stopped = await bodyText(p3);
    check("02 (M20): wysłano tylko bieżącą paczkę", calls3.length === 1, String(calls3.length));
    check("02 (M20): wynik przerwanej paczki trafił do raportu (10 aktywnych)", /10 sprawdzonych/.test(stopped) && /10 aktywnych/.test(stopped));
    check("02 (M20): skopiowane oferty nie wracają do kolejki", /Kopiuj oferty \(15\)/.test(stopped), (stopped.match(/Kopiuj oferty \(\d+\)/) || [""])[0]);
    await p3.close();
    check("02: konsola przeglądarki bez błędów", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
  } catch (e) {
    log.push("WYJĄTEK: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
  } finally {
    await browser.close();
    console.log(log.join("\n"));
    if (log.some((l) => l.startsWith("FAIL") || l.startsWith("WYJĄTEK"))) process.exitCode = 1;
  }
})();
