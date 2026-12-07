/**
 * Test UI zakładki Duplikaty (D-29, D-32) w izolacji — trasy /api/allegro/status i /api/dedup/*
 * podstawione atrapą Playwrighta, zero kontaktu z Allegro i z API Anthropic. Sprawdza:
 * porównanie par (pewne duble / różne produkty), zamykanie jednym żądaniem, brak panelu blokady
 * i strażnika (usunięte 03.12.2026), wyłączenie wznawiania przed zamknięciem,
 * dosprawdzanie, „Zakończ ponownie”, limit 200, widok 375 px, limit zapytań Allegro (ponowienie po 60 s),
 * „Pobierz ponownie nieudane”, ocenę AI z bramką kosztu, skan „Kandydaci z indeksu” i brak usuniętych
 * paneli „Nowe duble” / „Duble na wszystkich kontach”. Trwa ok. 3 min.
 *
 * Przygotowanie: izolacja z docs/TESTY_UI.md (`.env.development.local` + atrapa konta),
 * `npx next dev -p 3000`, `playwright-core` zainstalowany POZA repo.
 * Uruchomienie (Git Bash):
 *   PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" OUT_DIR="<katalog na zrzuty>" node scripts/dedup/ui-test.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie. Po teście sprzątanie z docs/TESTY_UI.md.
 */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

