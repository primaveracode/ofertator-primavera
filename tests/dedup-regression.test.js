/**
 * TEST REGRESJI WYNIKÓW DUPLIKATÓW — przed i po optymalizacjach wydajności.
 *
 * 🔴 SEDNO: optymalizacja nie może zmienić ANI JEDNEGO wyniku. Dla deterministycznie
 * generowanych kont (tests/helpers/dedup-perf-data.js) liczymy raport tą samą drogą
 * co aplikacja — surowa odpowiedź Allegro → `offerToDedupInput` → `buildDedupReport`
 * → `sortDuplicateGroups` — i porównujemy z migawką zapisaną PRZED zmianami
 * (tests/fixtures/dedup-regression.json, stan kodu `bedda76`; odświeżona 29.10 po
 * świadomej zmianie reguły D-29 — inny tytuł/cena nie kierują grupy do weryfikacji;
 * odświeżona 23.11.2026 po przebudowie D-32 — porównanie par i klastry: zestaw, tester,
 * inna pojemność/odcień to INNY produkt (grupa „różne” albo oferta poza klastrem), nie
 * „do weryfikacji”; na koncie 1000 ofert 5 grup DO_WERYFIKACJI → DUPLIKAT z wyłączonym
 * zestawem, 16 grup DO_WERYFIKACJI → ROZNE, czyste duplikaty bez zmian).
 *
 * Porównujemy skrót SHA-256 CAŁEGO raportu (grupy, oferty, statusy, rodzaje,
 * podobieństwa, sygnały, uzasadnienia, liczniki, pominięte) dla kilku konfiguracji
 * i wszystkich porządków sortowania. Przy rozbieżności test wypisuje pierwszą
 * różniącą się grupę z migawki skróconej (konto 1000 ofert).
 *
 * Świadoma zmiana wyników (np. inny próg) wymaga decyzji użytkownika, a potem:
 *   node tests/dedup-regression.test.js --update
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-regression.test.js
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const OUT = path.join(__dirname, "out-server");
const original = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(OUT, request.slice(2)) : request;
  return original.call(this, mapped, ...rest);
};

const { generateAccount, productOfferPayload } = require("./helpers/dedup-perf-data");
const { offerToDedupInput } = require(path.join(OUT, "lib", "dedup-fetch.js"));
const detect = require(path.join(OUT, "lib", "dedup-detect.js"));

const FIXTURE = path.join(__dirname, "fixtures", "dedup-regression.json");
const UPDATE = process.argv.includes("--update");

const base = detect.DEFAULT_DEDUP_CONFIG;
const CONFIGS = {
  default: base,
  threshold80: { ...base, titleSimilarityThreshold: 0.8 },
  price15: { ...base, priceOutlierRatio: 1.5 },
  extraWords: { ...base, set: { ...base.set, setWords: [...base.set.setWords, "tester", "miniatura", "flakon*"] } },
  noDescription: { ...base, set: { ...base.set, scanDescription: false } },
};
const SORTS = detect.DUPLICATE_SORT_ORDERS.map((o) => o.value);

const sha = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Jedna linia na grupę — do czytelnego wskazania różnicy. */
function compact(report) {
  return report.groups.map(
    (g) =>
      `${g.key}|${g.status}|${g.offers
        .map((o) => `${o.offerId}:${o.kind}:${o.titleSimilarity}:${o.setSignals.map((s) => s.kind).join("+")}`)
        .join(",")}|v${g.variantDifferences.length}`,
  );
}

function inputsFor(size, includeDescription) {
  return generateAccount(size).map((o) =>
    offerToDedupInput(productOfferPayload(o), { includeDescription }),
  );
}

function compute() {
  const cases = {};
  let compact1000 = null;
  for (const size of [100, 1000, 5000, 10000]) {
    const withDesc = inputsFor(size, true);
    const noDesc = inputsFor(size, false);
    const configNames = size === 10000 ? ["default"] : Object.keys(CONFIGS);
    for (const name of configNames) {
      const inputs = name === "noDescription" ? noDesc : withDesc;
      const report = detect.buildDedupReport(inputs, CONFIGS[name]);
      cases[`${size}|${name}`] = {
        groups: report.groups.length,
        duplicateOffers: report.duplicateOffers,
        report: sha(report),
        sorted: sha(SORTS.map((s) => detect.sortDuplicateGroups(report.groups, s).map((g) => g.key))),
      };
      if (size === 1000 && name === "default") compact1000 = compact(report);
    }
  }
  return { cases, compact1000 };
}

const current = compute();

// Brak migawki bez `--update` = BŁĄD (audyt 10.12, D1): wcześniej test sam ją tworzył i przechodził —
// zgubiony plik wzorca (np. przy scalaniu) dawał zielony wynik bez żadnego porównania.
if (!UPDATE && !fs.existsSync(FIXTURE)) {
  console.error(`NIE PRZESZEDL: brak migawki ${path.relative(process.cwd(), FIXTURE)} — przywróć plik z gita albo świadomie utwórz go poleceniem: node tests/dedup-regression.test.js --update`);
  process.exit(1);
}
if (UPDATE) {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(
    FIXTURE,
    JSON.stringify({ note: "Migawka wyników Duplikatów — generowana przez tests/dedup-regression.test.js --update", ...current }, null, 2),
  );
  console.log(`Zapisano migawkę: ${Object.keys(current.cases).length} przypadków.`);
  process.exit(0);
}

const expected = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
let failed = 0;
for (const [key, exp] of Object.entries(expected.cases)) {
  const got = current.cases[key];
  if (!got) {
    console.error(`NIE PRZESZEDL: brak przypadku ${key}`);
    failed++;
    continue;
  }
  for (const field of ["groups", "duplicateOffers", "report", "sorted"]) {
    if (got[field] !== exp[field]) {
      console.error(`NIE PRZESZEDL: ${key} — pole „${field}" różni się (było ${exp[field]}, jest ${got[field]})`);
      failed++;
    }
  }
}
if (failed > 0) {
  const a = expected.compact1000;
  const b = current.compact1000;
  const i = a.findIndex((line, idx) => line !== b[idx]);
  if (i >= 0) console.error(`Pierwsza różnica (1000 ofert, grupa ${i}):\n  było: ${a[i]}\n  jest: ${b[i]}`);
  process.exit(1);
}
console.log(`Regresja Duplikatów: ${Object.keys(expected.cases).length} przypadków × (raport + ${SORTS.length} sortowań) — identyczne.`);
