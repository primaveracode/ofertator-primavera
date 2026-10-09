/*
 * Testy czystej logiki wyszukiwania w indeksie EAN (`lib/ean-search.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/ean-search.test.js
 */
const path = require("path");
const fs = require("fs");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const s = require(path.join(__dirname, "out", "lib", "ean-search.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

// ---- parseOfferRef ------------------------------------------------------------------------
const ok = (id) => ({ ok: true, offerId: id });
check("ref: sam numer", s.parseOfferRef("14000639513"), ok("14000639513"));
check("ref: numer ze spacjami wokół", s.parseOfferRef("  14000639513 \n"), ok("14000639513"));
check("ref: link aukcji ze slugiem z cyframi", s.parseOfferRef("https://allegro.pl/oferta/wibo-lip-sensation-blyszczyk-do-ust-6-5g-14000639513"), ok("14000639513"));
check("ref: link z parametrami śledzenia", s.parseOfferRef("https://allegro.pl/oferta/x-14000639513?dd_referrer=&bi_s=ads&bi_c=12345678901"), ok("14000639513"));
check("ref: karta produktu z offerId", s.parseOfferRef("https://allegro.pl/produkt/blyszczyk-446d809b-69e1-4db4?offerId=18786860172"), ok("18786860172"));
check("ref: link bez https", s.parseOfferRef("allegro.pl/oferta/krem-12345678901#opis"), ok("12345678901"));
check("ref: separator tysięcy", s.parseOfferRef("14 000 639 513"), ok("14000639513"));
check("ref: kropki tysięcy", s.parseOfferRef("14.000.639.513"), ok("14000639513"));
check("ref: zapis wykładniczy odrzucony", s.parseOfferRef("1,40006E+10").ok, false);
check("ref: za krótki numer", s.parseOfferRef("1234567").ok, false);
check("ref: pusto", s.parseOfferRef("").ok, false);
check("ref: tekst bez numeru", s.parseOfferRef("https://allegro.pl/kategoria/makijaz").ok, false);

// ---- eanKey / thumbUrl ------------------------------------------------------------------------
check("eanKey: EAN-13 → 14 cyfr", s.eanKey("5901571043661"), "05901571043661");
check("eanKey: UPC-12 = jego EAN-13", s.eanKey("036000291452") === s.eanKey("0036000291452"), true);
check("eanKey: pusty → null", s.eanKey(null), null);
check("thumbUrl: identyfikator → s128", s.thumbUrl("112d07/4715ad"), "https://a.allegroimg.com/s128/112d07/4715ad");
check("thumbUrl: rozmiar", s.thumbUrl("aa/bb", 360), "https://a.allegroimg.com/s360/aa/bb");
check("thumbUrl: pełny adres bez zmian", s.thumbUrl("https://x/y.jpg"), "https://x/y.jpg");
check("thumbUrl: null", s.thumbUrl(null), null);

// ---- imageSets ------------------------------------------------------------------------------------
check("zestawy: A = najczęstszy",
  s.imageSets([{ fp: "x" }, { fp: "y" }, { fp: "y" }, { fp: "z" }, { fp: "y" }]).map((z) => `${z.label}:${z.fp}:${z.count}`),
  ["A:y:3", "B:x:1", "C:z:1"]);
check("zestawy: jeden zestaw", s.imageSets([{ fp: "x" }, { fp: "x" }]).length, 1);
check("zestawy: pusto", s.imageSets([]), []);

// ---- findRelated ----------------------------------------------------------------------------------
const EAN = "5901571043661";
const OTHER = "5900000000008";
const row = (o) => ({
  id: o.id, t: o.t ?? `Oferta ${o.id}`, s: o.s ?? "ACTIVE", ean: o.ean ?? null, pid: o.pid ?? null, ext: o.ext ?? null,
  brand: o.brand ?? null, line: o.line ?? null, shade: o.shade ?? null, th: null, n: 1, fp: o.fp ?? "f1", at: 1,
  accountId: o.a ?? "A", accountLabel: o.label ?? (o.a === "B" ? "Konto B" : "Konto A"),
});
const rows = [
  row({ id: "1", a: "A", ean: EAN, pid: "P1", ext: "SKU-1" }),
  row({ id: "2", a: "B", ean: EAN, pid: "P1", fp: "f2" }),
  row({ id: "3", a: "B", ean: "0" + EAN }), // ten sam GTIN w zapisie 14-cyfrowym
  row({ id: "4", a: "A", ean: OTHER, pid: "P1", ext: "SKU-1" }), // inny EAN, wspólna karta i sygnatura → NIE
  row({ id: "5", a: "B", pid: "P1" }), // bez EAN-u, ten sam produkt → prawdopodobny
  row({ id: "6", a: "A", ext: " sku-1 " }), // bez EAN-u, ta sama sygnatura → prawdopodobny
  row({ id: "7", a: "A", ext: "SKU-9" }), // nic wspólnego
];
const rel = s.findRelated({ accountId: "A", id: "1", ean: EAN, pid: "P1", ext: "SKU-1" }, rows);
check("powiązane: dopasowanie po EAN", rel.matchBy, "ean");
check("powiązane: ten sam EAN (też zapis 14-cyfrowy), konto A przed B", rel.same.map((o) => o.id), ["1", "2", "3"]);
check("powiązane: prawdopodobne — produkt przed sygnaturą", rel.probable.map((o) => `${o.id}:${o.reason}`), ["5:product", "6:signature"]);
check("powiązane: inny poprawny EAN nigdy nie jest prawdopodobny", rel.probable.some((o) => o.id === "4"), false);

const relNoEan = s.findRelated({ accountId: "B", id: "5", ean: null, pid: "P1", ext: null }, rows);
check("bez EAN-u: brak pewnych", [relNoEan.matchBy, relNoEan.same.length], ["none", 0]);
check("bez EAN-u: źródło nie jest swoim prawdopodobnym", relNoEan.probable.some((o) => o.id === "5"), false);
check("bez EAN-u: po produkcie (bez ofert z innym EAN-em)", relNoEan.probable.map((o) => o.id), []);

const relSig = s.findRelated({ accountId: "A", id: "7", ean: null, pid: null, ext: "SKU-1" }, rows);
check("sygnatura: dopasowanie bez wielkości liter i odstępów", relSig.probable.map((o) => `${o.id}:${o.reason}`), ["6:signature"]);
const relShort = s.findRelated({ accountId: "A", id: "9", ean: null, pid: null, ext: "A1" }, [row({ id: "8", ext: "a1" })]);
check("sygnatura krótsza niż 3 znaki nie dopasowuje", relShort.probable.length, 0);

// ---- matchesLine / queryTokens -----------------------------------------------------------------------
check("tokeny: ogonki i wielkość liter", s.queryTokens("  Essence   PÓUTLINE "), ["essence", "poutline"]);
const r1 = { t: "Essence Poutline lip liner 05 kredka do ust", brand: "Essence", line: null };
check("linia: wszystkie tokeny jako początki słów", s.matchesLine(r1, ["essence", "poutline"]), true);
check("linia: początek słowa wystarcza", s.matchesLine(r1, ["ess", "pout"]), true);
check("linia: brak tokenu → nie", s.matchesLine(r1, ["essence", "lipstick"]), false);
check("linia: początek słowa pasuje („red” → „redukcja”) — ograniczenie dopasowania po początkach", s.matchesLine({ t: "Krem redukcja zmarszczek", brand: null, line: null }, ["red"]), true);
check("linia: środek słowa nie pasuje („lip” w „flip”)", s.matchesLine({ t: "Flip top", brand: null, line: null }, ["lip"]), false);
check("linia: token z parametru linii", s.matchesLine({ t: "Kredka do ust 05", brand: "Essence", line: "Poutline" }, ["essence", "poutline"]), true);
check("linia: filtr marki z parametru", s.matchesLine(r1, ["poutline"], ["essence"]), true);
check("linia: filtr marki odrzuca inną markę", s.matchesLine({ t: "Poutline imitacja", brand: "Wibo", line: null }, ["poutline"], ["essence"]), false);
check("linia: marka z tytułu, gdy brak parametru", s.matchesLine({ t: "Essence Poutline 03", brand: null, line: null }, ["poutline"], ["essence"]), true);
check("linia: pusta fraza i marka → nic", s.matchesLine(r1, []), false);

// ---- groupByEan / searchLine ----------------------------------------------------------------------------
const line = [
  row({ id: "10", a: "A", t: "Essence Poutline 05 Nude", ean: "5901571043661", shade: "05 Nude", fp: "x" }),
  row({ id: "11", a: "B", t: "Essence Poutline 05 Nude kredka", ean: "5901571043661", shade: "05 Nude", fp: "x" }),
  row({ id: "12", a: "B", t: "Essence Poutline 05", ean: "5901571043661", fp: "y" }),
  row({ id: "13", a: "A", t: "Essence Poutline 08 Red", ean: "5900000000008", shade: "08 Red", fp: "z" }),
  row({ id: "14", a: "A", t: "Essence Poutline bez kodu", pid: "PX", fp: "q" }),
  row({ id: "15", a: "B", t: "Essence Poutline bez kodu 2", pid: "PX", fp: "q" }),
  row({ id: "16", a: "B", t: "Essence Poutline zagadka", fp: "w" }),
  row({ id: "17", a: "A", t: "Wibo Lip Sensation", ean: "5900000000015", fp: "v" }),
];
const res = s.searchLine(line, { phrase: "essence poutline" });
check("linia: liczba trafień", res.total, 7);
check("linia: bez obcięcia", res.truncated, false);
check("linia: grupy (najwięcej ofert pierwsza)", res.groups.map((g) => `${g.kind}:${g.offers.length}`), ["ean:3", "product:2", "ean:1", "none:1"]);
const g05 = res.groups[0];
check("grupa: EAN", g05.ean, "5901571043661");
check("grupa: etykieta z odcienia", g05.label, "05 Nude — Essence Poutline 05");
check("grupa: konta", g05.accounts, 2);
check("grupa: różne zdjęcia", [g05.mixedImages, g05.sets.map((x) => `${x.label}:${x.count}`)], [true, ["A:2", "B:1"]]);
check("grupa: oferty wg konta", g05.offers.map((o) => o.id), ["10", "11", "12"]);
check("grupa bez EAN-u po produkcie", [res.groups[1].key, res.groups[1].ean, res.groups[1].mixedImages], ["pid:PX", null, false]);
check("oferta bez EAN-u i produktu — osobno", res.groups[3].key, "none:B:16");
const capped = s.searchLine(line, { phrase: "essence" }, 3);
check("limit: obcięte → żadnych grup i liczba", [capped.truncated, capped.total, capped.groups.length], [true, 7, 0]);

// ---- filterGroups ----------------------------------------------------------------------------------------
check("filtr: konto zawęża oferty i przelicza zestawy",
  s.filterGroups(res.groups, { accountIds: ["B"] }).map((g) => `${g.key}:${g.offers.map((o) => o.id).join(",")}:${g.mixedImages}`),
  ["ean:05901571043661:11,12:true", "pid:PX:15:false", "none:B:16:16:false"]);
check("filtr: tylko różniące się zdjęcia", s.filterGroups(res.groups, { onlyMixed: true }).map((g) => g.key), ["ean:05901571043661"]);
check("filtr: konto A + tylko różne → brak (A ma w grupie 05 jeden zestaw)", s.filterGroups(res.groups, { accountIds: ["A"], onlyMixed: true }), []);
check("filtr: status", s.filterGroups([{ ...g05, offers: [{ ...g05.offers[0], s: "INACTIVE" }, g05.offers[1]] }], { statuses: ["INACTIVE"] })[0].offers.length, 1);
check("filtr: bez filtrów ta sama tablica grup", s.filterGroups(res.groups, {})[0] === res.groups[0], true);

// ---- czystość ------------------------------------------------------------------------------------------
const compiled = fs.readFileSync(path.join(__dirname, "out", "lib", "ean-search.js"), "utf8");
check("ean-search: bez fetch", /\bfetch\(/.test(compiled), false);
check("ean-search: bez Allegro/magazynu/AI", /lib\/(allegro|storage|anthropic|ean-index-store)/.test(compiled), false);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`ean-search: ${pass} testów OK`);
