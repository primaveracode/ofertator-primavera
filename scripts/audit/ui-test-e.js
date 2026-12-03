/**
 * Test UI poprawek z audytu 10.11 (pakiet E, zakładka 04) w izolacji — trasy /api/allegro/status,
 * /api/cleanup/analyze, /api/cleanup/replace, /api/cleanup/backups, /api/descriptions/replace-image
 * i /api/descriptions/restore podstawione atrapą Playwrighta, zero kontaktu z Allegro i modelem.
 * Sprawdza:
 *   M18 — niepotwierdzona podmiana w galerii daje „Przywróć poprzednie zdjęcia”,
 *   M4  — podgląd przywracania ostrzega o zdjęciach spoza kopii i pozwala wybrać pełne przywrócenie
 *         (przeliczenie podglądu i zapis idą z `exact: true`),
 *   M17 — podmiana zdjęcia w opisie daje „Przywróć poprzednie opisy”; zapis odsyła znacznik kopii
 *         i odcisk opisu z podglądu,
 *   L21 — plik ponad 4 MB jest zmniejszany przed wysłaniem.
 *
 * Uruchomienie: przez `scripts/audit/run-ui-test-a2.sh` (izolacja z docs/TESTY_UI.md, `next dev`, sprzątanie)
 * albo ręcznie: PLAYWRIGHT_CORE="<katalog>/node_modules/playwright-core" node scripts/audit/ui-test-e.js
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const zlib = require("zlib");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

const log = [];
const check = (name, cond, extra = "") => {
  log.push(`${cond ? "OK  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 30000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

const OFFER = "70500000001";
const IMG = (n) => `https://a.allegroimg.com/original/e5/zdjecie-${n}`;
const GALLERY = [IMG(1), IMG(2), IMG(3)];
const DESC = [IMG(7)];

/** Prawdziwy, dekodowalny PNG RGB. `noise` = losowe piksele bez kompresji (duży plik). */
function makePng(width, height, noise) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // głębia
  ihdr[9] = 2; // RGB
  const row = 1 + width * 3;
  const raw = Buffer.alloc(row * height, 0x80);
  if (noise) for (let i = 0; i < raw.length; i++) raw[i] = (Math.random() * 256) | 0;
  for (let y = 0; y < height; y++) raw[y * row] = 0; // filtr „none”
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: noise ? 0 : 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const SMALL_PNG = makePng(600, 600, false);

const analysisResult = () => ({
  offerId: OFFER,
  name: "Krem do rąk 100 ml",
  status: "ACTIVE",
  thumbnail: GALLERY[0],
  imageCount: GALLERY.length,
  // Jedno naruszenie (zdjęcie nr 3): domyślny filtr wyników pokazuje tylko oferty z naruszeniami.
  violationCount: 1,
  uncertainCount: 0,
  failedCount: 0,
  maxConfidence: 1,
  images: GALLERY.map((url, i) => ({
    url,
    position: i + 1,
    isThumbnail: i === 0,
    verdict: i === 2 ? "VIOLATION" : "CLEAN",
    categories: i === 2 ? ["INFOGRAPHIC"] : [],
    reason: i === 2 ? "Plansza z tekstem." : "Zdjęcie produktu.",
    confidence: i === 2 ? 1 : 0,
    source: "cache",
  })),
  catalogOnly: false,
  catalogImages: [],
  descriptionImages: DESC,
});

const consoleErrors = [];

