/**
 * Test UI poprawek z audytu 10.11 (pakiet B, zakładka 05) w izolacji — trasy /api/allegro/status
 * i /api/descriptions/* podstawione atrapą Playwrighta, zero kontaktu z Allegro i Anthropic. Sprawdza:
 *   M14 — podgląd, raport zapisu i lista do „Przywróć” przeżywają zmianę zakładki; zapis rozpoczęty
 *         przed wyjściem kończy się w tle, a wynik czeka po powrocie,
 *   L17 — zapis przywrócenia odsyła odcisk opisu z podglądu przywracania,
 *   L18 — dwa szybkie kliknięcia „Zapisz” w dialogu = jeden przebieg zapisu.
 *
 * Uruchomienie: przez `scripts/audit/run-ui-test-a2.sh` (izolacja z docs/TESTY_UI.md, `next dev`, sprzątanie)
 * albo ręcznie: PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/audit/ui-test-b.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const log = [];
const check = (name, cond, extra = "") => {
  log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};
const desc = (text) => ({ sections: [{ items: [{ type: "TEXT", content: `<p>${text}</p>` }] }] });
const ids = (n) => Array.from({ length: n }, (_, i) => String(18484260000 + i));
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(page, calls, opts = {}) {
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
    if (opts.applyDelayMs) await sleep(opts.applyDelayMs);
    await route.fulfill({
      json: {
        dryRun: body.dryRun,
        results: body.items.map((i) => ({ offerId: i.offerId, status: body.dryRun ? "dry-run" : "ok" })),
      },
    }).catch(() => {});
  });
  await page.route("**/api/descriptions/restore", async (route) => {
    const body = route.request().postDataJSON();
    calls.restore.push(body);
    await route.fulfill({
      json: {
        dryRun: body.dryRun,
        results: body.items.map((i) =>
          body.dryRun
            ? { offerId: i.offerId, status: "dry-run", backupTimestamp: 7, baseFingerprint: `fp-${i.offerId}`, message: "Kopia z atrapy" }
            : { offerId: i.offerId, status: "ok" },
        ),
      },
    });
  });
}

const tab = (page, name) => page.getByRole("button", { name }).first().click({ timeout: 60000 });

async function previewDescriptions(page, count) {
  await page.goto(`http://localhost:${process.env.UI_PORT || 3000}/`, { waitUntil: "networkidle", timeout: 120000 });
  await tab(page, /Edycja opisów/);
  await page.locator("#desc-ids").fill(ids(count).join("\n"));
  await page.getByRole("button", { name: /Znajdź i zamień w istniejącym tekście/ }).click();
  await page.getByPlaceholder("np. Wysyłka w 48h").first().fill("Wysyłka w 48h");
  await page.getByPlaceholder(/np\. Wysyłka w 24h/).first().fill("Wysyłka w 24h");
  await page.getByRole("button", { name: /Podejrzyj zmiany/ }).click();
  await page.waitForSelector(`button:has-text("Przelicz bez wysyłania (${count})")`, { timeout: 60000 });
  await page.locator("label", { hasText: "Tryb próbny" }).getByRole("checkbox").click();
  await page.waitForSelector(`button:has-text("Zapisz w Allegro (${count})")`, { timeout: 10000 });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // ---------- M14 + L17: zapis → zmiana zakładki → powrót → przywracanie ----------
    const calls = { apply: [], restore: [] };
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(page, calls);
    await previewDescriptions(page, 2);
    await page.getByRole("button", { name: /Zapisz w Allegro \(2\)/ }).click();
    await page.getByRole("button", { name: /^Zapisz$/ }).click();
    await page.waitForSelector('button:has-text("Przywróć poprzednie opisy (2)")', { timeout: 20000 });

    await tab(page, /Analiza zaśmieconych ofert/);
    await page.waitForSelector("#cleanup-ids", { timeout: 30000 });
    await tab(page, /Edycja opisów/);
    await page.waitForSelector("#desc-ids", { timeout: 30000 });
    const back = await bodyText(page);
    check("05 (M14): po powrocie do zakładki lista do „Przywróć” zachowana", /Przywróć poprzednie opisy \(2\)/.test(back));
    check("05 (M14): raport zapisu zachowany (OK: 2)", /OK:\s*2/.test(back));
    check("05 (M14): podgląd ofert zachowany", /Oferta 18484260000/.test(back) && /Oferta 18484260001/.test(back));
    check("05 (M14): pole ID ofert zachowane", (await page.locator("#desc-ids").inputValue()).includes("18484260001"));

    await page.getByRole("button", { name: /Przywróć poprzednie opisy \(2\)/ }).click();
    await page.waitForFunction(() => /Przywrócić poprzednie opisy\?/.test(document.body.innerText), null, { timeout: 15000 });
    await page.getByRole("button", { name: /^Przywróć \(2\)$/ }).click();
    await page.waitForFunction(() => /Przywracanie opisów w Allegro/i.test(document.body.innerText), null, { timeout: 20000 });
    const real = calls.restore.find((c) => c.dryRun === false);
    check(
      "05 (L17): zapis przywrócenia odsyła odcisk opisu z podglądu",
      !!real && real.items.every((i) => i.baseFingerprint === `fp-${i.offerId}` && i.backupTimestamp === 7),
      JSON.stringify(real?.items),
    );
    await page.close();

    // ---------- M14: zapis rozpoczęty przed wyjściem kończy się w tle ----------
    const calls2 = { apply: [], restore: [] };
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p2, calls2, { applyDelayMs: 3000 });
    await previewDescriptions(p2, 2);
    await p2.getByRole("button", { name: /Zapisz w Allegro \(2\)/ }).click();
    await p2.getByRole("button", { name: /^Zapisz$/ }).click();
    await tab(p2, /Analiza zaśmieconych ofert/);
    await p2.waitForSelector("#cleanup-ids", { timeout: 30000 });
    await sleep(4500);
    await tab(p2, /Edycja opisów/);
    await p2.waitForSelector('button:has-text("Przywróć poprzednie opisy (2)")', { timeout: 15000 }).catch(() => {});
    const bg = await bodyText(p2);
    check("05 (M14): zapis dokończony w tle — wynik czeka po powrocie", /Przywróć poprzednie opisy \(2\)/.test(bg) && /OK:\s*2/.test(bg));
    check("05 (M14): jeden przebieg zapisu", calls2.apply.length === 1, String(calls2.apply.length));
    await p2.close();

    // ---------- L18: dwa szybkie kliknięcia „Zapisz” ----------
    const calls3 = { apply: [], restore: [] };
    const p3 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p3, calls3, { applyDelayMs: 1500 });
    await previewDescriptions(p3, 2);
    await p3.getByRole("button", { name: /Zapisz w Allegro \(2\)/ }).click();
    await p3.waitForFunction(() => /Zapisać opisy w Allegro\?/.test(document.body.innerText), null, { timeout: 10000 });
    await p3.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Zapisz");
      btn.click();
      btn.click();
    });
    await p3.waitForSelector('button:has-text("Przywróć poprzednie opisy (2)")', { timeout: 20000 });
    await sleep(500);
    check("05 (L18): podwójne kliknięcie = jedno żądanie zapisu", calls3.apply.length === 1, String(calls3.apply.length));
    await p3.close();
  } catch (e) {
    log.push("WYJĄTEK: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
  } finally {
    await browser.close();
    console.log(log.join("\n"));
    if (log.some((l) => l.startsWith("FAIL") || l.startsWith("WYJĄTEK"))) process.exitCode = 1;
  }
})();
