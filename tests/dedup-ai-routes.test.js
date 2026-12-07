/**
 * TESTY TRASY OCENY AI DUBLI (`POST /api/dedup/ai`, D-32 z 23.11.2026) — atrapa Allegro
 * i PODSTAWIONE API Anthropic (żadnego realnego wywołania, żadnego kosztu).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-ai-routes.test.js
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
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.message ? err.message : err}`);
  }
}

const EAN = "5901234123457";
const KEY = "05901234123457";

/** Podstawione API Anthropic: kolejka odpowiedzi + licznik wywołań. */
const anthropic = { calls: [], replies: [] };
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.anthropic.com/")) {
    anthropic.calls.push(JSON.parse(init.body));
    const reply = anthropic.replies.shift() ?? { status: 500, body: { error: { message: "brak odpowiedzi w kolejce" } } };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }
  return realFetch(url, init);
};
const modelReply = (grupy, usage = { input_tokens: 1000, output_tokens: 200 }) => ({
  status: 200,
  body: { content: [{ type: "text", text: JSON.stringify({ grupy }) }], stop_reason: "end_turn", usage },
});

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";
  const route = require(path.join(OUT_DIR, "app", "api", "dedup", "ai", "route.js"));
  const post = async (body) => {
    const res = await route.POST(
      new Request("http://localhost/api/dedup/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    return { status: res.status, body: await res.json() };
  };

  async function scenario(offers, run) {
    const mock = await startAllegroMock({ offers });
    useMock(mock.origin);
    resetStore(env.dataDir);
    anthropic.calls.length = 0;
    anthropic.replies.length = 0;
    try {
      return await run(mock);
    } finally {
      await mock.close();
    }
  }

  const colors = [
    { id: "960000001", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
    { id: "960000002", ean: EAN, name: "Lakier OPI różowy 15 ml" },
    { id: "960000003", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
  ];
  const ids = colors.map((o) => o.id);

  await test("model spoza listy -> 400 model_not_allowed, zero wywolan", async () => {
    await scenario(colors, async () => {
      const r = await post({ accountId: env.accountId, model: "claude-opus-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "model_not_allowed");
      assert.strictEqual(anthropic.calls.length, 0);
    });
  });

  await test("ponad limit grup -> odmowa CALOSCI (too_many_groups)", async () => {
    await scenario([], async () => {
      const groups = Array.from({ length: 41 }, (_, i) => ({ key: `k${i}`, offerIds: ["1", "2"] }));
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_groups");
    });
  });

  await test("grupa bez par niepewnych -> pominieta bez wywolania AI", async () => {
    await scenario(
      [
        { id: "960000011", ean: EAN, name: "Krem Nivea 50 ml" },
        { id: "960000012", ean: EAN, name: "Krem Nivea 50 ml" },
      ],
      async () => {
        const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ["960000011", "960000012"] }] });
        assert.strictEqual(r.status, 200);
        assert.match(r.body.groups[0].skipped, /nic do oceny/);
        assert.strictEqual(anthropic.calls.length, 0);
        assert.strictEqual(r.body.costUsd, 0);
      },
    );
  });

  await test("ocena: AI rozdziela kolory -> rozstrzygniecia DIFFERENT, zapis, drugi raz z pamieci bez kosztu", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(
        modelReply([
          {
            klucz: KEY,
            produkty: [
              { oferty: ["960000001", "960000003"], pewnosc: "wysoka", uzasadnienie: "czerwony" },
              { oferty: ["960000002"], pewnosc: "wysoka", uzasadnienie: "różowy" },
            ],
          },
        ]),
      );
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(anthropic.calls.length, 1);
      const call = anthropic.calls[0];
      assert.strictEqual(call.model, "claude-haiku-5-5");
      assert.deepStrictEqual(call.thinking, { type: "disabled" });
      assert.ok(!("temperature" in call), "Haiku 5.5 nie przyjmuje temperature");
      assert.ok(call.messages[0].content.includes("Lakier OPI różowy 15 ml"), "treść ofert pobrana przez serwer");
      const g = r.body.groups[0];
      assert.deepStrictEqual(
        g.verdicts.map((v) => `${v.a}|${v.b}|${v.relation}`),
        ["960000001|960000002|DIFFERENT", "960000002|960000003|DIFFERENT"],
      );
      assert.ok(r.body.costUsd > 0);
      // Drugi raz: wszystkie pary niepewne rozstrzygnięte → z pamięci, bez wywołania.
      const r2 = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(anthropic.calls.length, 1, "drugie uruchomienie bez wywołania AI");
      assert.strictEqual(r2.body.groups[0].fromCache, true);
      assert.strictEqual(r2.body.costUsd, 0);
    });
  });

  await test("niespojna odpowiedz AI -> grupa pominieta, nic nie zapisane", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(modelReply([{ klucz: KEY, produkty: [{ oferty: ["960000001"], pewnosc: "wysoka" }] }]));
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.match(r.body.groups[0].skipped, /nie przypisało wszystkich ofert/);
      assert.strictEqual(r.body.groups[0].verdicts.length, 0);
    });
  });

  await test("limit Anthropic (429) -> blad 429 z retryAfter, bez zgadywania", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push({ status: 429, body: { error: { message: "rate limit" } } });
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 429);
      assert.strictEqual(r.body.code, "rate_limited");
    });
  });

  await test("oferty nie ma w Allegro -> grupa pominieta z powodem", async () => {
    await scenario(colors.slice(0, 2), async () => {
      const r = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.match(r.body.groups[0].skipped, /nie udało się pobrać ofert 960000003/);
      assert.strictEqual(anthropic.calls.length, 0);
    });
  });

  await test("D-33: odczyt rozstrzygniec porcjami (1201 par) — wyniki na swoich miejscach", async () => {
    resetStore(env.dataDir);
    const aiServer = require(path.join(OUT_DIR, "lib", "dedup-ai-server.js"));
    const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
    const pairs = Array.from({ length: 1201 }, (_, i) => [
      { id: String(970000000 + i), name: `Lakier ${i}`, rawEan: EAN },
      { id: "979999999", name: "Lakier wzorcowy", rawEan: EAN },
    ]);
    const verdict = (relation) => ({ relation, reason: "atrapa", model: "claude-haiku-5-5", at: "2026-11-23T10:00:00Z" });
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[0]), verdict("SAME"));
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[600]), verdict("DIFFERENT"));
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[1200]), verdict("SAME"));
    const rows = await aiServer.readPairVerdicts(pairs);
    assert.strictEqual(rows.length, 1201);
    assert.deepStrictEqual(
      rows.map((r, i) => (r ? `${i}:${r.relation}` : null)).filter(Boolean),
      ["0:SAME", "600:DIFFERENT", "1200:SAME"],
    );
  });

  // ---- Audyt 07.12 (D3): pamięć rozstrzygnięć ---------------------------------------------------
  const oneProduct = (pewnosc) =>
    modelReply([{ klucz: KEY, produkty: [{ oferty: ids, pewnosc, uzasadnienie: "ten sam lakier" }] }]);

  await test("D3: inny model -> nowa ocena, nie werdykt innego modelu z pamieci", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(oneProduct("wysoka"));
      await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(anthropic.calls.length, 1);
      anthropic.replies.push(oneProduct("wysoka"));
      const r = await post({ accountId: env.accountId, model: "claude-sonnet-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(anthropic.calls.length, 2, "Sonnet ocenia od nowa");
      assert.strictEqual(anthropic.calls[1].model, "claude-sonnet-5-5");
      assert.ok(!r.body.groups[0].fromCache);
    });
  });

  await test("D3: ponowna ocena bez wysokiej pewnosci kasuje stary werdykt „ten sam”", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(oneProduct("wysoka"));
      const r1 = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.deepStrictEqual(r1.body.groups[0].verdicts.map((v) => v.relation), ["SAME", "SAME"]);
      // Ponowna ocena (inny model, więc bez pamięci) — model nie jest pewny.
      anthropic.replies.push(oneProduct("niska"));
      const r2 = await post({ accountId: env.accountId, model: "claude-sonnet-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r2.body.groups[0].verdicts.length, 0);
      // Stary „ten sam” Haiku zniknął: Haiku nie bierze go już z pamięci, tylko pyta model.
      anthropic.replies.push(oneProduct("wysoka"));
      const r3 = await post({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(anthropic.calls.length, 3, "werdykt z pamięci usunięty — kolejne wywołanie");
      assert.ok(!r3.body.groups[0].fromCache);
    });
  });

  await test("D3: klucz sprzed zmiany odcisku — sprzeciw „inny produkt” zostaje, dawny „ten sam” nie", async () => {
    resetStore(env.dataDir);
    const aiServer = require(path.join(OUT_DIR, "lib", "dedup-ai-server.js"));
    const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
    const mk = (i) => [
      { id: String(971000000 + i), name: `Lakier ${i}`, rawEan: EAN, descriptionText: `opis ${i}` },
      { id: "971999999", name: "Lakier wzorcowy", rawEan: EAN, descriptionText: "opis wzorca" },
    ];
    const pairs = [mk(0), mk(1), mk(2), mk(3)];
    const verdict = (relation) => ({ relation, reason: "atrapa", model: "claude-haiku-5-5", at: "2026-12-01T10:00:00Z" });
    await storage.writeJson(aiServer.legacyPairVerdictKey(...pairs[0]), verdict("DIFFERENT"));
    await storage.writeJson(aiServer.legacyPairVerdictKey(...pairs[1]), verdict("SAME"));
    await storage.writeJson(aiServer.legacyPairVerdictKey(...pairs[2]), verdict("DIFFERENT"));
    await storage.writeJson(aiServer.pairVerdictKey(...pairs[2]), verdict("SAME"));
    const r = await aiServer.readPairVerdictsChecked(pairs);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(
      r.rows.map((x) => (x ? x.relation : null)),
      ["DIFFERENT", null, "SAME", null],
      "stary DIFFERENT działa, stary SAME nie, nowy klucz ma pierwszeństwo",
    );
  });

  // ---- POST /api/dedup/ai-verify — weryfikacja AI wszystkich dubli (03.12.2026) ----------------
  const verifyRoute = require(path.join(OUT_DIR, "app", "api", "dedup", "ai-verify", "route.js"));
  const postVerify = async (body) => {
    const res = await verifyRoute.POST(
      new Request("http://localhost/api/dedup/ai-verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  const same = [
    { id: "961000001", ean: EAN, name: "Krem Nivea 50 ml" },
    { id: "961000002", ean: EAN, name: "Krem Nivea 50 ml" },
    { id: "961000003", ean: EAN, name: "Krem Nivea 50 ml" },
  ];
  const sameIds = same.map((x) => x.id);

  await test("weryfikacja: model spoza listy -> 400 model_not_allowed, zero wywolan", async () => {
    await scenario(same, async () => {
      const r = await postVerify({ accountId: env.accountId, model: "claude-opus-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "model_not_allowed");
      assert.strictEqual(anthropic.calls.length, 0);
    });
  });

  await test("weryfikacja: ponad 200 ofert w zadaniu -> odmowa CALOSCI (too_many_offers)", async () => {
    await scenario([], async () => {
      const recheckIds = Array.from({ length: 201 }, (_, i) => String(962000000 + i));
      const r = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [], recheckIds });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.body.code, "too_many_offers");
    });
  });

  await test("weryfikacja: zamknieta i nieistniejaca oferta -> stan z ODCZYTU, grupa przestaje byc dublem bez AI", async () => {
    await scenario(
      [
        { id: "961000011", ean: EAN, name: "Krem Nivea 50 ml" },
        { id: "961000012", ean: EAN, name: "Krem Nivea 50 ml", status: "ENDED" },
        { id: "961000020", ean: EAN, name: "Krem Nivea 50 ml" },
      ],
      async () => {
        const r = await postVerify({
          accountId: env.accountId,
          model: "claude-haiku-5-5",
          groups: [{ key: KEY, offerIds: ["961000011", "961000012", "961000013"] }],
          recheckIds: ["961000020"],
        });
        assert.strictEqual(r.status, 200);
        const g = r.body.groups[0];
        assert.strictEqual(g.outcome, "ZAMKNIETE");
        assert.deepStrictEqual(
          g.states.map((s) => `${s.offerId}:${s.state}`),
          ["961000011:aktywna", "961000012:zamknieta", "961000013:brak"],
        );
        assert.strictEqual(g.states[1].status, "ENDED");
        assert.match(g.skipped, /tylko jedna oferta/);
        assert.strictEqual(anthropic.calls.length, 0, "bez AI — nie ma czego porównywać");
        assert.strictEqual(r.body.costUsd, 0);
        assert.deepStrictEqual(r.body.rechecked.map((s) => `${s.offerId}:${s.state}`), ["961000020:aktywna"]);
        assert.ok(r.body.offers.some((o) => o.id === "961000020"), "wrócona oferta ze świeżymi danymi");
        assert.strictEqual(r.body.rateLimited, false);
      },
    );
  });

  await test("weryfikacja: pewne duble -> AI potwierdza (DUBEL), polecenie weryfikacji, drugi raz z pamieci", async () => {
    await scenario(same, async () => {
      anthropic.replies.push(
        modelReply([{ klucz: KEY, produkty: [{ oferty: sameIds, pewnosc: "wysoka", uzasadnienie: "ten sam krem" }] }]),
      );
      const r = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(anthropic.calls.length, 1, "pewne duble też idą do AI (prośba 03.12)");
      assert.match(anthropic.calls[0].system, /TRYB WERYFIKACJI/);
      const g = r.body.groups[0];
      assert.strictEqual(g.outcome, "DUBEL");
      assert.strictEqual(g.verdicts.length, 0, "AI zgodne z regułami — nic do nadpisania");
      assert.strictEqual(r.body.aiCalls, 1);
      assert.ok(r.body.costUsd > 0);
      const r2 = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(anthropic.calls.length, 1, "powtórka bez wywołania AI");
      assert.strictEqual(r2.body.groups[0].fromCache, true);
      assert.strictEqual(r2.body.groups[0].outcome, "DUBEL");
      assert.strictEqual(r2.body.costUsd, 0);
      // Inny model = nowa ocena (pamięć jest per model).
      anthropic.replies.push(
        modelReply([{ klucz: KEY, produkty: [{ oferty: sameIds, pewnosc: "wysoka", uzasadnienie: "ten sam krem" }] }]),
      );
      const r3 = await postVerify({ accountId: env.accountId, model: "claude-sonnet-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(anthropic.calls.length, 2);
      assert.strictEqual(anthropic.calls[1].model, "claude-sonnet-5-5");
      assert.deepStrictEqual(anthropic.calls[1].thinking, { type: "between_tools" });
      assert.strictEqual(r3.body.groups[0].fromCache, undefined);
    });
  });

  await test("weryfikacja: falszywy alarm -> ROZNE, rozstrzygniecia DIFFERENT zapisane dla zamykania", async () => {
    await scenario(colors, async () => {
      anthropic.replies.push(
        modelReply([
          {
            klucz: KEY,
            produkty: [
              { oferty: ["960000001"], pewnosc: "wysoka", uzasadnienie: "czerwony" },
              { oferty: ["960000002"], pewnosc: "wysoka", uzasadnienie: "różowy" },
              { oferty: ["960000003"], pewnosc: "wysoka", uzasadnienie: "inny" },
            ],
          },
        ]),
      );
      const r = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: ids }] });
      assert.strictEqual(r.status, 200);
      const g = r.body.groups[0];
      assert.strictEqual(g.outcome, "ROZNE");
      assert.ok(g.verdicts.length > 0 && g.verdicts.every((v) => v.relation === "DIFFERENT"));
      const aiServer = require(path.join(OUT_DIR, "lib", "dedup-ai-server.js"));
      const byId = new Map(r.body.offers.map((o) => [o.id, o]));
      const stored = await aiServer.readPairVerdicts([[byId.get("960000001"), byId.get("960000003")]]);
      assert.strictEqual(stored[0] && stored[0].relation, "DIFFERENT", "serwer przy END zobaczy rozstrzygnięcie");
    });
  });

  await test("weryfikacja: niespojna odpowiedz AI -> NIEOCENIONE, stan ofert i tak zwrocony", async () => {
    await scenario(same, async () => {
      anthropic.replies.push(modelReply([{ klucz: KEY, produkty: [{ oferty: ["961000001"], pewnosc: "wysoka" }] }]));
      const r = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.groups[0].outcome, "NIEOCENIONE");
      assert.match(r.body.groups[0].skipped, /nie przypisało wszystkich ofert/);
      assert.strictEqual(r.body.offers.length, 3);
    });
  });

  await test("weryfikacja: limit Anthropic (429) -> 200, grupy NIEOCENIONE, stany zwrocone", async () => {
    await scenario(same, async () => {
      anthropic.replies.push({ status: 429, body: { error: { message: "rate limit" } } });
      const r = await postVerify({ accountId: env.accountId, model: "claude-haiku-5-5", groups: [{ key: KEY, offerIds: sameIds }] });
      assert.strictEqual(r.status, 200, "świeży odczyt jest wartością sam w sobie — nie wyrzucamy go");
      assert.strictEqual(r.body.groups[0].outcome, "NIEOCENIONE");
      assert.match(r.body.groups[0].skipped, /429/);
      assert.strictEqual(r.body.offers.length, 3);
    });
  });

  console.log(`\nOcena AI dubli (atrapa): ${passed} OK, ${failures.length} błędów`);
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
