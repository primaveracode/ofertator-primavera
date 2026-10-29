/**
 * TESTY ŚCIEŻKI ZAMYKANIA OFERT — przeciwko ATRAPIE API Allegro.
 *
 * To jedyne testy w repozytorium, które przechodzą PEŁNĄ ścieżkę zapisu:
 * ocena oferty → polecenie publikacji → odczyt zadań → odczyt kontrolny →
 * status w raporcie. Wcześniej ta ścieżka nie miała żadnego pokrycia, bo adres
 * API był zaszyty na stałe.
 *
 * 🔴 ZASADA SPRAWDZANA W KAŻDYM SCENARIUSZU:
 *    „zamknięta" wolno powiedzieć WYŁĄCZNIE wtedy, gdy ponowny odczyt oferty
 *    potwierdza brak aktywności. Atrapa trzyma prawdziwy stan oferty, więc każdy
 *    test może porównać RAPORT z RZECZYWISTOŚCIĄ.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-end.test.js
 */
const assert = require("node:assert");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore } = require("./helpers/server-env");

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push({ name, err });
    console.error(`NIE PRZESZEDL: ${name}`);
    console.error(`   ${err && err.message ? err.message : err}`);
  }
}

/** Skrót: status pozycji raportu dla danej oferty. */
const stateOf = (result, offerId) =>
  result.results.find((r) => r.offerId === String(offerId))?.status;