async function setup(page, calls, handlers = {}) {
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    // Kafelki pokazują adresy z atrapy — brak obrazka pod adresem to nie błąd aplikacji.
    if (m.type() === "error" && !/Failed to load resource|ERR_/.test(m.text())) consoleErrors.push(m.text());
  });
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
  await page.route("**/api/cleanup/analyze", (route) =>
    route.fulfill({ json: { results: [analysisResult()], analyzedImages: 0, cachedImages: 3, failedImages: 0 } }),
  );
  await page.route("**/api/cleanup/replace", async (route) => {
    const buf = route.request().postDataBuffer() ?? Buffer.alloc(0);
    const head = buf.subarray(0, 4000).toString("latin1") + buf.subarray(Math.max(0, buf.length - 2000)).toString("latin1");
    const text = buf.toString("latin1");
    const field = (name) => (text.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1];
    const call = { bytes: buf.length, dryRun: field("dryRun"), position: field("position"), file: (text.match(/filename="([^"]+)"\r\nContent-Type: ([^\r]+)/) || []).slice(1), head };
    calls.replace.push(call);
    await route.fulfill({ json: handlers.replace ? handlers.replace(call) : { offerId: OFFER, status: "dry-run", position: 2, dryRun: true, message: "Tryb próbny." } });
  });
  await page.route("**/api/descriptions/replace-image", async (route) => {
    calls.replaceDesc.push(true);
    await route.fulfill({ json: { offerId: OFFER, status: "ok", position: 1, oldUrl: DESC[0], newUrl: IMG(77), backupTimestamp: 333, dryRun: false } });
  });
  await page.route("**/api/cleanup/backups", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { backups: [] } });
    const body = route.request().postDataJSON();
    calls.backups.push(body);
    const exact = body.items[0].exact === true;
    const base = { offerId: OFFER, name: "Krem do rąk 100 ml", backupTimestamp: 222, backupReason: "remove", currentImages: [IMG(9), IMG(3)] };
    const result = !body.dryRun
      ? { ...base, status: "ok", targetImages: GALLERY, exact: exact || undefined, message: "Przywrócono 2 zdjęcia — potwierdzone odczytem z Allegro." }
      : exact
        ? { ...base, status: "dry-run", exact: true, targetImages: GALLERY, restoredUrls: [IMG(1), IMG(2)], droppedUrls: [IMG(9)], matchesBackup: false, message: "Galeria wróci dokładnie do stanu z kopii (3 zdjęcia)." }
        : { ...base, status: "dry-run", targetImages: [IMG(9), IMG(1), IMG(2), IMG(3)], restoredUrls: [IMG(1), IMG(2)], droppedUrls: [], extraUrls: [IMG(9)], matchesBackup: false, message: "Wrócą 2 zdjęcia na dawne pozycje; pozostałe zdjęcia zostają. W galerii zostanie też 1 zdjęcie spoza kopii." };
    await route.fulfill({ json: { results: [result], dryRun: body.dryRun } });
  });
  await page.route("**/api/descriptions/restore", async (route) => {
    const body = route.request().postDataJSON();
    calls.restoreDesc.push(body);
    await route.fulfill({
      json: {
        dryRun: body.dryRun,
        results: body.items.map((i) =>
          body.dryRun
            ? { offerId: i.offerId, status: "dry-run", backupTimestamp: i.backupTimestamp, baseFingerprint: "fp-1", changedItems: 1, message: "Zmieni się 1 element opisu." }
            : { offerId: i.offerId, status: "ok", backupTimestamp: i.backupTimestamp },
        ),
      },
    });
  });
}

async function openAnalyzed(page) {
  await page.goto(`http://localhost:${process.env.UI_PORT || 3000}/`, { waitUntil: "networkidle", timeout: 120000 });
  await page.getByRole("button", { name: /Analiza zaśmieconych ofert/ }).first().click({ timeout: 60000 });
  await page.waitForLoadState("networkidle");
  const ids = page.locator("#cleanup-ids");
  for (let i = 0; i < 10; i++) {
    await ids.fill(OFFER);
    if ((await bodyText(page)).includes("1 oferta")) break;
    await page.waitForTimeout(1000);
  }
  await page.getByRole("button", { name: /^Analizuj oferty$/ }).click();
  await waitText(page, "Wyniki analizy", 60000);
  // Kafelki zdjęć (z „Podmień”) pokazują się po rozwinięciu oferty („Szczegóły”).
  if (!(await bodyText(page)).includes("Podmień to zdjęcie")) {
    await page.getByRole("button", { name: /Szczegóły/ }).first().click();
  }
  await waitText(page, "Podmień to zdjęcie", 15000);
}

const fileInput = (page) => page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
const newCalls = () => ({ replace: [], replaceDesc: [], backups: [], restoreDesc: [] });

