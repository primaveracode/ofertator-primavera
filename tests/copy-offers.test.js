/**
 * KOPIOWANIE OFERT — `copyOffers` przeciwko atrapie API Allegro z dwoma kontami
 * (plan napraw P1.9, audyt A10 + B 01–03).
 *
 * Pilnuje, że:
 *  - tryb próbny NIC nie wgrywa na konto docelowe (wcześniej przeładowywał zdjęcia),
 *  - wyjątek przy dobijaniu aktywacji nie gubi numerów UTWORZONYCH ofert,
 *  - brak statusu nowej oferty to „nieznany", nie domniemane „ACTIVE",
 *  - nieudany odczyt ustawień konta docelowego nie udaje „konto nie ma cennika"
 *    i nie podsuwa reguły „jedyne na koncie" z niepełnej listy,
 *  - 5xx / zerwane połączenie przy tworzeniu oferty to „stan nieznany” (audyt 10.11, H1),
 *    a dziennik kopii zapisuje się po każdej utworzonej ofercie (H2).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/copy-offers.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore, OUT_DIR } = require("./helpers/server-env");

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

  const copy = (dryRun, publish = true, extra = {}) =>
    copyOffers({
      offerIds: [SRC],
      sourceAccountId: "konto-testowe",
      targetAccountId: "konto-b",
      publish,
      fields: FIELDS,
      dryRun,
      ...extra,
    });
  const journal = require(path.join(OUT_DIR, "lib", "copy-journal.js"));
  const copyRoute = require(path.join(OUT_DIR, "app", "api", "allegro", "copy", "route.js"));
  const NEW_ID = "90000000001";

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

  // ---------- audyt 10.11, pakiet C ----------

  await test("H1: 503 przy tworzeniu (oferta NIE powstała) → „uncertain”, nie „error”; jeden POST", () =>
    scenario({ createScript: ["503"] }, async (mock) => {
      const seen = [];
      const { results } = await copy(false, true, { onCreated: (c) => seen.push(c) });
      const r = results[0];
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.status, "uncertain", r.message);
      assert.match(r.message, /NIE WIADOMO, czy oferta powstała/);
      assert.match(r.message, /HTTP 503/);
      assert.match(r.message, /nie znalazł/);
      assert.strictEqual(r.possibleOfferIds, undefined);
      assert.strictEqual(r.newOfferId, undefined);
      assert.strictEqual(mock.countCalls("POST /sale/product-offers"), 1, "zapisu nie wolno ponawiać");
      assert.strictEqual(mock.createdOffers().length, 0);
      assert.strictEqual(seen.length, 0, "dziennik tylko dla ofert z numerem");
    }));

  await test("H1: 503, ale oferta POWSTAŁA → „uncertain” + numer z odczytu kontrolnego konta docelowego", () =>
    scenario({ createScript: ["503-applied"] }, async (mock) => {
      const { results } = await copy(false);
      const r = results[0];
      assert.strictEqual(r.status, "uncertain", r.message);
      assert.strictEqual(r.ok, false);
      assert.deepStrictEqual(r.possibleOfferIds, [NEW_ID]);
      assert.ok(r.message.includes(NEW_ID), r.message);
      assert.match(r.message, /NIE ponawiaj/);
      assert.strictEqual(mock.createdOffers().length, 1);
      assert.strictEqual(mock.countCalls("POST /sale/product-offers"), 1);
      // Odczyt kontrolny szuka na koncie DOCELOWYM — oferta źródłowa o tej samej nazwie się nie liczy.
      assert.ok(!r.possibleOfferIds.includes(SRC));
    }));

  await test("H1: zerwane połączenie po utworzeniu oferty → „uncertain”, nie „Nieoczekiwany błąd”", () =>
    scenario({ createScript: ["drop-applied"] }, async (mock) => {
      const { results } = await copy(false);
      const r = results[0];
      assert.strictEqual(r.status, "uncertain", r.message);
      assert.match(r.message, /brak odpowiedzi Allegro/);
      assert.deepStrictEqual(r.possibleOfferIds, [NEW_ID]);
      assert.strictEqual(mock.countCalls("POST /sale/product-offers"), 1);
    }));

  await test("H1: odmowa 4xx zostaje zwykłym błędem (do „Ponów tylko nieudane”)", () =>
    scenario({ createScript: ["422"] }, async (mock) => {
      const { results } = await copy(false);
      assert.strictEqual(results[0].status, "error");
      assert.strictEqual(results[0].ok, false);
      assert.match(results[0].message, /Brak wymaganego parametru/);
      assert.strictEqual(mock.createdOffers().length, 0);
    }));

  await test("H2: `onCreated` woła się od razu po utworzeniu oferty, nie w trybie próbnym", () =>
    scenario({}, async () => {
      const seen = [];
      await copy(true, true, { onCreated: (c) => seen.push(c) });
      assert.strictEqual(seen.length, 0, "tryb próbny nic nie tworzy");
      const { results } = await copy(false, true, {
        onCreated: (c) => {
          seen.push(c);
          throw new Error("błąd dziennika nie może zgubić numeru oferty");
        },
      });
      assert.deepStrictEqual(seen, [{ sourceOfferId: SRC, newOfferId: results[0].newOfferId }]);
      assert.strictEqual(results[0].ok, true);
    }));

  await test("H2: trasa kopiowania zapisuje dziennik i podaje wynik w `journal`", () =>
    scenario({}, async () => {
      const res = await copyRoute.POST(
        new Request("http://localhost/api/allegro/copy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ offerIds: [SRC], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", publish: false, fields: FIELDS, dryRun: false }),
        }),
      );
      const body = await res.json();
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(body.journal, { saved: 1, missing: 0 });
      assert.ok((await journal.readCopyJournalIds()).has(body.results[0].newOfferId));
    }));

  // T1 (audyt 10.12, partia 5): domyślny tryb próbny i pułap TRASY kopiowania — wcześniej bez testu wywołania.
  const copyCall = (body) =>
    copyRoute.POST(
      new Request("http://localhost/api/allegro/copy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ offerIds: [SRC], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", publish: false, fields: FIELDS, ...body }),
      }),
    );
  const writesOf = (mock) => mock.calls.filter((c) => c.method !== "GET");
  await test("T1 kontrola: dryRun:false → kopia utworzona (dane dochodzą do zapisu)", () =>
    scenario({}, async (mock) => {
      const res = await copyCall({ dryRun: false });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(mock.createdOffers().length, 1);
    }));
  for (const [label, v] of [["brak pola", undefined], ["null", null], [false, "false"], ["0", 0], [true, "true"], ["true", true]]) {
    await test(`T1: /api/allegro/copy dryRun=${label} → zero zapisów`, () =>
      scenario({}, async (mock) => {
        const body = v === undefined ? {} : { dryRun: v };
        const res = await copyCall(body);
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(writesOf(mock), [], JSON.stringify(writesOf(mock)));
      }));
  }
  await test("T1: /api/allegro/copy pułap — 21 ofert → 400 too_many_offers, zero żądań do Allegro", () =>
    scenario({}, async (mock) => {
      const ids = Array.from({ length: 21 }, (_, i) => String(40000000100 + i));
      const res = await copyCall({ offerIds: ids, dryRun: false });
      const body = await res.json();
      assert.strictEqual(res.status, 400);
      assert.strictEqual(body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  for (const v of ["false", "true", 1, "tak"]) {
    await test(`W7 (audyt 10.12): publish=${JSON.stringify(v)} (nie wartość logiczna) → kopia NIE jest publikowana`, () =>
      scenario({}, async (mock) => {
        const res = await copyRoute.POST(
          new Request("http://localhost/api/allegro/copy", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ offerIds: [SRC], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", publish: v, fields: FIELDS, dryRun: false }),
          }),
        );
        assert.strictEqual(res.status, 200);
        assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0, "polecenie aktywacji wysłane");
        assert.notStrictEqual(mock.createdOffers()[0]?.payload?.publication?.status, "ACTIVE");
      }));
  }

  await test("H2: trasa w trybie próbnym i przy „uncertain” nie dopisuje nic do dziennika", () =>
    scenario({ createScript: ["503-applied"] }, async () => {
      const call = (dryRun) =>
        copyRoute.POST(
          new Request("http://localhost/api/allegro/copy", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ offerIds: [SRC], sourceAccountId: "konto-testowe", targetAccountId: "konto-b", publish: false, fields: FIELDS, dryRun }),
          }),
        ).then((r) => r.json());
      assert.deepStrictEqual((await call(true)).journal, { saved: 0, missing: 0 });
      const real = await call(false);
      assert.strictEqual(real.results[0].status, "uncertain");
      assert.deepStrictEqual(real.journal, { saved: 0, missing: 0 });
      assert.strictEqual((await journal.readCopyJournalIds()).size, 0);
    }));

  await test("H2: pisarz dziennika zapisuje po każdej ofercie; nieudany zapis wraca do kolejki", () =>
    scenario({}, async () => {
      const file = path.join(env.dataDir, ".data", "copy-journal.json");
      const w = journal.createCopyJournalWriter({ sourceAccountId: "konto-testowe", targetAccountId: "konto-b" });
      w.add("91", "1");
      // Bez `finish()` — wpis ma być na dysku, zanim paczka się skończy.
      for (let i = 0; i < 50 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok((await journal.readCopyJournalIds()).has("91"), "wpis zapisany przed końcem paczki");

      // Magazyn chwilowo nie przyjmuje zapisu (plik dziennika zastąpiony katalogiem).
      fs.rmSync(file);
      fs.mkdirSync(file);
      w.add("92", "2");
      assert.deepStrictEqual(await w.finish(), { saved: 1, missing: 1 });
      // Magazyn wraca — zaległy wpis leci razem z następnym.
      fs.rmdirSync(file);
      w.add("93", "3");
      assert.deepStrictEqual(await w.finish(), { saved: 3, missing: 0 });
      const ids = await journal.readCopyJournalIds();
      assert.ok(ids.has("92") && ids.has("93"), [...ids].join(","));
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
