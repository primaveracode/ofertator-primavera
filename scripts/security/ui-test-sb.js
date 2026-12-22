/**
 * Test UI pakietu S-B (22.12.2026): polityka CSP w prawdziwej przeglądarce i dzienny limit AI na ekranie.
 * Izolacja i sprzątanie: `scripts/ean-photos/run-ui-test.sh` (atrapa Allegro). Limit jest „wyczerpany” w pliku
 * licznika, więc żadne zapytanie do modelu nie wychodzi. Uruchamiać w obu trybach CSP:
 *   CSP_MODE=enforce PROD=1 ANTHROPIC_API_KEY=atrapa UI_PORT=3006 bash scripts/ean-photos/run-ui-test.sh \
 *     <katalog-wyników> <…/node_modules/playwright-core> ../security/ui-test-sb.js
 *   CSP_MODE=report  … (jak wyżej)
 * Wynik: linie OK/FAIL, kod wyjścia 1 przy błędzie.
 */
const fs = require("fs");
const path = require("path");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
const BASE = process.env.APP_URL || "http://localhost:3000";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ENFORCE = process.env.CSP_MODE === "enforce";
const DAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(Date.now());
const LEDGER = path.join(".data", `ai-budget.${DAY}.json`);
const TABS = [
  "Optymalizacja tytułów", "Edycja opisów", "Dodatkowe akapity", "Analiza zaśmieconych ofert", "Poprawa miniatur",
  "Zmiana zdjęć po EAN", "Kopiowanie ofert", "Wyłączanie ofert", "Duplikaty ofert", "Oferty z wznawianiem",
];

