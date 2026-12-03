/**
 * Test UI poprawek z audytu 10.11 (pakiet A, etap A2) w izolacji — trasy /api/allegro/status,
 * /api/descriptions/* i /api/cleanup/analyze podstawione atrapą Playwrighta, zero kontaktu z Allegro
 * i Anthropic. Sprawdza:
 *   05 (H5)  — „Ponów” po PRZYWRACANIU otwiera podgląd przywracania, a nie dialog zapisu edycji,
 *   05 (M15) — realny zapis opisów od 25 ofert wymaga wpisania liczby,
 *   04 (L19) — dialog kosztu analizy pojawia się już przy 5 ofertach.
 *
 * Przygotowanie: izolacja z docs/TESTY_UI.md (`.env.development.local` + atrapa konta),
 * `npx next dev -p 3000`, `playwright-core` zainstalowany POZA repo.
 * Uruchomienie (Git Bash):
 *   PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/audit/ui-test-a2.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie. Po teście sprzątanie z docs/TESTY_UI.md.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const log = [];
const check = (name, cond, extra = "") => {
  log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};
const desc = (text) => ({ sections: [{ items: [{ type: "TEXT", content: `<p>${text}</p>` }] }] });
const ids = (n) => Array.from({ length: n }, (_, i) => String(18484250000 + i));
const bodyText = (page) => page.evaluate(() => document.body.innerText);

async function setup(page, calls) {
  await page.route("**/api/allegro/status", (route) =>
    route.fulfill({
      json: {
        configured: true,
        connected: true,
        env: "sandbox",
        accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", expiresAt: 99999999999999, active: true }],
        activeId: "atrapa",
        activeLabel: "ATRAPA",
      },
    }),
  );
  await page.route("**/api/descriptions/preview", async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({
      json: {
        mode: "manual",
        items: body.offerIds.map((offerId) => ({
          offerId,
          name: `Oferta ${offerId}`,
          status: "ACTIVE",
          ok: true,
          changed: true,
          original: desc("Wysyłka w 48h"),
          proposed: desc("Wysyłka w 24h"),
          diffs: [],
          textItems: 1,
          imageItems: 0,
          protectedPhrases: [],
          lostPhrases: [],
          okIfPhraseLossAccepted: true,
          baseFingerprint: "atrapa",
        })),
      },
    });
  });
  await page.route("**/api/descriptions/apply", async (route) => {
    const body = route.request().postDataJSON();
    calls.apply.push(body);
    await route.fulfill({
      json: {
        dryRun: body.dryRun,
        results: body.items.map((i) => ({ offerId: i.offerId, status: body.dryRun ? "dry-run" : "ok", backupTimestamp: 1 })),
      },
    });
  });
  await page.route("**/api/descriptions/restore", async (route) => {
    const body = route.request().postDataJSON();
    calls.restore.push(body);
    await route.fulfill({
      json: {
        dryRun: body.dryRun,
        results: body.items.map((i, n) =>
          body.dryRun
            ? { offerId: i.offerId, status: "dry-run", backupTimestamp: 1, message: "Kopia z atrapy" }
            : n === 0
              ? { offerId: i.offerId, status: "error", message: "atrapa: 503" }
              : { offerId: i.offerId, status: "ok" },
        ),
      },
    });
  });
  await page.route("**/api/cleanup/analyze", async (route) => {
    calls.analyze.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: { error: "atrapa — analiza nie powinna ruszyć w tym teście" } });
  });
}

async function openTab(page, name) {
  await page.goto(`http://localhost:${process.env.UI_PORT || 3000}/`, { waitUntil: "networkidle", timeout: 120000 });
  await page.getByRole("button", { name }).first().click({ timeout: 120000 });
}

