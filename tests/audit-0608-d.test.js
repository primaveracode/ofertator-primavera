/**
 * Audyt 06/08 z 07.12.2026, pakiet D („czas i drobne”) — atrapa Allegro, podstawione API Anthropic
 * (bez realnych wywołań i kosztu), magazyn w plikach:
 *  - D8: ocena AI dubli w budżecie czasu — po nim „nie podjęto próby”, bez kolejnych wywołań modelu,
 *  - D15: przywracanie — Allegro odrzuca ACTIVATE → błąd z powodem, nie „sprawdź za chwilę”,
 *  - D16: lista wyjątków — zmiany z dwóch kart scalane, stara karta bez listy bazowej → odmowa,
 *  - D17: wznawianie wyłączone, a END nieudany → informacja przy ofercie,
 *  - D18: szacunek kosztu AI liczy uwagi reguł,
 *  - D19: numer oferty z zerem na początku odrzucany,
 *  - M2: karta z zaufanymi zdjęciami → bez kopii i bez PATCH,
 *  - M12: oferta zapisywana gdzie indziej (blokada) → bez zapisu,
 *  - M13: oferta bez tytułu nie idzie w 08 do modelu.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/audit-0608-d.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, useMock, resetStore, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack.split("\n").slice(0, 3).join("\n   ") : err}`);
  }
}

const EAN = "5901234123457";

/** Podstawione API Anthropic + przesuwany zegar (D8: budżet czasu bez czekania). */
const anthropic = { calls: 0, onCall: null };
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.anthropic.com/")) {
    anthropic.calls++;
    const body = JSON.parse(init.body);
    if (anthropic.onCall) anthropic.onCall(body);
    // Każda grupa: jeden produkt z niską pewnością (bez rozstrzygnięć) — liczy się tylko przebieg.
    const keys = Array.from(body.messages[0].content.matchAll(/"klucz": "([^"]+)"/g)).map((m) => m[1]);
    const ids = (k) => Array.from(body.messages[0].content.split(`"klucz": "${k}"`)[1].split('"klucz"')[0].matchAll(/"id": "(\d+)"/g)).map((m) => m[1]);
    const grupy = keys.map((k) => ({ klucz: k, produkty: [{ oferty: ids(k), pewnosc: "niska", uzasadnienie: "atrapa" }] }));
    return new Response(
      JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ grupy }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return realFetch(url, init);
};
const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const dedupApply = env.dedupApply;

  async function scenario(offers, run) {
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    resetStore(env.dataDir);
    anthropic.calls = 0;
    anthropic.onCall = null;
    clockOffset = 0;
    try {
      return await run(mock);
    } finally {
      clockOffset = 0;
      await mock.close();
    }
  }

  // ---- D8 ----
  await test("D8: ocena AI po budżecie czasu -> reszta grup „nie podjęto próby”, bez kolejnych wywołań", async () => {
    // 17 grup z parą niepewną (kolory) = 3 wywołania po 8 grup; pierwsze dwa idą naraz.
    const offers = [];
    const groups = [];
    for (let g = 0; g < 17; g++) {
      // Powiązanie kartą produktu (bez EAN-u) — różne kolory w tytułach = para niepewna, do AI.
      const productId = `prod-d8-${g}`;
      const a = String(962000000 + g * 2);
      const b = String(962000001 + g * 2);
      offers.push({ id: a, productId, name: "Lakier OPI czerwony 15 ml" }, { id: b, productId, name: "Lakier OPI różowy 15 ml" });
      groups.push({ key: `k${g}`, offerIds: [a, b] });
    }
    await scenario(offers, async () => {
      // Pierwsze wywołanie „trwa” 240 s — kolejne porcje widzą przekroczony budżet.
      anthropic.onCall = () => {
        clockOffset = 240_000;
      };
      const route = require(path.join(OUT_DIR, "app", "api", "dedup", "ai", "route.js"));
      const res = await route.POST(
        new Request("http://localhost/api/dedup/ai", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accountId: env.accountId, model: "claude-haiku-5-5", groups }),
        }),
      );
      const body = await res.json();
      assert.strictEqual(res.status, 200);
      const skipped = body.groups.filter((g) => /nie podjęto próby \(limit czasu żądania\)/.test(g.skipped ?? ""));
      assert.ok(skipped.length >= 1, `grupy bez próby: ${skipped.length}; ${JSON.stringify(body).slice(0, 600)}`);
      assert.ok(anthropic.calls <= 2, `wywołań modelu: ${anthropic.calls} (trzecie nie powinno ruszyć)`);
    });
  });

  // ---- D15 ----
  await test("D15: Allegro odrzuca ACTIVATE -> RESTORE_FAILED z powodem, nie „sprawdź za chwilę”", async () => {
    await scenario(
      [{ id: "963000001", ean: EAN, status: "ENDED", taskStatus: "FAIL", taskMessage: "Oferta zablokowana przez Allegro" }],
      async (mock) => {
        const r = await dedupApply.restoreDuplicateOffers({ accountId: env.accountId, offerIds: ["963000001"], dryRun: false });
        assert.strictEqual(r.results[0].status, "RESTORE_FAILED");
        assert.match(r.results[0].message, /Allegro odrzuciło przywrócenie: Oferta zablokowana przez Allegro/);
        assert.strictEqual(mock.offerStatus("963000001"), "ENDED");
      },
    );
  });

  // ---- D17 ----
  await test("D17: wznawianie wyłączone, END nieudany -> informacja przy ofercie", async () => {
    const SURV = "963100009";
    await scenario(
      [
        { id: "963100001", ean: EAN, name: "Krem Nivea 50 ml", republish: true, taskStatus: "FAIL", taskMessage: "odmowa" },
        { id: SURV, ean: EAN, name: "Krem Nivea 50 ml" },
      ],
      async (mock) => {
        const r = await dedupApply.endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["963100001"],
          groupMembers: { g: ["963100001", SURV] },
          dryRun: false,
        });
        const item = r.results.find((x) => x.offerId === "963100001");
        assert.notStrictEqual(item.status, "CLOSE_CONFIRMED");
        assert.strictEqual(mock.offerRepublish("963100001"), false, "wznawianie wyłączone przed END");
        assert.match(item.message, /Wznawianie Allegro tej oferty wyłączono przed próbą zakończenia/);
      },
    );
  });

  // ---- D19 ----
  await test("D19: numer oferty z zerem na początku -> odmowa (no_offers), nic nie wysłano", async () => {
    await scenario([{ id: "963200001", ean: EAN }], async (mock) => {
      await assert.rejects(
        () => dedupApply.endDuplicateOffers({ accountId: env.accountId, offerIds: ["0963200001"], groupMembers: {}, dryRun: false }),
        (e) => e.code === "no_offers",
      );
      assert.strictEqual(mock.countCalls("PUT "), 0);
    });
  });

  // ---- D16 ----
  await test("D16: lista wyjątków — zmiany z dwóch kart scalone; karta bez listy bazowej -> odmowa", async () => {
    resetStore(env.dataDir);
    const route = require(path.join(OUT_DIR, "app", "api", "dedup", "allowlist", "route.js"));
    const post = async (body) => {
      const res = await route.POST(
        new Request("http://localhost/api/dedup/allowlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      );
      return { status: res.status, body: await res.json() };
    };
    const base = { offerIds: ["1000000001"], eans: [] };
    assert.strictEqual((await post({ offerIds: ["1000000001"], eans: [], base: { offerIds: [], eans: [] } })).status, 200);
    // Dwie karty otwarte na tej samej liście: pierwsza dodaje ofertę, druga EAN i usuwa 1000000001.
    assert.strictEqual((await post({ offerIds: ["1000000001", "1000000002"], eans: [], base })).status, 200);
    const r = await post({ offerIds: [], eans: ["590 1234 123457"], base });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body, { offerIds: ["1000000002"], eans: ["5901234123457"] }, "wpis z pierwszej karty został");
    const stale = await post({ offerIds: [], eans: [] });
    assert.strictEqual(stale.status, 400);
    assert.strictEqual(stale.body.code, "stale_client");
    const store = require(path.join(OUT_DIR, "lib", "dedup-store.js"));
    assert.deepStrictEqual(await store.getDedupAllowlist(), { offerIds: ["1000000002"], eans: ["5901234123457"] }, "stara karta nic nie skasowała");
  });

  // ---- D18 ----
  await test("D18: szacunek kosztu AI liczy uwagi reguł (wejście wyżej niż sam tytuł i opis)", async () => {
    const ai = require(path.join(OUT_DIR, "lib", "dedup-ai.js"));
    const est = ai.estimateDedupAiCost("claude-haiku-5-5", [3]);
    const without = Math.ceil((ai.DEDUP_AI_SYSTEM_PROMPT.length + 3 * (260 + ai.DEDUP_AI_LIMITS.descriptionChars)) / 2.8);
    assert.ok(est.inputTokens > without, `${est.inputTokens} > ${without}`);
    assert.ok(est.inputTokens < without * 1.3, "bez przesady (≤ +30 %)");
  });

  // ---- M2, M12 ----
  const apply = require(path.join(OUT_DIR, "lib", "ean-photo-apply.js"));
  const IMG = (n) => `https://a.allegroimg.com/original/1a/c0ffee${n}`;
  const item = (offerId) => ({ accountId: env.accountId, offerId, expected: [IMG("01"), IMG("02")], target: [IMG("02"), IMG("01")] });

  await test("M2: karta z zaufanymi zdjęciami (trustedContent ∋ images) -> pominięta, bez kopii i PATCH", async () => {
    await scenario([{ id: "964000001", name: "Szampon 400 ml", images: [IMG("01"), IMG("02")], productTrustedPaths: ["images", "name"] }], async (mock) => {
      const r = await apply.applyOfferPhotos(item("964000001"), { dryRun: false });
      assert.strictEqual(r.status, "skipped");
      assert.match(r.message, /Karta produktu Allegro wymusza swoje zdjęcia/);
      assert.strictEqual(mock.countCalls("PATCH "), 0);
      assert.strictEqual(r.backupTimestamp, null);
      assert.deepStrictEqual(mock.offerImages("964000001"), [IMG("01"), IMG("02")]);
    });
  });

  await test("M2 kontrola: karta bez zaufanych zdjęć -> zapis jak dotąd", async () => {
    await scenario([{ id: "964000002", name: "Szampon 400 ml", images: [IMG("01"), IMG("02")], productTrustedPaths: ["name"] }], async (mock) => {
      const r = await apply.applyOfferPhotos(item("964000002"), { dryRun: false });
      assert.strictEqual(r.status, "ok", r.message);
      assert.deepStrictEqual(mock.offerImages("964000002"), [IMG("02"), IMG("01")]);
    });
  });

  await test("M12: oferta zapisywana gdzie indziej (blokada zajęta) -> bez zapisu; po zwolnieniu zapis przechodzi", async () => {
    await scenario([{ id: "964000003", name: "Szampon 400 ml", images: [IMG("01"), IMG("02")] }], async (mock) => {
      const release = await storage.tryLock(`ean-photo-apply.${env.accountId}.964000003`, 60_000);
      assert.ok(release);
      const r = await apply.applyOfferPhotos(item("964000003"), { dryRun: false });
      assert.strictEqual(r.status, "skipped");
      assert.match(r.message, /właśnie zapisywana/);
      assert.strictEqual(mock.countCalls("PATCH "), 0);
      await release();
      const r2 = await apply.applyOfferPhotos(item("964000003"), { dryRun: false });
      assert.strictEqual(r2.status, "ok", r2.message);
      // Blokada zwolniona także po zapisie — kolejny zapis nie czeka na TTL.
      const again = await storage.tryLock(`ean-photo-apply.${env.accountId}.964000003`, 1_000);
      assert.ok(again, "blokada zwolniona po zapisie");
      await again();
    });
  });

  // ---- M13 ----
  await test("M13: oferta bez tytułu w 08 -> wykluczona (nie da się sprawdzić NIVEA)", async () => {
    const mp = require(path.join(OUT_DIR, "lib", "thumbnail-multipack.js"));
    assert.match(mp.thumbnailExclusionFor("  ").reason, /bez tytułu/);
    assert.strictEqual(mp.thumbnailExclusionFor("Szampon 400 ml"), null);
  });

  global.fetch = realFetch;
  Date.now = realNow;
  console.log(`\naudit-0608-d: ${passed} OK, ${failures.length} nie przeszło`);
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
