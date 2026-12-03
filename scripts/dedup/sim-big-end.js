/**
 * Symulacja „jednego wielkiego usunięcia” w 06 na ATRAPIE Allegro (bez produkcji):
 * skan (te same funkcje co /api/dedup/offers) → raport → podpowiedź → END z tym samym
 * ładunkiem, który wysyła przeglądarka → co faktycznie zostało zamknięte.
 * Uruchomienie (z katalogu repo): npx tsc -p tests/tsconfig.json && npx tsc -p tests/tsconfig.server.json &&
 *   node scripts/dedup/sim-big-end.js . [same|pairs|mix]   (03.12.2026, D-34)
 */
const path = require("node:path");
const REPO = path.resolve(process.argv[2] || ".");
const T = path.join(REPO, "tests");
const { startAllegroMock } = require(path.join(T, "helpers", "allegro-mock"));
const { loadServerModules, useMock, resetStore } = require(path.join(T, "helpers", "server-env"));

const BRANDS = ["Dior Sauvage", "Chanel Bleu", "Lancome Idole", "Hugo Boss Bottled", "Versace Eros", "Armani Si", "YSL Libre", "Gucci Bloom", "Paco Rabanne 1 Million", "Calvin Klein Eternity"];
const FMT = (b, ml, v) => [
  `${b} woda perfumowana ${ml} ml`,
  `${b.toUpperCase()} EDP ${ml}ml`,
  `${b} Eau de Parfum ${ml} ml ORYGINAŁ`,
][v % 3];
const DESC = (t) => ({ sections: [{ items: [{ type: "TEXT", content: `<p>${t}</p>` }] }] });