/** Otwiera okno podmiany, wybiera plik, wyłącza tryb próbny i wysyła. */
async function replaceFor(page, buttonName, nth, png, name = "nowe.png") {
  await page.getByRole("button", { name: buttonName }).nth(nth).click();
  await waitText(page, "Podmiana zdjęcia nr");
  await fileInput(page).setInputFiles({ name, mimeType: "image/png", buffer: png });
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // ---------- M18 + M4: niepotwierdzona podmiana → przywracanie z wyborem trybu ----------
    const calls = newCalls();
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await setup(page, calls, {
      replace: () => ({ offerId: OFFER, status: "pending", position: 2, dryRun: false, backupTimestamp: 222, message: "Allegro przyjęło podmianę, ale odczyt po zapisie tego nie potwierdził. SPRAWDŹ ofertę przed ponowieniem." }),
    });
    await openAnalyzed(page);
    await replaceFor(page, /Podmień to zdjęcie/, 1, SMALL_PNG);
    await waitText(page, "600×600 px");
    await page.locator("label", { hasText: "Tryb próbny" }).last().getByRole("checkbox").click();
    const send = page.getByRole("button", { name: /^Podmień w Allegro$/ });
    await send.waitFor({ timeout: 10000 });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Podmień w Allegro" && !b.disabled), null, { timeout: 60000 });
    await send.click();
    await waitText(page, "Niepotwierdzone");
    check("04 (M18): wynik podmiany to „Niepotwierdzone”, nie „Błąd”", /Niepotwierdzone/.test(await bodyText(page)) && calls.replace[0]?.dryRun === "false", JSON.stringify(calls.replace[0]?.dryRun));
    await page.getByRole("button", { name: /^Anuluj$/ }).first().click();
    await page.waitForSelector('button:has-text("Przywróć poprzednie zdjęcia (1)")', { timeout: 10000 }).catch(() => {});
    check("04 (M18): po niepotwierdzonej podmianie jest „Przywróć poprzednie zdjęcia (1)”", /Przywróć poprzednie zdjęcia \(1\)/.test(await bodyText(page)));

    await page.getByRole("button", { name: /Przywróć poprzednie zdjęcia \(1\)/ }).click();
    await waitText(page, "Przywrócić zdjęcia sprzed zmian?");
    const preview = await bodyText(page);
    check("04 (M4): podgląd idzie ze znacznikiem kopii z podmiany", calls.backups[0]?.dryRun === true && calls.backups[0]?.items[0].backupTimestamp === 222, JSON.stringify(calls.backups[0]));
    check("04 (M4): ostrzeżenie o zdjęciu spoza kopii", /jest 1 zdjęcie spoza kopii/.test(preview) && /stare i nowe\s+zdjęcie naraz/.test(preview));
    const exactBox = page.locator("label", { hasText: "Przywróć dokładnie stan z kopii" }).getByRole("checkbox");
    check("04 (M4): jest wybór pełnego przywrócenia, domyślnie wyłączony", (await exactBox.count()) === 1 && !(await exactBox.isChecked()));
    await exactBox.click();
    await waitText(page, "z oferty zniknie 1");
    const second = calls.backups[1];
    check("04 (M4): zaznaczenie przelicza podgląd z `exact: true` (nadal tryb próbny)", !!second && second.dryRun === true && second.items[0].exact === true && second.items[0].backupTimestamp === 222, JSON.stringify(second));
    check("04 (M4): po przeliczeniu widać, co zniknie, i znika ostrzeżenie o zdjęciach spoza kopii", /z oferty zniknie 1/.test(await bodyText(page)) && !/spoza kopii \(dodane/.test(await bodyText(page)));
    check("04 (M4): pole wyboru zostaje zaznaczone", await exactBox.isChecked());
    await page.getByRole("button", { name: /Przywróć w Allegro \(1\)/ }).click();
    await page.waitForFunction(() => !/Przywrócić zdjęcia sprzed zmian\?/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    const real = calls.backups.find((c) => c.dryRun === false);
    check("04 (M4): zapis przywrócenia idzie z `exact: true`", !!real && real.items.length === 1 && real.items[0].exact === true, JSON.stringify(real));
    await page.setViewportSize({ width: 375, height: 800 });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check("04: 375 px — brak poziomego przewijania", overflow <= 0, String(overflow));
    await page.close();

    // ---------- M17: podmiana w opisie → „Przywróć poprzednie opisy” ----------
    const calls2 = newCalls();
    const p2 = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await setup(p2, calls2);
    await openAnalyzed(p2);
    check("04 (M17): przed podmianą nie ma przycisku przywracania opisów", !/Przywróć poprzednie opisy/.test(await bodyText(p2)));
    await replaceFor(p2, /Podmień w opisie/, 0, SMALL_PNG);
    await waitText(p2, "600×600 px");
    await p2.locator("label", { hasText: "Tryb próbny" }).last().getByRole("checkbox").click();
    await p2.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Podmień w Allegro" && !b.disabled), null, { timeout: 60000 });
    await p2.getByRole("button", { name: /^Podmień w Allegro$/ }).click();
    await waitText(p2, "Poprzedni opis został zapisany");
    const afterDesc = await bodyText(p2);
    check("04 (M17): okno podmiany w opisie wskazuje „Przywróć poprzednie opisy”, nie przycisk galerii", /przyciskiem „Przywróć poprzednie opisy”/.test(afterDesc) && !/przyciskiem „Przywróć poprzednie zdjęcia”/.test(afterDesc));
    await p2.getByRole("button", { name: /^Zamknij$/ }).first().click();
    await p2.waitForSelector('button:has-text("Przywróć poprzednie opisy (1)")', { timeout: 10000 }).catch(() => {});
    check("04 (M17): po podmianie w opisie jest „Przywróć poprzednie opisy (1)”", /Przywróć poprzednie opisy \(1\)/.test(await bodyText(p2)));
    await p2.getByRole("button", { name: /Przywróć poprzednie opisy \(1\)/ }).click();
    await waitText(p2, "Przywrócić opisy sprzed podmiany zdjęć?");
    check("04 (M17): podgląd pyta o kopię z podmiany (tryb próbny)", calls2.restoreDesc[0]?.dryRun === true && calls2.restoreDesc[0]?.items[0].backupTimestamp === 333, JSON.stringify(calls2.restoreDesc[0]));
    await p2.getByRole("button", { name: /Przywróć opisy w Allegro \(1\)/ }).click();
    await p2.waitForFunction(() => !/Przywróć poprzednie opisy \(1\)/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    const realDesc = calls2.restoreDesc.find((c) => c.dryRun === false);
    check(
      "04 (M17): zapis odsyła znacznik kopii i odcisk opisu z podglądu",
      !!realDesc && realDesc.items[0].backupTimestamp === 333 && realDesc.items[0].baseFingerprint === "fp-1",
      JSON.stringify(realDesc),
    );
    check("04 (M17): po przywróceniu oferta przestaje być kandydatem", !/Przywróć poprzednie opisy \(1\)/.test(await bodyText(p2)));
    await p2.close();

    // ---------- L21: plik ponad 4 MB jest zmniejszany ----------
    const calls3 = newCalls();
    const p3 = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await setup(p3, calls3);
    await openAnalyzed(p3);
    const bigPng = makePng(1300, 1300, true);
    await replaceFor(p3, /Podmień to zdjęcie/, 1, bigPng, "duze.png");
    await waitText(p3, "zmniejszono z", 60000).catch(() => {});
    const note = await bodyText(p3);
    check("04 (L21): plik testowy naprawdę przekracza limit wysyłki", bigPng.length > 4_000_000, `${bigPng.length} B`);
    check("04 (L21): okno mówi, że plik został zmniejszony", /zmniejszono z \d+[.,]\d MB/.test(note));
    await p3.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Sprawdź bez wysyłania" && !b.disabled), null, { timeout: 60000 }).catch(() => {});
    await p3.getByRole("button", { name: /^Sprawdź bez wysyłania$/ }).click();
    for (let i = 0; i < 100 && calls3.replace.length === 0; i++) await p3.waitForTimeout(100);
    const sent = calls3.replace[0];
    check("04 (L21): wysłane żądanie mieści się w limicie platformy", !!sent && sent.bytes > 0 && sent.bytes < 4_300_000, sent ? `${sent.bytes} B` : "brak żądania");
    check("04 (L21): wysłany plik to zmniejszony JPEG", !!sent && /\.jpg$/.test(sent.file[0] ?? "") && sent.file[1] === "image/jpeg", JSON.stringify(sent?.file));
    await p3.close();

    check("04: konsola przeglądarki bez błędów", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
  } catch (e) {
    log.push("WYJĄTEK: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
  } finally {
    await browser.close();
    console.log(log.join("\n"));
    if (log.some((l) => l.startsWith("FAIL") || l.startsWith("WYJĄTEK"))) process.exitCode = 1;
  }
})();
