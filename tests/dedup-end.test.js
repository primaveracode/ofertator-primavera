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

  /*
   * D-32 (23.11.2026): każda zamykana oferta musi mieć w żądaniu grupę z AKTYWNĄ ofertą
   * zostającą tego samego produktu (serwer porównuje je na świeżych danych). Scenariusze
   * mechaniki END (`groupMembers: {}`) dostają taką ofertę automatycznie — atrapa ma ją
   * zawsze (`SURVIVOR_ID`, ten sam EAN), a mapa grup dołącza ją do zamykanych.
   */
  const SURVIVOR_ID = "999999901";
  const endRaw = env.dedupApply.endDuplicateOffers;
  const endDuplicateOffers = (opts) =>
    opts.groupMembers && Object.keys(opts.groupMembers).length === 0
      ? endRaw({ ...opts, groupMembers: { auto: [...opts.offerIds.map(String), SURVIVOR_ID] } })
      : endRaw(opts);

  /** Uruchamia scenariusz na świeżej atrapie i świeżym magazynie. */
  async function scenario(mockOptions, run) {
    const offers = mockOptions.offers ?? [];
    const withSurvivor = offers.some((o) => o.id === SURVIVOR_ID)
      ? mockOptions
      : { ...mockOptions, offers: [...offers, { id: SURVIVOR_ID, ean: "5901234123457" }] };
    const mock = await startAllegroMock(withSurvivor);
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
        acknowledgedWholeIds: ids,
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(r.confirmed, 2);
    });
  });

  await test("6C2: audyt 07.12 — sama flaga zgody bez listy ofert (stary klient) -> stale_client, zero polecen", async () => {
    const ids = ["930000051", "930000052"];
    await scenario({ offers: ids.map((id) => ({ id, ean: "5901234123457" })) }, async (mock) => {
      await assert.rejects(
        () =>
          endDuplicateOffers({
            accountId: env.accountId,
            offerIds: ids,
            groupMembers: { "05901234123457": ids },
            acknowledgeWholeGroup: true,
            dryRun: false,
            allowSetRemoval: false,
          }),
        (err) => err && err.code === "stale_client",
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("6C3: audyt 07.12 — zgoda nie obejmuje calej grupy (brak jednej oferty na liscie) -> whole_group", async () => {
    const ids = ["930000061", "930000062"];
    await scenario({ offers: ids.map((id) => ({ id, ean: "5901234123457" })) }, async (mock) => {
      await assert.rejects(
        () =>
          endDuplicateOffers({
            accountId: env.accountId,
            offerIds: ids,
            groupMembers: { "05901234123457": ids },
            acknowledgeWholeGroup: true,
            acknowledgedWholeIds: [ids[0]],
            dryRun: false,
            allowSetRemoval: false,
          }),
        (err) => err && err.code === "whole_group",
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
      for (const id of ids) assert.strictEqual(mock.offerStatus(id), "ACTIVE");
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

  // ======================================================================
  // GRUPA 8 — D-32 (23.11.2026): przesłanka dubla = AKTYWNA oferta zostająca TEGO SAMEGO
  // produktu; wznawianie Allegro wyłączane przed zamknięciem (blokadę usunięto 03.12.2026)
  // ======================================================================
  const path = require("node:path");
  const OUT = path.join(__dirname, "out-server", "lib");
  const aiServer = require(path.join(OUT, "dedup-ai-server.js"));
  const fetchMod = env.dedupFetch;
  const EAN = "5901234123457";
  const KEY = "05901234123457";

  await test("8A: zostaje INNY produkt (zestaw obok pojedynczego) -> SKIPPED_BLOCKED, zero polecen", async () => {
    await scenario(
      {
        offers: [
          { id: "950000001", ean: EAN, name: "Krem Nivea Soft 50 ml" },
          { id: "950000002", ean: EAN, name: "Zestaw Nivea Soft krem 50 ml + balsam 200 ml" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000001"],
          groupMembers: { [KEY]: ["950000001", "950000002"] },
          dryRun: false,
          allowSetRemoval: false,
          allowUnsure: true,
        });
        assert.strictEqual(stateOf(r, "950000001"), "SKIPPED_BLOCKED");
        assert.match(r.results[0].message, /INNY produkt/);
        assert.strictEqual(mock.countCalls("PUT "), 0);
        assert.strictEqual(mock.offerStatus("950000001"), "ACTIVE");
      },
    );
  });

  await test("8B: zostaje oferta NIEPEWNA (inny kolor) -> bez zgody SKIPPED_UNCERTAIN, ze zgoda zamknieta", async () => {
    const offers = [
      { id: "950000011", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
      { id: "950000012", ean: EAN, name: "Lakier OPI różowy 15 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const base = {
        accountId: env.accountId,
        offerIds: ["950000011"],
        groupMembers: { [KEY]: ["950000011", "950000012"] },
        dryRun: false,
        allowSetRemoval: false,
      };
      const r1 = await endDuplicateOffers(base);
      assert.strictEqual(stateOf(r1, "950000011"), "SKIPPED_UNCERTAIN");
      assert.match(r1.results[0].message, /Nie wiem, czy to ten sam produkt/);
      assert.strictEqual(mock.countCalls("PUT "), 0);
      const r2 = await endDuplicateOffers({ ...base, allowUnsure: true });
      assert.strictEqual(stateOf(r2, "950000011"), "CLOSE_CONFIRMED");
      assert.match(r2.results[0].message, /niepewne — zamknięte za zgodą/);
    });
  });

  await test("8C: zapisane rozstrzygniecie AI »ten sam« dla tych samych danych -> zamknieta bez zgody", async () => {
    const offers = [
      { id: "950000021", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
      { id: "950000022", ean: EAN, name: "Lakier OPI różowy 15 ml" },
    ];
    await scenario({ offers }, async () => {
      const fetched = await fetchMod.fetchDedupOffers({ accountId: env.accountId, offerIds: ["950000021", "950000022"] });
      const [a, b] = ["950000021", "950000022"].map((id) => fetched.offers.find((o) => o.id === id));
      const storage = require(path.join(OUT, "storage.js"));
      await storage.writeJson(aiServer.pairVerdictKey(a, b), { relation: "SAME", reason: "ten sam lakier", model: "claude-haiku-5-5", at: "2026-11-23T10:00:00Z" });
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["950000021"],
        groupMembers: { [KEY]: ["950000021", "950000022"] },
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "950000021"), "CLOSE_CONFIRMED");
      assert.match(r.results[0].message, /ocena AI/);
    });
  });

  await test("8D: rozstrzygniecie AI dla INNYCH danych (zmieniony tytul) nie dziala", async () => {
    const offers = [
      { id: "950000031", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
      { id: "950000032", ean: EAN, name: "Lakier OPI różowy 15 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const storage = require(path.join(OUT, "storage.js"));
      const stale = { id: "950000031", name: "Lakier OPI czerwony 15 ml STARY", rawEan: EAN };
      const other = { id: "950000032", name: "Lakier OPI różowy 15 ml", rawEan: EAN };
      await storage.writeJson(aiServer.pairVerdictKey(stale, other), { relation: "SAME", reason: "x", model: "m", at: "t" });
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["950000031"],
        groupMembers: { [KEY]: ["950000031", "950000032"] },
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "950000031"), "SKIPPED_UNCERTAIN");
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("8E: dwa TAKIE SAME zestawy -> dubel, zamkniety bez dodatkowej zgody", async () => {
    const name = "Zestaw Nivea Soft krem 50 ml + balsam 200 ml";
    await scenario(
      { offers: [{ id: "950000041", ean: EAN, name }, { id: "950000042", ean: EAN, name }] },
      async () => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000041"],
          groupMembers: { [KEY]: ["950000041", "950000042"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000041"), "CLOSE_CONFIRMED");
      },
    );
  });

  await test("8F: oferty BEZ EAN-u z ta sama karta produktu (klucz p:) -> zamknieta", async () => {
    await scenario(
      {
        offers: [
          { id: "950000051", name: "Serum B 30 ml", productId: "prod-77" },
          { id: "950000052", name: "Serum B 30 ml", productId: "prod-77" },
        ],
      },
      async () => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000051"],
          expectedEans: { "950000051": "p:prod-77" },
          groupMembers: { "p:prod-77": ["950000051", "950000052"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000051"), "CLOSE_CONFIRMED");
      },
    );
  });

  await test("8G: klucz p: a oferta ma inna karte produktu -> SKIPPED_UNCERTAIN (raport nieaktualny)", async () => {
    await scenario(
      {
        offers: [
          { id: "950000061", name: "Serum B 30 ml", productId: "prod-88" },
          { id: "950000062", name: "Serum B 30 ml", productId: "prod-77" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000061"],
          expectedEans: { "950000061": "p:prod-77" },
          groupMembers: { "p:prod-77": ["950000061", "950000062"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000061"), "SKIPPED_UNCERTAIN");
        assert.match(r.results[0].message, /Karta produktu/);
        assert.strictEqual(mock.countCalls("PUT "), 0);
      },
    );
  });

  await test("8H: wlaczone wznawianie Allegro jest wylaczane PRZED poleceniem END (03.12.2026)", async () => {
    await scenario(
      {
        offers: [
          { id: "950000071", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true },
          { id: "950000072", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000071"],
          groupMembers: { [KEY]: ["950000071", "950000072"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000071"), "CLOSE_CONFIRMED");
        assert.strictEqual(r.lock, undefined, "blokady zamkniętych ofert już nie ma");
        assert.deepStrictEqual(r.republishOff, { done: 1, failed: 0, notTried: 0 });
        assert.strictEqual(mock.offerRepublish("950000071"), false);
        assert.strictEqual(mock.offerRepublish("950000072"), true, "oferta zostająca bez zmian");
        // Kolejność: PATCH wznawiania zanim poleci polecenie END.
        const seq = mock.calls.map((c) => `${c.method} ${c.path}`);
        const patchAt = seq.findIndex((c) => c === "PATCH /sale/product-offers/950000071");
        const endAt = seq.findIndex((c) => c.startsWith("PUT /sale/offer-publication-commands/"));
        assert.ok(patchAt >= 0 && endAt > patchAt, `PATCH wznawiania (${patchAt}) przed END (${endAt})`);
      },
    );
  });

  await test("8I: wznawiania nie da sie wylaczyc -> END i tak idzie, wynik mowi o nieudanym wylaczeniu", async () => {
    await scenario(
      {
        offers: [
          { id: "950000081", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true, republishPatchScript: ["422", "422"] },
          { id: "950000082", ean: EAN, name: "Krem Nivea Soft 50 ml" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000081"],
          groupMembers: { [KEY]: ["950000081", "950000082"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000081"), "CLOSE_CONFIRMED");
        assert.strictEqual(mock.offerStatus("950000081"), "ENDED");
        assert.strictEqual(r.republishOff.done, 0);
        assert.strictEqual(r.republishOff.failed + r.republishOff.notTried, 1);
      },
    );
  });

  await test("8J: tryb probny pokazuje przeslanke i niczego nie zapisuje", async () => {
    await scenario(
      {
        offers: [
          { id: "950000091", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true },
          { id: "950000092", ean: EAN, name: "Krem Nivea Soft 50 ml" },
        ],
      },
      async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["950000091"],
          groupMembers: { [KEY]: ["950000091", "950000092"] },
          dryRun: true,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "950000091"), "DETECTED");
        assert.match(r.results[0].message, /ten sam produkt co oferta 950000092/);
        assert.strictEqual(mock.countCalls("PUT "), 0);
        assert.strictEqual(mock.countCalls("PATCH "), 0);
        assert.strictEqual(mock.offerRepublish("950000091"), true);
      },
    );
  });

  await test("8K: serwer porownuje na ustawieniach raportu (opisy wylaczone) -> pewny dubel zamkniety", async () => {
    // Słowo zestawu tylko w OPISIE jednej oferty: przy „opisach” para jest niepewna, bez nich — ten sam produkt.
    const desc = { sections: [{ items: [{ type: "TEXT", content: "<p>Zestaw prezentowy dostępny osobno.</p>" }] }] };
    const offers = [
      { id: "950000101", ean: EAN, name: "Krem Nivea Soft 50 ml", description: desc },
      { id: "950000102", ean: EAN, name: "Krem Nivea Soft 50 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const base = {
        accountId: env.accountId,
        offerIds: ["950000101"],
        groupMembers: { [KEY]: ["950000101", "950000102"] },
        dryRun: false,
        allowSetRemoval: false,
      };
      // Raport z „opisami” (domyślnie): para niepewna — serwer też, nic nie wysyła.
      const r1 = await endDuplicateOffers({ ...base, scanDescription: true });
      assert.strictEqual(stateOf(r1, "950000101"), "SKIPPED_UNCERTAIN");
      assert.strictEqual(mock.countCalls("PUT "), 0);
      // Raport BEZ opisów pokazał pewnego dubla — serwer ocenia tak samo i zamyka.
      const r2 = await endDuplicateOffers({ ...base, scanDescription: false });
      assert.strictEqual(stateOf(r2, "950000101"), "CLOSE_CONFIRMED", r2.results[0].message);
      assert.strictEqual(mock.offerStatus("950000101"), "ENDED");
    });
  });

  // ======================================================================
  // GRUPA 9 — D-33 (23.11.2026): AI „inny produkt” nadpisuje regułowe „ten sam”, kod powodu pominięcia
  // ======================================================================

  await test("9A: reguly »ten sam«, zapisane AI »inny produkt« -> SKIPPED_BLOCKED (different_product), zero polecen", async () => {
    const offers = [
      { id: "960000001", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "960000002", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const fetched = await fetchMod.fetchDedupOffers({ accountId: env.accountId, offerIds: ["960000001", "960000002"] });
      const [a, b] = ["960000001", "960000002"].map((id) => fetched.offers.find((o) => o.id === id));
      const storage = require(path.join(OUT, "storage.js"));
      await storage.writeJson(aiServer.pairVerdictKey(a, b), { relation: "DIFFERENT", reason: "inna seria w opisie", model: "claude-haiku-5-5", at: "2026-11-23T10:00:00Z" });
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["960000001"],
        groupMembers: { [KEY]: ["960000001", "960000002"] },
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "960000001"), "SKIPPED_BLOCKED");
      assert.strictEqual(r.results[0].skipCode, "different_product");
      assert.match(r.results[0].message, /ocena AI — inna seria w opisie/);
      assert.strictEqual(mock.countCalls("PUT "), 0);
      assert.strictEqual(mock.offerStatus("960000001"), "ACTIVE");
    });
  });

  await test("9B: bez zapisanego AI te same oferty -> zamknieta (reguly), bez kodu powodu", async () => {
    const offers = [
      { id: "960000011", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "960000012", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
    ];
    await scenario({ offers }, async () => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["960000011"],
        groupMembers: { [KEY]: ["960000011", "960000012"] },
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "960000011"), "CLOSE_CONFIRMED");
      assert.match(r.results[0].message, /\(reguły\)/);
      assert.strictEqual(r.results[0].skipCode, undefined);
    });
  });

  await test("9C: kod powodu przy kazdym rodzaju pominiecia (niepewne, lista wyjatkow, nieaktywna, nieaktualny raport)", async () => {
    const offers = [
      { id: "960000021", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
      { id: "960000022", ean: EAN, name: "Lakier OPI różowy 15 ml" },
      // Na liście wyjątków — zostaje, więc dla 960000021 jest ofertą zostającą (niepewną: inny kolor).
      { id: "960000023", ean: EAN, name: "Lakier OPI różowy 15 ml" },
      { id: "960000024", ean: EAN, name: "Lakier OPI czerwony 15 ml", status: "ENDED" },
      { id: "960000025", ean: "4006381333931", name: "Lakier OPI czerwony 15 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const store = require(path.join(OUT, "dedup-store.js"));
      await store.setDedupAllowlist({ offerIds: ["960000023"], eans: [] });
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["960000021", "960000023", "960000024", "960000025"],
        groupMembers: { [KEY]: ["960000021", "960000022", "960000023", "960000024", "960000025"] },
        expectedEans: { "960000021": KEY, "960000023": KEY, "960000024": KEY, "960000025": KEY },
        dryRun: false,
        allowSetRemoval: false,
      });
      const code = (id) => r.results.find((x) => x.offerId === id)?.skipCode;
      assert.strictEqual(code("960000021"), "unsure");
      assert.strictEqual(code("960000023"), "allowlist");
      assert.strictEqual(code("960000024"), "not_active");
      assert.strictEqual(code("960000025"), "stale");
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  // ======================================================================
  // GRUPA 10 — audyt 07.12.2026, pakiet A: zgoda per oferta (D1), błąd magazynu ocen AI (D4),
  // tryb próbny bez zgód (D5), awaria dziennika po END (D13), równoległe END (blokada konta)
  // ======================================================================

  await test("10A: wholeConsentIds — tylko z flaga i lista, same cyfry", () => {
    const { wholeConsentIds } = env.dedupApply;
    assert.deepStrictEqual([...wholeConsentIds({ acknowledgeWholeGroup: true, acknowledgedWholeIds: ["1", " 2 ", "x"] })], ["1", "2"]);
    assert.strictEqual(wholeConsentIds({ acknowledgeWholeGroup: true }).size, 0);
    assert.strictEqual(wholeConsentIds({ acknowledgeWholeGroup: false, acknowledgedWholeIds: ["1"] }).size, 0);
  });

  await test("10B: D1 — zgoda na caly produkt dla INNEJ oferty nie przepuszcza tej, ktora serwer uznal za inny produkt", async () => {
    const offers = [
      { id: "970000001", ean: EAN, name: "Krem Nivea Soft 50 ml" },
      { id: "970000002", ean: EAN, name: "Zestaw Nivea Soft krem 50 ml + balsam 200 ml" },
    ];
    await scenario({ offers }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["970000001"],
        groupMembers: { [KEY]: ["970000001", "970000002"] },
        acknowledgeWholeGroup: true,
        // Zgoda dana w dialogu dla oferty z innej grupy — nie dotyczy 970000001.
        acknowledgedWholeIds: ["970009999"],
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "970000001"), "SKIPPED_BLOCKED");
      assert.strictEqual(r.results[0].skipCode, "different_product");
      assert.strictEqual(mock.countCalls("PUT "), 0);
      assert.strictEqual(mock.offerStatus("970000001"), "ACTIVE");
    });
  });

  await test("10C: D1 — zgoda na caly produkt dla TEJ oferty -> zamknieta z przeslanka swiadomej zgody", async () => {
    const offers = [
      { id: "970000011", ean: EAN, name: "Krem Nivea Soft 50 ml" },
      { id: "970000012", ean: EAN, name: "Zestaw Nivea Soft krem 50 ml + balsam 200 ml" },
    ];
    await scenario({ offers }, async () => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ["970000011"],
        groupMembers: { [KEY]: ["970000011", "970000012"] },
        acknowledgeWholeGroup: true,
        acknowledgedWholeIds: ["970000011"],
        dryRun: false,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, "970000011"), "CLOSE_CONFIRMED");
      assert.match(r.results[0].message, /świadoma zgoda na zakończenie całego produktu/);
    });
  });

  await test("10D: D4 — blad magazynu przy odczycie ocen AI -> SKIPPED_UNCERTAIN (survivor_unread), zero polecen", async () => {
    const offers = [
      { id: "970000021", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "970000022", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
    ];
    const storage = require(path.join(OUT, "storage.js"));
    const original = storage.readJsonMany;
    await scenario({ offers }, async (mock) => {
      storage.readJsonMany = async () => {
        throw new Error("Upstash niedostepny (atrapa)");
      };
      try {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["970000021"],
          groupMembers: { [KEY]: ["970000021", "970000022"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "970000021"), "SKIPPED_UNCERTAIN");
        assert.strictEqual(r.results[0].skipCode, "survivor_unread");
        assert.match(r.results[0].message, /ocen AI/);
        assert.strictEqual(mock.countCalls("PUT "), 0);
        assert.strictEqual(mock.offerStatus("970000021"), "ACTIVE");
      } finally {
        storage.readJsonMany = original;
      }
    });
  });

  await test("10E: D5 — tryb probny przy calej grupie nie pisze o zgodzie, ktorej nie bylo", async () => {
    const ids = ["970000031", "970000032"];
    await scenario({ offers: ids.map((id) => ({ id, ean: EAN })) }, async (mock) => {
      const r = await endDuplicateOffers({
        accountId: env.accountId,
        offerIds: ids,
        groupMembers: { [KEY]: ids },
        dryRun: true,
        allowSetRemoval: false,
      });
      assert.strictEqual(stateOf(r, ids[0]), "DETECTED");
      assert.match(r.results[0].message, /wymagana osobna zgoda/);
      assert.doesNotMatch(r.results[0].message, /świadoma zgoda/);
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  await test("10F: D13 — dziennik nie zapisal sie po END -> wynik zostaje (bez 500), z ostrzezeniem", async () => {
    const offers = [
      { id: "970000041", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "970000042", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
    ];
    const store = require(path.join(OUT, "dedup-store.js"));
    const original = store.appendDedupAudit;
    await scenario({ offers }, async () => {
      store.appendDedupAudit = async () => {
        throw new Error("Upstash niedostepny (atrapa)");
      };
      try {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["970000041"],
          groupMembers: { [KEY]: ["970000041", "970000042"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        assert.strictEqual(stateOf(r, "970000041"), "CLOSE_CONFIRMED");
        assert.match(r.message || "", /dzienniku decyzji/);
      } finally {
        store.appendDedupAudit = original;
      }
    });
  });

  await test("10G: dwa rownolegle END na jednym koncie -> drugie 409 end_in_progress", async () => {
    const offers = [
      { id: "970000051", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "970000052", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
      { id: "970000053", ean: EAN, name: "Lakier hybrydowy Semilac Strong White 7 ml" },
    ];
    await scenario({ offers }, async () => {
      const members = { [KEY]: ["970000051", "970000052", "970000053"] };
      const run = (id) =>
        endDuplicateOffers({ accountId: env.accountId, offerIds: [id], groupMembers: members, dryRun: false, allowSetRemoval: false });
      const out = await Promise.allSettled([run("970000051"), run("970000052")]);
      const rejected = out.filter((x) => x.status === "rejected");
      assert.strictEqual(rejected.length, 1, "dokladnie jedno zadanie odrzucone");
      assert.strictEqual(rejected[0].reason.code, "end_in_progress");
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
