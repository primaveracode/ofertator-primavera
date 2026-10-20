/**
 * KOPIOWANIE OFERT — `copyOffers` przeciwko atrapie API Allegro z dwoma kontami
 * (plan napraw P1.9, audyt A10 + B 01–03).
 *
 * Pilnuje, że:
 *  - tryb próbny NIC nie wgrywa na konto docelowe (wcześniej przeładowywał zdjęcia),
 *  - wyjątek przy dobijaniu aktywacji nie gubi numerów UTWORZONYCH ofert,
 *  - brak statusu nowej oferty to „nieznany", nie domniemane „ACTIVE",
 *  - nieudany odczyt ustawień konta docelowego nie udaje „konto nie ma cennika"
 *    i nie podsuwa reguły „jedyne na koncie" z niepełnej listy.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/copy-offers.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore } = require("./helpers/server-env");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

const TA = "token-a";
const TB = "token-b";
const SRC = "40000000001";
const IMG = (n) => `https://a.allegroimg.com/original/src/${n}.jpg`;

const settings = (prefix) => ({
  shippingRates: [{ id: `${prefix}-sr`, name: "Cennik standard" }],
  returnPolicies: [{ id: `${prefix}-rp`, name: "Zwroty 14 dni" }],
  warranties: [],
  impliedWarranties: [{ id: `${prefix}-iw`, name: "Rękojmia" }],
});

const FIELDS = {
  images: true,
  description: true,
  parameters: true,
  price: true,
  quantity: true,
  delivery: true,
  returns: true,
  warranty: false,
};

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const writeAccounts = () =>
    fs.writeFileSync(
      path.join(env.dataDir, ".data", "allegro-accounts.json"),
      JSON.stringify({
        accounts: [
          { id: "konto-testowe", label: "Konto A", env: "sandbox", accessToken: TA, refreshToken: "r", expiresAt: 99999999999999 },
          { id: "konto-b", label: "Konto B", env: "sandbox", accessToken: TB, refreshToken: "r", expiresAt: 99999999999999 },
        ],
        activeId: "konto-testowe",
      }),
    );
  const { copyOffers } = env.allegro;

  const quiet = () => {
    const keep = { error: console.error, warn: console.warn };
    console.error = () => {};
    console.warn = () => {};
    return () => {
      console.error = keep.error;
      console.warn = keep.warn;
    };
  };

  async function scenario(options, fn) {
    resetStore(env.dataDir);
    writeAccounts();
    const mock = await startAllegroMock({
      offers: [
        {
          id: SRC,
          token: TA,
          name: "Perfumy testowe 50 ml",
          images: [IMG(1), IMG(2)],
          description: {
            sections: [
              { items: [{ type: "TEXT", content: "<p>Opis</p>" }] },
              { items: [{ type: "IMAGE", url: IMG(3) }] },
            ],
          },
        },
      ],
      accountSettings: { [TA]: settings("a"), [TB]: settings("b") },
      ...options,
    });
    useMock(mock.origin);
    const loud = quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      await mock.close();
    }
  }

  const copy = (dryRun, publish = true) =>
    copyOffers({
      offerIds: [SRC],
      sourceAccountId: "konto-testowe",
      targetAccountId: "konto-b",
      publish,
      fields: FIELDS,
      dryRun,
    });

  await test("tryb próbny: zero wgranych zdjęć i zero utworzonych ofert", () =>
    scenario({}, async (mock) => {
      const { results } = await copy(true);
      assert.strictEqual(results[0].status, "dry-run");
      assert.strictEqual(mock.countCalls("POST /sale/images"), 0);
      assert.strictEqual(mock.createdOffers().length, 0);
      assert.ok(results[0].copied.some((c) => /2 do wgrania/.test(c)), results[0].copied.join(" | "));
      assert.ok(results[0].copied.some((c) => /opis \(1 zdjęć do wgrania\)/.test(c)), results[0].copied.join(" | "));
    }));

  await test("realne kopiowanie: zdjęcia wgrane na konto docelowe, oferta aktywowana", () =>
    scenario({}, async (mock) => {
      const { results } = await copy(false);
      const r = results[0];
      assert.strictEqual(r.ok, true, r.message);
      assert.ok(r.newOfferId);
      assert.strictEqual(r.status, "ACTIVE");
      assert.strictEqual(mock.countCalls("POST /sale/images"), 3);
      assert.strictEqual(mock.createdOffers()[0].token, TB);
    }));

  await test("wyjątek przy aktywacji → oferta UTWORZONA zostaje w raporcie z numerem, bez 500", () =>
    scenario({ activateThrows: true }, async (mock) => {
      const { results } = await copy(false);
      const r = results[0];
      assert.strictEqual(r.ok, true);
      assert.ok(r.newOfferId, "numer nowej oferty musi zostać w raporcie");
      assert.strictEqual(r.status, "INACTIVE");
      assert.ok(r.warnings.some((w) => /UTWORZONA, ale aktywacja się nie powiodła|Nie udało się aktywować oferty/.test(w)), r.warnings.join(" | "));
      assert.strictEqual(mock.createdOffers().length, 1);
    }));

  await test("Allegro nie podało statusu nowej oferty → „UNKNOWN”, nie „ACTIVE”", () =>
    scenario({ createdStatus: null }, async () => {
      const { results } = await copy(false, false);
      assert.strictEqual(results[0].status, "UNKNOWN");
      assert.ok(results[0].warnings.some((w) => /nie podało statusu/.test(w)));
    }));

  await test("nieudany odczyt cenników konta docelowego → „nie udało się pobrać”, nie „konto nie ma”", () =>
    scenario({ settingsFail: ["shipping-rates"] }, async () => {
      const { results, resolved } = await copy(true);
      assert.match(resolved.shippingRates.detail, /nie udało się pobrać listy/);
      assert.ok(!resolved.shippingRates.id);
      assert.ok(results[0].skipped.some((s) => /nie udało się pobrać listy/.test(s)));
    }));

  await test("aktywacja dostaje pozostały budżet czasu, nie stałe 90 s (P3b)", () => {
    const { activationPollBudgetMs } = env.allegro;
    // Bez budżetu — zwykłe czekanie.
    assert.strictEqual(activationPollBudgetMs(Number.POSITIVE_INFINITY), undefined);
    // Dużo czasu → sufit 90 s.
    assert.strictEqual(activationPollBudgetMs(200_000), 90_000);
    // Budżet prawie wyczerpany → reszta + zapas 25 s (mieści się pod maxDuration).
    assert.strictEqual(activationPollBudgetMs(10_000), 35_000);
    // Budżet przekroczony → minimum 5 s, nie zero (polecenie i tak trzeba rozliczyć).
    assert.strictEqual(activationPollBudgetMs(-60_000), 5_000);
  });

  console.log(`\ncopy-offers: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
