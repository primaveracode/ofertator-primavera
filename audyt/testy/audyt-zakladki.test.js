/**
 * AUDYT 10.12.2026 — podejrzenia z czytania kodu zakładek 04–09, odtworzone na atrapie
 * Allegro i podsłuchu Anthropic. Asercje według REGUŁY (oczekiwanego zachowania), nie
 * według implementacji: test czerwony = podejrzenie potwierdzone.
 *
 * Korzysta z już skompilowanego `tests/out-server` (nic tu nie kompiluje).
 * Uruchomienie (z katalogu repo):
 *   NODE_OPTIONS="--require <scratchpad>/siec-blokada.cjs" node audyt/testy/audyt-zakladki.test.js
 */
const assert = require("node:assert");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const { startAllegroMock } = require(path.join(ROOT, "tests", "helpers", "allegro-mock"));
const { loadServerModules, useMock, resetStore, OUT_DIR } = require(path.join(ROOT, "tests", "helpers", "server-env"));

let passed = 0;
const failures = [];
const notes = [];
const note = (s) => notes.push(s);
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${String(err && err.message ? err.message : err).split("\n").slice(0, 6).join("\n       ")}`);
  }
}
const writes = (mock) => mock.calls.filter((c) => c.method !== "GET");
const fmtCalls = (list) => list.map((c) => `${c.method} ${c.path}`).join(", ") || "(brak)";

const H = "https://a.allegroimg.com";
const img = (a, b) => `${H}/original/${a}/${b}/plik`;

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  process.env.ANTHROPIC_API_KEY = "test-key-atrapa";

  // ---- Podsłuch Anthropic + opcjonalny „manipulator” odpowiedzi Allegro ----
  let anthropicCalls = [];
  /** Hak wołany PO odpowiedzi atrapy Allegro: (url, init) → void. */
  let afterAllegro = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const payload = JSON.parse(init.body);
      anthropicCalls.push(payload);
      const content = payload.messages?.[0]?.content;
      const count = Array.isArray(content) ? content.filter((c) => c.type === "image").length : 0;
      let text;
      if (count === 0) text = JSON.stringify({ changes: [], note: "atrapa" });
      else if (Array.isArray(payload.system))
        text = JSON.stringify(Array.from({ length: count }, (_, i) => ({ photo_index: i, verdict: "CLEAN", categories: [], confidence: 0.9, evidence: "" })));
      else text = JSON.stringify({ oceny: Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), "C"])) });
      return new Response(
        JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const res = await realFetch(input, init);
    if (afterAllegro) await afterAllegro(String(url), init ?? {}, res);
    return res;
  };

  const keep = { error: console.error, warn: console.warn, log: console.log };
  const quiet = () => { console.error = () => {}; console.warn = () => {}; console.log = () => {}; };
  const loud = () => { console.error = keep.error; console.warn = keep.warn; console.log = keep.log; };

  const route = (p) => require(path.join(OUT_DIR, "app", "api", ...p.split("/"), "route.js"));
  async function call(p, body, method = "POST", qs = "") {
    const req = new Request(`http://localhost/api/${p}${qs}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    req.nextUrl = new URL(req.url);
    quiet();
    try {
      const res = await route(p)[method](req);
      let json = null;
      try { json = await res.json(); } catch {}
      return { status: res.status, body: json };
    } finally {
      loud();
    }
  }
  async function scenario(opts, fn) {
    resetStore(env.dataDir);
    anthropicCalls = [];
    afterAllegro = null;
    const mock = await startAllegroMock(opts);
    useMock(mock.origin);
    quiet();
    try {
      await fn(mock);
    } finally {
      loud();
      afterAllegro = null;
      await mock.close();
    }
  }
  /** Wewnątrz scenariusza konsola jest wyciszona; asercje i notatki działają normalnie. */

  const blocks = require(path.join(OUT_DIR, "lib", "content-blocks.js"));
  const blockStore = require(path.join(OUT_DIR, "lib", "content-blocks-store.js"));
  const { descriptionFingerprint } = require(path.join(OUT_DIR, "lib", "description-fingerprint.js"));
  const { THUMBNAIL_OP_MODE } = require(path.join(OUT_DIR, "lib", "thumbnail-publish.js"));
  const { applyBlockToOffer, removeBlockFromOffer } = env.blocksApply;
  const { endDuplicateOffers } = env.dedupApply;

  const draft = {
    id: "blok-audyt",
    accountId: env.accountId,
    name: "Komunikat świąteczny",
    type: "TEXT_ONLY",
    hasSource: false,
    contentHtml: "<p>Wysyłki wracają 2 stycznia.</p>",
    defaultPosition: "BOTTOM",
    createdAt: 1,
    updatedAt: 1,
  };
  const block = { ...draft, fingerprint: blocks.sectionFingerprint(blocks.buildBlockSection(draft)) };
  const blockSection = () => blocks.buildBlockSection(draft);
  const hasBlock = (d) => (d?.sections ?? []).some((s) => blocks.sectionFingerprint(s) === block.fingerprint);
  const T = (html) => ({ items: [{ type: "TEXT", content: html }] });

  // =====================================================================
  // 1. 05 „Przywróć poprzednie opisy” po dodaniu bloku z 07
  // =====================================================================
  await test("1. 05 Przywróć po bloku z 07: blok nie znika po cichu (albo odmowa / ostrzeżenie o bloku)", () =>
    scenario({ offers: [{ id: "461000001", name: "Krem testowy 50 ml", description: { sections: [T("<p>Stary opis produktu.</p>")] } }] }, async (mock) => {
      const O = "461000001";
      // a) 05: zapis nowego opisu (z odciskiem z podglądu, jak w UI) → kopia „edit”
      const base1 = descriptionFingerprint(mock.offerDescription(O));
      const ap = await call("descriptions/apply", {
        accountId: env.accountId,
        dryRun: false,
        items: [{ offerId: O, description: { sections: [T("<p>Nowy opis produktu.</p>")] }, baseFingerprint: base1 }],
      });
      assert.strictEqual(ap.body?.results?.[0]?.status, "ok", `zapis 05: ${JSON.stringify(ap.body)}`);
      // b) 07: dodanie bloku na końcu
      const add = await applyBlockToOffer({ accountId: env.accountId, block, offerId: O, position: "BOTTOM", dryRun: false });
      assert.strictEqual(add.result, "ok", `blok 07: ${add.message}`);
      assert.ok(hasBlock(mock.offerDescription(O)), "blok jest w opisie po 07");
      // c) 05 „Przywróć”: podgląd (jak UI) → zapis z backupTimestamp + baseFingerprint z podglądu
      const prev = await call("descriptions/restore", { accountId: env.accountId, items: [{ offerId: O }] });
      const p0 = prev.body?.results?.[0] ?? {};
      const patchesBefore = mock.countCalls("PATCH ");
      const rs = await call("descriptions/restore", {
        accountId: env.accountId,
        dryRun: false,
        items: [{ offerId: O, backupTimestamp: p0.backupTimestamp, baseFingerprint: p0.baseFingerprint }],
      });
      const r0 = rs.body?.results?.[0] ?? {};
      const after = mock.offerDescription(O);
      const app = await blockStore.getApplication(block.id, O, env.accountId);
      note(
        `1: podgląd przywrócenia: status=${p0.status}, msg="${p0.message}"; zapis: HTTP ${rs.status}, status=${r0.status}, msg="${r0.message}"; ` +
          `PATCH przy przywróceniu=${mock.countCalls("PATCH ") - patchesBefore}; opis po: ${JSON.stringify(after?.sections?.map((s) => s.items.map((i) => i.content ?? i.url)))}; ` +
          `blok w opisie=${hasBlock(after)}; ewidencja bloku: status=${app?.status}, sectionIndex=${app?.sectionIndex}`,
      );
      const warned = r0.status !== "ok" || /blok/i.test(`${p0.message ?? ""} ${r0.message ?? ""}`);
      assert.ok(hasBlock(after) || warned, `blok z 07 zniknął po cichu: status=${r0.status}, msg="${r0.message}", podgląd="${p0.message}"`);
    }));

  // =====================================================================
  // 2. 07 wycofanie bloku przy niejednoznaczności [A, X, A]
  // =====================================================================
  await test("2. 07 wycofanie przy opisie [A, X, A] i ewidencji na poz. 2 → opis nietknięty, zero PATCH", () =>
    scenario({ offers: [{ id: "462000001", name: "Krem testowy 50 ml", description: { sections: [blockSection(), T("<p>Treść sprzedawcy X.</p>"), blockSection()] } }] }, async (mock) => {
      const O = "462000001";
      const before = JSON.parse(JSON.stringify(mock.offerDescription(O)));
      await blockStore.upsertApplications(block.id, [{
        blockId: block.id, offerId: O, accountId: env.accountId, offerName: "Krem testowy 50 ml",
        position: "BOTTOM", sectionIndex: 1, sectionFingerprint: block.fingerprint,
        anchorText: draft.contentHtml, status: "APPLIED", appliedAt: Date.now(), hasSnapshot: false,
      }]);
      const r = await removeBlockFromOffer({ accountId: env.accountId, block, offerId: O, dryRun: false });
      const after = mock.offerDescription(O);
      const app = await blockStore.getApplication(block.id, O, env.accountId);
      note(
        `2: wynik=${r.result}, strategia=${r.strategy}, msg="${r.message}", ostrzeżenia=${JSON.stringify(r.warnings)}; ` +
          `PATCH=${mock.countCalls("PATCH ")}; sekcje po: ${JSON.stringify(after.sections.map((s) => (blocks.sectionFingerprint(s) === block.fingerprint ? "A" : "X")))}; ewidencja=${app?.status}`,
      );
      assert.strictEqual(mock.countCalls("PATCH "), 0, `poszło ${mock.countCalls("PATCH ")} PATCH (wynik ${r.result})`);
      assert.deepStrictEqual(after, before, "opis zmieniony");
    }));

  // =====================================================================
  // 3. 07 odczyt kontrolny po dodaniu bloku: Allegro zapisało blok, zgubiło inną sekcję
  // =====================================================================
  await test("3. 07 dodanie bloku: zapis gubi inną sekcję opisu → wynik NIE „ok”", () =>
    scenario({ offers: [{ id: "463000001", name: "Krem testowy 50 ml", description: { sections: [T("<p>Opis produktu sprzedawcy.</p>"), T("<h2>Skład</h2><p>Woda, gliceryna.</p>")] } }] }, async (mock) => {
      const O = "463000001";
      // Allegro przyjmuje PATCH i zapisuje blok, ale w zapisanym opisie brakuje sekcji „Skład”.
      afterAllegro = (url, init) => {
        if ((init.method ?? "GET").toUpperCase() === "PATCH" && url.endsWith(`/sale/product-offers/${O}`)) {
          const d = mock.offerDescription(O);
          if (d?.sections?.length) mock.setOfferDescription(O, { sections: d.sections.filter((s) => !JSON.stringify(s).includes("Skład")) });
        }
      };
      const r = await applyBlockToOffer({ accountId: env.accountId, block, offerId: O, position: "BOTTOM", dryRun: false });
      const after = mock.offerDescription(O);
      const app = await blockStore.getApplication(block.id, O, env.accountId);
      note(
        `3: wynik=${r.result}, msg="${r.message}"; PATCH opisu=${mock.descriptionPatchLog(O).length}; ` +
          `opis w Allegro po: ${after.sections.length} sekcji (Skład obecny: ${JSON.stringify(after).includes("Skład")}); ewidencja=${app?.status}`,
      );
      assert.notStrictEqual(r.result, "ok", "raport „ok”, choć z opisu zniknęła sekcja „Skład”");
    }));

  // =====================================================================
  // 4. 04 domyślny tryb analizy (settings bez `mode`)
  // =====================================================================
  await test("4. 04 analiza z settings:{} → tryb infografik (ten sam prompt co mode:\"infographic\")", () =>
    scenario({ offers: [{ id: "464000001", name: "L'Oreal Revitalift serum 30 ml", images: [img("d4", "01"), img("d4", "02")] }] }, async () => {
      const r0 = await call("cleanup/analyze", { accountId: env.accountId, offerIds: ["464000001"], settings: {} });
      const def = anthropicCalls.slice();
      resetStore(env.dataDir);
      anthropicCalls = [];
      const r1 = await call("cleanup/analyze", { accountId: env.accountId, offerIds: ["464000001"], settings: { mode: "infographic" } });
      const inf = anthropicCalls.slice();
      const shape = (p) => (p ? `${p.model}, system=${Array.isArray(p.system) ? `tablica(${p.system.length})` : typeof p.system}, „${JSON.stringify(p.system).slice(0, 70)}…”` : "(brak wywołania)");
      note(`4: settings:{} → HTTP ${r0.status}, wywołań Anthropic=${def.length}, ${shape(def[0])}`);
      note(`4: mode:"infographic" → HTTP ${r1.status}, wywołań Anthropic=${inf.length}, ${shape(inf[0])}`);
      note(`4: UI (components/offer-cleanup.tsx:179) domyślnie mode: "infographic"; serwer (app/api/cleanup/analyze/route.ts) brak pola → "full"`);
      assert.ok(def.length > 0 && inf.length > 0, "obie analizy powinny wywołać model");
      assert.deepStrictEqual(def[0].system, inf[0].system, "domyślny prompt ≠ prompt trybu infografik");
    }));

  // =====================================================================
  // 5. 04 NIVEA — warianty zapisu w tytule
  // =====================================================================
  const NIVEA_TITLES = [
    ["Nivea Men krem", "Nivea Men krem"],
    ["NIVÉA Creme", "NIVÉA Creme"],
    ["NI\\u200BVEA krem (znak zerowej szerokości)", "NI​VEA krem"],
    ["ＮＩＶＥＡ krem (pełna szerokość)", "ＮＩＶＥＡ krem"],
    ["N I V E A krem", "N I V E A krem"],
  ];
  for (const [label, title] of NIVEA_TITLES) {
    await test(`5. 04 NIVEA „${label}” → zero wywołań Anthropic`, () =>
      scenario({ offers: [{ id: "465000001", name: title, images: [img("e5", "01"), img("e5", "02")] }] }, async () => {
        const r = await call("cleanup/analyze", {
          accountId: env.accountId,
          offerIds: ["465000001"],
          settings: { mode: "infographic" },
        });
        const o = r.body?.results?.[0] ?? {};
        note(`5 [${label}]: HTTP ${r.status}, wywołań Anthropic=${anthropicCalls.length}, excluded=${o.excluded ? "tak" : "nie"}, ocenione zdjęcia=${(o.images ?? []).length}`);
        assert.strictEqual(anthropicCalls.length, 0, `model wołany ${anthropicCalls.length}×`);
      }));
  }

  // =====================================================================
  // 6. 06 END odrzucony po wyłączeniu wznawiania
  // =====================================================================
  const EAN = "5901234123457";
  const KEY = "05901234123457";
  for (const [label, mockExtra, offerExtra] of [
    ["zadanie END = FAIL", {}, { taskStatus: "FAIL", taskMessage: "Oferty nie można zakończyć." }],
    ["PUT polecenia = 422", { command: { putStatus: 422 } }, {}],
  ]) {
    await test(`6. 06 END odrzucony (${label}) po republish=false → przywrócone wznawianie albo jawny komunikat`, () =>
      scenario({
        ...mockExtra,
        offers: [
          { id: "466000001", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true, ...offerExtra },
          { id: "466000002", ean: EAN, name: "Krem Nivea Soft 50 ml", republish: true },
        ],
      }, async (mock) => {
        const r = await endDuplicateOffers({
          accountId: env.accountId,
          offerIds: ["466000001"],
          groupMembers: { [KEY]: ["466000001", "466000002"] },
          dryRun: false,
          allowSetRemoval: false,
        });
        const item = r.results.find((x) => x.offerId === "466000001") ?? {};
        const rep = mock.offerRepublish("466000001");
        note(
          `6 [${label}]: stan=${item.status}, status oferty=${mock.offerStatus("466000001")}, republish teraz=${rep}, ` +
            `PATCH republish=${JSON.stringify(mock.republishPatchLog("466000001"))}, republishOff=${JSON.stringify(r.republishOff)}, msg="${item.message}"`,
        );
        assert.strictEqual(mock.offerStatus("466000001"), "ACTIVE", "scenariusz: oferta miała zostać aktywna");
        const told = /wznawiani/i.test(item.message ?? "");
        assert.ok(rep === true || told, "wznawianie wyłączone po cichu na aktywnej ofercie");
      }));
  }

  // =====================================================================
  // 7. 06 zgoda „niepewne” z grupy A a ZESTAW w całej grupie B
  // =====================================================================
  await test("7. 06 allowUnsure (dla pary niepewnej z grupy A) nie zamyka ZESTAWU z całej grupy B", () => {
    const EAN_B = "4006381333931";
    const KEY_B = "04006381333931";
    return scenario({
      offers: [
        { id: "467000001", ean: EAN, name: "Lakier OPI czerwony 15 ml" },
        { id: "467000002", ean: EAN, name: "Lakier OPI różowy 15 ml" },
        { id: "467000011", ean: EAN_B, name: "Krem Nivea Soft 50 ml" },
        { id: "467000012", ean: EAN_B, name: "Zestaw Nivea Soft krem 50 ml + balsam 200 ml" },
      ],
    }, async (mock) => {
      const base = {
        accountId: env.accountId,
        offerIds: ["467000001", "467000011", "467000012"],
        groupMembers: { [KEY]: ["467000001", "467000002"], [KEY_B]: ["467000011", "467000012"] },
        acknowledgeWholeGroup: true,
        acknowledgedWholeIds: ["467000011", "467000012"],
        allowSetRemoval: false,
      };
      // Kontrola (tryb próbny, bez zgody): jak serwer klasyfikuje ofertę ZESTAW.
      const dry = await endDuplicateOffers({ ...base, dryRun: true });
      const dz = dry.results.find((x) => x.offerId === "467000012") ?? {};
      note(`7 kontrola (dryRun, bez allowUnsure): ZESTAW kind=${dz.kind}, stan=${dz.status}, skip=${dz.skipCode ?? "-"}`);
      const r = await endDuplicateOffers({ ...base, dryRun: false, allowUnsure: true });
      const st = Object.fromEntries(r.results.map((x) => [x.offerId, `${x.status}/${x.kind}`]));
      const z = r.results.find((x) => x.offerId === "467000012") ?? {};
      note(
        `7: wyniki=${JSON.stringify(st)}; status ZESTAWU w atrapie=${mock.offerStatus("467000012")}; msg ZESTAWU="${z.message}"`,
      );
      assert.strictEqual(dz.kind, "ZESTAW", "dane wejściowe: oferta miała być rozpoznana jako ZESTAW");
      assert.strictEqual(mock.offerStatus("467000012"), "ACTIVE", `ZESTAW z grupy B zamknięty (${z.status})`);
    });
  });

  // =====================================================================
  // 8. 08 publikacja miniatury dla NIVEA (trasa 09/08)
  // =====================================================================
  await test("8. 08 publikacja (op.mode z 08) dla „Nivea Creme 150 ml”, dryRun:false → zero PATCH", () =>
    scenario({ offers: [{ id: "468000001", name: "Nivea Creme 150 ml", images: [img("f8", "01"), img("f8", "02")] }] }, async (mock) => {
      const op = { id: "op-audyt-nivea-08", note: "", ean: null, title: "Poprawa miniatur — 1 oferta", mode: THUMBNAIL_OP_MODE, files: [] };
      const r = await call("ean-photos/apply", {
        op,
        dryRun: false,
        items: [{ accountId: env.accountId, offerId: "468000001", expected: [img("f8", "01"), img("f8", "02")], target: [img("f8", "99"), img("f8", "02")] }],
      });
      const o = r.body?.results?.[0] ?? {};
      note(`8: op.mode="${THUMBNAIL_OP_MODE}"; HTTP ${r.status}, status=${o.status}, msg="${o.message}"; zapisy w atrapie: ${fmtCalls(writes(mock))}; galeria po: ${JSON.stringify(mock.offerImages("468000001"))}`);
      assert.strictEqual(mock.countCalls("PATCH "), 0, `poszło ${mock.countCalls("PATCH ")} PATCH dla oferty NIVEA`);
    }));

  // =====================================================================
  // 9. 09 „Cofnij” z tą samą ofertą dwa razy
  // =====================================================================
  await test("9. 09 Cofnij z items:[X, X] → najwyżej 1 PATCH, historia mówi „cofnięto” (ok)", () =>
    scenario({ offers: [{ id: "469000001", name: "Garnier BB krem 50 ml", images: [img("g9", "01"), img("g9", "02")] }] }, async (mock) => {
      const X = { accountId: env.accountId, offerId: "469000001" };
      const op = { id: "op-audyt-undo-09", note: "audyt", ean: null, title: "Garnier BB", mode: "replace-main", files: [] };
      const ap = await call("ean-photos/apply", {
        op,
        dryRun: false,
        items: [{ ...X, expected: [img("g9", "01"), img("g9", "02")], target: [img("g9", "02"), img("g9", "01")] }],
      });
      assert.strictEqual(ap.body?.results?.[0]?.status, "ok", `zapis: ${JSON.stringify(ap.body?.results?.[0]?.message)}`);
      const p0 = mock.countCalls("PATCH ");
      const u = await call("ean-photos/undo", { opId: op.id, dryRun: false, items: [X, X] });
      const undoPatches = mock.countCalls("PATCH ") - p0;
      const h = await call("ean-photos/history", undefined, "GET", `?id=${op.id}`);
      const item = h.body?.op?.items?.find((i) => i.offerId === X.offerId) ?? {};
      note(
        `9: cofnij HTTP ${u.status}, wyniki=${JSON.stringify((u.body?.results ?? []).map((x) => `${x.undo.status}: ${x.undo.message}`))}; ` +
          `PATCH przy cofaniu=${undoPatches}; galeria po=${JSON.stringify(mock.offerImages(X.offerId).map((s) => s.split("/").slice(-3, -1).join("/")))}; ` +
          `historia X: undo=${JSON.stringify(item.undo)}`,
      );
      assert.ok(undoPatches <= 1, `PATCH przy cofaniu: ${undoPatches}`);
      assert.strictEqual(item.undo?.status, "ok", `historia mówi „${item.undo?.status}: ${item.undo?.message}”, a galeria została cofnięta`);
    }));

  // =====================================================================
  // 10. 05 podgląd AI z modelem spoza białej listy
  // =====================================================================
  await test("10. 05 podgląd AI z model:\"claude-opus-5\" → odmowa model_not_allowed, zero wywołań modelu", () =>
    scenario({ offers: [{ id: "470000001", name: "Krem testowy 50 ml", description: { sections: [T("<p>Krem nawilżający do twarzy.</p>")] } }] }, async () => {
      const r = await call("descriptions/preview", {
        accountId: env.accountId,
        offerIds: ["470000001"],
        mode: "ai",
        instruction: "Popraw literówki w opisie.",
        model: "claude-opus-5",
      });
      note(`10: HTTP ${r.status}, code=${r.body?.code ?? "-"}, error=${r.body?.error ?? "-"}; wywołań Anthropic=${anthropicCalls.length}, modele wysłane=${JSON.stringify(anthropicCalls.map((p) => p.model))}`);
      assert.strictEqual(r.body?.code, "model_not_allowed", `HTTP ${r.status}, code=${r.body?.code}`);
      assert.strictEqual(anthropicCalls.length, 0, `model wołany: ${JSON.stringify(anthropicCalls.map((p) => p.model))}`);
    }));

  globalThis.fetch = realFetch;
  console.log("\nObserwacje:");
  for (const n of notes) console.log(`  - ${n}`);
  console.log(`\nZaliczone: ${passed}, czerwone: ${failures.length}`);
  if (failures.length) {
    console.log("Czerwone (podejrzenie potwierdzone):");
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