async function main() {
  const boot = await startAllegroMock({ offers: [] });
  const env = loadServerModules({ apiOrigin: boot.origin });
  await boot.close();
  const detect = require(path.join(T, "out-server", "lib", "dedup-detect.js"));
  // dedup-suggest jest w kompilacji czystej (tests/out); jego `@/config/…` też stamtąd.
  const Module = require("node:module");
  const orig = Module._resolveFilename;
  Module._resolveFilename = function (req, ...rest) {
    if (typeof req === "string" && req.startsWith("@/config/")) return orig.call(this, path.join(T, "out", req.slice(2)), ...rest);
    return orig.call(this, req, ...rest);
  };
  const suggest = require(path.join(T, "out", "lib", "dedup-suggest.js"));

  const scenario = process.argv[3] || "mix";
  const offers = [];
  let id = 300000000;
  let g = 0;
  const groupsPlan = [];
  const add = (spec) => { offers.push(spec); return spec.id; };
  for (let i = 0; i < 90; i++) {
    const base = String(590123400000 + i * 13); let sum = 0; for (let q = 0; q < 12; q++) sum += Number(base[q]) * (q % 2 ? 3 : 1); const ean = base + ((10 - (sum % 10)) % 10);
    const b = BRANDS[i % BRANDS.length];
    const ml = [30, 50, 100][i % 3];
    const n = scenario === "pairs" ? 2 : 2 + (i % 3); // 2–4 oferty
    const ids = [];
    for (let k = 0; k < n; k++) {
      const desc =
        scenario === "mix" && k === 1 && i % 4 === 0
          ? DESC("Perfumy w eleganckim kartonowym opakowaniu. Produkt oryginalny.")
          : scenario === "mix" && k === 1 && i % 4 === 1
            ? DESC("Sprzedajemy na sztuki, wysyłka 24h.")
            : DESC("Perfumy oryginalne, wysyłka 24h.");
      ids.push(add({
        id: String(id++),
        ean,
        name: scenario === "same" ? FMT(b, ml, 0) : FMT(b, ml, k),
        sold: k === 0 ? 3 : 0,
        watchersCount: k === 0 ? 2 : 0,
        visitsCount: 10 - k,
        createdAt: `2026-0${1 + k}-01T10:00:00Z`,
        description: desc,
        republish: k > 0 && i % 2 === 0,
        taskStatus: "SUCCESS",
      }));
    }
    groupsPlan.push({ ean, ids });
    g++;
  }
  const expectedSurplus = groupsPlan.reduce((s, p) => s + p.ids.length - 1, 0);

  const mock = await startAllegroMock({ offers });
  useMock(mock.origin);
  resetStore(env.dataDir);

  // --- Skan: dokładnie jak /api/dedup/offers (porcje po 100) ---
  const all = [];
  const ids = offers.map((o) => o.id);
  for (let i = 0; i < ids.length; i += 100) {
    const r = await env.dedupFetch.fetchDedupOffers({ accountId: env.accountId, offerIds: ids.slice(i, i + 100), includeDescription: true });
    if (r.errors.length) console.log("błędy skanu", r.errors.length);
    all.push(...r.offers);
  }
  for (const o of all) o.promoted = false; // promowanie sprawdzone, nikt nie promuje
  const report = detect.buildDedupReport(all, detect.DEFAULT_DEDUP_CONFIG);
  const sug = suggest.suggestOffersToEnd(report.groups);
  const statusCount = {};
  for (const gr of report.groups) statusCount[gr.status] = (statusCount[gr.status] || 0) + 1;
  const unsureOffers = report.groups.flatMap((gr) => gr.offers.filter((o) => o.role === "unsure"));
  console.log(`Scenariusz ${scenario}: ofert ${offers.length}, grup ${report.groups.length}, nadmiarowych (prawda) ${expectedSurplus}`);
  console.log("  statusy grup:", JSON.stringify(statusCount), " ofert niepewnych:", unsureOffers.length);
  console.log(`  podpowiedź zaznacza: ${sug.endIds.length} (grupy z podpowiedzią ${sug.suggestedGroups}, pewne bez podpowiedzi ${sug.unsuggestedCertainGroups})`);
  const reasonsUnsure = {};
  for (const o of unsureOffers) { const k = (o.roleReason || "").replace(/\d{6,}/g, "#").slice(0, 90); reasonsUnsure[k] = (reasonsUnsure[k] || 0) + 1; }
  console.log("  powody niepewnych:", JSON.stringify(reasonsUnsure, null, 1));

  // --- Zamknięcie: ładunek jak w przeglądarce (callEnd) ---
  const groupOf = new Map();
  for (const gr of report.groups) for (const o of gr.offers) groupOf.set(o.offerId, gr);
  const sel = sug.endIds.slice(0, 200);
  const expectedEans = {}, groupMembers = {};
  for (const x of sel) { const gr = groupOf.get(x); expectedEans[x] = gr.key; groupMembers[gr.key] = gr.offers.map((o) => o.offerId); }
  const t0 = Date.now();
  const r = await env.dedupApply.endDuplicateOffers({
    accountId: env.accountId, offerIds: sel, dryRun: false, allowSetRemoval: false, allowUnsure: false,
    expectedEans, scannedOfferCount: all.length, runOfferCount: sel.length, acknowledgeLargeShare: true,
    groupMembers, acknowledgeWholeGroup: false, extraSetWords: [],
  });
  const byState = {};
  for (const x of r.results) byState[x.status] = (byState[x.status] || 0) + 1;
  console.log(`  END: wysłano ${sel.length}, wynik ${JSON.stringify(byState)} w ${Math.round((Date.now() - t0) / 1000)} s; wznawianie wyłączone ${JSON.stringify(r.republishOff)}`);
  const skipCodes = {};
  for (const x of r.results) if (x.skipCode) skipCodes[x.skipCode] = (skipCodes[x.skipCode] || 0) + 1;
  if (Object.keys(skipCodes).length) console.log("  powody pominięć:", JSON.stringify(skipCodes));
  const endedReal = offers.filter((o) => mock.offerStatus(o.id) === "ENDED").length;
  const liveDupes = groupsPlan.reduce((s, p) => s + Math.max(0, p.ids.filter((x) => mock.offerStatus(x) === "ACTIVE").length - 1), 0);
  console.log(`  STAN ATRAPY: zakończonych ${endedReal}; nadal aktywnych nadmiarowych dubli: ${liveDupes} z ${expectedSurplus}`);
  await mock.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
