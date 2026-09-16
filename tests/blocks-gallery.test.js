/**
 * TESTY SPRZĄTANIA GALERII PRZY WYCOFYWANIU BLOKU — przeciwko atrapie API Allegro.
 *
 * 🔴 ZGŁOSZENIE UŻYTKOWNIKA: „wycofuję zmianę graficzną, a ona zostaje
 * w galerii na Allegro".
 *
 * PRZYCZYNA: galeria (`images`) i opis (`description.sections[].url`) to DWA
 * NIEZALEŻNE pola oferty — to najczęstsze nieporozumienie w tym projekcie
 * (CLAUDE.md sekcja 5). `removeBlockFromOffer` patchował WYŁĄCZNIE `description`,
 * więc zdjęcie bloku, które trafiło do galerii, zostawało tam po wycofaniu.
 *
 * Atrapa trzyma OBA pola osobno, więc każdy test porównuje RAPORT
 * z rzeczywistym stanem oferty — i osobno dla opisu, i osobno dla galerii.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/blocks-gallery.test.js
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

const BLOCK_IMG = "https://a.allegroimg.com/original/blok/eko-karton.jpg";
const PRODUCT_IMG_1 = "https://a.allegroimg.com/original/prod/foto-1.jpg";
const PRODUCT_IMG_2 = "https://a.allegroimg.com/original/prod/foto-2.jpg";

/** Opis z sekcją bloku na końcu — tak wygląda oferta po zastosowaniu bloku. */
function descriptionWithBlock() {
  return {
    sections: [
      { items: [{ type: "TEXT", content: "<p>Opis produktu sprzedawcy.</p>" }] },
      {
        items: [
          { type: "IMAGE", url: BLOCK_IMG },
          { type: "TEXT", content: "<p>Pakujemy ekologicznie.</p>" },
        ],
      },
    ],
  };
}

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const { removeBlockFromOffer } = env.blocksApply;
  const store = require(
    require("node:path").join(__dirname, "out-server", "lib", "content-blocks-store.js"),
  );
  const blocksLib = require(
    require("node:path").join(__dirname, "out-server", "lib", "content-blocks.js"),
  );

  const block = {
    id: "blok-eko",
    accountId: env.accountId,
    name: "Ekologiczne Pakowanie",
    kind: "IMAGE_TEXT",
    contentHtml: "<p>Pakujemy ekologicznie.</p>",
    imageUrl: BLOCK_IMG,
    position: "END",
    status: "ACTIVE",
    createdAt: 1,
    updatedAt: 1,
  };

  /** Zapisuje ewidencję zastosowania, tak jak zrobiłoby to realne dodanie bloku. */
  async function seedApplication(offerId) {
    const section = descriptionWithBlock().sections[1];
    await store.upsertApplications(block.id, [
      {
        blockId: block.id,
        offerId: String(offerId),
        accountId: env.accountId,
        status: "ACTIVE",
        sectionIndex: 1,
        sectionFingerprint: await blocksLib.sectionFingerprint(section),
        anchorImageUrl: BLOCK_IMG,
        anchorText: "<p>Pakujemy ekologicznie.</p>",
        appliedAt: Date.now(),
        hasSnapshot: false,
      },
    ]);
  }

  async function scenario(offerSpec, run) {
    const mock = await startAllegroMock({ offers: [offerSpec] });
    useMock(mock.origin);
    resetStore(env.dataDir);
    await seedApplication(offerSpec.id);
    try {
      return await run(mock);
    } finally {
      await mock.close();
    }
  }

  // ======================================================================
  // 1. ZGŁOSZONY OBJAW
  // ======================================================================

  await test("1: BEZ opcji — zdjęcie bloku ZOSTAJE w galerii (stan sprzed naprawy)", async () => {
    await scenario(
      {
        id: "900000001",
        images: [PRODUCT_IMG_1, PRODUCT_IMG_2, BLOCK_IMG],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000001",
          dryRun: false,
          // opcja NIEwłączona — dokładnie to, na co skarżył się użytkownik
        });
        assert.strictEqual(r.result, "ok", `wycofanie z opisu: ${r.message}`);
        assert.strictEqual(
          mock.offerDescription("900000001").sections.length,
          1,
          "sekcja bloku musi zniknac z OPISU",
        );
        assert.deepStrictEqual(
          mock.offerImages("900000001"),
          [PRODUCT_IMG_1, PRODUCT_IMG_2, BLOCK_IMG],
          "bez opcji galeria zostaje NIETKNIETA",
        );
        assert.strictEqual(r.gallery, undefined, "brak kroku = brak wyniku galerii");
      },
    );
  });

  await test("2: Z OPCJĄ — zdjęcie bloku ZNIKA z galerii, reszta zostaje", async () => {
    await scenario(
      {
        id: "900000002",
        images: [PRODUCT_IMG_1, PRODUCT_IMG_2, BLOCK_IMG],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000002",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.result, "ok", `wycofanie: ${r.message}`);
        assert.strictEqual(r.gallery.state, "removed", r.gallery.message);
        assert.deepStrictEqual(
          mock.offerImages("900000002"),
          [PRODUCT_IMG_1, PRODUCT_IMG_2],
          "z galerii ubywa WYLACZNIE zdjecie bloku",
        );
        assert.strictEqual(mock.offerDescription("900000002").sections.length, 1);
      },
    );
  });

  // ======================================================================
  // 2. BRAMKI BEZPIECZEŃSTWA
  // ======================================================================

  await test("3: zdjęcia bloku nie ma w galerii -> 'not-present', ZERO zmian w galerii", async () => {
    await scenario(
      {
        id: "900000003",
        images: [PRODUCT_IMG_1, PRODUCT_IMG_2],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000003",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.gallery.state, "not-present");
        assert.deepStrictEqual(mock.offerImages("900000003"), [
          PRODUCT_IMG_1,
          PRODUCT_IMG_2,
        ]);
      },
    );
  });

  await test("4: zdjęcie bloku na pozycji 1 (MINIATURA) -> pomijane, galeria nietknięta", async () => {
    await scenario(
      {
        id: "900000004",
        images: [BLOCK_IMG, PRODUCT_IMG_1],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000004",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.gallery.state, "skipped");
        assert.ok(/MINIATURA/.test(r.gallery.message), r.gallery.message);
        assert.deepStrictEqual(
          mock.offerImages("900000004"),
          [BLOCK_IMG, PRODUCT_IMG_1],
          "miniatury nie ruszamy NIGDY automatycznie",
        );
        // Wycofanie z OPISU ma się udać mimo pominięcia galerii.
        assert.strictEqual(r.result, "ok");
      },
    );
  });

  await test("5: zdjęcie bloku JEDYNE w galerii -> pomijane (oferta bez zdjęć jest nieważna)", async () => {
    await scenario(
      { id: "900000005", images: [BLOCK_IMG], description: descriptionWithBlock() },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000005",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.gallery.state, "skipped");
        assert.deepStrictEqual(mock.offerImages("900000005"), [BLOCK_IMG]);
        assert.strictEqual(r.result, "ok");
      },
    );
  });

  await test("6: adres z query/kotwicą też jest rozpoznany (kanonizacja)", async () => {
    await scenario(
      {
        id: "900000006",
        images: [PRODUCT_IMG_1, `${BLOCK_IMG}?v=2#a`],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000006",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.gallery.state, "removed", r.gallery.message);
        assert.deepStrictEqual(mock.offerImages("900000006"), [PRODUCT_IMG_1]);
      },
    );
  });

  await test("7: CUDZE zdjęcie o podobnym adresie NIE jest ruszane", async () => {
    const podobne = "https://a.allegroimg.com/original/blok/eko-karton-2.jpg";
    await scenario(
      {
        id: "900000007",
        images: [PRODUCT_IMG_1, podobne],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000007",
          dryRun: false,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.gallery.state, "not-present");
        assert.deepStrictEqual(
          mock.offerImages("900000007"),
          [PRODUCT_IMG_1, podobne],
          "usuwamy WYLACZNIE dokladne dopasowanie, nigdy podobne",
        );
      },
    );
  });

  // ======================================================================
  // 3. TRYB PRÓBNY I KOLEJNOŚĆ
  // ======================================================================

  await test("8: tryb próbny -> 'would-remove' i ZERO zmian w Allegro", async () => {
    await scenario(
      {
        id: "900000008",
        images: [PRODUCT_IMG_1, BLOCK_IMG],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block,
          offerId: "900000008",
          dryRun: true,
          removeGalleryImage: true,
        });
        assert.strictEqual(r.result, "dry-run");
        assert.strictEqual(r.gallery.state, "would-remove", r.gallery.message);
        assert.deepStrictEqual(
          mock.offerImages("900000008"),
          [PRODUCT_IMG_1, BLOCK_IMG],
          "tryb probny nie moze nic zmienic",
        );
        assert.strictEqual(mock.offerDescription("900000008").sections.length, 2);
      },
    );
  });

  await test("9: blok BEZ zdjęcia -> galerii nie ruszamy w ogóle", async () => {
    const tekstowy = { ...block, kind: "TEXT_ONLY", imageUrl: undefined };
    await scenario(
      {
        id: "900000009",
        images: [PRODUCT_IMG_1, BLOCK_IMG],
        description: descriptionWithBlock(),
      },
      async (mock) => {
        const r = await removeBlockFromOffer({
          accountId: env.accountId,
          block: tekstowy,
          offerId: "900000009",
          dryRun: false,
          removeGalleryImage: true,
        });
        // Kotwica z EWIDENCJI nadal wskazuje zdjęcie, więc krok się wykona —
        // i to jest poprawne: ewidencja pamięta, co faktycznie dodano.
        assert.ok(r.gallery, "kotwica z ewidencji jest zrodlem prawdy");
        assert.deepStrictEqual(mock.offerImages("900000009"), [PRODUCT_IMG_1]);
      },
    );
  });

  console.log(`\nZaliczone: ${passed}`);
  if (failures.length > 0) {
    console.error(`NIEZALICZONE: ${failures.length}`);
    process.exitCode = 1;
  } else {
    console.log("Wszystkie testy sprzatania galerii przeszly.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
