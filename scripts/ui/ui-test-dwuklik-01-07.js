/**
 * Test UI zakładek 01 i 07: jedno potwierdzenie = jeden przebieg (usterka z 22–23.12.2026: przycisk w oknie działa,
 * dopóki okno znika, więc podwójne kliknięcie wysyłało wszystko dwa razy). Ta sama usterka w 02 ma osobny test:
 * scripts/copy/ui-test-dwuklik.js. Trasy zapisu i modelu podstawione w przeglądarce, zero kontaktu z Allegro i modelem.
 *
 * 01: „Zapisz N ofert” i płatne „Optymalizuj N tytułów” z okna kosztu. 07: „Dodaj blok”, ponowienie nieudanych,
 * „Zaktualizuj” i „Wycofaj wszędzie”. Wszędzie też: następny, świadomy przebieg działa po zakończeniu, przerwaniu i odmowie.
 * 07 po „Przerwij”: raport pokazuje paczkę o nieznanym stanie i oferty, do których nie doszło (do 23.12.2026 był pusty).
 * Zamykanie okna jest w teście wydłużone (150 → 700 ms), więc drugie kliknięcie zawsze trafia w znikające okno.
 *
 * Uruchomienie (serwer w izolacji według docs/TESTY_UI.md, dowolny wolny port):
 *   APP_URL=http://localhost:3010 PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/ui/ui-test-dwuklik-01-07.js
 * ONLY=zapis,dodaj uruchamia wybrane scenariusze. Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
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
const ids = (n) => Array.from({ length: n }, (_, i) => String(18000000001 + i));
const titles = (n) => ids(n).map((id, i) => `Krem nawilżający do twarzy nr ${i + 1}`);
const LONG = "Perfumy damskie woda perfumowana elegancki zapach na prezent trwała 100 ml"; // 74 znaki
const refuse = (error) => ({ status: 409, json: { error } });
const done = (body, result = "ok") => ({ warnings: [], results: body.offerIds.map((offerId) => ({ offerId, result: body.dryRun ? "dry-run" : result, warnings: [] })) });

/** Otwarte narzędzie. `routes`: wzorzec → funkcja(body) zwracająca JSON albo `{ status, json }`; każde żądanie trafia do `sent`. */
async function open(browser, name, tool, routes) {
  const check = (ok, what, extra = "") => {
    console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${what}${ok || extra === "" ? "" : ` — ${extra}`}`);
    if (!ok) fails++;
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [], sent = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route("**/api/**", (r) => (r.request().method() === "GET" ? r.fallback() : r.abort()));
  const all = { "**/api/allegro/status": () => ({ configured: true, connected: true, env: "sandbox", activeId: "atrapa", activeLabel: "ATRAPA", accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", expiresAt: 99999999999999, active: true }] }), ...routes };
  for (const [pattern, reply] of Object.entries(all)) {
    await page.route(pattern, async (route) => {
      const req = route.request(), body = req.method() === "POST" ? req.postDataJSON() : null;
      if (body) sent.push({ path: new URL(req.url()).pathname, body });
      const out = await reply(body);
      await route.fulfill(out.status ? out : { json: out }).catch(() => {}); // po „Przerwij” nie ma komu odpowiedzieć
    });
  }
  await page.goto(APP, { waitUntil: "networkidle", timeout: 60_000 });
  await page.addStyleTag({ content: '[data-state="closed"] { animation-duration: 700ms !important; }' });
  await page.getByRole("button", { name: tool }).first().click();
  const main = page.locator("main"), btn = (n) => main.getByRole("button", { name: n }).filter({ visible: true }).first();
  const t = {
    page, main, btn, check, sent,
    field: main.locator("textarea").filter({ visible: true }).first(),
    /** Otwiera okno, wpisuje liczbę (gdy okno o nią prosi) i oddaje przycisk potwierdzenia. */
    ask: async (opener, confirm, typed) => {
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await btn(opener).click();
      const b = page.getByRole("dialog").getByRole("button", { name: confirm });
      await b.waitFor();
      if (typed) await page.getByRole("dialog").locator("input").first().fill(String(typed));
      await sleep(250); // okno skończyło się otwierać
      return b;
    },
    toast: (re) => page.locator("[data-sonner-toast]", { hasText: re }).first().waitFor(),
    /** Przycisk znów aktywny = przebieg się skończył; zapas na ewentualny drugi, który dopiero by ruszył. */
    idle: async (opener) => {
      const b = await btn(opener).elementHandle();
      await b.waitForElementState("enabled", { timeout: 20_000 });
      await sleep(900);
    },
    /** Każda oczekiwana pozycja wysłana dokładnie raz, bez żadnych innych. */
    once: (list, want, what) => check([...list].sort().join() === [...want].sort().join(), what, `wysłano ${list.length}, różnych ${new Set(list).size}, oczekiwano ${want.length}`),
    /** Numery ofert z zapisów (bez trybu próbnego) od `from`-tego żądania. */
    offers: (from = 0) => sent.slice(from).filter((s) => s.body.dryRun === false).flatMap((s) => s.body.offerIds ?? s.body.items.map((i) => i.offerId)),
    /** Drugie kliknięcie po odpowiedzi serwera, a przed zniknięciem okna: sama blokada „trwa przebieg” już tu nie chroni. */
    late: async (button, text) => {
      await page.addStyleTag({ content: '[data-state="closed"] { animation-duration: 4000ms !important; }' }); // odpowiedź zdąży przed zniknięciem
      const alive = await (await button.elementHandle()).evaluate(async (b, x) => {
        b.click();
        const seen = () => [...document.querySelectorAll("[data-sonner-toast]")].some((n) => n.textContent.includes(x));
        for (let i = 0; i < 350 && !seen(); i++) await new Promise((r) => setTimeout(r, 10));
        const ok = seen() && b.isConnected;
        b.click();
        return ok;
      }, text);
      check(alive, "drugie kliknięcie padło po odpowiedzi, przed zniknięciem okna");
      await sleep(900);
    },
    /** Raport po „Przerwij”: paczka w locie jako nieznana (przy próbie: przerwana), reszta jako nietknięta. */
    interrupted: async (title, inFlight, rest, what) => {
      const shown = await main.getByText(title, { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);
      const [a, b] = [await main.getByText(/^Przerwano w trakcie wysyłki\./).count(), await main.getByText("Nie podjęto próby — przebieg przerwany.", { exact: true }).count()];
      check(shown && a === inFlight && b === rest, `${what}: raport pokazuje ${inFlight} przerwanych i ${rest} nietkniętych ofert`, shown ? `przerwanych ${a}, nietkniętych ${b}` : "raport pusty");
      return shown;
    },
    close: async () => { check(errors.length === 0, "konsola bez błędów", errors.slice(0, 3).join(" | ")); await context.close(); },
  };
  return t;
}

/* ---------- 01 ---------- */
const T01 = /Optymalizacja tytułów/, SAVE = /^Zapisz na Allegro/, SAVE_GO = /^Zapisz \d+ ofert/, AI = /^Optymalizuj tytuły/, AI_GO = /^Optymalizuj \d+/;

async function manual(t, n) {
  await t.field.fill(ids(n).map((id, i) => `${id}\t${titles(n)[i]}`).join("\n"));
  await t.btn(/Edytuj ręcznie/).click();
  await t.page.getByRole("checkbox", { name: /Zaznacz wszystkie/ }).click();
}

/** 07: jeden blok; `routes` nadpisuje trasy zapisu. */
const block = { id: "b1", accountId: "atrapa", name: "Blok 1", type: "TEXT_ONLY", contentHtml: "<p>Kartonik z recyklingu.</p>", defaultPosition: "BOTTOM", fingerprint: "nowy", expired: false, counts: { active: 30, unresolved: 0, removed: 0, failed: 0, stale: 30 } };
const applied = (n) => ids(n).map((offerId) => ({ blockId: "b1", offerId, accountId: "atrapa", offerName: `Oferta ${offerId}`, position: "BOTTOM", sectionIndex: 1, sectionFingerprint: "stary", status: "APPLIED", hasSnapshot: true }));
async function blocks(browser, name, view, routes) {
  const t = await open(browser, name, /Dodatkowe akapity/, { "**/api/blocks/library*": () => ({ blocks: [block] }), ...routes });
  await t.btn(view).click();
  return t;
}
const ADD = /^Dodaj blok do/;

const scenarios = {
  async zapis(browser) {
    const t = await open(browser, "01 zapis", T01, { "**/api/allegro/save": async (b) => { await sleep(500); return { results: b.items.map((i) => ({ offerId: i.offerId, status: "saved" })) }; } });
    await manual(t, 12);
    await (await t.ask(SAVE, SAVE_GO)).dblclick();
    await t.idle(SAVE);
    t.once(t.offers(), ids(12), "podwójne kliknięcie zapisuje każdy z 12 tytułów raz");
    let from = t.sent.length;
    const b = await t.ask(SAVE, SAVE_GO);
    await b.focus();
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Enter");
    await t.idle(SAVE);
    t.once(t.offers(from), ids(12), "drugi, świadomy zapis działa; dwa szybkie Entery to jeden zapis");
    from = t.sent.length;
    await (await t.ask(SAVE, SAVE_GO)).evaluate((x) => { x.click(); x.click(); });
    await t.idle(SAVE);
    t.once(t.offers(from), ids(12), "dwa kliknięcia w jednym zdarzeniu to jeden zapis");
    await t.close();
  },

  async zapisOdmowa(browser) {
    const t = await open(browser, "01 odmowa zapisu", T01, { "**/api/allegro/save": () => refuse("atrapa: konto rozłączone") });
    await manual(t, 2);
    await t.late(await t.ask(SAVE, SAVE_GO), "konto rozłączone");
    t.check(t.sent.length === 1, "drugie kliknięcie nic nie wysyła", `żądań ${t.sent.length}`);
    await t.idle(SAVE);
    await (await t.ask(SAVE, SAVE_GO)).click();
    await t.idle(SAVE);
    t.check(t.sent.length === 2, "po odmowie następny zapis rusza", `żądań ${t.sent.length}`);
    await t.close();
  },

  async koszt(browser) {
    let wait = 150;
    const t = await open(browser, "01 płatna optymalizacja", T01, { "**/api/optimize": async () => { await sleep(wait); return { title: LONG, charCount: 74 }; } });
    const asked = (from = 0) => t.sent.slice(from).map((s) => s.body.title);
    await t.field.fill(ids(26).map((id, i) => `${id}\t${titles(26)[i]}`).join("\n"));
    await (await t.ask(AI, AI_GO)).dblclick();
    await t.toast(/Zoptymalizowano 26/);
    await t.idle(AI);
    t.once(asked(), titles(26), "podwójne kliknięcie to jedno zapytanie na tytuł");
    let from = t.sent.length;
    await (await t.ask(AI, AI_GO)).focus();
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Enter");
    await sleep(300);
    await t.idle(AI);
    t.once(asked(from), titles(26), "drugi, świadomy przebieg działa; dwa szybkie Entery to jedno zapytanie na tytuł");
    from = t.sent.length;
    wait = 900;
    await (await t.ask(AI, AI_GO)).evaluate((x) => { x.click(); x.click(); });
    await t.btn("Przerwij").click();
    await t.toast(/Przerwano optymalizację/);
    await t.idle(AI);
    wait = 150;
    t.check(t.sent.length - from < 26, "„Przerwij” zatrzymuje jedyny przebieg", `zapytań ${t.sent.length - from}`);
    from = t.sent.length;
    await (await t.ask(AI, AI_GO)).click();
    await sleep(300);
    await t.idle(AI);
    t.once(asked(from), titles(26), "po przerwaniu następny przebieg jest pełny");
    from = t.sent.length;
    await t.field.fill(ids(3).map((id, i) => `${id}\t${titles(3)[i]}`).join("\n"));
    await t.btn(AI).evaluate((x) => { x.click(); x.click(); });
    await sleep(300);
    await t.idle(AI);
    t.once(asked(from), titles(3), "3 tytuły bez okna: dwa kliknięcia w jednym zdarzeniu to jedno zapytanie na tytuł");
    await t.close();
  },

  async dodaj(browser) {
    const t = await blocks(browser, "07 dodawanie", "Zastosuj", { "**/api/blocks/apply": async (b) => { await sleep(400); return done(b); } });
    await t.field.fill(ids(12).join("\n"));
    await t.btn(/^Sprawdź bez zapisywania/).evaluate((x) => { x.click(); x.click(); });
    await t.toast(/Tryb próbny: 12/);
    await t.idle(ADD);
    t.once(t.sent.flatMap((s) => s.body.offerIds), ids(12), "tryb próbny sprawdza każdą ofertę raz");
    t.check(t.offers().length === 0, "tryb próbny niczego nie zapisuje");
    const go = () => t.ask(ADD, "Dodaj blok");
    await (await go()).dblclick();
    await t.idle(ADD);
    t.once(t.offers(), ids(12), "podwójne kliknięcie dodaje blok do każdej z 12 ofert raz");
    const from = t.sent.length;
    await (await go()).focus();
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Enter");
    await t.idle(ADD);
    t.once(t.offers(from), ids(12), "drugi, świadomy przebieg działa; dwa szybkie Entery to jeden przebieg");
    await t.close();
  },

  async dodajPrzerwij(browser) {
    let release; // pierwsza paczka czeka na kliknięcie „Przerwij”: wynik nie zależy od obciążenia komputera
    const clicked = new Promise((r) => { release = r; });
    const t = await blocks(browser, "07 „Przerwij”", "Zastosuj", { "**/api/blocks/apply": async (b) => { await clicked; await sleep(300); return done(b); } });
    await t.field.fill(ids(25).join("\n"));
    await (await t.ask(ADD, "Dodaj blok")).dblclick();
    await t.btn("Przerwij").click();
    release();
    await t.idle(ADD);
    t.once(t.offers(), ids(10), "po podwójnym kliknięciu i przerwaniu poszła jedna paczka");
    if (await t.interrupted("Raport operacji", 10, 15, "dodawanie")) {
      await t.ask("Ponów nieudane i niepotwierdzone", "Dodaj blok");
      t.check(/dodać blok do 25 ofert/.test(await t.page.getByRole("dialog").innerText()), "ponowienie obejmuje też oferty nietknięte");
      await t.page.keyboard.press("Escape");
    }
    const from = t.sent.length;
    await (await t.ask(ADD, "Dodaj blok")).click();
    await t.idle(ADD);
    t.once(t.offers(from), ids(25), "następny przebieg obejmuje wszystkie 25 ofert");
    await t.close();
  },

  async probaPrzerwij(browser) {
    let release;
    const clicked = new Promise((r) => { release = r; });
    const t = await blocks(browser, "07 „Przerwij” w próbie", "Zastosuj", { "**/api/blocks/apply": async (b) => { await clicked; return done(b); } });
    await t.field.fill(ids(25).join("\n"));
    await t.btn(/^Sprawdź bez zapisywania/).click();
    await t.btn("Przerwij").click();
    release();
    await t.idle(ADD);
    await t.interrupted("Raport trybu próbnego", 10, 15, "tryb próbny");
    t.check(t.offers().length === 0, "tryb próbny niczego nie zapisuje");
    await t.close();
  },

  async wycofajPrzerwij(browser) {
    let release, clicked;
    const op = async (b) => { await clicked; return done(b); };
    const t = await blocks(browser, "07 „Przerwij” w zastosowaniach", "Zastosowania", { "**/api/blocks/applications*": () => ({ items: applied(30) }), "**/api/blocks/update": op, "**/api/blocks/remove": op });
    for (const [what, opener, confirm] of [["aktualizacja", /^Zaktualizuj w ofertach \(30\)/, "Zaktualizuj"], ["wycofanie", /^Wycofaj wszędzie \(30\)/, "Wycofaj wszędzie"]]) {
      clicked = new Promise((r) => { release = r; });
      const from = t.sent.length;
      await (await t.ask(opener, confirm, 30)).click();
      await t.btn("Przerwij").click();
      release();
      await t.idle(opener);
      t.once(t.offers(from), ids(10), `${what}: po przerwaniu poszła jedna paczka`);
      await t.interrupted("Raport operacji", 10, 20, what);
    }
    await t.close();
  },

  async dodajOdmowa(browser) {
    const t = await blocks(browser, "07 odmowa", "Zastosuj", { "**/api/blocks/apply": () => refuse("atrapa: rozjazd treści") });
    await t.field.fill(ids(2).join("\n"));
    await t.late(await t.ask(ADD, "Dodaj blok"), "rozjazd treści");
    t.check(t.sent.length === 1, "drugie kliknięcie nic nie wysyła", `żądań ${t.sent.length}`);
    await (await t.ask(ADD, "Dodaj blok")).click();
    await t.idle(ADD);
    t.check(t.sent.length === 2, "po odmowie następny przebieg rusza", `żądań ${t.sent.length}`);
    await t.close();
  },

  /** 12 ofert w polu, 2 nieudane: ponowienie nie może ruszyć 10 pozostałych. */
  async ponow(browser) {
    const [a, b] = ids(2);
    let first = true;
    const t = await blocks(browser, "07 ponowienie", "Zastosuj", { "**/api/blocks/apply": async (body) => { await sleep(300); const r = done(body); if (first) r.results.forEach((x) => { if ([a, b].includes(x.offerId)) Object.assign(x, { result: "error", message: "atrapa: 422" }); }); return r; } });
    await t.field.fill(ids(12).join("\n"));
    await (await t.ask(ADD, "Dodaj blok")).click();
    await t.idle(ADD);
    first = false;
    const from = t.sent.length;
    await (await t.ask("Ponów nieudane i niepotwierdzone", "Dodaj blok")).dblclick();
    await t.idle(ADD);
    t.once(t.offers(from), [a, b], "podwójne kliknięcie ponawia 2 nieudane oferty raz i nie rusza 10 pozostałych");
    await t.close();
  },

  async wycofaj(browser) {
    const items = applied(30);
    const op = async (b) => { await sleep(300); return done(b); };
    const t = await blocks(browser, "07 zastosowania", "Zastosowania", { "**/api/blocks/applications*": () => ({ items }), "**/api/blocks/update": op, "**/api/blocks/remove": op });
    for (const [what, opener, confirm] of [["aktualizacja", /^Zaktualizuj w ofertach \(30\)/, "Zaktualizuj"], ["wycofanie", /^Wycofaj wszędzie \(30\)/, "Wycofaj wszędzie"]]) {
      await t.btn(opener).waitFor();
      let from = t.sent.length;
      await (await t.ask(opener, confirm, 30)).dblclick();
      await t.idle(opener);
      t.once(t.offers(from), ids(30), `${what}: podwójne kliknięcie obejmuje każdą z 30 ofert raz`);
      from = t.sent.length;
      await (await t.ask(opener, confirm, 30)).evaluate((x) => { x.click(); x.click(); });
      await t.idle(opener);
      t.once(t.offers(from), ids(30), `${what}: drugi, świadomy przebieg działa i też idzie raz`);
    }
    await t.close();
  },
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const only = (process.env.ONLY || "").split(",").filter(Boolean);
  const list = Object.entries(scenarios).filter(([k]) => !only.length || only.includes(k));
  const out = await Promise.allSettled(list.map(([, fn]) => fn(browser)));
  out.forEach((r, i) => { if (r.status === "rejected") { fails++; console.log(`FAIL scenariusz „${list[i][0]}” przerwany — ${String(r.reason).split("\n").slice(0, 4).join(" | ")}`); } });
  await browser.close();
  console.log(fails ? `BŁĘDY: ${fails}` : "WSZYSTKO OK");
  process.exit(fails ? 1 : 0);
})();
