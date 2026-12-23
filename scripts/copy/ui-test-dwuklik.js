/**
 * Test UI zakładki 02: jedno potwierdzenie = jeden przebieg kopiowania (usterka z 23.12.2026: podwójne kliknięcie
 * „Kopiuj” w oknie tworzyło każdą kopię dwa razy). Trasy /api/* podstawione w przeglądarce, zero kontaktu z Allegro.
 *
 * Sprawdza, że każda oferta leci w realnym kopiowaniu dokładnie raz: podwójne kliknięcie, dwa szybkie Entery, dwa
 * kliknięcia w jednym zdarzeniu, drugie kliknięcie po natychmiastowej odmowie serwera, „Ponów tylko nieudane”;
 * oraz że następny, świadomy przebieg działa po zakończeniu, po „Przerwij” i po każdym rodzaju błędu.
 * Zamykanie okna jest w teście wydłużone (150 → 700 ms): przycisk działa do końca animacji, więc drugie kliknięcie
 * zawsze trafia w znikające okno i wynik nie zależy od szybkości komputera.
 *
 * Uruchomienie (serwer w izolacji według docs/TESTY_UI.md, dowolny wolny port):
 *   APP_URL=http://localhost:3010 PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/copy/ui-test-dwuklik.js
 * ONLY=dwuklik,enter uruchamia wybrane scenariusze. Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const APP = process.env.APP_URL || "http://localhost:3010";
if (!["localhost", "127.0.0.1"].includes(new URL(APP).hostname)) {
  console.error(`STOP: test działa tylko na serwerze lokalnym, nie na ${APP}`);
  process.exit(1);
}

let fails = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ids = (n) => Array.from({ length: n }, (_, i) => String(18484270000 + i));
const item = (offerId, over = {}) => ({ offerId, name: `Oferta ${offerId}`, ok: true, status: "ACTIVE", newOfferId: `9${offerId}`, copied: [], skipped: [], warnings: [], ...over });
const failed = (offerId) => item(offerId, { ok: false, status: "error", newOfferId: undefined, message: "atrapa: 422" });

/** Otwarta zakładka 02 z wpisanymi ofertami. `reply(body, nr realnej paczki)` → wyniki, `{ status, json | text }` albo `{ abort: true }`. */
async function open(browser, name, count, reply) {
  const check = (ok, what, extra = "") => {
    console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${what}${ok || extra === "" ? "" : ` — ${extra}`}`);
    if (!ok) fails++;
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

  const sent = [];
  const account = (id, label, active) => ({ id, label, env: "sandbox", expiresAt: 99999999999999, active });
  await page.route("**/api/**", (route) => (route.request().method() === "GET" ? route.fallback() : route.abort()));
  await page.route("**/api/allegro/status", (route) => route.fulfill({ json: {
    configured: true, connected: true, env: "sandbox", activeId: "atrapa", activeLabel: "ATRAPA",
    accounts: [account("atrapa", "ATRAPA", true), account("atrapa-b", "ATRAPA B", false)],
  } }));
  await page.route("**/api/allegro/copy-settings**", (route) =>
    route.fulfill({ json: { shippingRates: [], returnPolicies: [], warranties: [], impliedWarranties: [], warnings: [] } }));
  await page.route("**/api/allegro/copy", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const out = await reply(body, sent.filter((b) => b.dryRun === false).length);
    if (out.abort) return route.abort().catch(() => {});
    if (out.text) return route.fulfill({ status: out.status, contentType: "text/plain", body: out.text }).catch(() => {});
    if (out.status) return route.fulfill({ status: out.status, json: out.json }).catch(() => {});
    return route.fulfill({ json: { results: out, dryRun: body.dryRun, resolved: {}, journal: { saved: 0, missing: 0 } } }).catch(() => {});
  });

  await page.goto(APP, { waitUntil: "networkidle", timeout: 60_000 });
  await page.addStyleTag({ content: '[data-state="closed"] { animation-duration: 700ms !important; }' });
  await page.getByRole("button", { name: /Kopiowanie ofert/ }).first().click();
  await page.locator("div", { has: page.getByText("Konto docelowe (dokąd)", { exact: true }) }).last().getByRole("combobox").click();
  await page.getByRole("option", { name: "ATRAPA B" }).click();
  await page.locator("#copy-offer-ids").fill(ids(count).join("\n"));

  const confirm = page.getByRole("dialog").getByRole("button", { name: "Kopiuj", exact: true });
  const t = {
    page, check, sent, confirm,
    /** Numery ofert z realnego kopiowania, w kolejności wysłania. */
    real: (from = 0) => sent.filter((b) => b.dryRun === false).slice(from).flatMap((b) => b.offerIds),
    /** Przycisk „Kopiuj oferty (n)” wrócił (i jest aktywny, gdy jest co kopiować) = przebieg się skończył. */
    idle: (n) => page.waitForFunction((x) => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === `Kopiuj oferty (${x})` && (x === 0 || !b.disabled)), n, { timeout: 15_000 }),
    ask: async (n) => {
      await page.getByRole("button", { name: `Kopiuj oferty (${n})` }).click();
      await confirm.waitFor();
      await sleep(250); // okno skończyło się otwierać
    },
    /** Każda oczekiwana oferta wysłana dokładnie raz, bez żadnych innych. */
    once: (list, want, what) => check([...list].sort().join() === [...want].sort().join(), what, `wysłano ${list.length}, różnych ${new Set(list).size}, oczekiwano ${want.length}`),
    requests: (n, what) => check(sent.length === n, what, `żądań: ${sent.length}`),
    close: async () => { check(errors.length === 0, "konsola bez błędów", errors.slice(0, 3).join(" | ")); await context.close(); },
  };
  await t.idle(Math.min(count, 30)); // jeden przebieg obejmuje najwyżej 30 ofert
  return t;
}

const slow = async (body) => { await sleep(400); return body.offerIds.map((id) => item(id)); };

const scenarios = {
  /** Podwójne kliknięcie, a po zakończeniu świadome „Kopiuj ponownie mimo to”. */
  async dwuklik(browser) {
    const t = await open(browser, "podwójne kliknięcie", 12, slow);
    await t.ask(12);
    await t.confirm.dblclick();
    await t.idle(0);
    await sleep(900); // ewentualny drugi przebieg zdążyłby się pokazać
    t.once(t.real(), ids(12), "każda z 12 ofert wysłana raz");
    const before = t.sent.length;
    await t.page.locator("label", { hasText: "Kopiuj ponownie mimo to" }).getByRole("checkbox").click();
    await t.ask(12);
    await t.confirm.click();
    await t.page.getByRole("button", { name: "Przerwij" }).waitFor();
    await t.idle(12);
    t.once(t.real(before), ids(12), "drugi, świadomy przebieg po zakończeniu działa");
    await t.close();
  },

  async enter(browser) {
    const t = await open(browser, "dwa szybkie Entery", 12, slow);
    await t.ask(12);
    await t.confirm.focus();
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Enter");
    await t.idle(0);
    await sleep(900);
    t.once(t.real(), ids(12), "każda z 12 ofert wysłana raz");
    await t.close();
  },

  /** Dwa kliknięcia, zanim React cokolwiek przerysuje: w oknie i w trybie próbnym. */
  async naraz(browser) {
    const t = await open(browser, "dwa kliknięcia w jednym zdarzeniu", 12, slow);
    await t.page.getByRole("button", { name: /^Sprawdź bez kopiowania/ }).evaluate((b) => { b.click(); b.click(); });
    await t.page.getByText("Wynik trybu próbnego").waitFor();
    await t.idle(12);
    await sleep(500);
    t.once(t.sent.flatMap((b) => b.offerIds), ids(12), "tryb próbny sprawdza każdą ofertę raz");
    t.check(t.real().length === 0, "tryb próbny niczego nie kopiuje");
    await t.ask(12);
    await t.confirm.evaluate((b) => { b.click(); b.click(); });
    await t.idle(0);
    await sleep(900);
    t.once(t.real(), ids(12), "kopiowanie po próbie wysyła każdą ofertę raz");
    await t.close();
  },

  async przerwij(browser) {
    const t = await open(browser, "„Przerwij”", 25, async (body) => { await sleep(2000); return body.offerIds.map((id) => item(id)); });
    await t.ask(25);
    await t.confirm.dblclick();
    await t.page.getByRole("button", { name: "Przerwij" }).click();
    await t.idle(15);
    await sleep(2300);
    t.once(t.real(), ids(10), "po podwójnym kliknięciu i przerwaniu poszła jedna paczka");
    await t.ask(15);
    await t.confirm.click();
    await t.idle(0);
    t.once(t.real(), ids(25), "następny przebieg dokańcza pozostałe 15, bez powtórek");
    await t.close();
  },

  /** Trzy rodzaje błędu z rzędu; po każdym kolejny przebieg musi ruszyć. */
  async blad(browser) {
    const plan = [{ status: 500, json: { error: "atrapa: błąd trasy" } }, { abort: true }, null, { status: 504, text: "An error occurred" }];
    const t = await open(browser, "błąd trasy", 2, async (body, nr) => { await sleep(300); return plan[nr - 1] ?? body.offerIds.map((id) => item(id)); });
    await t.ask(2);
    await t.confirm.dblclick();
    await t.page.locator("[data-sonner-toast]", { hasText: "atrapa: błąd trasy" }).first().waitFor();
    await t.idle(2);
    await sleep(700);
    t.requests(1, "błąd 500: jedno żądanie mimo podwójnego kliknięcia");
    await t.ask(2);
    await t.confirm.click();
    await t.page.locator("[data-sonner-toast]", { hasText: "Błąd połączenia" }).first().waitFor();
    await t.idle(2);
    t.requests(2, "po błędzie 500 następny przebieg rusza");
    await t.ask(2);
    await t.confirm.click();
    await t.idle(0);
    t.requests(3, "po zerwanym połączeniu następny przebieg rusza");
    await t.page.locator("label", { hasText: "Kopiuj ponownie mimo to" }).getByRole("checkbox").click();
    await t.ask(2);
    await t.confirm.click();
    await t.page.getByText("2 o nieznanym stanie").waitFor();
    await t.ask(2);
    await t.confirm.click();
    await t.page.getByText("2 aktywnych").waitFor();
    t.requests(5, "po nieczytelnej odpowiedzi następny przebieg rusza");
    await t.close();
  },

  /** Serwer odmawia od razu: przebieg kończy się, zanim okno zniknie, a drugie kliknięcie trafia jeszcze w „Kopiuj”. */
  async odmowa(browser) {
    const t = await open(browser, "natychmiastowa odmowa", 2, async () => ({ status: 429, json: { error: "atrapa: za dużo żądań" } }));
    await t.ask(2);
    const button = await t.confirm.elementHandle();
    const alive = await button.evaluate(async (b) => {
      b.click();
      const toast = () => [...document.querySelectorAll("[data-sonner-toast]")].some((x) => /za dużo żądań/.test(x.textContent));
      for (let i = 0; i < 60 && !toast(); i++) await new Promise((r) => setTimeout(r, 10));
      const ok = toast() && b.isConnected;
      b.click();
      return ok;
    });
    t.check(alive, "drugie kliknięcie padło po odmowie, przed zniknięciem okna");
    await sleep(900);
    t.requests(1, "drugie kliknięcie w znikające okno nic nie wysyła");
    await t.close();
  },

  /** 33 oferty w polu: 30 w przebiegu, 2 nieudane, 3 czekają — ponowienie nie może ruszyć czekających. */
  async ponow(browser) {
    const [a, b] = ids(2);
    const t = await open(browser, "„Ponów tylko nieudane”", 33, async (body, nr) => { await sleep(400); return body.offerIds.map((id) => (nr <= 3 && [a, b].includes(id) ? failed(id) : item(id))); });
    await t.ask(30);
    await t.confirm.click();
    await t.idle(5);
    await t.page.getByRole("button", { name: "Ponów tylko nieudane (2)" }).click();
    await t.page.getByRole("dialog").getByText(/Ponowić 2 ofert/).waitFor();
    await sleep(250);
    await t.confirm.dblclick();
    await t.page.getByText("2 sprawdzonych").waitFor().catch(() => {});
    await sleep(1200);
    t.once(t.real(3), [a, b], "podwójne kliknięcie ponawia 2 nieudane oferty raz i nie rusza 3 czekających");
    await t.close();
  },
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const only = (process.env.ONLY || "").split(",").filter(Boolean);
  const list = Object.entries(scenarios).filter(([k]) => !only.length || only.includes(k));
  const done = await Promise.allSettled(list.map(([, fn]) => fn(browser)));
  done.forEach((r, i) => { if (r.status === "rejected") { fails++; console.log(`FAIL scenariusz „${list[i][0]}” przerwany — ${String(r.reason).split("\n").slice(0, 3).join(" | ")}`); } });
  await browser.close();
  console.log(fails ? `BŁĘDY: ${fails}` : "WSZYSTKO OK");
  process.exit(fails ? 1 : 0);
})();
