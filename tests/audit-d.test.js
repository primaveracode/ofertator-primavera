/**
 * AUDYT 10.11, PAKIET D — silnik zapytań do Allegro i tokeny, przeciwko atrapie API.
 *
 * Pilnuje, że:
 *  - H3: wyjątek sieci przy ODPYTYWANIU o przyjęte polecenie grupowe nie wywraca operacji
 *        (HARD_END nadal wysyła END, raport nie ginie) — paczka zostaje „w toku”,
 *  - M1: HTTP 202 ze statusu operacji to „w toku”, a o wyniku zapisu tytułu decyduje odczyt,
 *  - M7: POST odświeżenia tokenu ma limit czasu i czytelny błąd (`refresh_timeout`),
 *  - M8: `allegroFetch` i `allegroFetchForAccount` mają domyślny limit czasu próby,
 *  - L3: „zdjęcia bez zmian” tylko po porównaniu z galerią sprzed zapisu,
 *  - L4: po 401 token jest wymieniany, choć jego data ważności nie minęła,
 *  - L5: token odświeża się 6 minut przed wygaśnięciem,
 *  - L37: wynik podmiany zdjęcia niesie notę z zapisu galerii.
 *
 * Blokada ścisła odświeżania (M7) wymaga magazynu wspólnego — osobny plik `token-refresh-lock.test.js`.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-d.test.js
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

const A = "600000001";
const B = "600000002";
const IMG = (n) => `https://a.allegroimg.com/original/d0/d${n}`;
const OLD = "Krem nawilżający do twarzy 50 ml stary tytuł";
const NEW = "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const allegro = env.allegro;
  const saveRoute = require(path.join(OUT_DIR, "app", "api", "allegro", "save", "route.js"));
  const accountsFile = path.join(env.dataDir, ".data", "allegro-accounts.json");
  const realFetch = global.fetch;

  const writeAccount = (over = {}) =>
    fs.writeFileSync(
      accountsFile,
      JSON.stringify({
        accounts: [{ id: env.accountId, label: "ATRAPA", env: "sandbox", accessToken: "test-token", refreshToken: "test-refresh", expiresAt: 99999999999999, ...over }],
        activeId: env.accountId,
      }),
    );
  const readAccount = () => JSON.parse(fs.readFileSync(accountsFile, "utf8")).accounts[0];

  /** Podstawia odpowiedź punktu wymiany tokenów (prawdziwy adres Allegro nie może dostać żądania). */
  function stubToken(handler) {
    const calls = [];
    global.fetch = (url, init) => {
      if (String(url).includes("/auth/oauth/token")) {
        calls.push({ url: String(url), init });
        return handler(url, init);
      }
      return realFetch(url, init);
    };
    return calls;
  }
  const newTokens = () =>
    Promise.resolve(
      new Response(JSON.stringify({ access_token: "nowy-token", refresh_token: "nowy-refresh", expires_in: 43200 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

  async function scenario(options, fn) {
    resetStore(env.dataDir);
    writeAccount();
    const mock = await startAllegroMock(options);
    useMock(mock.origin);
    const keep = { error: console.error, warn: console.warn };
    console.error = () => {};
    console.warn = () => {};
    try {
      await fn(mock);
    } finally {
      console.error = keep.error;
      console.warn = keep.warn;
      global.fetch = realFetch;
      await mock.close();
    }
  }

  // ---------- H3 ----------

  await test("H3: zerwane połączenie przy odpytaniu o status polecenia → HARD_END nie rzuca, END idzie", () =>
    scenario({ offers: [{ id: A, stockAvailable: 4 }], command: { statusDropFirstN: 1 } }, async (mock) => {
      const r = await allegro.hardEndOffers(env.accountId, [A]);
      assert.strictEqual(r.success, 1, JSON.stringify(r.errors));
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 1, "END musi pójść po wyzerowaniu stanów");
      assert.strictEqual(mock.offerStatus(A), "ENDED");
      assert.strictEqual(mock.offerStock(A), 0);
    }));

  await test("H3: zerwane połączenie przy odczycie zadań → lista niepełna w raporcie, bez wyjątku, END idzie", () =>
    scenario({ offers: [{ id: A, stockAvailable: 4 }], command: { tasksDropFirstN: 1 } }, async (mock) => {
      const r = await allegro.hardEndOffers(env.accountId, [A]);
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.success, 0);
      assert.strictEqual(r.pending, 1, "bez listy zadań oferta jest „w toku”, nie „błąd”");
      assert.ok(r.errors.some((e) => /NIE POTWIERDZAM/.test(e.message) && /brak odpowiedzi Allegro/.test(e.message)), JSON.stringify(r.errors));
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 1);
    }));

  await test("H3: nieczytelna odpowiedź statusu polecenia → paczka „w toku”, bez wyjątku", () =>
    scenario({ offers: [{ id: A }, { id: B }], command: { statusGarbageFirstN: 1 } }, async (mock) => {
      const r = await allegro.changeOffersPublication(env.accountId, [A, B], "END");
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.pending, 2);
      assert.strictEqual(r.failed, 0);
      assert.strictEqual(mock.countCalls("PUT /sale/offer-publication-commands"), 1);
    }));

  // ---------- M1 ----------

  const save = async (body) => {
    const res = await saveRoute.POST(
      new Request("http://localhost/api/allegro/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    return (await res.json()).results[0];
  };

  await test("M1: status operacji 202 = „w toku” → zapis tytułu kończy się „zapisano”, nie „błąd”", () =>
    scenario({ offers: [{ id: A, name: OLD }] }, async (mock) => {
      mock.setNameScript(A, ["async"], ["202", "SUCCESS"]);
      const r = await save({ dryRun: false, items: [{ offerId: A, title: NEW }] });
      assert.strictEqual(r.status, "saved", r.message);
      assert.strictEqual(mock.offerName(A), NEW);
      assert.strictEqual(mock.namePatchLog(A).length, 1, "bez drugiego PATCH-a");
    }));

  await test("M1: status operacji zgłasza błąd, ale tytuł jest zapisany → rozstrzyga odczyt („zapisano”)", () =>
    scenario({ offers: [{ id: A, name: OLD }] }, async (mock) => {
      mock.setNameScript(A, ["async"], ["400-applied"]);
      const r = await save({ dryRun: false, items: [{ offerId: A, title: NEW }] });
      assert.strictEqual(r.status, "saved", r.message);
    }));

  await test("M1: status operacji zgłasza błąd i tytuł się nie zmienił → „błąd” z bieżącym tytułem", () =>
    scenario({ offers: [{ id: A, name: OLD }] }, async (mock) => {
      mock.setNameScript(A, ["async"], ["400"]);
      const r = await save({ dryRun: false, items: [{ offerId: A, title: NEW }] });
      assert.strictEqual(r.status, "error");
      assert.strictEqual(r.currentTitle, OLD);
      assert.match(r.message, /Atrapa: HTTP 400/);
    }));

  await test("M8/01: brak odpowiedzi Allegro na zapis tytułu → czytelny komunikat, nie surowy błąd sieci", () =>
    scenario({ offers: [{ id: A, name: OLD }] }, async () => {
      global.fetch = (url, init) =>
        init && init.method === "PATCH"
          ? Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
          : realFetch(url, init);
      const r = await save({ dryRun: false, items: [{ offerId: A, title: NEW }] });
      assert.strictEqual(r.status, "error");
      assert.match(r.message, /Brak odpowiedzi Allegro/);
      assert.match(r.message, /nie wiadomo, czy tytuł się zapisał/);
    }));

  await test("M7/01: nieudane odświeżenie sesji przerywa paczkę tytułów zamiast czekać przy każdej ofercie", () =>
    scenario({ offers: [{ id: A, name: OLD }, { id: B, name: OLD }] }, async () => {
      writeAccount({ expiresAt: Date.now() - 1000 });
      const tokenCalls = stubToken(() => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
      const res = await saveRoute.POST(
        new Request("http://localhost/api/allegro/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dryRun: false, items: [{ offerId: A, title: NEW }, { offerId: B, title: NEW }] }),
        }),
      );
      const body = await res.json();
      assert.strictEqual(res.status, 504);
      assert.strictEqual(body.code, "refresh_timeout");
      assert.ok(Array.isArray(body.results), "wyniki rozstrzygniętych ofert wracają razem z błędem");
      assert.ok(tokenCalls.length >= 1);
    }));

  // ---------- M8 ----------

  await test("M8: każde żądanie przez `allegroFetchForAccount` i `allegroFetch` ma limit czasu (sygnał)", () =>
    scenario({ offers: [{ id: A, name: OLD }] }, async (mock) => {
      const seen = [];
      global.fetch = (url, init) => {
        if (String(url).startsWith(mock.origin)) seen.push(init && init.signal instanceof AbortSignal);
        return realFetch(url, init);
      };
      const res = await allegro.allegroFetchForAccount(env.accountId, `/sale/product-offers/${A}`, { method: "GET" });
      assert.strictEqual(res.status, 200);
      assert.strictEqual((await allegro.getOffer(A)).name, OLD);
      assert.deepStrictEqual(seen, [true, true]);
      // Zawieszone połączenie (odpowiedź nigdy nie przychodzi): kończy je limit czasu, nie `maxDuration` trasy.
      global.fetch = (url, init) =>
        new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
      const startedAt = Date.now();
      await assert.rejects(allegro.allegroFetchForAccount(env.accountId, `/sale/product-offers/${A}`, { method: "GET" }, 80), /aborted|timeout/i);
      assert.ok(Date.now() - startedAt < 5000, "limit czasu wywołującego musi zadziałać");
    }));

  // ---------- L4, L5, M7 ----------

  await test("L4: 401 przy niewygasłym tokenie → token wymieniony i żądanie powtórzone", () =>
    scenario({ offers: [{ id: A, name: OLD }], unauthorizedTokens: ["odrzucony"] }, async () => {
      writeAccount({ accessToken: "odrzucony" });
      const tokenCalls = stubToken(newTokens);
      const offer = await allegro.getOffer(A);
      assert.strictEqual(offer.name, OLD);
      assert.strictEqual(tokenCalls.length, 1, "jedno odświeżenie");
      assert.strictEqual(readAccount().accessToken, "nowy-token");
      assert.strictEqual(readAccount().refreshToken, "nowy-refresh");
    }));

  await test("L5: token wygasający za 3 minuty jest odświeżany, za 10 minut — nie", () =>
    scenario({ offers: [] }, async () => {
      const tokenCalls = stubToken(newTokens);
      writeAccount({ expiresAt: Date.now() + 10 * 60_000 });
      assert.strictEqual(await allegro.getValidAccessToken(), "test-token");
      assert.strictEqual(tokenCalls.length, 0);
      writeAccount({ expiresAt: Date.now() + 3 * 60_000 });
      assert.strictEqual(await allegro.getValidAccessToken(), "nowy-token");
      assert.strictEqual(tokenCalls.length, 1);
    }));

  await test("M7: POST odświeżenia ma limit czasu; jego przekroczenie = `refresh_timeout`, tokeny nietknięte", () =>
    scenario({ offers: [] }, async () => {
      writeAccount({ expiresAt: Date.now() - 1000 });
      const tokenCalls = stubToken(() => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
      await assert.rejects(allegro.getValidAccessToken(), (err) => {
        assert.strictEqual(err.code, "refresh_timeout");
        assert.strictEqual(err.status, 504);
        return true;
      });
      assert.strictEqual(tokenCalls.length, 1);
      assert.ok(tokenCalls[0].init.signal instanceof AbortSignal, "POST tokenu musi mieć limit czasu");
      assert.strictEqual(readAccount().refreshToken, "test-refresh");
    }));

  // ---------- L3 ----------

  const three = [IMG(1), IMG(2), IMG(3)];

  await test("L3: błąd + galeria zmieniona INACZEJ niż wysłano → „niepotwierdzone”, nie „bez zmian”", () =>
    scenario({ offers: [{ id: A, images: three }] }, async (mock) => {
      mock.setPatchScript(A, ["503-partial", "503-partial", "503-partial"]);
      const out = await allegro.patchOfferImages(env.accountId, A, [IMG(1), IMG(2)], three);
      assert.strictEqual(out.confirmed, false);
      assert.deepStrictEqual(out.actualImages, [IMG(1)]);
      assert.match(out.note, /NIEPOTWIERDZONA/);
      assert.match(out.note, /HTTP 503/);
    }));

  await test("L3: błąd + galeria dokładnie jak przed zapisem → odmowa „bez zmian” (jak dotąd)", () =>
    scenario({ offers: [{ id: A, images: three }] }, async (mock) => {
      mock.setPatchScript(A, ["503", "503", "503"]);
      await assert.rejects(allegro.patchOfferImages(env.accountId, A, [IMG(1), IMG(2)], three), (err) => {
        assert.strictEqual(err.code, "patch_images_failed");
        assert.match(err.message, /zdjęcia są bez zmian/);
        return true;
      });
    }));

  await test("L3: błąd bez galerii „przed” → odmowa, ale bez twierdzenia „bez zmian”", () =>
    scenario({ offers: [{ id: A, images: three }] }, async (mock) => {
      mock.setPatchScript(A, ["503", "503", "503"]);
      await assert.rejects(allegro.patchOfferImages(env.accountId, A, [IMG(1), IMG(2)]), (err) => {
        assert.strictEqual(err.code, "patch_images_failed");
        assert.doesNotMatch(err.message, /bez zmian/);
        assert.match(err.message, /jest 3, wysłano 2/);
        return true;
      });
    }));

  // ---------- L37 ----------

  await test("L37: podmiana zdjęcia potwierdzona mimo błędu Allegro → wynik niesie notę z zapisu", () =>
    scenario({ offers: [{ id: A, images: three }] }, async (mock) => {
      mock.setPatchScript(A, ["503-applied"]);
      const out = await allegro.replaceOfferImage({ accountId: env.accountId, offerId: A, position: 2, newUrl: IMG(9), allowThumbnailReplacement: false });
      assert.deepStrictEqual(mock.offerImages(A), [IMG(1), IMG(9), IMG(3)]);
      assert.match(out.warning ?? "", /odczyt oferty potwierdza zapis/);
      assert.match(out.warning ?? "", /HTTP 503/);
    }));

  await test("L37: zwykła podmiana bez zastrzeżeń → bez ostrzeżenia", () =>
    scenario({ offers: [{ id: A, images: three }] }, async () => {
      const out = await allegro.replaceOfferImage({ accountId: env.accountId, offerId: A, position: 2, newUrl: IMG(9), allowThumbnailReplacement: false });
      assert.strictEqual(out.warning, undefined);
    }));

  console.log(`\naudit-d: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
