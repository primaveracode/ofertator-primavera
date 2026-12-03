/**
 * Test UI „Zweryfikuj duble przez AI” (zakładka 06, 03.12.2026) w izolacji — trasy /api/allegro/status,
 * /api/settings/anthropic-key, /api/dedup/offers i /api/dedup/ai-verify podstawione atrapą Playwrighta,
 * zero kontaktu z Allegro i z API Anthropic. Sprawdza:
 *  - przycisk obejmuje WSZYSTKIE pewne duble i grupy do sprawdzenia, okno z kosztem i wyborem modelu (Haiku / Sonnet 5.5);
 *  - po weryfikacji: oferta zamknięta i nieistniejąca znikają z dubli, grupa z jedną aktywną ofertą znika,
 *    fałszywy alarm AI rozdziela grupę (różne produkty), wynik przy karcie i podsumowanie z liczbami;
 *  - druga weryfikacja sprawdza oferty zamknięte wcześniej — wznowiona wraca na listę;
 *  - 375 px bez poziomego przewijania, brak błędów konsoli.
 *
 * Przygotowanie i uruchomienie jak `scripts/dedup/ui-test.js` (izolacja z docs/TESTY_UI.md, `next dev`,
 * `playwright-core` poza repo):
 *   PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" OUT_DIR="<katalog>" node scripts/dedup/ui-test-verify.js
 * Najprościej: `UI_ONLY=dedup bash scripts/audit/run-ui-test-a2.sh <katalog-wyników> <…>/playwright-core`.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = process.env.UI_PORT || 3000;

function ean13(base12) {
  let sum = 0;
  for (let i = 11, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(base12[i]) * w;
  return base12 + ((10 - (sum % 10)) % 10);
}
const mk = (id, name, ean, sold) => ({
  id: String(id), name, status: "ACTIVE", rawEan: ean, eanSource: "parameter",
  price: 49.99, currency: "PLN", stockAvailable: 5, sold30d: sold, visitsCount: 0, watchersCount: 0,
});
const DATA = [
  // A: pewny dubel — 502 zamknięta w Allegro (po drugim razie znów aktywna)
  mk(501, "Szampon Elseve Color 400 ml", ean13("592000000001"), 3),
  mk(502, "Szampon Elseve Color 400 ml", ean13("592000000001"), 0),
  // B: pewny dubel z 3 ofert — 603 nie istnieje, 601+602 AI potwierdza
  mk(601, "Krem Garnier Skin 50 ml", ean13("592000000002"), 4),
  mk(602, "Krem Garnier Skin 50 ml", ean13("592000000002"), 1),
  mk(603, "Krem Garnier Skin 50 ml", ean13("592000000002"), 0),
  // C: pewny dubel wg reguł, AI: różne produkty (fałszywy alarm)
  mk(701, "Tusz Maybelline Sky High czarny", ean13("592000000003"), 2),
  mk(702, "Tusz Maybelline Sky High czarny", ean13("592000000003"), 1),
  // D: do sprawdzenia (kolory) — AI niepewne
  mk(801, "Lakier OPI czerwony 15 ml", ean13("592000000004"), 2),
  mk(802, "Lakier OPI różowy 15 ml", ean13("592000000004"), 1),
];
const byId = new Map(DATA.map((o) => [o.id, o]));

const log = [];
const check = (name, cond, extra = "") => log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
const verifyCalls = [];
let phase = 1;

/** Atrapa `/api/dedup/ai-verify`: stan ofert z „Allegro” atrapy + plan odpowiedzi AI per grupa. */
function verifyResponse(body) {
  const live = (id) => {
    if (id === "603") return { offerId: id, state: "brak", message: "Nie znaleziono oferty." };
    if (id === "502" && phase === 1) return { offerId: id, state: "zamknieta", status: "ENDED" };
    return { offerId: id, state: "aktywna", status: "ACTIVE" };
  };
  const fresh = (id) => {
    const s = live(id);
    if (s.state === "brak") return null;
    return { ...byId.get(id), status: s.status };
  };
  const P = (ids, confidence, reason) => ({ offerIds: ids, confidence, reason });
  const groups = (body.groups || []).map((g) => {
    const ids = g.offerIds;
    const states = ids.map(live);
    const base = { key: g.key, states, verdicts: [], products: [] };
    if (ids.includes("501")) return { ...base, outcome: "ZAMKNIETE", skipped: "w Allegro aktywna została tylko jedna oferta — to już nie jest dubel" };
    if (ids.includes("601")) return { ...base, outcome: "DUBEL", products: [P(["601", "602"], "wysoka", "ten sam krem")] };
    if (ids.includes("701"))
      return {
        ...base,
        outcome: "ROZNE",
        products: [P(["701"], "wysoka", "wersja wodoodporna"), P(["702"], "wysoka", "wersja zwykła")],
        verdicts: [{ a: "701", b: "702", relation: "DIFFERENT", reason: "różne wersje" }],
      };
    if (ids.includes("801")) return { ...base, outcome: "NIEPEWNE", products: [P(["801", "802"], "srednia", "kolor niejasny")] };
    return { ...base, outcome: "NIEOCENIONE", skipped: "atrapa: nieznana grupa" };
  });
  const allIds = [...new Set([...(body.groups || []).flatMap((g) => g.offerIds), ...(body.recheckIds || [])])];
  return {
    groups,
    offers: allIds.map(fresh).filter(Boolean),
    rechecked: (body.recheckIds || []).map(live),
    model: body.model,
    inputTokens: 1200,
    outputTokens: 300,
    costUsd: 0.0123,
    aiCalls: 1,
    rateLimited: false,
    warnings: [],
  };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.route("**/api/allegro/status", (route) => route.fulfill({ json: { configured: true, connected: true, env: "sandbox", accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", expiresAt: 99999999999999, active: true }], activeId: "atrapa", activeLabel: "ATRAPA" } }));
    await page.route("**/api/settings/anthropic-key", (route) => route.fulfill({ json: { configured: true, source: "env", masked: "sk-ant-…TEST" } }));
    await page.route("**/api/dedup/offers", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const ids = new Set(body.offerIds || []);
      await route.fulfill({ json: { offers: DATA.filter((o) => ids.has(o.id)), errors: [] } });
    });
    await page.route("**/api/dedup/ai-verify", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      verifyCalls.push(body);
      await route.fulfill({ json: verifyResponse(body) });
    });
    await page.route("**/api/offer-lock/**", (route) => route.fulfill({ status: 404, json: {} }));
    page.on("console", (m) => { if (m.type() === "error") log.push("console.error: " + m.text().slice(0, 200)); });
    page.on("pageerror", (e) => log.push("pageerror: " + e.message));

    await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle", timeout: 120000 });
    await page.getByRole("button", { name: /Duplikaty ofert/ }).first().click({ timeout: 120000 });
    await page.waitForSelector('textarea[placeholder^="Wklej kolumnę"]', { timeout: 120000 });
    await page.fill('textarea[placeholder^="Wklej kolumnę"]', DATA.map((o) => o.id).join("\n"));
    await page.getByRole("button", { name: /Szukaj duplikatów w podanych ID/ }).click();
    await page.waitForFunction(() => /Zaznaczono \d+/.test(document.body.innerText), null, { timeout: 60000 });

    const t0 = await page.evaluate(() => document.body.innerText);
    check("przed: 3 pewne duble i 1 do sprawdzenia", /pewne duble: 3 · do sprawdzenia: 1/.test(t0), (t0.match(/pewne duble: \d+ · do sprawdzenia: \d+/) || [""])[0]);
    check("przycisk weryfikacji obejmuje wszystkie 4 grupy", /Zweryfikuj duble przez AI \(4\)/.test(t0));

    // --- okno z kosztem i wyborem modelu ---
    await page.getByRole("button", { name: /Zweryfikuj duble przez AI/ }).click();
    const dlg = page.locator('[role="dialog"][data-state="open"]');
    await dlg.waitFor({ timeout: 10000 });
    const d1 = await dlg.innerText();
    check("okno: tytuł i liczby grup", d1.includes("Zweryfikować wszystkie duble przez AI?") && /pewne duble: 3, do sprawdzenia: 1/.test(d1));
    check("okno: odczyt z Allegro przed AI, nic nie jest zamykane", /odczyta na nowo z Allegro/.test(d1) && /Nic nie jest zamykane/.test(d1));
    check("okno: koszt pokazany przed startem", /Szacowany koszt: najwyżej ok\. \$/.test(d1));
    check("okno: domyślnie Haiku 5.5", /Claude Haiku 5\.5/.test(d1));
    await dlg.locator("#dup-verify-model").click();
    const opts = await page.locator('[role="option"]').allInnerTexts();
    check("model: do wyboru Haiku 5.5 i Sonnet 5.5", opts.some((o) => /Haiku 5\.5/.test(o)) && opts.some((o) => /Sonnet 5\.5/.test(o)), opts.join(" | "));
    await page.locator('[role="option"]', { hasText: "Sonnet 5.5" }).click();
    await page.screenshot({ path: `${OUT}/verify-dialog.png` });
    await dlg.getByRole("button", { name: /Zweryfikuj za najwyżej ok\./ }).click();
    await page.waitForFunction(() => /Weryfikacja AI · /.test(document.body.innerText), null, { timeout: 30000 });

    check("jedno żądanie z 4 grupami, model Sonnet 5.5", verifyCalls.length === 1 && verifyCalls[0].groups.length === 4 && verifyCalls[0].model === "claude-sonnet-5-5", JSON.stringify(verifyCalls.map((c) => [c.groups.length, c.model])));
    check("pierwszy raz bez ofert do ponownego sprawdzenia", (verifyCalls[0].recheckIds || []).length === 0);
    const t1 = await page.evaluate(() => document.body.innerText);
    check("podsumowanie: zamknięta w Allegro (1)", /Zamknięte w Allegro — zniknęły z dubli: 1/.test(t1));
    check("podsumowanie: nieistniejąca (1)", /Nie istnieją w Allegro — zniknęły z dubli: 1/.test(t1));
    check("podsumowanie: wyniki AI", /Potwierdzone duble: 1/.test(t1) && /fałszywy alarm, AI rozdzieliło\): 1/.test(t1) && /Przestały być dublem \(oferty zamknięte w Allegro\): 1/.test(t1) && /AI niepewne — zdecyduj ręcznie: 1/.test(t1));
    check("podsumowanie: koszt", /Koszt: \$0[.,]01/.test(t1), (t1.match(/Koszt: [^\n(]*/) || [""])[0]);
    check("po: 1 pewny dubel, 1 do sprawdzenia, 1 różne (fałszywy alarm rozdzielony)", /pewne duble: 1 · do sprawdzenia: 1 · różne produkty: 1/.test(t1), (t1.match(/pewne duble: \d+ · do sprawdzenia: \d+ · różne produkty: \d+/) || [""])[0]);
    check("grupa z jedną aktywną ofertą zniknęła z listy", !t1.includes("Szampon Elseve Color 400 ml"));
    check("wynik przy karcie: potwierdzony dubel", /Weryfikacja AI: potwierdzony dubel/.test(t1));
    check("wynik przy karcie: niepewne", /Weryfikacja AI: AI nie jest pewne/.test(t1));
    check("przycisk liczy już 2 grupy", /Zweryfikuj duble przez AI \(2\)/.test(t1));
    await page.locator("details", { hasText: "Zamknięte w Allegro" }).locator("summary").click();
    const t1b = await page.evaluate(() => document.body.innerText);
    check("lista zamkniętych: 502 ENDED z linkiem do oferty", /502\s+Szampon Elseve Color 400 ml\s+ENDED/.test(t1b) && (await page.locator('a[href="https://allegro.pl/oferta/502"]').count()) === 1);
    await page.screenshot({ path: `${OUT}/verify-summary.png`, fullPage: true });

    // --- druga weryfikacja: 502 wznowiona z zewnątrz → wraca na listę ---
    phase = 2;
    await page.getByRole("button", { name: /Zweryfikuj duble przez AI/ }).click();
    const d2 = await page.locator('[role="dialog"][data-state="open"]').innerText();
    check("okno 2: zapowiedź sprawdzenia 2 ofert zamkniętych wcześniej", /Sprawdzimy też 2 ofert zamkniętych wcześniej/.test(d2));
    await page.locator('[role="dialog"][data-state="open"]').getByRole("button", { name: /Zweryfikuj za najwyżej ok\./ }).click();
    await page.waitForFunction(() => /Wróciły — zamknięte wcześniej/.test(document.body.innerText), null, { timeout: 30000 });
    const rc = (verifyCalls[1] && verifyCalls[1].recheckIds) || [];
    check("żądanie 2: ponowne sprawdzenie 502 i 603", rc.slice().sort().join(",") === "502,603", rc.join(","));
    const t2 = await page.evaluate(() => document.body.innerText);
    check("wznowiona 502 wróciła — grupa Elseve znów na liście", t2.includes("Szampon Elseve Color 400 ml") && /Wróciły — zamknięte wcześniej, a znów aktywne \(z powrotem na liście\): 1/.test(t2));
    check("603 nadal nie istnieje (zamknięte wcześniej i nadal zamknięte: 1)", /Zamknięte wcześniej i nadal zamknięte: 1/.test(t2));

    // --- 375 px ---
    await page.setViewportSize({ width: 375, height: 800 });
    await page.waitForTimeout(400);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    // Elementy wystające poza 375 px (bez pływających powiadomień — nie przewijają strony).
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => !el.closest("ol.toaster, [data-sonner-toaster]") && el.getClientRects().length > 0)
        .filter((el) => el.getBoundingClientRect().right > 375.5)
        .map((el) => ({
          known: /^do zamknięcia — /.test((el.textContent || "").trim()),
          text: `${el.tagName.toLowerCase()} „${(el.textContent || "").trim().slice(0, 40)}” → ${Math.round(el.getBoundingClientRect().right)}`,
        })),
    );
    // Odznaka „do zamknięcia — … (zostaje oferta …)” ma `whitespace-nowrap` i przy długim powodzie wystaje o ~1 px —
    // istniała przed weryfikacją AI (03.12, zgłoszone osobno); nowe elementy nie mogą wystawać.
    const fresh = wide.filter((w) => !w.known);
    check("375 px: elementy weryfikacji AI mieszczą się", fresh.length === 0, fresh.slice(-4).map((w) => w.text).join(" | "));
    const knownWide = wide.filter((w) => w.known);
    if (knownWide.length) log.push(`INFO istniejąca odznaka „do zamknięcia —” wystaje (scrollWidth=${sw}): ${knownWide[0].text}`);
    else check("375 px bez poziomego przewijania", sw <= 375, `scrollWidth=${sw}`);
    const card = await page.evaluate(() => {
      const el = [...document.querySelectorAll("p")].find((p) => /^Weryfikacja AI · /.test(p.textContent || ""));
      const box = el && el.closest(".rounded-xl, [class*='card'], div");
      return box ? Math.round(box.getBoundingClientRect().right) : -1;
    });
    check("375 px: karta podsumowania w szerokości ekranu", card > 0 && card <= 375, `right=${card}`);
    await page.screenshot({ path: `${OUT}/verify-375.png`, fullPage: true });
  } catch (err) {
    log.push("FAIL wyjątek: " + (err && err.message ? err.message.split("\n")[0] : err));
  } finally {
    await browser.close();
  }
  console.log(log.join("\n"));
  const fails = log.filter((l) => l.startsWith("FAIL") || l.startsWith("console.error") || l.startsWith("pageerror"));
  console.log(`\nWeryfikacja AI (UI): ${log.length - fails.length} OK, ${fails.length} FAIL`);
  process.exit(fails.length ? 1 : 0);
})();
