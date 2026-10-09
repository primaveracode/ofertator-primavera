/*
 * Testy czystej logiki indeksu „Zmiany zdjęć po EAN" (`lib/ean-index.ts`, `lib/offer-gtin.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/ean-index.test.js
 */
const path = require("path");
const fs = require("fs");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const idx = require(path.join(__dirname, "out", "lib", "ean-index.js"));
const gtin = require(path.join(__dirname, "out", "lib", "offer-gtin.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

const H = "https://a.allegroimg.com";
const EAN = "5901571043661"; // WIBO Lip Sensation — oferta 14000639513 (krok 0b)

// ---- imageId ---------------------------------------------------------------------------
check("imageId: oryginał ze slugiem", idx.imageId(`${H}/original/112d07/4715ad094aedb4491fb61d72e190/WIBO-Lip`), "112d07/4715ad094aedb4491fb61d72e190");
check("imageId: wariant s512 = ten sam plik", idx.imageId(`${H}/s512/112d07/4715ad094aedb4491fb61d72e190`), "112d07/4715ad094aedb4491fb61d72e190");
check("imageId: inna subdomena", idx.imageId("https://8.allegroimg.com/s80/AB12/CD34"), "ab12/cd34");
check("imageId: obcy host → adres bez query", idx.imageId("https://example.com/a.jpg?x=1#k"), "https://example.com/a.jpg");
check("imageId: pusty → null", idx.imageId(""), null);
check("imageId: null → null", idx.imageId(null), null);

// ---- galleryFingerprint --------------------------------------------------------------------
const g1 = [`${H}/original/11/aa/slug-a`, `${H}/original/22/bb/slug-b`];
check("odcisk: wariant rozmiaru i slug nie zmieniają odcisku",
  idx.galleryFingerprint(g1), idx.galleryFingerprint([`${H}/s720/11/aa`, `${H}/s128/22/bb/inny-slug`]));
check("odcisk: kolejność ma znaczenie",
  idx.galleryFingerprint(g1) === idx.galleryFingerprint([...g1].reverse()), false);
check("odcisk: inne zdjęcie = inny odcisk",
  idx.galleryFingerprint(g1) === idx.galleryFingerprint([`${H}/original/11/aa`, `${H}/original/33/cc`]), false);
check("odcisk: pusta galeria", idx.galleryFingerprint([]), "empty");
check("odcisk: 16 znaków hex", /^[0-9a-f]{16}$/.test(idx.galleryFingerprint(g1)), true);

// ---- extractIndexRecord ----------------------------------------------------------------------
const offerRaw = {
  id: "14000639513",
  name: "  WIBO Lip Sensation błyszczyk do ust 6 5g ",
  publication: { status: "ACTIVE" },
  external: { id: "SKU-123" },
  category: { id: "257689" },
  images: [{ url: `${H}/original/112d07/4715ad/WIBO` }, `${H}/original/22/bb`],
  parameters: [{ id: "11323", name: "Stan", values: ["Nowy"] }],
  productSet: [{
    product: {
      id: "446d809b-69e1-4db4-bfde-978a40a365aa",
      images: [],
      parameters: [
        { id: "225693", name: "EAN (GTIN)", values: [EAN], options: { isGTIN: true } },
        { id: "1", name: "Marka", values: ["Wibo"], valuesLabels: ["Wibo"] },
        { id: "2", name: "Linia", values: ["Lip Sensation"] },
        { id: "3", name: "Odcień", valuesIds: ["x"], values: ["6"], valuesLabels: ["6 Nude"] },
      ],
    },
  }],
};
const rec = idx.extractIndexRecord(offerRaw, "konto-A", 1000);
check("rekord: konto i ID", [rec.a, rec.id], ["konto-A", "14000639513"]);
check("rekord: tytuł przycięty", rec.t, "WIBO Lip Sensation błyszczyk do ust 6 5g");
check("rekord: status", rec.s, "ACTIVE");
check("rekord: EAN z parametru produktu", rec.ean, EAN);
check("rekord: brak surowego EAN-u, gdy poprawny", rec.eanRaw, null);
check("rekord: jeden kod", rec.eanCount, 1);
check("rekord: ID produktu", rec.pid, "446d809b-69e1-4db4-bfde-978a40a365aa");
check("rekord: sygnatura", rec.ext, "SKU-123");
check("rekord: marka", rec.brand, "Wibo");
check("rekord: linia", rec.line, "Lip Sensation");
check("rekord: odcień z etykiety", rec.shade, "6 Nude");
check("rekord: kategoria", rec.cat, "257689");
check("rekord: zdjęcia (obiekty i stringi)", rec.imgs, [`${H}/original/112d07/4715ad/WIBO`, `${H}/original/22/bb`]);
check("rekord: zdjęcia karty 0", rec.catImgs, 0);
check("rekord: odcisk = galleryFingerprint", rec.fp, idx.galleryFingerprint(rec.imgs));
check("rekord: czas i wersja", [rec.at, rec.v], [1000, idx.EAN_INDEX_VERSION]);

const recBad = idx.extractIndexRecord({ id: "1", name: "x", publication: { status: "inactive" },
  parameters: [{ id: "225693", name: "EAN", values: ["5901571043662"] }] }, "A", 1);
check("rekord: błędna cyfra kontrolna → ean null", recBad.ean, null);
check("rekord: surowa wartość zachowana", recBad.eanRaw, "5901571043662");
check("rekord: status wielkimi literami", recBad.s, "INACTIVE");
check("rekord: brak produktu", [recBad.pid, recBad.brand, recBad.line, recBad.shade], [null, null, null, null]);
check("rekord: pusta galeria", [recBad.imgs, recBad.fp], [[], "empty"]);

const recMulti = idx.extractIndexRecord({ id: "2", parameters: [{ id: "225693", name: "EAN", values: [EAN, "5901571043678"] }] }, "A", 1);
check("rekord: wiele kodów → liczba zachowana", [recMulti.ean, recMulti.eanCount], [EAN, 2]);

const recLegacy = idx.extractIndexRecord({ id: "3", ean: "abc", parameters: [{ id: "225693", name: "EAN", values: [EAN] }] }, "A", 1);
check("rekord: poprawny kod wygrywa z wcześniejszym błędnym", recLegacy.ean, EAN);

const recCat = idx.extractIndexRecord({ id: "4", images: [], productSet: [{ product: { id: "p", images: [{ url: "a" }, { url: "b" }] } }] }, "A", 1);
check("rekord: zdjęcia karty liczone osobno", [recCat.catImgs, recCat.imgs.length], [2, 0]);

const recGtinProd = idx.extractIndexRecord({ id: "5", productSet: [{ product: { id: EAN, idType: "GTIN" } }] }, "A", 1);
check("rekord: produkt powiązany po GTIN → EAN z product.id", recGtinProd.ean, EAN);

// ---- toRow ------------------------------------------------------------------------------
const row = idx.toRow(rec);
check("wiersz: miniatura jako identyfikator", row.th, "112d07/4715ad");
check("wiersz: liczba zdjęć", row.n, 2);
check("wiersz: bez listy zdjęć", row.imgs, undefined);
check("wiersz: pola wyszukiwania", [row.ean, row.brand, row.line, row.shade, row.pid, row.ext],
  [EAN, "Wibo", "Lip Sensation", "6 Nude", rec.pid, "SKU-123"]);

// ---- isIndexedStatus / bucketOf ---------------------------------------------------------
check("status ACTIVE w zakresie", idx.isIndexedStatus("ACTIVE"), true);
check("status activating (małe litery) w zakresie", idx.isIndexedStatus("activating"), true);
check("status INACTIVE (szkic) w zakresie", idx.isIndexedStatus("INACTIVE"), true);
check("status ENDED poza zakresem", idx.isIndexedStatus("ENDED"), false);
check("status pusty poza zakresem", idx.isIndexedStatus(""), false);
check("kubełek stały", idx.bucketOf("14000639513"), idx.bucketOf("14000639513"));
const bks = new Set(Array.from({ length: 2000 }, (_, i) => idx.bucketOf(String(10000000000 + i * 7919))));
check("kubełki w zakresie 0..63", [...bks].every((k) => k >= 0 && k < 64), true);
check("kubełki się rozkładają (≥ 60 z 64 przy 2000 ofert)", bks.size >= 60, true);

// ---- diffListing --------------------------------------------------------------------------
const rows = new Map([
  ["1", { id: "1", t: "A", s: "ACTIVE", th: "11/aa", ext: null }],
  ["2", { id: "2", t: "B", s: "ACTIVE", th: "22/bb", ext: "X" }],
  ["3", { id: "3", t: "C", s: "INACTIVE", th: null, ext: null }],
  ["4", { id: "4", t: "D", s: "ACTIVE", th: "44/dd", ext: null }],
  ["5", { id: "5", t: "E", s: "ACTIVE", th: "55/ee", ext: null }],
]);
const diff = idx.diffListing(rows, [
  { id: "1", status: "ACTIVE", name: "A", thumbnail: `${H}/s360/11/aa`, externalId: null }, // bez zmian
  { id: "2", status: "ACTIVE", name: "B", thumbnail: `${H}/original/99/zz`, externalId: "X" }, // nowa miniatura
  { id: "3", status: "ACTIVE", name: "C", thumbnail: null, externalId: null }, // szkic → aktywna
  { id: "4", status: "ENDED", name: "D", thumbnail: `${H}/s360/44/dd` }, // zakończona → usunąć
  { id: "6", status: "ACTIVE", name: "F", thumbnail: null }, // nowa
  { id: "6", status: "ACTIVE", name: "F", thumbnail: null }, // powtórka z paginacji
  { id: "7", status: "ENDED", name: "G" }, // zakończona, nieznana → pomijamy
  { id: "5", status: "ACTIVE", name: "E zmieniony", thumbnail: `${H}/s360/55/ee` }, // tytuł
]);
check("różnice: do odczytu", diff.toFetch, ["2", "3", "6", "5"]);
check("różnice: do usunięcia (ENDED i brak na liście)", diff.toRemove, ["4"]);
check("różnice: bez zmian", diff.unchanged, 1);
const diff2 = idx.diffListing(rows, [{ id: "1", status: "ACTIVE", name: "A", externalId: "NOWA" }]);
check("różnice: zmiana sygnatury → odczyt", diff2.toFetch, ["1"]);
check("różnice: zniknięte z listy → usunięcie", diff2.toRemove, ["2", "3", "4", "5"]);
const diff3 = idx.diffListing(rows, [{ id: "1", status: "ACTIVE", name: "A" }]);
check("różnice: brak miniatury na liście nie jest zmianą", diff3.toFetch, []);
check("różnice: pusty indeks → wszystko do odczytu",
  idx.diffListing(new Map(), [{ id: "9", status: "ACTIVE", name: "Z" }, { id: "8", status: "INACTIVE", name: "Y" }]).toFetch, ["9", "8"]);

// ---- zdarzenia -------------------------------------------------------------------------------
const evs = idx.parseOfferEvents({ offerEvents: [
  { id: "e1", type: "OFFER_CHANGED", offer: { id: "100" }, occurredAt: "2026-10-09T10:00:00Z" },
  { id: "e2", type: "OFFER_STOCK_CHANGED", offer: { id: "101" } },
  { id: "e3", type: "OFFER_CHANGED", offer: { id: "100" } },
  { id: "e4", type: "OFFER_ENDED", offer: { id: "102" } },
  { id: "e5", type: "OFFER_PRICE_CHANGED", offer: { id: "103" } },
  { id: "e6", type: "OFFER_ACTIVATED", offer: { id: "104" } },
  { type: "OFFER_CHANGED", offer: { id: "105" } }, // bez ID zdarzenia
  { id: "e8", type: "OFFER_CHANGED" }, // bez oferty
  { id: "e9", type: "OFFER_ARCHIVED", offer: { id: 106 } },
] });
check("zdarzenia: odrzucone wpisy bez ID", evs.length, 7);
check("zdarzenia: data zachowana", evs[0].occurredAt, "2026-10-09T10:00:00Z");
check("zdarzenia → oferty bez powtórek i bez stanów/cen",
  idx.offersFromEvents(evs), ["100", "102", "104", "106"]);
check("zdarzenia: zła odpowiedź → pusto", idx.parseOfferEvents({}), []);
check("zdarzenia: null → pusto", idx.parseOfferEvents(null), []);

// ---- pickStale / mergeQueue -----------------------------------------------------------------
const DAY = 24 * 3600 * 1000;
const stale = idx.pickStale([
  { id: "a", at: 10 * DAY }, { id: "b", at: 1 * DAY }, { id: "c", at: 19 * DAY }, { id: "d", at: 5 * DAY },
], 20 * DAY, 7 * DAY, 2);
check("rolowanie: najstarsze najpierw, limit", stale, ["b", "d"]);
check("rolowanie: świeże pomijane", idx.pickStale([{ id: "x", at: 19 * DAY }], 20 * DAY, 7 * DAY, 10), []);
check("kolejka: bez powtórzeń, kolejność", idx.mergeQueue(["1", "2"], ["2", "3", "1", "4", "3"]), ["1", "2", "3", "4"]);

// ---- searchText -------------------------------------------------------------------------------
check("wyszukiwanie: ogonki, wielkość liter, spacje", idx.searchText("  Essence   POUTLINE łódź "), "essence poutline lodz");

// ---- offer-gtin (wydzielone z dedup-fetch) ---------------------------------------------------
check("gtin: identyfikatory parametrów", gtin.GTIN_PARAMETER_IDS, ["225693", "245669", "245673"]);
check("gtin: parametr po fladze isGTIN", gtin.isGtinParameter({ id: "9", name: "x", options: { isGTIN: true } }), true);
check("gtin: parametr po nazwie", gtin.isGtinParameter({ id: "9", name: "Kod EAN" }), true);
check("gtin: zwykły parametr", gtin.isGtinParameter({ id: "9", name: "Marka" }), false);
check("gtin: values wygrywa z etykietami", gtin.allParameterValues({ values: ["1"], valuesLabels: ["L"] }), ["1"]);
check("gtin: etykiety, gdy brak values", gtin.allParameterValues({ valuesLabels: ["L"] }), ["L"]);
check("gtin: kandydaci w kolejności zaufania",
  gtin.collectEanCandidates({ parameters: [{ id: "225693", values: ["111"] }], ean: "222",
    productSet: [{ product: { id: "333", idType: "GTIN", parameters: [{ id: "225693", values: ["444"] }] } }] })
    .map((c) => `${c.source}:${c.raw}`),
  ["parameter:111", "legacyField:222", "productParameter:444", "productId:333"]);

// ---- czystość modułu ----------------------------------------------------------------------
const compiled = fs.readFileSync(path.join(__dirname, "out", "lib", "ean-index.js"), "utf8");
check("ean-index: bez fetch", /\bfetch\(/.test(compiled), false);
check("ean-index: bez importu Allegro/AI/magazynu", /lib\/(allegro|anthropic|storage|image-analysis)/.test(compiled), false);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`ean-index: ${pass} testów OK`);
