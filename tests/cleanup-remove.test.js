/**
 * USUWANIE I PRZYWRACANIE ZDJĘĆ OFERT — test PRAWDZIWYCH tras
 * `POST /api/cleanup/remove`, `POST|GET /api/cleanup/backups` i
 * `POST /api/cleanup/replace` przeciwko atrapie API Allegro.
 *
 * 🔴 SEDNO: każdy test porównuje RAPORT trasy z RZECZYWISTĄ galerią oferty
 * w atrapie. „ok" wolno zobaczyć tylko wtedy, gdy zdjęcia naprawdę zniknęły;
 * awaria nie może udawać usunięcia, a usunięcie nie może udawać awarii.
 *
 * Audyt: docs/INFOGRAPHIC_DELETION_AUDIT.md.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/cleanup-remove.test.js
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/o/${n}.jpg`;
const GALLERY = [IMG(1), IMG(2), IMG(3), IMG(4), IMG(5)];
/** Minimalny nagłówek JPEG 500×500 (SOI + SOF0), wystarczy do rozpoznania typu z bajtów. */
const JPEG_500 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xf4, 0x01, 0xf4, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
const OFFER = "10000000001";
const OFFER_B = "10000000002";

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();

  // Logi diagnostyczne tras są tu oczekiwane — nie zaśmiecamy wyniku testów.
  const log = { error: console.error, warn: console.warn };
  const quiet = () => {
    console.error = () => {};
    console.warn = () => {};
  };
  const loud = () => {
    console.error = log.error;
    console.warn = log.warn;
  };

  const route = (name) =>
    require(path.join(OUT_DIR, "app", "api", "cleanup", name, "route.js"));
  const removeRoute = route("remove");
  const backupsRoute = route("backups");
  const replaceRoute = route("replace");
  const backupStore = require(path.join(OUT_DIR, "lib", "image-backup-store.js"));
  const { NextRequest } = require("next/server");

  async function callJson(handler, url, body) {
    const req = new Request(`http://localhost${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    quiet();
    try {
      const res = await handler(req);
      return { status: res.status, body: await res.json() };
    } finally {
      loud();
    }
  }
  const remove = (body) =>
    callJson(removeRoute.POST, "/api/cleanup/remove", { accountId: env.accountId, ...body });
  const restore = (body) =>
    callJson(backupsRoute.POST, "/api/cleanup/backups", { accountId: env.accountId, ...body });

  /** Świeża atrapa na scenariusz — stan jednego testu nie przecieka do drugiego. */
  async function scenario(offers, options = {}, fn) {
    resetStore(env.dataDir);
    const mock = await startAllegroMock({ offers, ...options });
    useMock(mock.origin);
    try {
      await fn(mock);
    } finally {
      await mock.close();
    }
  }
  const offer = (extra = {}) => ({ id: OFFER, name: "Perfumy testowe", images: GALLERY, ...extra });

  // =========================== USUWANIE ===========================

  await test("brak dryRun = tryb próbny: zero zapisów, galeria nietknięta", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await remove({ targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.dryRun, true);
      assert.strictEqual(r.body.results[0].status, "dry-run");
      assert.strictEqual(r.body.results[0].removed, 1);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("usunięcie 2 zdjęć: ok TYLKO po odczycie, reszta i kolejność nietknięte, kopia zapisana", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await remove({
        dryRun: false,
        targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }],
      });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.removed, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(5)]);
      assert.deepStrictEqual(res.removedUrls.sort(), [IMG(2), IMG(4)].sort());
      assert.strictEqual(typeof res.backupTimestamp, "number");
      assert.deepStrictEqual(mock.patchLog(OFFER), [[IMG(1), IMG(3), IMG(5)]]);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 1);
      assert.deepStrictEqual(backups[0].images, GALLERY);
      assert.strictEqual(backups[0].reason, "remove");
      assert.strictEqual(backups[0].timestamp, res.backupTimestamp);
    }));

  await test("miniatura bez zgody: pominięta, zero zapisów", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(1)] }] });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.match(r.body.results[0].message, /miniatura/i);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  await test("zgoda na miniaturę PER OFERTA: obejmuje tylko wskazaną ofertę", () =>
    scenario(
      [offer(), { id: OFFER_B, name: "Druga", images: GALLERY }],
      {},
      async (mock) => {
        const r = await remove({
          dryRun: false,
          allowThumbnailRemoval: true, // zbiorcza zgoda NIE wygrywa z polem per oferta
          targets: [
            { offerId: OFFER, removeUrls: [IMG(1)], allowThumbnailRemoval: true },
            { offerId: OFFER_B, removeUrls: [IMG(1)], allowThumbnailRemoval: false },
          ],
        });
        const [a, b] = r.body.results;
        assert.strictEqual(a.status, "ok");
        assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY.slice(1));
        assert.strictEqual(b.status, "skipped");
        assert.deepStrictEqual(mock.offerImages(OFFER_B), GALLERY);
      },
    ));

  await test("zgoda zbiorcza (stary klient bez pola per oferta) nadal działa", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await remove({
        dryRun: false,
        allowThumbnailRemoval: true,
        targets: [{ offerId: OFFER, removeUrls: [IMG(1)] }],
      });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY.slice(1));
    }));

  await test("wszystkie zdjęcia zaznaczone: pominięte, oferta zachowuje galerię", () =>
    scenario([offer({ images: [IMG(1), IMG(2)] })], {}, async (mock) => {
      const r = await remove({
        dryRun: false,
        allowThumbnailRemoval: true,
        targets: [{ offerId: OFFER, removeUrls: [IMG(1), IMG(2)] }],
      });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(2)]);
    }));

  await test("częściowo nieaktualne zaznaczenie: ok + wprost podane, czego nie znaleziono", () =>
    scenario([offer()], {}, async (mock) => {
      const ghost = IMG(99);
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2), ghost] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.removed, 1);
      assert.deepStrictEqual(res.notFound, [ghost]);
      assert.match(res.message, /nie było już w ofercie/);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4), IMG(5)]);
    }));

  await test("powtórne kliknięcie: idempotentne, bez zapisu i BEZ nowej kopii", () =>
    scenario([offer()], {}, async (mock) => {
      const body = { dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(3)] }] };
      await remove(body);
      const second = await remove(body);
      assert.strictEqual(second.body.results[0].status, "skipped");
      assert.match(second.body.results[0].message, /Nie znaleziono/);
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 1, "kopia sprzed usunięcia nie może zostać przykryta");
      assert.deepStrictEqual(backups[0].images, GALLERY);
    }));

  await test("Allegro przyjmuje (200), ale nie zapisuje: NIEPOTWIERDZONE, druga próba wysłana", () =>
    scenario([offer({ patchScript: ["ignore", "ignore"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "pending");
      assert.deepStrictEqual(res.stillPresent, [IMG(2)]);
      assert.strictEqual(mock.patchLog(OFFER).length, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("Allegro zapisało PO SWOJEMU (usunięte zdjęcie wróciło na koniec): NIEPOTWIERDZONE od razu, bez czekania i drugiego zapisu", () =>
    scenario([offer({ patchScript: ["extra", "extra"], extraImage: IMG(2) })], {}, async (mock) => {
      const started = Date.now();
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "pending");
      assert.deepStrictEqual(res.stillPresent, [IMG(2)]);
      // P2: Allegro przywraca to zdjęcie — ponawianie nic nie da i UI ma to powiedzieć.
      assert.strictEqual(res.retryUseless, true);
      assert.match(res.message, /ponawianie nic nie da/);
      assert.deepStrictEqual(res.actualImages, [IMG(1), IMG(3), IMG(4), IMG(5), IMG(2)]);
      // 13.10: druga próba nigdy nic nie zmieniała, a kosztowała ~5 s na ofertę.
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
      assert.ok(Date.now() - started < 2000, `trwało ${Date.now() - started} ms`);
    }));

  // 3.11: zdjęcia z karty produktu Allegro przywraca po każdym zapisie — nie wysyłamy ich.
  await test("zaznaczone TYLKO zdjęcie z karty produktu: pominięte, zero zapisów, bez kopii", () =>
    scenario([offer({ productImages: [IMG(3)] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(3)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "skipped");
      assert.deepStrictEqual(res.catalogLocked, [IMG(3)]);
      assert.match(res.message, /karty produktu/);
      assert.strictEqual(res.backupTimestamp, undefined);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 0);
    }));

  await test("karta + zwykłe zdjęcie: usuwa tylko zwykłe, zdjęcie z karty zostaje na swoim miejscu", () =>
    scenario([offer({ productImages: [IMG(2)] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.removed, 1);
      assert.deepStrictEqual(res.catalogLocked, [IMG(2)]);
      assert.match(res.message, /1 zaznaczone zdjęcie pochodzi z karty produktu/);
      assert.deepStrictEqual(mock.patchLog(OFFER), [[IMG(1), IMG(2), IMG(3), IMG(5)]]);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(2), IMG(3), IMG(5)]);
    }));

  await test("miniatura z karty bez zgody: pominięta jako zdjęcie z karty (nie jako miniatura)", () =>
    scenario([offer({ productImages: [IMG(1)] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(1)] }] });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.match(r.body.results[0].message, /karty produktu/);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  await test("tryb próbny pokazuje pominięte zdjęcia z karty i payload bez nich", () =>
    scenario([offer({ productImages: [IMG(2), IMG(3)] })], {}, async (mock) => {
      const both = await remove({ targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(3), IMG(5)] }] });
      const res = both.body.results[0];
      assert.strictEqual(res.status, "dry-run");
      assert.strictEqual(res.removed, 1);
      assert.deepStrictEqual(res.keptUrls, [IMG(1), IMG(2), IMG(3), IMG(4)]);
      assert.deepStrictEqual(res.catalogLocked, [IMG(2), IMG(3)]);
      assert.match(res.message, /2 zaznaczone zdjęcia pochodzą z karty produktu/);
      const only = await remove({ targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(only.body.results[0].status, "skipped");
      assert.match(only.body.results[0].message, /karty produktu/);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  await test("paczka 5 ofert idzie równolegle, raport w kolejności z żądania", () => {
    const ids = ["90000000001", "90000000002", "90000000003", "90000000004", "90000000005"];
    return scenario(
      ids.map((id) => ({ id, name: `Oferta ${id}`, images: GALLERY, patchScript: ["delayed"], delayReads: 1 })),
      {},
      async () => {
        const started = Date.now();
        const r = await remove({
          dryRun: false,
          targets: ids.map((offerId) => ({ offerId, removeUrls: [IMG(5)] })),
        });
        assert.deepStrictEqual(r.body.results.map((x) => x.offerId), ids);
        assert.ok(r.body.results.every((x) => x.status === "ok"));
        // Każda oferta czeka 2,5 s na zapis asynchroniczny — kolejno byłoby ≥ 12,5 s.
        assert.ok(Date.now() - started < 8000, `trwało ${Date.now() - started} ms`);
      },
    );
  });

  await test("zapis asynchroniczny (202, widoczny po chwili): ok po ponownym odczycie", () =>
    scenario([offer({ patchScript: ["delayed"], delayReads: 1 })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(5)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY.slice(0, 4));
    }));

  await test("503, ale Allegro ZAPISAŁO: ok (rozstrzyga odczyt), bez drugiego zapisu", () =>
    scenario([offer({ patchScript: ["503-applied"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok", "wcześniej raport mówił „błąd”, a zdjęcie znikało");
      assert.match(res.message, /potwierdza zapis/);
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4), IMG(5)]);
    }));

  await test("503 dwa razy, bez zapisu: błąd z informacją, że odczyt potwierdza brak zmian", () =>
    scenario([offer({ patchScript: ["503", "503"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "error");
      assert.match(res.message, /bez zmian/);
      assert.strictEqual(mock.patchLog(OFFER).length, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("503 raz, potem zapis: ok po drugiej (idempotentnej) próbie", () =>
    scenario([offer({ patchScript: ["503", "sync"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.strictEqual(mock.patchLog(OFFER).length, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4), IMG(5)]);
    }));

  await test("zerwane połączenie PO zapisie: ok (rozstrzyga odczyt)", () =>
    scenario([offer({ patchScript: ["drop-applied"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(2), IMG(3), IMG(5)]);
    }));

  await test("zerwane połączenie bez zapisu, potem zapis: ok po drugiej próbie", () =>
    scenario([offer({ patchScript: ["drop", "sync"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.strictEqual(mock.patchLog(OFFER).length, 2);
    }));

  await test("odmowa walidacji (422): błąd od razu, jedna próba, galeria nietknięta", () =>
    scenario([offer({ patchScript: ["422"] })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.body.results[0].status, "error");
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("limit zapytań (429) na odczycie: ponowione, usunięcie ok", () =>
    scenario([offer()], { rateLimitFirstN: 1 }, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4), IMG(5)]);
    }));

  await test("oferty nie da się odczytać (403): błąd, bez kopii i bez zapisu", () =>
    scenario([offer({ httpStatus: 403 })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.body.results[0].status, "error");
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 0);
    }));

  await test("11 ofert w jednym żądaniu: odmowa CAŁOŚCI, zero wywołań Allegro", () =>
    scenario([offer()], {}, async (mock) => {
      const targets = Array.from({ length: 11 }, (_, i) => ({
        offerId: String(20000000000 + i),
        removeUrls: [IMG(2)],
      }));
      const r = await remove({ dryRun: false, targets });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  await test("ta sama oferta dwa razy w żądaniu: odmowa", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await remove({
        dryRun: false,
        targets: [
          { offerId: OFFER, removeUrls: [IMG(2)] },
          { offerId: OFFER, removeUrls: [IMG(3)] },
        ],
      });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(mock.calls.length, 0);
    }));

  await test("stary wspólny magazyn kopii NIE jest już nadpisywany (osobny klucz na ofertę)", () =>
    scenario([offer()], {}, async () => {
      await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const dataDir = path.join(env.dataDir, ".data");
      assert.ok(!fs.existsSync(path.join(dataDir, "image-backups.json")));
      assert.ok(
        fs.existsSync(path.join(dataDir, `image-backup.${env.accountId}.${OFFER}.json`)),
      );
    }));

  // =========================== PRZYWRACANIE ===========================

  /** Usunięcie 2 i 4 — wspólny punkt wyjścia testów przywracania. */
  async function removeTwoAndFour() {
    const r = await remove({
      dryRun: false,
      targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }],
    });
    assert.strictEqual(r.body.results[0].status, "ok");
    return r.body.results[0].backupTimestamp;
  }

  await test("przywracanie bez dryRun = PODGLĄD: nic nie zapisane", () =>
    scenario([offer()], {}, async (mock) => {
      const ts = await removeTwoAndFour();
      const r = await restore({ items: [{ offerId: OFFER, backupTimestamp: ts }] });
      assert.strictEqual(r.body.dryRun, true);
      const res = r.body.results[0];
      assert.strictEqual(res.status, "dry-run");
      assert.deepStrictEqual(res.restoredUrls, [IMG(2), IMG(4)]);
      assert.deepStrictEqual(res.targetImages, GALLERY);
      assert.strictEqual(mock.patchLog(OFFER).length, 1, "tylko zapis usunięcia");
    }));

  await test("stary kształt żądania (offerIds, bez dryRun) też jest tylko podglądem", () =>
    scenario([offer()], {}, async (mock) => {
      await removeTwoAndFour();
      const r = await restore({ offerIds: [OFFER] });
      assert.strictEqual(r.body.dryRun, true);
      assert.strictEqual(mock.patchLog(OFFER).length, 1);
    }));

  await test("przywrócenie: zdjęcia wracają NA TE SAME POZYCJE, kopia stanu sprzed zapisana", () =>
    scenario([offer()], {}, async (mock) => {
      const ts = await removeTwoAndFour();
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups[0].reason, "before-restore");
      assert.deepStrictEqual(backups[0].images, [IMG(1), IMG(3), IMG(5)]);
    }));

  await test("drugie przywrócenie tej samej kopii: bez zmian, bez zapisu", () =>
    scenario([offer()], {}, async (mock) => {
      const ts = await removeTwoAndFour();
      await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      const again = await restore({ dryRun: false, items: [{ offerId: OFFER }] });
      assert.strictEqual(again.body.results[0].status, "skipped");
      assert.strictEqual(mock.patchLog(OFFER).length, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("zdjęcie dodane po usunięciu ZOSTAJE po przywróceniu", () =>
    scenario([offer()], {}, async (mock) => {
      const ts = await removeTwoAndFour();
      mock.setOfferImages(OFFER, [IMG(1), IMG(3), IMG(5), IMG(6)]);
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(r.body.results[0].droppedUrls, []);
      assert.deepStrictEqual(mock.offerImages(OFFER), [...GALLERY, IMG(6)]);
    }));

  await test("dwa usunięcia: wskazana PIERWSZA kopia cofa oba, najnowsza — tylko drugie", () =>
    scenario([offer()], {}, async (mock) => {
      const first = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      // Znacznik czasu kopii ma rozdzielczość 1 ms — rozsuwamy zapisy.
      await new Promise((r) => setTimeout(r, 5));
      await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      const latest = await restore({ items: [{ offerId: OFFER }] });
      assert.deepStrictEqual(latest.body.results[0].restoredUrls, [IMG(4)]);
      const r = await restore({
        dryRun: false,
        items: [{ offerId: OFFER, backupTimestamp: first.body.results[0].backupTimestamp }],
      });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
    }));

  await test("Allegro odrzuca stary adres: zdjęcie wgrane ponownie NA TĘ SAMĄ pozycję", () =>
    scenario([offer()], {}, async (mock) => {
      const ts = await removeTwoAndFour();
      mock.setDeadUrls(OFFER, [IMG(2)]);
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.reuploaded.length, 2);
      const fresh = mock.offerImages(OFFER);
      assert.strictEqual(fresh.length, 5);
      assert.strictEqual(fresh[0], IMG(1));
      assert.match(fresh[1], /\/reup\//);
      assert.strictEqual(fresh[2], IMG(3));
      assert.match(fresh[3], /\/reup\//);
      assert.strictEqual(fresh[4], IMG(5));
      assert.match(res.message, /Wgrano ponownie/);
    }));

  await test("adres martwy i pliku nie da się pobrać: błąd, galeria nietknięta", () =>
    scenario([offer()], { uploadFailUrls: [IMG(2)] }, async (mock) => {
      const ts = await removeTwoAndFour();
      mock.setDeadUrls(OFFER, [IMG(2)]);
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "error");
      assert.match(res.message, /nie da się już pobrać/);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(5)]);
    }));

  await test("stara kopia (wspólny magazyn, bez reason): podgląd pokazuje zdjęcia do zdjęcia", () =>
    scenario([offer({ images: [IMG(1), IMG(2), IMG(3)] })], {}, async (mock) => {
      fs.writeFileSync(
        path.join(env.dataDir, ".data", "image-backups.json"),
        JSON.stringify({
          entries: [{ offerId: OFFER, accountId: env.accountId, images: [IMG(1), IMG(2)], timestamp: 1000 }],
        }),
      );
      const preview = await restore({ items: [{ offerId: OFFER }] });
      assert.deepStrictEqual(preview.body.results[0].droppedUrls, [IMG(3)]);
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(2)]);
    }));

  await test("brak kopii: błąd, zero zapisów", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER }] });
      assert.strictEqual(r.body.results[0].status, "error");
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  await test("11 ofert do przywrócenia: odmowa całości", () =>
    scenario([offer()], {}, async (mock) => {
      const items = Array.from({ length: 11 }, (_, i) => ({ offerId: String(30000000000 + i) }));
      const r = await restore({ dryRun: false, items });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
      assert.strictEqual(mock.calls.length, 0);
    }));

  await test("GET kopii jednej oferty (tylko odczyt)", () =>
    scenario([offer()], {}, async () => {
      await removeTwoAndFour();
      const res = await backupsRoute.GET(
        new NextRequest(`http://localhost/api/cleanup/backups?offerId=${OFFER}&accountId=${env.accountId}`),
      );
      const body = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(body.backups.length, 1);
      assert.deepStrictEqual(body.backups[0].images, GALLERY);
    }));

  // =========================== PODMIANA ===========================

  async function replace(fields, file) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set("accountId", env.accountId);
    // Prawdziwy nagłówek JPEG (SOI + SOF0 500×500) — serwer rozpoznaje typ z BAJTÓW, nie z deklaracji.
    form.set("image", file ?? new File([JPEG_500], "nowe.jpg", { type: "image/jpeg" }));
    quiet();
    try {
      const res = await replaceRoute.POST(
        new Request("http://localhost/api/cleanup/replace", { method: "POST", body: form }),
      );
      return { status: res.status, body: await res.json() };
    } finally {
      loud();
    }
  }

  await test("podmiana po przesunięciu numeracji (podgląd): odmowa, bo pod pozycją jest inne zdjęcie", () =>
    scenario([offer({ images: [IMG(1), IMG(3), IMG(4)] })], {}, async (mock) => {
      // UI widział starą galerię: #3 = IMG(3). Po usunięciu IMG(2) w Allegro #3 to IMG(4).
      const r = await replace({ offerId: OFFER, position: "3", expectedUrl: IMG(3), dryRun: "true" });
      assert.strictEqual(r.body.status, "skipped");
      assert.match(r.body.message, /inne zdjęcie/);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  await test("podmiana po przesunięciu numeracji (zapis): odmowa PRZED wgraniem pliku", () =>
    scenario([offer({ images: [IMG(1), IMG(3), IMG(4)] })], {}, async (mock) => {
      const r = await replace({ offerId: OFFER, position: "3", expectedUrl: IMG(3), dryRun: "false" });
      assert.strictEqual(r.body.status, "skipped");
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4)]);
    }));

  await test("podmiana z aktualną pozycją (podgląd): przechodzi", () =>
    scenario([offer()], {}, async () => {
      const r = await replace({ offerId: OFFER, position: "3", expectedUrl: IMG(3), dryRun: "true" });
      assert.strictEqual(r.body.status, "dry-run");
      assert.strictEqual(r.body.oldUrl, IMG(3));
    }));

  // 14.10, produkcja: 9 podmian miniatury z rzędu — nowe zdjęcie na miejscu, ale Allegro
  // zostawia STARE na końcu galerii (wysłano N, po zapisie N+1). Wcześniej: fałszywy błąd.
  await test("podmiana miniatury: Allegro zostawiło stare zdjęcie na końcu → „podmieniono” z ostrzeżeniem i faktyczną galerią", () =>
    scenario([offer({ patchScript: ["extra", "extra"], extraImage: IMG(1) })], {}, async (mock) => {
      const r = await replace({ offerId: OFFER, position: "1", expectedUrl: IMG(1), allowThumbnailReplacement: "true", dryRun: "false" });
      assert.strictEqual(r.body.status, "ok", JSON.stringify(r.body));
      assert.match(r.body.warning, /poprzednie zdjęcie/);
      const actual = mock.offerImages(OFFER);
      assert.deepStrictEqual(r.body.images, actual, "odpowiedź niesie FAKTYCZNĄ galerię");
      assert.strictEqual(actual.length, GALLERY.length + 1);
      assert.strictEqual(actual[0], r.body.newUrl, "nowe zdjęcie jest miniaturą");
      assert.strictEqual(actual[actual.length - 1], IMG(1));
      assert.strictEqual(mock.patchLog(OFFER).length, 1, "bez drugiego zapisu");
    }));

  await test("podmiana: Allegro nie zapisało zmiany → nadal błąd „niepotwierdzone”, nie sukces", () =>
    scenario([offer({ patchScript: ["ignore", "ignore"] })], {}, async () => {
      const r = await replace({ offerId: OFFER, position: "2", expectedUrl: IMG(2), dryRun: "false" });
      assert.notStrictEqual(r.body.status, "ok", JSON.stringify(r.body));
      assert.match(String(r.body.message ?? r.body.error), /nie potwierdził|niepotwierdz/i);
    }));

  // =================== P2: Allegro dokłada stare zdjęcie na koniec galerii ===================

  const CARD = "https://a.allegroimg.com/original/karta/produkt.jpg";

  await test("usuwanie: Allegro dołożyło zdjęcie z karty na koniec → ok z ostrzeżeniem, liczba z odczytu", () =>
    scenario([offer({ patchScript: ["extra"], extraImage: CARD })], {}, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok", JSON.stringify(res));
      assert.strictEqual(res.removed, 2);
      assert.match(res.warning, /karty produktu/);
      assert.match(res.message, /karty produktu/);
      assert.deepStrictEqual(res.actualImages, [IMG(1), IMG(3), IMG(5), CARD]);
      assert.ok(!res.retryUseless);
      assert.strictEqual(mock.patchLog(OFFER).length, 1, "bez drugiego zapisu");
    }));

  await test("usuwanie: Allegro nie wykonało zapisu (galeria jak przed) → niepotwierdzone, ponowienie MA sens", () =>
    scenario([offer({ patchScript: ["ignore", "ignore"] })], {}, async () => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "pending");
      assert.ok(!res.retryUseless, "przy niewykonanym zapisie nie twierdzimy, że ponawianie nic nie da");
    }));

  await test("ponowione usuwanie tej samej galerii nie dopisuje identycznej kopii (właściwa nie wypada z limitu)", () =>
    scenario([offer({ patchScript: ["ignore", "ignore", "ignore", "ignore"] })], {}, async () => {
      const a = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      await new Promise((r) => setTimeout(r, 5));
      const b = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(a.body.results[0].backupTimestamp, b.body.results[0].backupTimestamp);
      const backups = await backupStore.listOfferImageBackups(OFFER, env.accountId);
      assert.strictEqual(backups.length, 1);
    }));

  await test("przywracanie: Allegro zostawiło zdjęcie z karty na końcu → ok z ostrzeżeniem (nie „niepotwierdzone”)", () =>
    scenario([offer()], {}, async (mock) => {
      const first = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }] });
      const ts = first.body.results[0].backupTimestamp;
      mock.setPatchScript(OFFER, ["extra", "extra"]);
      const spec = mock.offerImages(OFFER);
      assert.deepStrictEqual(spec, [IMG(1), IMG(3), IMG(5)]);
      // extraImage w atrapie ustawiamy przez ponowne wstawienie oferty z tym samym stanem
      mock.putOffer({ id: OFFER, name: "Perfumy testowe", images: spec, patchScript: ["extra", "extra"], extraImage: CARD });
      const r = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok", JSON.stringify(res));
      assert.match(res.message, /karty produktu/);
      assert.deepStrictEqual(res.targetImages, [...GALLERY, CARD]);
    }));

  await test("09: komunikat „dołożone” rozpoznaje POPRZEDNIE zdjęcie (karta produktu), a nie „kopię z bazy”", () => {
    const { extraMessage } = require(path.join(OUT_DIR, "lib", "ean-photo-apply.js"));
    const left = extraMessage([IMG(1)], [IMG(1), IMG(2)]);
    assert.match(left, /zostawiło poprzednie zdjęcie/);
    assert.doesNotMatch(left, /w bazie/);
    const unknown = extraMessage([CARD], [IMG(1), IMG(2)]);
    assert.match(unknown, /dołożyło do galerii 1 zdj\./);
  });

  // =================== P3: podmiana — kontrole przed wgraniem, typ z bajtów ===================

  await test("podmiana: plik udający JPEG (tekst) → odmowa PRZED wgraniem, zero uploadów", () =>
    scenario([offer()], {}, async (mock) => {
      const fake = new File([Buffer.from("to nie jest obraz")], "nowe.jpg", { type: "image/jpeg" });
      const r = await replace({ offerId: OFFER, position: "2", expectedUrl: IMG(2), dryRun: "false" }, fake);
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "image_unsupported_type");
      assert.strictEqual(mock.binaryUploads().length, 0);
    }));

  await test("podmiana miniatury bez zgody (zapis) → pominięta PRZED wgraniem pliku", () =>
    scenario([offer()], {}, async (mock) => {
      const r = await replace({ offerId: OFFER, position: "1", expectedUrl: IMG(1), dryRun: "false" });
      assert.strictEqual(r.body.status, "skipped");
      assert.strictEqual(mock.binaryUploads().length, 0);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
    }));

  // ====== 10.11: zdjęcie w OPISIE — galeria i opis jednym zapisem (reguła Allegro z 09.11) ======
  const descStore = require(path.join(OUT_DIR, "lib", "description-backup-store.js"));
  const T = (t) => ({ type: "TEXT", content: `<p>${t}</p>` });
  const P = (url) => ({ type: "IMAGE", url });
  const DESC = { sections: [{ items: [T("Opis produktu")] }, { items: [P(IMG(4))] }, { items: [P(IMG(5)), T("Skład")] }] };
  const RULE = { descriptionImagesInGallery: true };
  const descOffer = (extra = {}) => offer({ description: DESC, ...extra });
  const descImages = (d) => (d?.sections ?? []).flatMap((s) => s.items.filter((i) => i.type === "IMAGE").map((i) => i.url));

  await test("zdjęcie z opisu: znika z galerii I z opisu jednym zapisem, tekst zostaje, ok po odczycie", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2), IMG(4)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "ok", res.message);
      assert.strictEqual(res.removed, 2);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(5)]);
      assert.deepStrictEqual(mock.offerDescription(OFFER), {
        sections: [{ items: [T("Opis produktu")] }, { items: [P(IMG(5)), T("Skład")] }],
      });
      assert.strictEqual(res.descriptionRemoved, 1);
      assert.strictEqual(res.descriptionConfirmed, true);
      assert.match(res.message, /Z opisu usunięto 1 zdjęcie/);
      assert.strictEqual(mock.patchLog(OFFER).length, 1, "jeden zapis");
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1, "opis w tym samym zapisie");
      // Kopie: galeria (remove) i opis (cleanup) z TYM SAMYM znacznikiem.
      const d = await descStore.listOfferDescriptionBackups(OFFER, env.accountId);
      assert.strictEqual(d.length, 1);
      assert.strictEqual(d[0].reason, "cleanup");
      assert.strictEqual(d[0].timestamp, res.backupTimestamp);
      assert.deepStrictEqual(d[0].description, DESC);
      assert.ok(d[0].after, "odcisk zapisanego opisu");
    }));

  await test("zdjęcie z opisu, tryb próbny: zero zapisów, raport mówi, ile zniknie z opisu", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const r = await remove({ targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      const res = r.body.results[0];
      assert.strictEqual(res.status, "dry-run");
      assert.strictEqual(res.descriptionRemoved, 1);
      assert.match(res.message, /Z OPISU oferty zniknie 1 zdjęcie/);
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("zdjęcie SPOZA opisu: dotychczasowa ścieżka, opis nietknięty (bez zapisu opisu)", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      assert.strictEqual(r.body.results[0].status, "ok");
      assert.strictEqual(r.body.results[0].descriptionRemoved, undefined);
      assert.deepStrictEqual(mock.offerImages(OFFER), [IMG(1), IMG(3), IMG(4), IMG(5)]);
      assert.deepStrictEqual(mock.offerDescription(OFFER), DESC);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("opis byłby pusty: opisu NIE zmieniamy, zdjęcie wraca, raport uczciwie mówi dlaczego", () =>
    scenario([offer({ description: { sections: [{ items: [P(IMG(4))] }] } })], RULE, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      const res = r.body.results[0];
      assert.notStrictEqual(res.status, "ok");
      assert.match(res.message, /byłby pusty/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
      assert.ok(mock.offerImages(OFFER).includes(IMG(4)), "Allegro zatrzymało zdjęcie z opisu");
    }));

  await test("Allegro odrzuca opis (422): błąd, galeria i opis nietknięte", () =>
    scenario([descOffer({ descriptionPatchScript: ["422"] })], RULE, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      assert.strictEqual(r.body.results[0].status, "error");
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
      assert.deepStrictEqual(mock.offerDescription(OFFER), DESC);
    }));

  await test("miniatura z opisu bez zgody: pominięta, zero zapisów", () =>
    scenario([descOffer({ description: { sections: [{ items: [T("x"), P(IMG(1))] }] } })], RULE, async (mock) => {
      const r = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(1)] }] });
      assert.strictEqual(r.body.results[0].status, "skipped");
      assert.strictEqual(mock.patchLog(OFFER).length, 0);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  await test("przywrócenie po usunięciu z opisem: galeria i opis wracają (podgląd, potem zapis)", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const rm = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      const ts = rm.body.results[0].backupTimestamp;
      const preview = await restore({ items: [{ offerId: OFFER, backupTimestamp: ts }] });
      assert.strictEqual(preview.body.results[0].status, "dry-run");
      assert.match(preview.body.results[0].message, /Opis też wróci/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 1, "podgląd nic nie zapisał");
      const done = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: ts }] });
      assert.strictEqual(done.body.results[0].status, "ok", done.body.results[0].message);
      assert.match(done.body.results[0].message, /Opis przywrócony/);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
      assert.deepStrictEqual(mock.offerDescription(OFFER), DESC);
    }));

  await test("przywrócenie: opis zmieniony później przez kogoś → galeria wraca, opisu NIE nadpisujemy", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const rm = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      const later = { sections: [{ items: [T("Nowy opis zespołu")] }, { items: [P(IMG(5))] }] };
      mock.setOfferDescription(OFFER, later);
      const done = await restore({
        dryRun: false,
        items: [{ offerId: OFFER, backupTimestamp: rm.body.results[0].backupTimestamp }],
      });
      assert.match(done.body.results[0].message, /Opisu NIE przywrócono/);
      assert.deepStrictEqual(mock.offerDescription(OFFER), later);
      assert.ok(mock.offerImages(OFFER).includes(IMG(4)), "galeria wróciła");
    }));

  await test("karta otwarta przed poprawką: „Przywróć” ze STARSZEJ kopii galerii cofa też opis", () =>
    scenario([descOffer({ images: [IMG(1), IMG(2), IMG(3), IMG(5), IMG(4)] })], RULE, async (mock) => {
      // Stan po dawnej próbie (sama galeria): Allegro dołożyło IMG(4) na koniec; karta pamięta kopię T0.
      const t0 = Date.now() - 60_000;
      await backupStore.saveImageBackup({ offerId: OFFER, accountId: env.accountId, name: "x", images: GALLERY, timestamp: t0, reason: "remove" });
      const rm = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(4)] }] });
      assert.strictEqual(rm.body.results[0].status, "ok", rm.body.results[0].message);
      assert.ok(rm.body.results[0].backupTimestamp > t0);
      const done = await restore({ dryRun: false, items: [{ offerId: OFFER, backupTimestamp: t0 }] });
      assert.strictEqual(done.body.results[0].status, "ok", done.body.results[0].message);
      assert.deepStrictEqual(mock.offerImages(OFFER), GALLERY);
      assert.deepStrictEqual(descImages(mock.offerDescription(OFFER)), [IMG(4), IMG(5)]);
    }));

  await test("przywrócenie kopii BEZ zmiany opisu: opisu nie ruszamy (status jak dotąd)", () =>
    scenario([descOffer()], RULE, async (mock) => {
      const rm = await remove({ dryRun: false, targets: [{ offerId: OFFER, removeUrls: [IMG(2)] }] });
      const done = await restore({
        dryRun: false,
        items: [{ offerId: OFFER, backupTimestamp: rm.body.results[0].backupTimestamp }],
      });
      assert.strictEqual(done.body.results[0].status, "ok");
      assert.doesNotMatch(done.body.results[0].message, /Opis/);
      assert.strictEqual(mock.descriptionPatchLog(OFFER).length, 0);
    }));

  if (failures.length) {
    console.error(`\n${passed} OK, ${failures.length} NIE PRZESZŁO`);
    process.exit(1);
  }
  console.log(`cleanup-remove: ${passed} testów OK`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