async function previewDescriptions(page, count) {
  await openTab(page, /Edycja opisów/);
  await page.locator("#desc-ids").fill(ids(count).join("\n"));
  // Reguły zamiany są zwinięte — rozwiń sekcję, zanim wpiszesz regułę.
  await page.getByRole("button", { name: /Znajdź i zamień w istniejącym tekście/ }).click();
  await page.getByPlaceholder("np. Wysyłka w 48h").first().fill("Wysyłka w 48h");
  await page.getByPlaceholder(/np\. Wysyłka w 24h/).first().fill("Wysyłka w 24h");
  await page.getByRole("button", { name: /Podejrzyj zmiany/ }).click();
  await page.waitForSelector(`button:has-text("Przelicz bez wysyłania (${count})")`, { timeout: 60000 });
  // Odznacz „Tryb próbny” → przycisk zmienia się na realny zapis.
  await page.locator("label", { hasText: "Tryb próbny" }).getByRole("checkbox").click();
  await page.waitForSelector(`button:has-text("Zapisz w Allegro (${count})")`, { timeout: 10000 });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // ---------- 05 / H5: zapis → przywracanie z błędem → „Ponów” ----------
    const calls = { apply: [], restore: [], analyze: [] };
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(page, calls);
    await previewDescriptions(page, 2);
    await page.getByRole("button", { name: /Zapisz w Allegro \(2\)/ }).click();
    await page.waitForFunction(() => /Zapisać opisy w Allegro\?/.test(document.body.innerText), null, { timeout: 10000 });
    check("05: poniżej 25 ofert dialog zapisu bez pola liczby", (await page.locator("#apply-count").count()) === 0);
    await page.getByRole("button", { name: /^Zapisz$/ }).click();
    await page.waitForSelector('button:has-text("Przywróć poprzednie opisy (2)")', { timeout: 20000 });
    check("05: zapis 2 ofert poszedł jednym żądaniem z dryRun=false", calls.apply.length === 1 && calls.apply[0].dryRun === false, JSON.stringify(calls.apply.map((c) => c.dryRun)));

    await page.getByRole("button", { name: /Przywróć poprzednie opisy \(2\)/ }).click();
    await page.waitForFunction(() => /Przywrócić poprzednie opisy\?/.test(document.body.innerText), null, { timeout: 15000 });
    await page.getByRole("button", { name: /^Przywróć \(2\)$/ }).click();
    await page.waitForSelector('button:has-text("Ponów przywracanie (1)")', { timeout: 20000 });
    const afterRestore = await bodyText(page);
    check("05: raport przywracania ma własny nagłówek", /Przywracanie opisów w Allegro/i.test(afterRestore) && !/Zapis w Allegro/i.test(afterRestore));
    check("05: po przywróceniu z błędem zostaje 1 oferta do przywrócenia", /Przywróć poprzednie opisy \(1\)/.test(afterRestore));

    const applyBefore = calls.apply.length;
    const restoreBefore = calls.restore.length;
    await page.getByRole("button", { name: /Ponów przywracanie \(1\)/ }).click();
    await page.waitForFunction(() => /Przywrócić poprzednie opisy\?/.test(document.body.innerText), null, { timeout: 15000 });
    const afterRetry = await bodyText(page);
    check("05 (H5): „Ponów” po przywracaniu otwiera podgląd PRZYWRACANIA", /Przywrócić poprzednie opisy\?/.test(afterRetry));
    check("05 (H5): dialog zapisu edycji się NIE otwiera", !/Zapisać opisy w Allegro\?/.test(afterRetry));
    check("05 (H5): żadne nowe żądanie zapisu edycji", calls.apply.length === applyBefore, `${calls.apply.length} vs ${applyBefore}`);
    const last = calls.restore[calls.restore.length - 1];
    check("05 (H5): ponowienie pyta o podgląd tylko nieprzywróconej oferty", calls.restore.length === restoreBefore + 1 && last.dryRun === true && last.items.length === 1, JSON.stringify({ n: calls.restore.length, dry: last.dryRun, items: last.items.length }));
    await page.close();

    // ---------- 05 / M15: 25 ofert → wpisanie liczby ----------
    const calls2 = { apply: [], restore: [], analyze: [] };
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p2, calls2);
    await previewDescriptions(p2, 25);
    await p2.getByRole("button", { name: /Zapisz w Allegro \(25\)/ }).click();
    await p2.waitForSelector("#apply-count", { timeout: 10000 });
    const saveBtn = p2.getByRole("button", { name: /^Zapisz$/ });
    check("05 (M15): przy 25 ofertach „Zapisz” czeka na wpisanie liczby", await saveBtn.isDisabled());
    await p2.locator("#apply-count").fill("24");
    check("05 (M15): zła liczba nie odblokowuje zapisu", await saveBtn.isDisabled());
    await p2.locator("#apply-count").fill("25");
    check("05 (M15): właściwa liczba odblokowuje zapis", await saveBtn.isEnabled());
    check("05 (M15): do tej chwili nic nie wysłano", calls2.apply.length === 0, String(calls2.apply.length));
    await p2.close();

    // ---------- 04 / L19: bramka kosztu od 5 ofert ----------
    const calls3 = { apply: [], restore: [], analyze: [] };
    const p3 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p3, calls3);
    await openTab(p3, /Analiza zaśmieconych ofert/);
    await p3.locator("#cleanup-ids").fill(ids(5).join("\n"));
    await p3.getByRole("button", { name: /^Analizuj oferty$/ }).click();
    await p3.waitForFunction(() => /Analiza modelem jest płatna/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
    check("04 (L19): przy 5 ofertach pojawia się dialog kosztu", /Analiza modelem jest płatna/.test(await bodyText(p3)));
    check("04 (L19): analiza nie ruszyła przed potwierdzeniem", calls3.analyze.length === 0, String(calls3.analyze.length));
    await p3.close();
  } catch (e) {
    log.push("WYJĄTEK: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
  } finally {
    await browser.close();
    console.log(log.join("\n"));
    if (log.some((l) => l.startsWith("FAIL") || l.startsWith("WYJĄTEK"))) process.exitCode = 1;
  }
})();