function ean13(base12) {
  let sum = 0;
  for (let i = 11, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(base12[i]) * w;
  return base12 + ((10 - (sum % 10)) % 10);
}
const mk = (id, name, ean, sold, visits = 0, watchers = 0) => ({
  id: String(id), name, status: "ACTIVE", rawEan: ean, eanSource: "parameter",
  price: 99.99, currency: "PLN", stockAvailable: 5, sold30d: sold, visitsCount: visits, watchersCount: watchers,
});

const SMALL = [
  mk(101, "Dior Sauvage EDT 100ml woda toaletowa męska ORYGINAŁ", ean13("590123412345"), 5),
  mk(102, "DIOR SAUVAGE WODA TOALETOWA DLA MĘŻCZYZN 100 ML", ean13("590123412345"), 0),
  mk(201, "Perfumy Chanel Bleu 100 ml + krem", ean13("590000000000"), 2),
  mk(202, "Perfumy Chanel Bleu 100 ml", ean13("590000000000"), 1),
  mk(301, "Krem Nivea Soft 50 ml", ean13("590000000001"), 2),
  mk(302, "Nivea Soft krem nawilżający 100 ml", ean13("590000000001"), 1),
  mk(401, "Szampon Loreal Elseve 400 ml", ean13("590000000002"), 3),
  mk(402, "Loreal Elseve szampon do włosów farbowanych", ean13("590000000002"), 1),
];
const BIG = [];
for (let g = 0; g < 101; g++) {
  const e = ean13(String(591000000000 + g));
  for (let k = 0; k < 3; k++) BIG.push(mk(800000000 + g * 3 + k, `Krem testowy ${String.fromCharCode(97 + (g % 26))} nawilżający 50 ml`, e, 3 - k));
}

const log = [];
let endCalls = [];
let verifyCalls = [];
let endPlan = null; // (body) => response
let verifyPlan = null;
let offersPlan = null; // (body, ids, dataset) => odpowiedź; null = wszystko z dataset
let offersCalls = [];
let lockCalls = [];

async function setup(page, dataset) {
  await page.route("**/api/allegro/status", (route) => route.fulfill({ json: { configured: true, connected: true, env: "sandbox", accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", expiresAt: 99999999999999, active: true }], activeId: "atrapa", activeLabel: "ATRAPA" } }));
  await page.route("**/api/dedup/offers", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    const ids = new Set(body.offerIds || []);
    offersCalls.push([...ids]);
    const plain = { offers: dataset.filter((o) => ids.has(o.id)), errors: [] };
    await route.fulfill({ json: offersPlan ? offersPlan(body, ids, dataset, plain) : plain });
  });
  await page.route("**/api/dedup/end", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    endCalls.push(body);
    const plan = endPlan(body);
    // `{ __status, body }` = odmowa serwera z kodem HTTP (np. 409); inaczej zwykła odpowiedź 200.
    if (plan && plan.__status) return route.fulfill({ status: plan.__status, json: plan.body });
    await route.fulfill({ json: plan });
  });
  await page.route("**/api/dedup/verify", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    verifyCalls.push(body);
    await route.fulfill({ json: verifyPlan(body) });
  });
  // Strażnik blokady usunięty 03.12.2026 — żadne żądanie do /api/offer-lock nie może paść.
  await page.route("**/api/offer-lock/**", (route) => { lockCalls.push(route.request().url()); return route.fulfill({ status: 404, json: {} }); });
  page.on("console", (m) => { if (m.type() === "error") log.push("console.error: " + m.text().slice(0, 200)); });
  page.on("pageerror", (e) => log.push("pageerror: " + e.message));
}

const resp = (results, dryRun = false) => {
  const c = (s) => results.filter((r) => r.status === s).length;
  return {
    results, dryRun, requested: results.length, detected: c("DETECTED"), confirmed: c("CLOSE_CONFIRMED"),
    closeRequested: c("CLOSE_REQUESTED"), verificationPending: c("VERIFICATION_PENDING"), inconsistent: c("INCONSISTENT"),
    failed: c("CLOSE_FAILED"), skippedBlocked: c("SKIPPED_BLOCKED"), skippedUncertain: c("SKIPPED_UNCERTAIN"),
    message: `atrapa: potwierdzone ${c("CLOSE_CONFIRMED")}`,
    ...(dryRun ? {} : { republishOff: { done: c("CLOSE_CONFIRMED") + c("CLOSE_REQUESTED"), failed: 0, notTried: 0 } }),
  };
};

const check = (name, cond, extra = "") => { log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`); };

async function openTab(page) {
  await page.goto(`http://localhost:${process.env.UI_PORT || 3000}/`, { waitUntil: "networkidle", timeout: 120000 });
  await page.getByRole("button", { name: /Duplikaty ofert/ }).first().click({ timeout: 120000 });
  await page.waitForSelector('textarea[placeholder^="Wklej kolumnę"]', { timeout: 120000 });
}

async function scan(page, ids) {
  await page.fill('textarea[placeholder^="Wklej kolumnę"]', ids.join("\n"));
  await page.getByRole("button", { name: /Szukaj duplikatów w podanych ID/ }).click();
  await page.waitForFunction(() => /Zaznaczono \d+/.test(document.body.innerText), null, { timeout: 60000 });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // ---------- Scenariusz 1: reguła D-29, jedno żądanie, dosprawdzanie, „Zakończ ponownie" ----------
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(page, SMALL);
    await openTab(page);
    await scan(page, SMALL.map((o) => o.id));
    const text1 = await page.evaluate(() => document.body.innerText);
    const sel = text1.match(/Zaznaczono (\d+) ofert\w* do zakończenia/);
    check("po skanie zaznaczone 2 podpowiedzi (102, 402)", sel && sel[1] === "2", sel ? sel[0] : "brak paska");
    check("licznik pewnych dubli = 2", /Pewne duble \(grupy\)\s*2/i.test(text1), (text1.match(/Pewne duble[^\n]*\n?[^\n]*/i) || [""])[0]);
    check("licznik różnych produktów = 2 (zestaw, inna pojemność)", /Różne produkty\s*2/.test(text1));
    check("informacja o różnicy tytułów widoczna", text1.includes("sama różnica tytułów nie blokuje"));
    check("oferty oznaczone „produkt A”", (text1.match(/produkt A/g) || []).length >= 4);
    check("grupy „różne produkty” zwinięte", (await page.getByRole("button", { name: /Pokaż oferty/ }).count()) === 2 && !text1.includes("Perfumy Chanel Bleu 100 ml + krem"));
    check("brak paneli „Nowe duble” i „Duble na wszystkich kontach”", !/Nowe duble|Duble na wszystkich kontach|Policz duble/.test(text1));
    check("BRAK panelu blokady zamkniętych ofert", !/Blokada zamkniętych ofert|Zablokowane oferty|Strażnik/.test(text1));
    check("brak wzmianki o paczkach", !/paczk/i.test(text1));
    await page.screenshot({ path: `${OUT}/s1-report.png`, fullPage: true });

    endPlan = (body) => resp(body.offerIds.map((id) => ({
      offerId: id, name: "x", status: id === "102" ? "CLOSE_CONFIRMED" : "CLOSE_REQUESTED",
      message: id === "102" ? "Oferta zakończona — POTWIERDZONE" : "Polecenie wysłane, oferta nadal ACTIVE",
    })));
    verifyPlan = (body) => resp(body.items.map((i) => ({ offerId: i.offerId, status: "CLOSE_REQUESTED", message: "nadal aktywna" })));
    await page.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    const dlgText = await page.locator('[role="dialog"][data-state="open"]').innerText();
    check("dialog: jedno polecenie, bez paczek", dlgText.includes("jednym poleceniem") && !/paczk/i.test(dlgText));
    check("dialog: bez blokady, z zapowiedzią wyłączenia wznawiania", !/blokad/i.test(dlgText) && /wyłączy im automatyczne wznawianie/.test(dlgText));
    await page.getByRole("button", { name: /Tak, zakończ/ }).click();
    await page.waitForFunction(() => /sprawdzam stan w Allegro automatycznie/.test(document.body.innerText), null, { timeout: 30000 });
    check("jedno żądanie /end ze wszystkimi ofertami", endCalls.length === 1 && endCalls[0].offerIds.length === 2 && endCalls[0].dryRun === false, JSON.stringify(endCalls.map((c) => c.offerIds)));
    check("żądanie: bez zgody na niepewne, z grupami i kluczami", endCalls[0].allowUnsure === false && Object.keys(endCalls[0].groupMembers || {}).length === 2 && Object.keys(endCalls[0].expectedEans || {}).length === 2, JSON.stringify({ u: endCalls[0].allowUnsure, g: endCalls[0].groupMembers }));
    { const t = await page.evaluate(() => document.body.innerText);
      check("wynik: wznawianie wyłączone przed zakończeniem, bez blokady", /wznawianie Allegro wyłączone przed zakończeniem: 2/.test(t) && !/blokad/i.test(t)); }
    await page.screenshot({ path: `${OUT}/s1-followup.png`, fullPage: true });
    await page.waitForFunction(() => /próba 2 z 4/.test(document.body.innerText), null, { timeout: 30000 });
    check("automatyczne dosprawdzenie po ~10 s (SAM ODCZYT)", verifyCalls.length >= 1 && verifyCalls[0].items.map((i) => i.offerId).join() === "402", JSON.stringify(verifyCalls.map((v) => v.items.map((i) => i.offerId))));
    await page.getByRole("button", { name: /Przestań sprawdzać/ }).click();
    await page.waitForSelector('button:has-text("Zakończ ponownie (1)")', { timeout: 10000 });
    check("po przerwaniu widać „Zakończ ponownie (1)”", true);
    endPlan = (body) => resp(body.offerIds.map((id) => ({ offerId: id, name: "x", status: "CLOSE_CONFIRMED", message: "Oferta zakończona — POTWIERDZONE" })));
    await page.getByRole("button", { name: /Zakończ ponownie \(1\)/ }).click();
    // Audyt 10.11 (M10): ponowne zakończenie to realny END — najpierw dialog, dopiero potem żądanie.
    await page.waitForFunction(() => /Zakończyć ponownie\?/.test(document.body.innerText), null, { timeout: 10000 });
    check("„Zakończ ponownie” otwiera dialog i nic jeszcze nie wysyła", endCalls.length === 1, String(endCalls.length));
    await page.getByRole("button", { name: /Tak, zakończ ponownie/ }).click();
    await page.waitForFunction(() => !/Zakończ ponownie/.test(document.body.innerText), null, { timeout: 20000 });
    check("ponowienie wysyła tylko 402", endCalls.length === 2 && endCalls[1].offerIds.join() === "402", JSON.stringify(endCalls[1] && endCalls[1].offerIds));
    const text2 = await page.evaluate(() => document.body.innerText);
    const confirmedBadges = (text2.match(/zakończona — potwierdzone|zakończona/gi) || []).length;
    check("wynik scalony: obie oferty w raporcie wyniku", text2.includes("102") && text2.includes("402"), `odznak: ${confirmedBadges}`);
    check("przycisk „Przywróć zakończone (2)”", /Przywróć zakończone \(2\)/.test(text2));
    await page.screenshot({ path: `${OUT}/s1-retry.png`, fullPage: true });
    await page.close();

    // ---------- Scenariusz 2: zaznaczenie > 200 ----------
    endCalls = []; verifyCalls = [];
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p2, BIG);
    await openTab(p2);
    await scan(p2, BIG.map((o) => o.id));
    let t = await p2.evaluate(() => document.body.innerText);
    check("202 podpowiedzi zaznaczone", /Zaznaczono 202 ofert/.test(t), (t.match(/Zaznaczono \d+ ofert\w*/) || [""])[0]);
    check("komunikat limitu 200", /najwyżej 200 ofert/.test(t));
    await p2.setViewportSize({ width: 375, height: 800 });
    await p2.waitForTimeout(500);
    await p2.screenshot({ path: `${OUT}/s2-overlimit-375.png`, fullPage: false });
    const overflow = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("375 px: brak poziomego przewijania", !overflow);
    await p2.setViewportSize({ width: 1280, height: 900 });
    await p2.getByRole("button", { name: /zostaw zaznaczone pierwsze 200/ }).click();
    await p2.waitForFunction(() => /Zaznaczono 200 ofert/.test(document.body.innerText), null, { timeout: 10000 });
    check("po kliknięciu zaznaczone dokładnie 200", true);
    endPlan = (body) => resp(body.offerIds.map((id) => ({ offerId: id, name: "x", status: "CLOSE_CONFIRMED", message: "ok" })));
    await p2.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    await p2.fill("#dup-typed", "200");
    await p2.getByRole("button", { name: /Tak, zakończ/ }).click();
    await p2.waitForFunction(() => /Przywróć zakończone \(200\)/.test(document.body.innerText), null, { timeout: 30000 });
    check("200 ofert = jedno żądanie /end", endCalls.length === 1 && endCalls[0].offerIds.length === 200, String(endCalls.map((c) => c.offerIds.length)));
    check("bez dosprawdzania, gdy wszystko potwierdzone", verifyCalls.length === 0);
    // Audyt 07.12 (D15): przywracanie od 25 ofert wymaga wpisania liczby; 5xx = „NIE WIADOMO”.
    const restoreCalls = [];
    await p2.route("**/api/dedup/restore", async (route) => {
      const body = route.request().postDataJSON();
      restoreCalls.push(body);
      if (body.dryRun) {
        return route.fulfill({ json: { dryRun: true, results: body.offerIds.map((id) => ({ offerId: id, status: "RESTORE_DRY_RUN", message: "próba" })) } });
      }
      return route.fulfill({ status: 500, json: { error: "atrapa: przerwane w trakcie" } });
    });
    await p2.getByRole("button", { name: /Przywróć zakończone \(200\)/ }).click();
    await p2.waitForFunction(() => /Wpisz liczbę ofert do przywrócenia \(200\)/.test(document.body.innerText), null, { timeout: 15000 });
    const restoreBtn = p2.getByRole("button", { name: /^Przywróć \(200\)$/ });
    check("D15: „Przywróć (200)” nieaktywne bez wpisanej liczby", await restoreBtn.isDisabled());
    await p2.fill("#dup-restore-typed", "199");
    check("D15: zła liczba — nadal nieaktywne", await restoreBtn.isDisabled());
    await p2.fill("#dup-restore-typed", "200");
    check("D15: po wpisaniu 200 — aktywne", await restoreBtn.isEnabled());
    await restoreBtn.click();
    await p2.waitForFunction(() => /NIE WIADOMO, czy oferty przywrócono/.test(document.body.innerText), null, { timeout: 15000 });
    const t2r = await p2.evaluate(() => document.body.innerText);
    check("D15: błąd 5xx z JSON-em = „NIE WIADOMO”, z komunikatem serwera", /HTTP 500: atrapa: przerwane w trakcie\) — NIE WIADOMO/.test(t2r));
    check("D15: zapis poszedł raz, po próbie", restoreCalls.length === 2 && restoreCalls[1].dryRun === false && restoreCalls[1].offerIds.length === 200, String(restoreCalls.length));
    await p2.screenshot({ path: `${OUT}/s2-done-375.png`, fullPage: false });
    await p2.close();

    // ---------- Scenariusz 3: limit zapytań Allegro → automatyczne ponowienie po 60 s ----------
    offersCalls = [];
    offersPlan = (body, ids, dataset, plain) => {
      if (offersCalls.length > 1) return plain;
      const limited = ["401", "402"];
      return {
        offers: plain.offers.filter((o) => !limited.includes(o.id)),
        errors: limited.map((id) => ({ offerId: id, message: "atrapa 429", code: "rate_limited" })),
      };
    };
    const p3 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p3, SMALL);
    await openTab(p3);
    await p3.fill('textarea[placeholder^="Wklej kolumnę"]', SMALL.map((o) => o.id).join("\n"));
    await p3.getByRole("button", { name: /Szukaj duplikatów w podanych ID/ }).click();
    await p3.waitForFunction(() => /ograniczyło liczbę zapytań — ponawiam 2/.test(document.body.innerText), null, { timeout: 30000 });
    check("komunikat o limicie i ponowieniu 2 ofert", true);
    await p3.waitForFunction(() => /Zaznaczono 2 ofert/.test(document.body.innerText), null, { timeout: 120000 });
    check("po ~60 s ponowiono tylko 401 i 402", offersCalls.length === 2 && offersCalls[1].join() === "401,402", JSON.stringify(offersCalls.map((c) => c.length)));
    const t3 = await p3.evaluate(() => document.body.innerText);
    check("po ponowieniu brak błędów pobierania", !/Nie udało się pobrać/.test(t3));
    await p3.close();

    // ---------- Scenariusz 4: zwykły błąd → „Pobierz ponownie nieudane" ----------
    offersCalls = [];
    offersPlan = (body, ids, dataset, plain) => {
      if (offersCalls.length > 1) return plain;
      return { offers: plain.offers.filter((o) => o.id !== "401"), errors: [{ offerId: "401", message: "atrapa 500" }] };
    };
    const p4 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p4, SMALL);
    await openTab(p4);
    await scan(p4, SMALL.map((o) => o.id));
    let t4 = await p4.evaluate(() => document.body.innerText);
    check("lista błędów z przyciskiem ponowienia", /Pobierz ponownie nieudane \(1\)/.test(t4));
    await p4.getByRole("button", { name: /Pobierz ponownie nieudane/ }).click();
    await p4.waitForFunction(() => !/Pobierz ponownie nieudane/.test(document.body.innerText), null, { timeout: 30000 });
    t4 = await p4.evaluate(() => document.body.innerText);
    check("ponowienie pobrało 401 i dołożyło do raportu", offersCalls.length === 2 && offersCalls[1].join() === "401" && /Pewne duble \(grupy\)\s*2/.test(t4), JSON.stringify(offersCalls));
    await p4.close();
    offersPlan = null;

    // ---------- Scenariusz 5 (audyt 10.11, M19): nieudany odczyt listy wyjątków blokuje „Zapisz" ----------
    const p5 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p5, SMALL);
    let allowlistFails = true;
    const allowlistPosts = [];
    await p5.route("**/api/dedup/allowlist", async (route) => {
      if (route.request().method() === "POST") {
        allowlistPosts.push(route.request().postDataJSON());
        return route.fulfill({ json: { offerIds: [], eans: [] } });
      }
      if (allowlistFails) return route.fulfill({ status: 500, json: { error: "atrapa: magazyn niedostępny" } });
      return route.fulfill({ json: { offerIds: ["18484251898"], eans: [] } });
    });
    await openTab(p5);
    await p5.getByRole("button", { name: /Lista wyjątków/ }).click();
    await p5.waitForFunction(() => /zapis jest zablokowany/.test(document.body.innerText), null, { timeout: 15000 });
    const saveBtn = p5.getByRole("button", { name: /^Zapisz$/ });
    check("lista wyjątków: po nieudanym odczycie „Zapisz” jest nieaktywne", await saveBtn.isDisabled());
    await p5.getByRole("button", { name: /^Anuluj$/ }).click();
    allowlistFails = false;
    await p5.getByRole("button", { name: /Lista wyjątków/ }).click();
    await p5.waitForFunction(() => (document.getElementById("al-offers") || {}).value === "18484251898", null, { timeout: 15000 });
    check("lista wyjątków: po udanym odczycie „Zapisz” aktywne, lista wczytana", await p5.getByRole("button", { name: /^Zapisz$/ }).isEnabled());
    check("lista wyjątków: żaden zapis nie poszedł po nieudanym odczycie", allowlistPosts.length === 0, String(allowlistPosts.length));
    // Audyt 07.12 (D16): zapis niesie listę bazową z odczytu — serwer scala zmiany zamiast nadpisywać.
    await p5.fill("#al-offers", "18484251898\n18484251899");
    await p5.getByRole("button", { name: /^Zapisz$/ }).click();
    await p5.waitForFunction(() => /Lista wyjątków zapisana/.test(document.body.innerText), null, { timeout: 15000 });
    const sent = allowlistPosts[0] || {};
    check(
      "D16: zapis z listą bazową z odczytu",
      JSON.stringify(sent.base) === JSON.stringify({ offerIds: ["18484251898"], eans: [] }) &&
        JSON.stringify(sent.offerIds) === JSON.stringify(["18484251898", "18484251899"]),
      JSON.stringify(sent),
    );
    await p5.close();

    // ---------- Scenariusz 6 (audyt 10.11, H7): na koncie trwa inne kończenie ofert → odmowa bez skutków ----------
    endCalls = []; verifyCalls = [];
    const p6 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p6, SMALL);
    await openTab(p6);
    await scan(p6, SMALL.map((o) => o.id));
    endPlan = () => ({
      __status: 409,
      body: {
        error: "Na tym koncie trwa właśnie inne kończenie ofert (inna karta albo inna osoba). Nic nie wysłano. Poczekaj, aż tamto się skończy, zeskanuj oferty ponownie i dopiero wtedy zamknij pozostałe.",
        code: "end_in_progress",
      },
    });
    await p6.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    await p6.getByRole("button", { name: /Tak, zakończ/ }).click();
    await p6.waitForFunction(() => /trwa właśnie inne kończenie ofert/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    const t6 = await p6.evaluate(() => document.body.innerText);
    check("H7: odmowa „trwa inne kończenie” pokazana na ekranie", /trwa właśnie inne kończenie ofert/.test(t6) && /Nic nie wysłano/.test(t6));
    check("H7: po odmowie żadna oferta nie trafia do raportu jako „nie wiadomo”", !/NIE WIADOMO, czy oferta została zakończona/.test(t6) && !/sprawdzam stan w Allegro automatycznie/.test(t6));
    check("H7: po odmowie zaznaczenie zostaje (2 oferty), nic nie jest dosprawdzane", /Zaznaczono 2 ofert/.test(t6) && verifyCalls.length === 0, String(verifyCalls.length));
    await p6.waitForTimeout(6000);
    check("H7: komunikat nie znika po kilku sekundach", /trwa właśnie inne kończenie ofert/.test(await p6.evaluate(() => document.body.innerText)));
    await p6.close();

    // ---------- Scenariusz 7 (D-32): oferty niepewne → ocena AI z bramką kosztu ----------
    endCalls = []; verifyCalls = [];
    const COLORS = [
      mk(701, "Lakier hybrydowy Semilac czerwony 7 ml", ean13("590000000070"), 4),
      mk(702, "Lakier hybrydowy Semilac różowy 7 ml", ean13("590000000070"), 1),
    ];
    const aiCalls = [];
    const p7 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p7, COLORS);
    await p7.route("**/api/settings/anthropic-key", (route) => route.fulfill({ json: { configured: true, source: "env", masked: "sk-ant-…TEST" } }));
    await p7.route("**/api/dedup/ai", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      aiCalls.push(body);
      await route.fulfill({
        json: {
          groups: body.groups.map((g) => ({
            key: g.key,
            verdicts: [{ a: "701", b: "702", relation: "DIFFERENT", reason: "różne kolory" }],
            products: [
              { offerIds: ["701"], confidence: "wysoka", reason: "czerwony" },
              { offerIds: ["702"], confidence: "wysoka", reason: "różowy" },
            ],
          })),
          model: body.model, inputTokens: 1000, outputTokens: 100, costUsd: 0.0012, fetchErrors: [], warnings: [],
        },
      });
    });
    await openTab(p7);
    await p7.fill('textarea[placeholder^="Wklej kolumnę"]', COLORS.map((o) => o.id).join("\n"));
    await p7.getByRole("button", { name: /Szukaj duplikatów w podanych ID/ }).click();
    await p7.waitForFunction(() => /Oceń niepewne przez AI \(1\)/.test(document.body.innerText), null, { timeout: 60000 });
    let t7 = await p7.evaluate(() => document.body.innerText);
    check("AI: grupa z kolorami jest „do sprawdzenia”, oferty niepewne, nic nie zaznaczone", /DO SPRAWDZENIA/.test(t7) && (t7.match(/niepewna/g) || []).length >= 2 && !/Zaznaczono \d+ ofert/.test(t7));
    await p7.getByRole("button", { name: /Oceń niepewne przez AI/ }).click();
    const aiDlg = await p7.locator('[role="dialog"][data-state="open"]').innerText();
    check("AI: okno pokazuje koszt przed wywołaniem", /Szacowany koszt: \$/.test(aiDlg) && aiCalls.length === 0);
    await p7.getByRole("button", { name: /Oceń za ok\./ }).click();
    await p7.waitForFunction(() => /RÓŻNE PRODUKTY/.test(document.body.innerText), null, { timeout: 30000 });
    t7 = await p7.evaluate(() => document.body.innerText);
    check("AI: jedno żądanie z grupą i modelem Haiku", aiCalls.length === 1 && aiCalls[0].groups.length === 1 && aiCalls[0].model === "claude-haiku-5-5", JSON.stringify(aiCalls.map((c) => c.model)));
    check("AI: po ocenie grupa to „różne produkty”, przycisk AI znika", !/Oceń niepewne przez AI/.test(t7));
    await p7.getByRole("button", { name: /Pokaż oferty/ }).click();
    t7 = await p7.evaluate(() => document.body.innerText);
    check("AI: przy grupie wynik oceny (2 produkty)", /Ocena AI: 2 produkty/.test(t7) && /czerwony/.test(t7));
    await p7.close();

    // ---------- Scenariusz 8 (D-32): „Kandydaci z indeksu” → zwykły skan wskazanych ofert ----------
    offersCalls = [];
    const p8 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p8, SMALL);
    const candCalls = [];
    await p8.route("**/api/dedup/candidates", async (route) => {
      candCalls.push(JSON.parse(route.request().postData() || "{}"));
      await route.fulfill({ json: { accountId: "atrapa", offerIds: SMALL.map((o) => o.id), liveOffers: 50, buckets: 4, built: true, lastStepAt: Date.now() } });
    });
    await openTab(p8);
    await p8.getByRole("button", { name: /Kandydaci z indeksu/ }).click();
    await p8.waitForFunction(() => /Zaznaczono 2 ofert/.test(document.body.innerText), null, { timeout: 60000 });
    const t8 = await p8.evaluate(() => document.body.innerText);
    check("kandydaci: zapytanie o konto atrapy, skan tylko kandydatów", candCalls.length === 1 && candCalls[0].accountId === "atrapa" && offersCalls.flat().length === SMALL.length, JSON.stringify(candCalls));
    check("kandydaci: raport mówi wprost, że to nie całe konto", /Kandydaci z indeksu ofert: 8 z 50 aktywnych ofert/.test(t8) && /Oferty spoza indeksu obejmie tylko pełny skan konta/.test(t8));
    await p8.setViewportSize({ width: 375, height: 800 });
    await p8.waitForTimeout(500);
    await p8.screenshot({ path: `${OUT}/s8-candidates-375.png`, fullPage: true });
    check("375 px (raport D-32): brak poziomego przewijania", !(await p8.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
    await p8.close();

    // ---------- Scenariusz 9 (D-33): lista wyjątków w podpowiedziach, pominięte po zamknięciu ----------
    endCalls = []; verifyCalls = [];
    const p9 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p9, SMALL);
    await p9.route("**/api/dedup/allowlist", (route) => route.fulfill({ json: { offerIds: ["402"], eans: [] } }));
    await openTab(p9);
    await scan(p9, SMALL.map((o) => o.id));
    const hasBadge = (page, text) => page.evaluate((t) => Array.from(document.querySelectorAll("span,div")).some((el) => el.textContent.trim() === t && el.children.length === 0), text);
    let t9 = await p9.evaluate(() => document.body.innerText);
    check("D-33: oferta z listy wyjątków (402) nie jest podpowiadana — zaznaczona tylko 102", /Zaznaczono 1 ofert/.test(t9) && /Zaznacz podpowiedzi \(1\)/.test(t9), (t9.match(/Zaznaczono \d+ ofert\w*/) || [""])[0]);
    check("D-33: znacznik „lista wyjątków” przy 402", await hasBadge(p9, "lista wyjątków"));
    check("D-33: komunikat mówi, ile podpowiedzi wstrzymano", /1 ofertę nie zaznaczam — lista wyjątków/.test(t9));
    endPlan = (body) => resp(body.offerIds.map((id) => ({
      offerId: id, name: "x", status: "SKIPPED_UNCERTAIN", skipCode: "unsure",
      message: `Nie wiem, czy to ten sam produkt co oferta 101, która zostaje: atrapa. Nic nie wysłano.`,
    })));
    await p9.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    await p9.getByRole("button", { name: /Tak, zakończ/ }).click();
    await p9.waitForFunction(() => /Pominięte: 1/.test(document.body.innerText), null, { timeout: 20000 });
    t9 = await p9.evaluate(() => document.body.innerText);
    check("D-33: jedno żądanie /end z 102", endCalls.length === 1 && endCalls[0].offerIds.join() === "102", JSON.stringify(endCalls.map((c) => c.offerIds)));
    check("D-33: pominięta oferta odznaczona (brak paska zaznaczenia)", !/Zaznaczono \d+ ofert\w* do zakończenia/.test(t9) && (await p9.getByRole("button", { name: /Zakończ zaznaczone/ }).count()) === 0);
    check("D-33: podsumowanie powodów nad wynikiem", /Pominięte: 1 oferta — serwer ich nie zamknął\. Odznaczono je/.test(t9) && /1 — niepewne — nie wiadomo, czy to ten sam produkt/.test(t9) && /Oceń te grupy przez AI/.test(t9));
    check("D-33: znacznik przy ofercie w grupie", await hasBadge(p9, "pominięta przy zamykaniu — niepewne"));
    check("D-33: podpowiedź bez pominiętej (Zaznacz podpowiedzi (0), nieaktywne)", /Zaznacz podpowiedzi \(0\)/.test(t9) && (await p9.getByRole("button", { name: /Zaznacz podpowiedzi/ }).isDisabled()));
    check("D-33: komunikat o pominięciu z przyciskiem „Pokaż powody”", /Pominięto 1 ofertę — serwer ich nie zamknął/.test(t9) && (await p9.getByRole("button", { name: "Pokaż powody" }).count()) === 1);
    await p9.evaluate(() => window.scrollTo(0, 0));
    await p9.getByRole("button", { name: "Pokaż powody" }).click();
    await p9.waitForTimeout(1200);
    const top = await p9.evaluate(() => {
      const el = Array.from(document.querySelectorAll("p")).find((p) => /^Pominięte: 1/.test(p.textContent.trim()));
      return el ? el.getBoundingClientRect().top : null;
    });
    check("D-33: „Pokaż powody” przewija do wyniku", top !== null && top >= 0 && top < 700, String(top));
    await p9.setViewportSize({ width: 375, height: 800 });
    await p9.waitForTimeout(500);
    await p9.screenshot({ path: `${OUT}/s9-skipped-375.png`, fullPage: true });
    check("D-33: 375 px — brak poziomego przewijania", !(await p9.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
    await p9.close();

    // ---------- Scenariusz 10 (D-33): ocena AI wycofuje podpowiedź → zaznaczenie zdjęte ----------
    const TRIO = [
      mk(901, "Lakier hybrydowy Semilac czerwony 7 ml", ean13("590000000090"), 4),
      mk(902, "Lakier hybrydowy Semilac czerwony 7 ml", ean13("590000000090"), 1),
      mk(903, "Lakier hybrydowy Semilac różowy 7 ml", ean13("590000000090"), 2),
    ];
    const p10 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p10, TRIO);
    await p10.route("**/api/settings/anthropic-key", (route) => route.fulfill({ json: { configured: true, source: "env", masked: "sk-ant-…TEST" } }));
    await p10.route("**/api/dedup/ai", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      await route.fulfill({
        json: {
          groups: body.groups.map((g) => ({
            key: g.key,
            verdicts: [
              { a: "901", b: "902", relation: "DIFFERENT", reason: "inna seria" },
              { a: "901", b: "903", relation: "DIFFERENT", reason: "inny kolor" },
              { a: "902", b: "903", relation: "DIFFERENT", reason: "inny kolor" },
            ],
            products: ["901", "902", "903"].map((id) => ({ offerIds: [id], confidence: "wysoka", reason: "osobny" })),
          })),
          model: body.model, inputTokens: 1000, outputTokens: 100, costUsd: 0.0012, fetchErrors: [], warnings: [],
        },
      });
    });
    await openTab(p10);
    await scan(p10, TRIO.map((o) => o.id));
    let t10 = await p10.evaluate(() => document.body.innerText);
    check("D-33/AI: przed oceną zaznaczona podpowiedź 902", /Zaznaczono 1 ofert/.test(t10));
    await p10.getByRole("button", { name: /Oceń niepewne przez AI/ }).click();
    await p10.getByRole("button", { name: /Oceń za ok\./ }).click();
    await p10.waitForFunction(() => /Odznaczono 1 ofertę — podpowiedź ich już nie obejmuje/.test(document.body.innerText), null, { timeout: 30000 });
    t10 = await p10.evaluate(() => document.body.innerText);
    check("D-33/AI: po ocenie „inny produkt” 902 odznaczona, z komunikatem", !/Zaznaczono \d+ ofert\w* do zakończenia/.test(t10));
    await p10.close();
    // ---------- Scenariusz 11 (audyt 07.12, pakiet A): zgody per oferta, tryb próbny bez zgód, niepełny skan ----------
    endCalls = [];
    const p11 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p11, SMALL);
    await openTab(p11);
    await scan(p11, SMALL.map((o) => o.id));
    // Cała grupa Diora: do podpowiedzi 102 dokładamy 101.
    await p11.getByRole("checkbox", { name: "Zaznacz ofertę 101" }).click();
    endPlan = (body) => resp(body.offerIds.map((id) => ({
      offerId: id, name: "x", status: body.dryRun === false ? "CLOSE_CONFIRMED" : "DETECTED", message: "atrapa",
    })), body.dryRun !== false);
    // 1) Zgoda zaznaczona, potem „Anuluj” → po ponownym otwarciu zgoda zdjęta, „Tak, zakończ” nieaktywne.
    await p11.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    const dlg11 = p11.locator('[role="dialog"][data-state="open"]');
    const wholeBox = dlg11.getByRole("checkbox").last();
    await wholeBox.click();
    check("A/D1: po zaznaczeniu zgody „Tak, zakończ” aktywne", await dlg11.getByRole("button", { name: /Tak, zakończ/ }).isEnabled());
    await dlg11.getByRole("button", { name: /^Anuluj$/ }).click();
    // 2) Tryb próbny po anulowanym dialogu — bez żadnych zgód.
    await p11.getByRole("button", { name: /Tryb próbny/ }).click();
    for (let i = 0; i < 75 && endCalls.length === 0; i++) await p11.waitForTimeout(200);
    await p11.waitForTimeout(500);
    const dry = endCalls[endCalls.length - 1];
    check(
      "A/D5: tryb próbny wysyła zgody = false i pustą listę",
      dry && dry.dryRun === true && dry.allowUnsure === false && dry.acknowledgeWholeGroup === false && Array.isArray(dry.acknowledgedWholeIds) && dry.acknowledgedWholeIds.length === 0,
      JSON.stringify(dry && { u: dry.allowUnsure, w: dry.acknowledgeWholeGroup, ids: dry.acknowledgedWholeIds }),
    );
    await p11.getByRole("button", { name: /Zakończ zaznaczone/ }).click();
    check("A/D1: po „Anuluj” zgoda wygasła (checkbox pusty, „Tak, zakończ” nieaktywne)",
      (await dlg11.getByRole("checkbox").last().getAttribute("data-state")) === "unchecked" && (await dlg11.getByRole("button", { name: /Tak, zakończ/ }).isDisabled()));
    // 3) Zgoda i zatwierdzenie → serwer dostaje listę ofert pokazanych w ostrzeżeniu.
    await dlg11.getByRole("checkbox").last().click();
    const before11 = endCalls.length;
    await dlg11.getByRole("button", { name: /Tak, zakończ/ }).click();
    for (let i = 0; i < 75 && endCalls.length === before11; i++) await p11.waitForTimeout(200);
    await p11.waitForTimeout(800);
    if (endCalls.length === before11) {
      const dbg = await p11.evaluate(() => document.body.innerText.slice(0, 1500));
      log.push("DEBUG A/D1: brak realnego END; strona: " + dbg.replace(/\s+/g, " ").slice(0, 600));
    }
    const real = endCalls[endCalls.length - 1];
    check(
      "A/D1: realne END ze zgodą tylko dla ofert grupy (101, 102)",
      real && real.dryRun === false && real.acknowledgeWholeGroup === true && JSON.stringify([...real.acknowledgedWholeIds].sort()) === JSON.stringify(["101", "102"]),
      JSON.stringify(real && real.acknowledgedWholeIds),
    );
    await p11.close();

    // 4) Przerwany skan → bez automatycznego zaznaczenia; w trakcie skanu przyciski skanu nieaktywne (D6, D9).
    const p12 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await setup(p12, SMALL);
    await p12.route("**/api/dedup/offers", async (route) => {
      await new Promise((r) => setTimeout(r, 6000));
      const body = JSON.parse(route.request().postData() || "{}");
      const ids = new Set(body.offerIds || []);
      await route.fulfill({ json: { offers: SMALL.filter((o) => ids.has(o.id)), errors: [] } }).catch(() => {});
    });
    await openTab(p12);
    await p12.fill('textarea[placeholder^="Wklej kolumnę"]', SMALL.map((o) => o.id).join("\n"));
    await p12.getByRole("button", { name: /Szukaj duplikatów w podanych ID/ }).click();
    await p12.waitForTimeout(800);
    check("A/D6: w trakcie skanu „Kandydaci z indeksu” nieaktywne", await p12.getByRole("button", { name: /Kandydaci z indeksu/ }).isDisabled());
    await p12.getByRole("button", { name: /^Przerwij$/ }).click();
    await p12.waitForFunction(() => /Skan niepełny — podpowiedzi nie zostały zaznaczone automatycznie/.test(document.body.innerText), null, { timeout: 20000 });
    await p12.waitForTimeout(800);
    const t12 = await p12.evaluate(() => document.body.innerText);
    check("A/D9: po przerwanym skanie nic nie zaznaczone automatycznie", !/Zaznaczono \d+ ofert\w* do zakończenia/.test(t12));
    await p12.close();

    // Strażnik usunięty: przez cały test (kilka minut, pierwszy przebieg był po 30 s) zero żądań /api/offer-lock.
    check("brak żądań strażnika /api/offer-lock", lockCalls.length === 0, lockCalls.slice(0, 3).join(", "));
  } catch (e) {
    log.push("WYJĄTEK: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
  } finally {
    await browser.close();
    console.log(log.join("\n"));
    if (log.some((l) => l.startsWith("FAIL") || l.startsWith("WYJĄTEK"))) process.exitCode = 1;
  }
})();