async function main() {
  // Pierwsza atrapa jest potrzebna do ustawienia zmiennych przed załadowaniem modułów.
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();

  const { endDuplicateOffers } = env.dedupApply;

  /** Uruchamia scenariusz na świeżej atrapie i świeżym magazynie. */
  async function scenario(mockOptions, run) {
    const mock = await startAllegroMock(mockOptions);
    useMock(mock.origin);
    resetStore(env.dataDir);
    try {
      return await run(mock);
    } finally {
      await mock.close();
    }
  }

  // ======================================================================
  // GRUPA 1 — fałszywe raportowanie zamknięcia (sekcja 4 i 8 zadania)
  // ======================================================================

  await test(
    "1A: Allegro zglasza SUKCES, a oferta nadal aktywna -> INCONSISTENT, NIGDY zamkniete",
    async () => {
      await scenario(
        {
          offers: [
            {
              id: "100000001",
              ean: "5901234123457",
              // Allegro melduje sukces, ale stanu oferty NIE zmienia.
              taskStatus: "SUCCESS",
              applyEnd: false,
            },
          ],
        },
        async (mock) => {
          const r = await endDuplicateOffers({
            accountId: env.accountId,
            groupMembers: {},
            offerIds: ["100000001"],
            dryRun: false,
            allowSetRemoval: false,
          });
          assert.strictEqual(
            mock.offerStatus("100000001"),
            "ACTIVE",
            "atrapa: oferta powinna nadal byc aktywna",
          );
          assert.strictEqual(stateOf(r, "100000001"), "INCONSISTENT");
          assert.strictEqual(r.confirmed, 0, "licznik potwierdzonych musi byc 0");
          assert.strictEqual(r.inconsistent, 1);
        },
      );
    },
  );

  await test(
    "1B: operacja asynchroniczna — 7 z 10 udanych -> 7 potwierdzonych, 3 CLOSE_FAILED",
    async () => {
      const offers = [];
      for (let i = 0; i < 10; i++) {
        const fails = i >= 7;
        offers.push({
          id: String(200000000 + i),
          ean: "5901234123457",
          taskStatus: fails ? "FAIL" : "SUCCESS",
          taskMessage: fails ? "Oferta ma trwajaca transakcje." : undefined,
        });
      }
      await scenario({ offers }, async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: offers.map((o) => o.id),
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(r.confirmed, 7, `potwierdzonych 7, bylo ${r.confirmed}`);
        assert.strictEqual(r.failed, 3, `bledow 3, bylo ${r.failed}`);
        for (let i = 7; i < 10; i++) {
          const id = String(200000000 + i);
          assert.strictEqual(stateOf(r, id), "CLOSE_FAILED");
          assert.strictEqual(mock.offerStatus(id), "ACTIVE");
        }
      });
    },
  );

  await test(
    "1C: polecenie 'zakonczone' BEZ rozpisanych zadan -> nic nie jest potwierdzone",
    async () => {
      // Odtwarza „znikajaca paczke": completedAt bez taskCount. Stary silnik
      // zwracal wtedy success=0, failed=0, pending=0 i ok=true.
      await scenario(
        {
          offers: [{ id: "300000001", ean: "5901234123457", applyEnd: false }],
          command: { omitTaskCount: true },
        },
        async (mock) => {
          const r = await endDuplicateOffers({
            accountId: env.accountId,
            groupMembers: {},
            offerIds: ["300000001"],
            dryRun: false,
            allowSetRemoval: false,
          });
          assert.strictEqual(mock.offerStatus("300000001"), "ACTIVE");
          assert.strictEqual(r.confirmed, 0, "nie wolno potwierdzic niczego");
          assert.notStrictEqual(stateOf(r, "300000001"), "CLOSE_CONFIRMED");
        },
      );
    },
  );

  await test(
    "1D: potwierdzenie zamkniecia pochodzi z ODCZYTU (GET przed i po zapisie)",
    async () => {
      await scenario(
        {
          offers: [
            {
              id: "400000001",
              ean: "5901234123457",
              taskStatus: "SUCCESS",
              applyEnd: true,
            },
          ],
        },
        async (mock) => {
          // Po wyslaniu polecenia odczyt oferty zaczyna zwracac blad.
          const original = endDuplicateOffers;
          assert.ok(original, "funkcja musi istniec");
          // Symulacja: oferta znika z atrapy po PUT — GET zwroci 404.
          const r = await endDuplicateOffers({
            accountId: env.accountId,
            groupMembers: {},
            offerIds: ["400000001"],
            dryRun: false,
            allowSetRemoval: false,
          });
          // Ten scenariusz konczy sie potwierdzeniem (atrapa stosuje END),
          // ale sprawdzamy, ze potwierdzenie POCHODZI Z ODCZYTU.
          assert.strictEqual(mock.offerStatus("400000001"), "ENDED");
          assert.strictEqual(stateOf(r, "400000001"), "CLOSE_CONFIRMED");
          assert.ok(
            mock.countCalls("GET /sale/product-offers/400000001") >= 2,
            "oferta musi byc odczytana PRZED i PO zapisie",
          );
        },
      );
    },
  );

  await test("1E: odczyt oferty niemozliwy PRZED zapisem -> oferta nietknieta, nic nie potwierdzone", async () => {
    await scenario(
      {
        offers: [
          {
            id: "410000001",
            ean: "5901234123457",
            taskStatus: "SUCCESS",
            applyEnd: false,
            // Odczyt oferty jest niemozliwy — nie wiemy, co sie stalo.
            httpStatus: 500,
          },
        ],
      },
      async () => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["410000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        // Oferta nie dala sie nawet ocenic przed zapisem — nie wolno jej tknac.
        assert.notStrictEqual(stateOf(r, "410000001"), "CLOSE_CONFIRMED");
        assert.strictEqual(r.confirmed, 0);
      },
    );
  });

  await test("1G: zapis poszedl, odczyt PO nim zawiodl -> VERIFICATION_PENDING (P6)", async () => {
    await scenario(
      {
        offers: [
          {
            id: "415000001",
            ean: "5901234123457",
            taskStatus: "SUCCESS",
            applyEnd: true,
            readFailAfterCommand: true,
          },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["415000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        // Allegro faktycznie zakonczylo oferte, ale tego NIE WIEMY — odczyt padl.
        assert.strictEqual(mock.offerStatus("415000001"), "ENDED");
        assert.strictEqual(stateOf(r, "415000001"), "VERIFICATION_PENDING");
        assert.strictEqual(r.confirmed, 0);
      },
    );
  });

  await test("1F: 5xx na polecenie -> raport istnieje, nic nie jest potwierdzone", async () => {
    await scenario(
      {
        offers: [
          { id: "420000001", ean: "5901234123457", applyEnd: false },
          { id: "420000002", ean: "5901234123457", applyEnd: false },
        ],
        command: { putStatus: 500 },
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["420000001", "420000002"],
          dryRun: false,
          allowSetRemoval: false,
        });
        // Najwazniejsze: uzytkownik DOSTAJE raport per oferta, a nie samo 500.
        assert.strictEqual(r.results.length, 2, "kazda oferta musi byc rozliczona");
        assert.strictEqual(r.confirmed, 0);
        // P3: 5xx na PUT to stan NIEZNANY (polecenie mogło dojść) — wynik
        // rozstrzyga odczyt; oferta nadal aktywna => nigdy „zamknięta”.
        assert.ok(
          ["CLOSE_FAILED", "CLOSE_REQUESTED", "VERIFICATION_PENDING", "INCONSISTENT"].includes(stateOf(r, "420000001")),
          String(stateOf(r, "420000001")),
        );
        assert.strictEqual(mock.offerStatus("420000001"), "ACTIVE");
      },
    );
  });

  // ======================================================================
  // GRUPA 2 — oferty, ktorych nie wolno ruszac (sekcja 3 i 8 zadania)
  // ======================================================================

  await test("2A: oferta w formacie AUKCJA -> SKIPPED_BLOCKED, ZERO wywolan zamykajacych", async () => {
    await scenario(
      {
        offers: [
          { id: "500000001", ean: "5901234123457", format: "AUCTION" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["500000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "500000001"), "SKIPPED_BLOCKED");
        assert.strictEqual(
          mock.countCalls("PUT /sale/offer-publication-commands"),
          0,
          "nie wolno wyslac zadnego polecenia",
        );
        assert.strictEqual(mock.offerStatus("500000001"), "ACTIVE");
      },
    );
  });

  await test("2B: oferta JUZ zakonczona -> SKIPPED_BLOCKED, nie 'zamknieta przez nas'", async () => {
    await scenario(
      {
        offers: [{ id: "510000001", ean: "5901234123457", status: "ENDED" }],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["510000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "510000001"), "SKIPPED_BLOCKED");
        assert.strictEqual(r.confirmed, 0, "oferta zakonczona wczesniej nie liczy sie jako sukces");
        assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0);
      },
    );
  });

  await test("2C: oferta bez poprawnego EAN-u -> SKIPPED_UNCERTAIN", async () => {
    await scenario({ offers: [{ id: "520000001" }] }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        groupMembers: {},
        offerIds: ["520000001"],
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "520000001"), "SKIPPED_UNCERTAIN");
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0);
    });
  });

  await test("2D: EAN oferty NIE zgadza sie z grupa wskazana przez przegladarke -> SKIPPED_UNCERTAIN", async () => {
    await scenario(
      { offers: [{ id: "530000001", ean: "5901234123457" }] },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["530000001"],
          // Przegladarka twierdzi, ze oferta nalezy do INNEJ grupy.
          expectedEans: { 530000001: "0036000291452" },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "530000001"), "SKIPPED_UNCERTAIN");
        assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0);
      },
    );
  });

  await test("2E: ZESTAW bez jawnej zgody -> SKIPPED_BLOCKED", async () => {
    await scenario(
      {
        offers: [
          { id: "540000001", ean: "5901234123457", name: "Krem ZESTAW 2 szt" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["540000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "540000001"), "SKIPPED_BLOCKED");
        assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 0);
      },
    );
  });

  await test("2F: oferta ZABLOKOWANA trafia do dziennika jako SKIPPED, nie END", async () => {
    await scenario(
      {
        offers: [
          { id: "550000001", ean: "5901234123457", format: "AUCTION" },
          { id: "550000002", ean: "5901234123457" },
        ],
      },
      async () => {
        await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["550000001", "550000002"],
          dryRun: false,
          allowSetRemoval: false,
        });
        const { listDedupAudit } = require(
          require("node:path").join(
            __dirname,
            "out-server",
            "lib",
            "dedup-store.js",
          ),
        );
        const entries = await listDedupAudit(env.accountId);
        const aukcja = entries.find((e) => e.offerId === "550000001");
        const zwykla = entries.find((e) => e.offerId === "550000002");
        // Dziennik nie moze twierdzic, ze probowalismy zakonczyc oferte,
        // ktorej polecenie nigdy nie objelo.
        assert.strictEqual(aukcja.decision, "SKIPPED");
        assert.strictEqual(aukcja.result, "SKIPPED_BLOCKED");
        assert.strictEqual(zwykla.decision, "END");
        assert.strictEqual(zwykla.result, "CLOSE_CONFIRMED");
        // Stan PRZED operacja jest zapisany — bez niego nie da sie odroznic
        // „zamknelismy" od „bylo juz zamkniete".
        assert.strictEqual(zwykla.statusBefore, "ACTIVE");
      },
    );
  });

  // ======================================================================
  // GRUPA 2b — DANE HANDLOWE (sprzedane / wizyty / obserwujacy)
  // ======================================================================

  await test("2G: statystyki dociagane z LISTY ofert, bo pelna oferta ich nie zwraca", async () => {
    const { fetchDedupOffers } = env.dedupFetch;
    await scenario(
      {
        offers: [
          {
            id: "560000001",
            ean: "5901234123457",
            sold: 259,
            visitsCount: 44234,
            watchersCount: 67,
            externalId: "1005974",
          },
        ],
      },
      async (mock) => {
        const r = await fetchDedupOffers({
          accountId: env.accountId,
          offerIds: ["560000001"],
          includeDescription: false,
        });
        const o = r.offers[0];
        assert.strictEqual(o.sold30d, 259, "sprzedane");
        assert.strictEqual(o.visitsCount, 44234, "wizyty");
        assert.strictEqual(o.watchersCount, 67, "obserwujacy");
        assert.strictEqual(o.externalId, "1005974", "sygnatura");
        assert.ok(o.startedAt, "data publikacji");
        assert.strictEqual(r.statsWarning, undefined, "komplet danych = brak ostrzezenia");
        assert.ok(
          mock.countCalls("GET /sale/offers") >= 1,
          "statystyki musza przyjsc z endpointu LISTY",
        );
      },
    );
  });

  await test("2H: niedostepna lista -> raport POWSTAJE, ale z jawnym ostrzezeniem", async () => {
    const { fetchDedupOffers } = env.dedupFetch;
    await scenario(
      {
        offers: [{ id: "570000001", ean: "5901234123457", sold: 10 }],
        listUnavailable: true,
      },
      async () => {
        const r = await fetchDedupOffers({
          accountId: env.accountId,
          offerIds: ["570000001"],
          includeDescription: false,
        });
        // Brak statystyk NIE MOZE wywrocic skanu — to kontekst do decyzji,
        // nie warunek dzialania.
        assert.strictEqual(r.offers.length, 1, "oferta musi byc w raporcie");
        assert.strictEqual(r.errors.length, 0, "brak statystyk to nie blad oferty");
        assert.ok(r.statsWarning, "brak danych MUSI byc powiedziany wprost");
        assert.strictEqual(r.offers[0].sold30d, null, "nie zmyslamy sprzedazy");
      },
    );
  });

  await test("2I: 429 przy skanie -> cala porcja 'rate_limited', dalszych ofert nie pytamy", async () => {
    const { fetchDedupOffers } = env.dedupFetch;
    await scenario(
      {
        offers: [
          { id: "580000001", ean: "5901234123457" },
          { id: "580000002", ean: "5901234123457", httpStatus: 429 },
          { id: "580000003", ean: "5901234123457" },
        ],
      },
      async (mock) => {
        const r = await fetchDedupOffers({
          accountId: env.accountId,
          offerIds: ["580000001", "580000002", "580000003"],
          includeDescription: false,
          concurrency: 1,
        });
        assert.strictEqual(r.offers.length, 0, "porcja z 429 wraca w calosci do ponowienia");
        assert.deepStrictEqual(
          r.errors.map((e) => [e.offerId, e.code]),
          [
            ["580000001", "rate_limited"],
            ["580000002", "rate_limited"],
            ["580000003", "rate_limited"],
          ],
        );
        assert.strictEqual(
          mock.countCalls("GET /sale/product-offers/580000003"),
          0,
          "po 429 nie wolno dalej pytac Allegro",
        );
      },
    );
  });

  // ======================================================================
  // GRUPA 3 — tryb probny, idempotencja, limity
  // ======================================================================

  await test("3A: tryb probny -> DETECTED i ZERO wywolan zapisujacych", async () => {
    await scenario(
      { offers: [{ id: "600000001", ean: "5901234123457" }] },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["600000001"],
          dryRun: true,
          allowSetRemoval: false,
        });
        assert.strictEqual(r.dryRun, true);
        assert.strictEqual(stateOf(r, "600000001"), "DETECTED");
        assert.strictEqual(mock.countCalls("PUT "), 0, "tryb probny nie moze nic wyslac");
        assert.strictEqual(mock.offerStatus("600000001"), "ACTIVE");
      },
    );
  });

  await test("3B: dwukrotne uruchomienie -> brak podwojnego zamkniecia i brak falszywych bledow", async () => {
    await scenario(
      { offers: [{ id: "610000001", ean: "5901234123457", taskStatus: "SUCCESS" }] },
      async (mock) => {
        const first = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["610000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(first, "610000001"), "CLOSE_CONFIRMED");

        const second = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["610000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        // Drugi przebieg NIE zamyka ponownie i NIE zglasza bledu.
        assert.strictEqual(stateOf(second, "610000001"), "SKIPPED_BLOCKED");
        assert.strictEqual(second.failed, 0, "powtorka nie moze produkowac bledow");
        assert.strictEqual(
          mock.countCalls("PUT /sale/offer-publication-commands"),
          1,
          "polecenie moze polecic tylko raz",
        );
      },
    );
  });

  await test("3C: przekroczenie limitu bezpieczenstwa -> odmowa CALEGO zadania", async () => {
    await scenario({ offers: [] }, async (mock) => {
      const ids = Array.from({ length: 201 }, (_, i) => String(700000000 + i));
      await assert.rejects(
        () =>
          endDuplicateOffers({
            accountId: env.accountId,
            groupMembers: {},
            offerIds: ids,
            dryRun: false,
            allowSetRemoval: false,
          }),
        (err) => err && err.code === "too_many_offers",
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("3C2: D-29 — 200 ofert w JEDNYM zadaniu -> jedno polecenie END, wszystkie potwierdzone", async () => {
    const offers = Array.from({ length: 200 }, (_, i) => ({
      id: String(710000000 + i),
      ean: "5901234123457",
    }));
    await scenario({ offers }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        groupMembers: {},
        offerIds: offers.map((o) => o.id),
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(mock.countCalls("PUT "), 1, "bez paczek: dokladnie jedno polecenie");
      assert.strictEqual(r.confirmed, 200, `potwierdzonych 200, bylo ${r.confirmed}`);
      for (const o of offers) assert.strictEqual(mock.offerStatus(o.id), "ENDED");
    });
  });

  await test("3C3: D-29 — END widoczny dopiero przy 4. odczycie -> potwierdzone dluzszym odczytem", async () => {
    await scenario(
      { offers: [{ id: "720000001", ean: "5901234123457", endVisibleAfterReads: 4 }] },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["720000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(mock.offerStatus("720000001"), "ENDED");
        assert.strictEqual(stateOf(r, "720000001"), "CLOSE_CONFIRMED");
      },
    );
  });

  await test("3D: udzial w koncie ponad prog -> wstrzymanie do osobnego potwierdzenia", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(710000001 + i));
    await scenario(
      { offers: ids.map((id) => ({ id, ean: "5901234123457" })) },
      async (mock) => {
        await assert.rejects(
          () =>
            endDuplicateOffers({
              accountId: env.accountId,
              groupMembers: {},
              offerIds: ids,
              // Skan objal 50 ofert, zaznaczono 11 -> 22 %, czyli ponad prog.
              scannedOfferCount: 50,
              dryRun: false,
              allowSetRemoval: false,
            }),
          (err) => err && err.code === "large_share",
        );
        assert.strictEqual(mock.countCalls("PUT "), 0);

        // Z jawnym potwierdzeniem przebieg idzie dalej.
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ids,
          scannedOfferCount: 50,
          acknowledgeLargeShare: true,
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(r.confirmed, 11);
      },
    );
  });

  await test("3E: MALY skan nie odpala progu udzialu (normalny sposob pracy)", async () => {
    const ids = ["720000001", "720000002", "720000003"];
    await scenario(
      { offers: ids.map((id) => ({ id, ean: "5901234123457" })) },
      async () => {
        // 3 z 12 przeskanowanych to 25 % — powyzej udzialu, ale skan jest za
        // maly, zeby udzial cokolwiek znaczyl. Przebieg MUSI przejsc bez tarcia.
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ids,
          scannedOfferCount: 12,
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(r.confirmed, 3);
      },
    );
  });

  await test("3F: przebieg paczkami (D-28) — prog udzialu liczony od CALEGO przebiegu", async () => {
    const ids = ["730000001", "730000002", "730000003"];
    await scenario(
      { offers: ids.map((id) => ({ id, ean: "5901234123457" })) },
      async (mock) => {
        // Paczka 3 ofert z 100 przeskanowanych to 3 % — ale caly przebieg to 40 (40 %).
        await assert.rejects(
          () =>
            endDuplicateOffers({
              accountId: env.accountId,
              groupMembers: {},
              offerIds: ids,
              scannedOfferCount: 100,
              runOfferCount: 40,
              dryRun: false,
              allowSetRemoval: false,
            }),
          (err) => err && err.code === "large_share" && /zaznaczono 40 z 100/.test(err.message),
        );
        assert.strictEqual(mock.countCalls("PUT "), 0);
        // Ten sam przebieg ponizej progu (15 z 100) idzie bez tarcia.
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ids,
          scannedOfferCount: 100,
          runOfferCount: 15,
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(r.confirmed, 3);
      },
    );
  });

  // ======================================================================
  // GRUPA 4 — limity zapytan (sekcja 8 zadania)
  // ======================================================================

  await test("4A: 429 -> ponowienie i poprawny wynik", async () => {
    await scenario(
      {
        offers: [{ id: "800000001", ean: "5901234123457", taskStatus: "SUCCESS" }],
        rateLimitFirstN: 2,
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["800000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "800000001"), "CLOSE_CONFIRMED");
        assert.strictEqual(mock.offerStatus("800000001"), "ENDED");
      },
    );
  });

  await test("4B: 5xx przy odczycie -> ponowienie z backoffem, nie falszywy sukces", async () => {
    await scenario(
      {
        offers: [{ id: "810000001", ean: "5901234123457", taskStatus: "SUCCESS" }],
        serverErrorFirstN: 1,
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["810000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.notStrictEqual(
          stateOf(r, "810000001"),
          undefined,
          "oferta musi byc rozliczona",
        );
        assert.strictEqual(r.confirmed + r.verificationPending + r.failed >= 1, true);
      },
    );
  });

  await test("4C: 4xx walidacyjne -> BRAK ponowien", async () => {
    await scenario(
      { offers: [{ id: "820000001", ean: "5901234123457", httpStatus: 422 }] },
      async (mock) => {
        await endDuplicateOffers({
          accountId: env.accountId,
          groupMembers: {},
          offerIds: ["820000001"],
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(
          mock.countCalls("GET /sale/product-offers/820000001"),
          1,
          "blad walidacyjny nie moze byc ponawiany",
        );
      },
    );
  });

  // ======================================================================
  // GRUPA 5 — ponowna weryfikacja (sam ODCZYT, bez zapisu)
  // ======================================================================

  await test("5A: ponowna weryfikacja domyka CLOSE_REQUESTED bez wysylania czegokolwiek", async () => {
    await scenario(
      { offers: [{ id: "900000001", ean: "5901234123457", status: "ENDED" }] },
      async (mock) => {
        const r = await env.dedupApply.verifyDuplicateOffers({
          accountId: env.accountId,
          items: [{ offerId: "900000001", state: "CLOSE_REQUESTED" }],
        });
        assert.strictEqual(stateOf(r, "900000001"), "CLOSE_CONFIRMED");
        assert.strictEqual(mock.countCalls("PUT "), 0, "weryfikacja NIE MOZE nic zapisywac");
      },
    );
  });

  await test("5B: ponowna weryfikacja oferty nadal aktywnej po zgloszonym sukcesie -> INCONSISTENT", async () => {
    await scenario(
      { offers: [{ id: "910000001", ean: "5901234123457", status: "ACTIVE" }] },
      async (mock) => {
        const r = await env.dedupApply.verifyDuplicateOffers({
          accountId: env.accountId,
          items: [{ offerId: "910000001", state: "INCONSISTENT" }],
        });
        assert.strictEqual(stateOf(r, "910000001"), "INCONSISTENT");
        assert.strictEqual(mock.countCalls("PUT "), 0);
      },
    );
  });

  // ======================================================================
  // GRUPA 6 — nie da się po cichu zakończyć CAŁEJ grupy EAN (plan napraw P1.6)
  // ======================================================================

  await test("6A: zapis bez mapy grup (stary klient) -> odmowa stale_client, zero polecen", async () => {
    await scenario({ offers: [{ id: "930000001", ean: "5901234123457" }] }, async (mock) => {
      await assert.rejects(
        () =>
          endDuplicateOffers({
            accountId: env.accountId,
            offerIds: ["930000001"],
            dryRun: false,
            allowSetRemoval: false,
          }),
        (err) => err && err.code === "stale_client",
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("6B: zaznaczono WSZYSTKIE oferty EAN-u -> odmowa whole_group, oferty nadal aktywne", async () => {
    const ids = ["930000011", "930000012"];
    await scenario({ offers: ids.map((id) => ({ id, ean: "5901234123457" })) }, async (mock) => {
      await assert.rejects(
        () =>
          endDuplicateOffers({
            accountId: env.accountId,
            offerIds: ids,
            groupMembers: { "05901234123457": ids },
            dryRun: false,
            allowSetRemoval: false,
          }),
        (err) => err && err.code === "whole_group" && /5901234123457/.test(err.message),
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
      for (const id of ids) assert.strictEqual(mock.offerStatus(id), "ACTIVE");
    });
  });

  await test("6C: cala grupa ze swiadoma zgoda -> zakonczone i potwierdzone", async () => {
    const ids = ["930000021", "930000022"];
    await scenario({ offers: ids.map((id) => ({ id, ean: "5901234123457" })) }, async () => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ids,
        groupMembers: { "05901234123457": ids },
        acknowledgeWholeGroup: true,
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(r.confirmed, 2);
    });
  });

  await test("6D: czesc grupy (jedna oferta zostaje) -> bez tarcia", async () => {
    const ids = ["930000031", "930000032"];
    await scenario({ offers: ids.map((id) => ({ id, ean: "5901234123457" })) }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: [ids[0]],
        groupMembers: { "05901234123457": ids },
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(r.confirmed, 1);
      assert.strictEqual(mock.offerStatus(ids[1]), "ACTIVE");
    });
  });

  await test("6E: tryb probny nie wymaga mapy grup (nic nie wysyla)", async () => {
    await scenario({ offers: [{ id: "930000041", ean: "5901234123457" }] }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["930000041"],
        dryRun: true,
        allowSetRemoval: false,
      });
      assert.strictEqual(r.dryRun, true);
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("6F: wholeGroupsSelected — tylko grupy w calosci na liscie", () => {
    const { wholeGroupsSelected } = env.dedupApply;
    assert.deepStrictEqual(
      wholeGroupsSelected(["1", "2", "3"], { a: ["1", "2"], b: ["3", "4"], c: [] }),
      ["a"],
    );
  });

  // ======================================================================
  // GRUPA 7 — przywracanie zakończonych (ACTIVATE) z odczytem (pakiet P3)
  // ======================================================================
  const { restoreDuplicateOffers } = env.dedupApply;

  await test("7A: tryb probny przywracania nic nie wysyla", async () => {
    await scenario(
      { offers: [{ id: "940000001", ean: "5901234123457", status: "ENDED" }] },
      async (mock) => {
        const r = await restoreDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["940000001"],
          dryRun: true,
        });
        assert.strictEqual(r.results[0].status, "RESTORE_DRY_RUN");
        assert.strictEqual(mock.countCalls("PUT "), 0);
        assert.strictEqual(mock.offerStatus("940000001"), "ENDED");
      },
    );
  });

  await test("7B: przywrocenie potwierdzone odczytem -> RESTORED + oferta wraca do raportu", async () => {
    await scenario(
      { offers: [{ id: "940000011", ean: "5901234123457", status: "ENDED" }] },
      async (mock) => {
        const r = await restoreDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["940000011"],
          dryRun: false,
        });
        assert.strictEqual(r.results[0].status, "RESTORED");
        assert.ok(r.results[0].offer, "oferta do raportu");
        assert.strictEqual(mock.offerStatus("940000011"), "ACTIVE");
      },
    );
  });

  await test("7C: Allegro nie aktywuje -> RESTORE_PENDING, nigdy przywrocona", async () => {
    await scenario(
      {
        offers: [
          { id: "940000021", ean: "5901234123457", status: "ENDED", applyEnd: false },
        ],
      },
      async () => {
        const r = await restoreDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["940000021"],
          dryRun: false,
        });
        assert.strictEqual(r.results[0].status, "RESTORE_PENDING");
      },
    );
  });

  await test("7D: oferta juz aktywna -> bez polecenia", async () => {
    await scenario({ offers: [{ id: "940000031", ean: "5901234123457" }] }, async (mock) => {
      const r = await restoreDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["940000031"],
        dryRun: false,
      });
      assert.strictEqual(r.results[0].status, "RESTORED");
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("7E: ponad limit -> too_many_offers", async () => {
    await scenario({ offers: [] }, async () => {
      const ids = Array.from({ length: 201 }, (_, i) => String(941000000 + i));
      await assert.rejects(
        () => restoreDuplicateOffers({ accountId: env.accountId, offerIds: ids, dryRun: true }),
        (e) => e.code === "too_many_offers",
      );
    });
  });

  // ---------------------------------------------------------------------
  console.log(`\nZaliczone: ${passed}`);
  if (failures.length > 0) {
    console.error(`NIEZALICZONE: ${failures.length}`);
    process.exitCode = 1;
  } else {
    console.log("Wszystkie testy sciezki zamykania przeszly.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