let failed = 0;
function check(cond, name, extra) {
  if (!cond) failed++;
  console.log(`${cond ? "OK  " : "FAIL"} ${name}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra)}` : ""}`);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, text, timeout = 30_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });

/** Najmniejszy model ONNX (Identity na jednej liczbie) — sprawdza silnik wasm bez pobierania modelu 178 MB. */
function tinyOnnx() {
  const field = (n, body) => Buffer.concat([Buffer.from([(n << 3) | 2, body.length]), body]);
  const num = (n, v) => Buffer.from([n << 3, v]);
  const text = (n, s) => field(n, Buffer.from(s));
  const tensor = field(1, Buffer.concat([num(1, 1), field(2, field(1, num(1, 1)))]));
  const io = (name) => Buffer.concat([text(1, name), field(2, tensor)]);
  const node = Buffer.concat([text(1, "x"), text(2, "y"), text(4, "Identity")]);
  const graph = Buffer.concat([field(1, node), text(2, "g"), field(11, io("x")), field(12, io("y"))]);
  return [...Buffer.concat([num(1, 8), field(7, graph), field(8, num(2, 13))])];
}

(async () => {
  fs.mkdirSync(".data", { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener("securitypolicyviolation", (e) =>
        window.__csp.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber} ${e.disposition}`),
      );
    });
    const violations = () => page.evaluate(() => window.__csp);

    // ---- CSP ----
    const res = await page.goto(BASE, { waitUntil: "networkidle" });
    const h = res.headers();
    const active = ENFORCE ? h["content-security-policy"] : h["content-security-policy-report-only"];
    check(/script-src 'self' 'nonce-/.test(active ?? ""), `strona ma politykę CSP w trybie ${ENFORCE ? "blokowania" : "raportu"}`, h);
    check(h["x-frame-options"] === "DENY", "ochrona przed ramkami zawsze włączona");

    // Każdy skrypt strony musi mieć nonce, także na /login (22.12: na produkcji go brakowało).
    for (const url of ["/", "/login"]) {
      const tags = (await (await fetch(BASE + url)).text()).match(/<script[^>]*>/g) ?? [];
      check(tags.length > 0 && tags.every((t) => t.includes("nonce=")), `${url}: wszystkie skrypty z nonce`, tags.length);
    }

    await waitText(page, "Optymalizuj tytuły (AI)");
    for (const tab of TABS) {
      await page.getByText(tab, { exact: true }).first().click();
      await page.waitForTimeout(700);
    }
    check((await violations()).length === 0, "10 zakładek bez naruszeń CSP", await violations());

    const ortDir = fs.readdirSync("public/ort")[0];
    const ort = await page.evaluate(
      async ({ url, model }) => {
        const mod = await import(url);
        mod.env.wasm.numThreads = 1;
        const session = await mod.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"] });
        const out = await session.run({ x: new mod.Tensor("float32", [7], [1]) });
        return out.y.data[0];
      },
      { url: `/ort/${ortDir}/ort.webgpu.bundle.min.mjs`, model: tinyOnnx() },
    ).catch((e) => e.message);
    check(ort === 7, "silnik ONNX (08/09) liczy pod CSP", ort);

    const image = await page.evaluate(async () => {
      const blob = URL.createObjectURL(new Blob([Uint8Array.of(1)]));
      return (await fetch(blob)).ok;
    }).catch((e) => e.message);
    check(image === true, "odczyt blob: pod CSP", image);
    check((await violations()).length === 0, "silnik i blob bez naruszeń CSP", await violations());
    check(errors.length === 0, "konsola bez błędów", errors.slice(0, 5));

    // Kontrola dodatnia: obcy skrypt ma zostać zablokowany (enforce) albo tylko zgłoszony (report).
    const reported = page.waitForResponse((r) => r.url().endsWith("/api/csp-report"), { timeout: 10_000 }).catch(() => null);
    const ran = await page.evaluate(() => {
      const s = document.createElement("div");
      s.innerHTML = '<img src="data:," onerror="window.__xss=1">';
      document.body.append(s);
      return new Promise((r) => setTimeout(() => r(window.__xss === 1), 500));
    });
    check(ran === !ENFORCE, ENFORCE ? "wstrzyknięty skrypt zablokowany" : "wstrzyknięty skrypt tylko zgłoszony");
    check((await violations()).some((v) => v.startsWith("script-src-attr")), "naruszenie zauważone", await violations());
    await reported;

    // ---- Dzienny limit AI ----
    fs.writeFileSync(LEDGER, JSON.stringify({ total: 100e9, settled: 97.5e9 }));
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Ustawienia" }).first().click();
    await waitText(page, "Dzienny limit wydatków na AI");
    await waitText(page, "na dziś");
    const panel = (await bodyText(page)).replace(/\s+/g, " ");
    check(/Zostało 0,00 USD z 100,00 USD na dziś\. Wydano 97,50 USD, zarezerwowano 2,50 USD\./.test(panel), "Ustawienia: kwoty limitu", panel.slice(0, 1500));
    await page.screenshot({ path: path.join(OUT, "ustawienia.png") });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(300);
    const wide = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return [document.documentElement.scrollWidth, d.scrollWidth - d.clientWidth];
    });
    check(wide[0] <= 375 && wide[1] <= 0, "Ustawienia przy 375 px bez poziomego przewijania", wide);
    await page.screenshot({ path: path.join(OUT, "ustawienia-375.png") });
    await page.setViewportSize({ width: 1400, height: 1000 });

    // Ponowne otwarcie odświeża stan; uszkodzony licznik nie udaje pełnego limitu.
    fs.writeFileSync(LEDGER, "{");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Ustawienia" }).first().click();
    await waitText(page, "Nie udało się odczytać limitu");
    check(!(await bodyText(page)).includes("Brak klucza"), "awaria licznika nie udaje braku klucza");
    await page.keyboard.press("Escape");
    fs.writeFileSync(LEDGER, JSON.stringify({ total: 100e9, settled: 97.5e9 }));

    // 01: trzy tytuły (dwa takie same) przy wyczerpanym limicie.
    let calls = 0;
    const codes = [];
    page.on("response", async (r) => {
      if (!r.url().endsWith("/api/optimize")) return;
      calls++;
      codes.push((await r.json().catch(() => ({}))).code);
    });
    await page.locator("textarea").first().fill("Krem do rąk 100 ml\nKrem do rąk 100 ml\nSzampon 250 ml");
    await page.getByRole("button", { name: "Optymalizuj tytuły (AI)" }).click();
    await waitText(page, "Dzienny limit wydatków na AI (100 USD) jest wyczerpany");
    await page.waitForTimeout(1500);
    check(calls > 0 && calls <= 3 && codes.every((c) => c === "ai_budget_limit"), "01: odmowa bez ponawiania w kółko", { calls, codes });
    await page.screenshot({ path: path.join(OUT, "01-limit.png") });

    check(JSON.parse(fs.readFileSync(LEDGER, "utf8")).total === 100e9, "odmowy nie zmieniły licznika");
    check(errors.filter((e) => !/Content Security Policy/i.test(e)).length === 0, "konsola bez błędów po odmowach", errors);
  } finally {
    await browser.close();
    fs.rmSync(LEDGER, { force: true });
  }
  console.log(failed ? `NIEPOWODZENIA: ${failed}` : "UI S-B: WSZYSTKO OK");
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error("FAIL test przerwany —", e.message);
  process.exit(1);
});
