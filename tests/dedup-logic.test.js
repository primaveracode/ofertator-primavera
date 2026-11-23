/*
 * Testy logiki wykrywania duplikatów ofert — uruchamiane na wyjściu tsc.
 *
 * Moduł `lib/dedup-detect.ts` jest CZYSTY (bez sieci, bez AI, bez importu
 * `lib/allegro.ts`), więc daje się przetestować czystym Nodem — bez atrap,
 * bez tokenów Allegro i bez ani jednego groszа kosztu API.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/dedup-logic.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

// tsc nie przepisuje aliasów »@/…« w emitowanym JS — mapujemy je tutaj.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const d = require(path.join(OUT, "dedup-detect.js"));

let pass = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}
function checkTrue(name, cond, detail) {
  if (cond) pass++;
  else failures.push(`${name}${detail ? `\n    ${detail}` : ""}`);
}

/* ============================================================================
 * 1. Cyfra kontrolna GTIN
 * Kody użyte niżej to opublikowane, znane poprawne przykłady — nie generujemy
 * ich tym samym algorytmem, który testujemy (to byłoby błędne koło).
 * ==========================================================================*/

checkTrue("EAN-13 poprawny (5901234123457)", d.gtinChecksumValid("5901234123457"));
checkTrue("EAN-13 poprawny (4006381333931)", d.gtinChecksumValid("4006381333931"));
checkTrue("EAN-8 poprawny (96385074)", d.gtinChecksumValid("96385074"));
checkTrue("UPC-12 poprawny (036000291452)", d.gtinChecksumValid("036000291452"));

checkTrue("EAN-13 z błędną cyfrą kontrolną", !d.gtinChecksumValid("5901234123456"));
checkTrue("EAN-13 z błędną cyfrą kontrolną (2)", !d.gtinChecksumValid("4006381333930"));
checkTrue("EAN-8 z błędną cyfrą kontrolną", !d.gtinChecksumValid("96385075"));
checkTrue("nie-cyfry odrzucone", !d.gtinChecksumValid("59012341234a7"));
checkTrue("za krótki odrzucony", !d.gtinChecksumValid("1234567"));

/* ============================================================================
 * 2. Normalizacja EAN — oferty bez POPRAWNEGO kodu muszą być pomijane
 * ==========================================================================*/

check(
  "EAN z odstępami i myślnikami",
  d.normalizeEan("  590-1234 123457  ").ean,
  "5901234123457",
);
checkTrue("EAN z odstępami jest poprawny", d.normalizeEan(" 5 901234 123457 ").valid);

checkTrue("pusty EAN odrzucony", !d.normalizeEan("").valid);
check("pusty EAN — uzasadnienie", d.normalizeEan("").reason, "brak EAN-u w ofercie");
checkTrue("null odrzucony", !d.normalizeEan(null).valid);
checkTrue("undefined odrzucony", !d.normalizeEan(undefined).valid);
check("sam tekst — uzasadnienie", d.normalizeEan("brak").reason, "EAN nie zawiera cyfr");
checkTrue(
  "zła długość odrzucona (11 cyfr)",
  !d.normalizeEan("12345678901").valid,
);
checkTrue(
  "zła długość — uzasadnienie mówi ile cyfr",
  d.normalizeEan("12345678901").reason.includes("11 cyfr"),
  d.normalizeEan("12345678901").reason,
);
check(
  "błędna cyfra kontrolna — uzasadnienie",
  d.normalizeEan("5901234123456").reason,
  "błędna cyfra kontrolna EAN-u",
);

// Kanoniczna postać GTIN = dopełnienie zerami do 14 znaków. Dzięki temu ten sam
// fizyczny produkt zapisany jako UPC-12 i jako EAN-13 trafia do JEDNEJ grupy.
check(
  "klucz GTIN dopełniony do 14",
  d.normalizeEan("5901234123457").key,
  "05901234123457",
);
checkTrue(
  "UPC-12 i jego odpowiednik EAN-13 mają ten sam klucz",
  d.normalizeEan("036000291452").key === d.normalizeEan("0036000291452").key,
  `${d.normalizeEan("036000291452").key} vs ${d.normalizeEan("0036000291452").key}`,
);
check("EAN-8 też dopełniony", d.normalizeEan("96385074").key, "00000096385074");

/* ============================================================================
 * 3. Normalizacja tekstu i podobieństwo tytułów
 * ==========================================================================*/

check("polskie znaki zwinięte", d.foldText("Żel Miłość Ćma Óśka"), "zel milosc cma oska");
check("liczba oddzielona od jednostki", d.foldText("50ml"), "50 ml");
check("wielkość litery bez znaczenia", d.foldText("KREM Nivea"), "krem nivea");
check("znaki specjalne na odstęp", d.foldText("Krem/Żel - 50ml!"), "krem zel 50 ml");

check("identyczne tytuły → 1", d.titleSimilarity("Krem Nivea", "Krem Nivea"), 1);
check(
  "różnica tylko w zapisie jednostki → 1",
  d.titleSimilarity("Krem Nivea 50 ml", "Krem Nivea 50ml"),
  1,
);
check(
  "różnica tylko w polskich znakach → 1",
  d.titleSimilarity("Żel nawilżający", "Zel nawilzajacy"),
  1,
);
check(
  "inna kolejność słów → 1",
  d.titleSimilarity("Nivea Krem Soft", "Soft Krem Nivea"),
  1,
);
checkTrue(
  "różne produkty → niskie podobieństwo",
  d.titleSimilarity("Szampon Loreal 400 ml", "Odżywka Loreal 200 ml") < 0.9,
  String(d.titleSimilarity("Szampon Loreal 400 ml", "Odżywka Loreal 200 ml")),
);
checkTrue(
  "literówka nie zabija podobieństwa",
  d.titleSimilarity("Krem nawilżający Nivea", "Krem nawilzajacy Nivea") > 0.9,
);

/* ============================================================================
 * 4. Szukanie EAN-ów w tekście opisu
 * ==========================================================================*/

check("EAN po etykiecie", d.findEansInText("EAN: 5901234123457"), ["5901234123457"]);
check(
  "EAN w zapisie z odstępami (jak na kodzie kreskowym)",
  d.findEansInText("kod 5 901234 123457 koniec"),
  ["5901234123457"],
);
check(
  "dwa EAN-y w opisie",
  d.findEansInText("Zawiera: 5901234123457 oraz 4006381333931"),
  ["5901234123457", "4006381333931"],
);
check("brak EAN-u", d.findEansInText("Krem nawilżający, poj. 50 ml"), []);
// Kluczowy test świadomej decyzji projektowej: NIE przesuwamy okna po długim
// ciągu cyfr. Inaczej co dziesiąte okno trafiłoby cyfrę kontrolną przypadkiem
// i zwykły numer katalogowy »wyprodukowałby« fałszywe EAN-y, oznaczając ofertę
// jako zestaw.
check(
  "długi ciąg cyfr zawierający poprawny EAN NIE jest rozbijany",
  d.findEansInText("nr katalogowy 12345901234123457890"),
  [],
);

/* ============================================================================
 * 5. Klasyfikacja ZESTAW / POJEDYNCZY_PRODUKT
 * ==========================================================================*/

const labels = (offer, cfg) =>
  d.detectSetSignals(offer, cfg).map((s) => s.label);
const kinds = (name) =>
  d.detectSetSignals({ id: "x", name }).length > 0 ? "ZESTAW" : "POJEDYNCZY";

check("zwykły produkt bez sygnałów", kinds("Krem nawilżający Nivea Soft 50 ml"), "POJEDYNCZY");
check("»zestaw« w tytule", kinds("Zestaw kosmetyków Nivea"), "ZESTAW");
check("»komplet« w tytule", kinds("Komplet pędzli do makijażu"), "ZESTAW");
check("»2w1« w tytule", kinds("Szampon 2w1 Head & Shoulders"), "ZESTAW");
check("wielopak »2x«", kinds("Dezodorant Rexona 2x150 ml"), "ZESTAW");
check("wielopak »x2«", kinds("Mydło Palmolive x2"), "ZESTAW");
check("ilość »3 szt«", kinds("Mydło Palmolive 3 szt"), "ZESTAW");
check("»gratis« w tytule", kinds("Krem Ziaja 50 ml + gratis próbka"), "ZESTAW");
check(
  "dwa produkty z jednostkami po obu stronach »+«",
  kinds("Krem 50 ml + Serum 30 ml"),
  "ZESTAW",
);

// Polska odmiana — końcówki nie mogą gubić sygnału. Przeoczona forma to zestaw
// wpuszczony do grupy „czystych duplikatów", czyli najgroźniejsza pomyłka tutaj.
check("odmiana: »z zestawem«", kinds("Perfumy Chanel z zestawem próbek"), "ZESTAW");
check("odmiana: »w komplecie«", kinds("Krem Nivea w komplecie z balsamem"), "ZESTAW");
check("odmiana: »dwa pakiety«", kinds("Dwa pakiety kosmetyków Loreal"), "ZESTAW");
check("odmiana: »zestawy«", kinds("Zestawy prezentowe Dior"), "ZESTAW");
check("odmiana: »w pakiecie«", kinds("Szampon w pakiecie z odżywką"), "ZESTAW");
check("odmiana: »gratisy«", kinds("Perfumy Hugo Boss gratisy w środku"), "ZESTAW");

// Etykieta ma pokazywać słowo ZNALEZIONE w ofercie, nie wpis ze słownika.
checkTrue(
  "etykieta pokazuje znalezioną formę, nie wzorzec z gwiazdką",
  labels({ id: "x", name: "Krem w komplecie" }).some(
    (l) => l.includes("komplecie") && !l.includes("*"),
  ),
  JSON.stringify(labels({ id: "x", name: "Krem w komplecie" })),
);

// FAŁSZYWE ALARMY, których NIE wolno wywołać — to najczęstsze pułapki
// w asortymencie perfumerii.
// Te trzy są powodem, dla którego »set« NIE jest rdzeniem (bez gwiazdki):
check("»setka« NIE jest zestawem", kinds("Setka najlepszych zapachów"), "POJEDYNCZY");
check("»seter« NIE jest zestawem", kinds("Szampon dla psa rasy Seter"), "POJEDYNCZY");
check(
  "»setting spray« NIE jest zestawem (»set« musi być całym słowem)",
  kinds("Setting Spray Urban Decay All Nighter 118 ml"),
  "POJEDYNCZY",
);
check(
  "»+« w nazwie składników NIE jest zestawem",
  kinds("Serum Vitamin C + E 30 ml"),
  "POJEDYNCZY",
);
check(
  "»Anti-Age+« NIE jest zestawem",
  kinds("Krem Anti-Age+ Vichy 50 ml"),
  "POJEDYNCZY",
);
check(
  "»Sunset« NIE jest zestawem",
  kinds("Lakier do paznokci Sunset Boulevard"),
  "POJEDYNCZY",
);

// Sygnał musi mówić, SKĄD pochodzi — przy ręcznej decyzji to jest cała wartość.
checkTrue(
  "sygnał z tytułu wskazuje TYTUŁ",
  labels({ id: "x", name: "Zestaw Nivea" }).some((l) => l.includes("TYTULE")),
  JSON.stringify(labels({ id: "x", name: "Zestaw Nivea" })),
);
checkTrue(
  "sygnał z opisu wskazuje OPIS",
  labels({
    id: "x",
    name: "Krem Nivea",
    descriptionText: "W komplecie znajdziesz dwa produkty.",
  }).some((l) => l.includes("OPISIE")),
);
check(
  "wyłączone skanowanie opisu nie daje sygnałów",
  labels(
    { id: "x", name: "Krem Nivea", descriptionText: "Zestaw dwóch produktów" },
    { ...d.DEFAULT_DEDUP_CONFIG.set, scanDescription: false },
  ),
  [],
);
checkTrue(
  "wiele EAN-ów w opisie to sygnał zestawu",
  labels({
    id: "x",
    name: "Krem Nivea",
    eansInDescription: ["5901234123457", "4006381333931"],
  }).some((l) => l.includes("EAN-ów w opisie")),
);
// Błędny wzorzec z konfiguracji nie może wywalić analizy — ma być pominięty.
check(
  "niepoprawne wyrażenie regularne w konfiguracji jest pomijane",
  labels(
    { id: "x", name: "Krem Nivea 50 ml" },
    { ...d.DEFAULT_DEDUP_CONFIG.set, quantityPatterns: ["([unclosed"] },
  ),
  [],
);

/* ============================================================================
 * 6. Raport — fixtures wymagane w zadaniu (sekcja 6)
 * ==========================================================================*/

const offer = (o) => ({ status: "ACTIVE", eanSource: "parameter", ...o });

// --- A. Proste duplikaty tego samego produktu -------------------------------
const A = d.buildDedupReport([
  offer({ id: "1", name: "Krem nawilżający Nivea Soft 50 ml", rawEan: "5901234123457", price: 29.99 }),
  offer({ id: "2", name: "Krem nawilzajacy Nivea Soft 50ml", rawEan: "5901234123457", price: 31.5 }),
]);
check("A: jedna grupa", A.groups.length, 1);
check("A: status DUPLIKAT", A.groups[0].status, "DUPLIKAT");
check("A: dwie oferty w grupie", A.groups[0].offers.length, 2);
check(
  "A: obie jako pojedynczy produkt",
  A.groups[0].offers.map((o) => o.kind),
  ["POJEDYNCZY_PRODUKT", "POJEDYNCZY_PRODUKT"],
);
check("A: tytuły się nie rozjeżdżają", A.groups[0].titlesDiverge, false);
check("A: brak zestawu", A.groups[0].hasSet, false);
check("A: EAN czytelny", A.groups[0].ean, "5901234123457");
check("A: obie oferty policzone jako duplikaty", A.duplicateOffers, 2);
checkTrue("A: uzasadnienie niepuste", A.groups[0].reasons.length > 0);

// --- B. Grupa z ZESTAWEM — musi zostać ochroniona ---------------------------
const B = d.buildDedupReport([
  offer({ id: "3", name: "Perfumy Dior Sauvage 100 ml", rawEan: "5900000000008", price: 399 }),
  offer({
    id: "4",
    name: "Zestaw Dior Sauvage 100 ml + żel pod prysznic 50 ml",
    rawEan: "5900000000008",
    price: 499,
  }),
]);
check("B: jedna grupa", B.groups.length, 1);
// D-32 (23.11): zestaw obok pojedynczego produktu to INNY produkt — grupa „różne”, nic do zamknięcia.
check("B: grupa oznaczona ROZNE (zestaw to inny produkt)", B.groups[0].status, "ROZNE");
check("B: zestaw ma rolę »inny produkt«", B.groups[0].offers.find((o) => o.offerId === "4").role, "distinct");
check("B: brak klastra pewnych dubli", B.groups[0].clusters.length, 0);
check("B: grupa wie, że zawiera zestaw", B.groups[0].hasSet, true);
check(
  "B: oferta z zestawem sklasyfikowana jako ZESTAW",
  B.groups[0].offers.find((o) => o.offerId === "4").kind,
  "ZESTAW",
);
check(
  "B: pojedynczy produkt NIE stał się zestawem",
  B.groups[0].offers.find((o) => o.offerId === "3").kind,
  "POJEDYNCZY_PRODUKT",
);
checkTrue(
  "B: uzasadnienie mówi o innym produkcie (zestaw)",
  B.groups[0].reasons.some((r) => r.includes("INNY produkt") && r.includes("zestaw")),
  JSON.stringify(B.groups[0].reasons),
);

// --- C. Ten sam EAN, ale różne tytuły → do weryfikacji, NIE do usunięcia ----
const C = d.buildDedupReport([
  offer({ id: "5", name: "Szampon Loreal Elseve 400 ml", rawEan: "5900000000015" }),
  offer({ id: "6", name: "Odżywka Loreal Elseve 200 ml", rawEan: "5900000000015" }),
]);
// D-32: 400 ml i 200 ml to różne produkty — grupa „różne”, nie „do weryfikacji”.
check("C: grupa ROZNE (różna pojemność)", C.groups[0].status, "ROZNE");
check("C: tytuły rozjeżdżają się", C.groups[0].titlesDiverge, true);
check("C: brak zestawu (to nie zestaw, tylko inny produkt)", C.groups[0].hasSet, false);
checkTrue(
  "C: uzasadnienie wskazuje różnicę tytułów",
  C.groups[0].reasons.some((r) => r.includes("Tytuły")),
  JSON.stringify(C.groups[0].reasons),
);

// --- D. Pusty / niepoprawny EAN → pomijany, NIGDY nie grupowany -------------
const D = d.buildDedupReport([
  offer({ id: "7", name: "Produkt bez EAN", rawEan: null }),
  offer({ id: "8", name: "Produkt bez EAN 2", rawEan: "" }),
  offer({ id: "9", name: "Produkt ze złą cyfrą kontrolną", rawEan: "5900000000009" }),
  offer({ id: "10", name: "Produkt z krótkim kodem", rawEan: "12345" }),
]);
check("D: żadnej grupy", D.groups.length, 0);
check("D: cztery oferty pominięte", D.skipped.length, 4);
check("D: dwie bez EAN-u", D.withoutEan, 2);
check("D: dwie z niepoprawnym EAN-em", D.withInvalidEan, 2);
check("D: żadna oferta nie ma poprawnego EAN-u", D.withValidEan, 0);
checkTrue(
  "D: pominięcie ma uzasadnienie dla każdej oferty",
  D.skipped.every((s) => typeof s.reason === "string" && s.reason.length > 0),
);
// Puste EAN-y NIE mogą wpaść do jednej grupy »pustych«.
checkTrue(
  "D: dwie oferty bez EAN-u nie utworzyły grupy",
  D.groups.every((g) => g.ean !== "" && g.ean != null),
);

// --- E. Wielopak i »+ gratis« ----------------------------------------------
const E = d.buildDedupReport([
  offer({ id: "11", name: "Mydło Palmolive 3 szt", rawEan: "5900000000022" }),
  offer({ id: "12", name: "Mydło Palmolive 300 ml", rawEan: "5900000000022" }),
  offer({ id: "13", name: "Krem Ziaja 50 ml + gratis próbka", rawEan: "5900000000039" }),
  offer({ id: "14", name: "Krem Ziaja 50 ml", rawEan: "5900000000039" }),
]);
check("E: dwie grupy", E.groups.length, 2);
const grupaMydlo = E.groups.find((g) => g.ean === "5900000000022");
const grupaKrem = E.groups.find((g) => g.ean === "5900000000039");
check(
  "E: wielopak »3 szt« rozpoznany jako ZESTAW",
  grupaMydlo.offers.find((o) => o.offerId === "11").kind,
  "ZESTAW",
);
check("E: grupa z wielopakiem ROZNE (D-32: wielopak to inny produkt)", grupaMydlo.status, "ROZNE");
check("E: grupa z gratisem ROZNE (D-32)", grupaKrem.status, "ROZNE");
check(
  "E: »+ gratis« rozpoznane jako ZESTAW",
  grupaKrem.offers.find((o) => o.offerId === "13").kind,
  "ZESTAW",
);
check(
  "E: oferta bez gratisu została pojedynczym produktem",
  grupaKrem.offers.find((o) => o.offerId === "14").kind,
  "POJEDYNCZY_PRODUKT",
);

// --- F. Cena odstająca to sygnał INFORMACYJNY: nie zmienia statusu (D-29) ani
//        nie czyni z oferty zestawu -------
const F = d.buildDedupReport([
  offer({ id: "15", name: "Tusz do rzęs Maybelline Sky High", rawEan: "5900000000046", price: 39 }),
  offer({ id: "16", name: "Tusz do rzęs Maybelline Sky High", rawEan: "5900000000046", price: 99 }),
]);
check("F: sama różnica ceny NIE kieruje do weryfikacji (D-29)", F.groups[0].status, "DUPLIKAT");
check("F: brak zestawu", F.groups[0].hasSet, false);
check(
  "F: droższa oferta NIE jest zestawem (cena to sygnał pomocniczy)",
  F.groups[0].offers.find((o) => o.offerId === "16").kind,
  "POJEDYNCZY_PRODUKT",
);
checkTrue(
  "F: sygnał ceny obecny przy droższej ofercie",
  F.groups[0].offers
    .find((o) => o.offerId === "16")
    .setSignals.some((s) => s.kind === "priceOutlier"),
);
checkTrue(
  "F: uzasadnienie wspomina o cenach",
  F.groups[0].reasons.some((r) => r.includes("Ceny")),
);
// Niewielka różnica ceny NIE może zapalać sygnału.
const F2 = d.buildDedupReport([
  offer({ id: "17", name: "Tusz Maybelline Sky High", rawEan: "5900000000046", price: 39 }),
  offer({ id: "18", name: "Tusz Maybelline Sky High", rawEan: "5900000000046", price: 45 }),
]);
check("F2: różnica 15% to nie sygnał — grupa DUPLIKAT", F2.groups[0].status, "DUPLIKAT");

// --- G. UPC-12 i EAN-13 tego samego produktu w jednej grupie ----------------
const G = d.buildDedupReport([
  offer({ id: "19", name: "Balsam Vaseline 400 ml", rawEan: "036000291452" }),
  offer({ id: "20", name: "Balsam Vaseline 400 ml", rawEan: "0036000291452" }),
]);
check("G: UPC-12 i EAN-13 w JEDNEJ grupie", G.groups.length, 1);
check("G: grupa ma dwie oferty", G.groups[0].offers.length, 2);

// --- H. Oferta z unikalnym EAN-em nie trafia do żadnej grupy ----------------
const H = d.buildDedupReport([
  offer({ id: "21", name: "Krem A", rawEan: "5901234123457" }),
  offer({ id: "22", name: "Krem B", rawEan: "4006381333931" }),
]);
check("H: brak grup przy unikalnych EAN-ach", H.groups.length, 0);
check("H: obie oferty mają poprawny EAN", H.withValidEan, 2);
check("H: nic nie policzone jako duplikat", H.duplicateOffers, 0);

// --- I. Rozkład źródeł EAN-u (rozstrzyga stan migracji Allegro) -------------
const I = d.buildDedupReport([
  offer({ id: "23", name: "Krem A", rawEan: "5901234123457", eanSource: "parameter" }),
  offer({ id: "24", name: "Krem A", rawEan: "5901234123457", eanSource: "legacyField" }),
  offer({ id: "25", name: "Krem B", rawEan: null, eanSource: "none" }),
]);
check("I: jedno źródło »parameter«", I.eanSources.parameter, 1);
check("I: jedno źródło »legacyField«", I.eanSources.legacyField, 1);
check("I: jedna oferta bez źródła", I.eanSources.none, 1);

// --- J. Sortowanie: przy równym statusie najliczniejsza grupa pierwsza --------
const J = d.buildDedupReport([
  offer({ id: "26", name: "Krem X 50 ml", rawEan: "5900000000053" }),
  offer({ id: "27", name: "Krem X 50 ml", rawEan: "5900000000053" }),
  offer({ id: "28", name: "Perfumy Y 100 ml", rawEan: "5901234123457" }),
  offer({ id: "29", name: "Perfumy Y 100 ml", rawEan: "5901234123457" }),
  offer({ id: "30", name: "Perfumy Y 100 ml", rawEan: "5901234123457" }),
]);
check("J: dwie grupy", J.groups.length, 2);
check("J: najliczniejsza grupa pierwsza", J.groups[0].offers.length, 3);
check("J: pięć ofert w grupach", J.duplicateOffers, 5);

/* ============================================================================
 * 6b. Kolejność grup — CZYSTE DUPLIKATY NA GÓRZE
 * Zestaw testowy: grupa „do weryfikacji" jest LICZNIEJSZA od czystej, więc
 * gdyby liczba ofert dominowała nad statusem (tak było wcześniej), czysty
 * duplikat spadłby pod grupę wymagającą oglądania.
 * ==========================================================================*/

const S = d.buildDedupReport([
  // Grupa DO_WERYFIKACJI — 3 oferty, jedna niepewna (»duo« to słabe oznaczenie, D-32).
  offer({ id: "50", name: "Perfumy Dior Sauvage 100 ml", rawEan: "5900000000008" }),
  offer({ id: "51", name: "Perfumy Dior Sauvage 100 ml", rawEan: "5900000000008" }),
  offer({ id: "52", name: "Perfumy Dior Sauvage 100 ml duo", rawEan: "5900000000008" }),
  // Grupa czysta — tylko 2 oferty.
  offer({ id: "53", name: "Krem Nivea Soft 50 ml", rawEan: "5901234123457" }),
  offer({ id: "54", name: "Krem Nivea Soft 50 ml", rawEan: "5901234123457" }),
]);
check("S: dwie grupy", S.groups.length, 2);
check(
  "S: czysty duplikat NA GÓRZE, mimo że jest mniejszy",
  S.groups[0].status,
  "DUPLIKAT",
);
check("S: grupa do weryfikacji poniżej", S.groups[1].status, "DO_WERYFIKACJI");
check(
  "S: mniejsza grupa wyprzedziła większą (2 oferty przed 3)",
  S.groups[0].offers.length,
  2,
);

// Odwrotny porządek — do pracy nad przypadkami wątpliwymi.
const sVerifyFirst = d.sortDuplicateGroups(S.groups, "verifyFirst");
check(
  "S: »do weryfikacji najpierw« odwraca kolejność",
  sVerifyFirst[0].status,
  "DO_WERYFIKACJI",
);

// Liczba ofert ignoruje status.
const sMostOffers = d.sortDuplicateGroups(S.groups, "mostOffers");
check(
  "S: »najwięcej ofert« stawia grupę 3-ofertową pierwszą",
  sMostOffers[0].offers.length,
  3,
);

// EAN rosnąco.
const sByEan = d.sortDuplicateGroups(S.groups, "ean");
check("S: sortowanie po EAN", sByEan.map((g) => g.ean), [
  "5900000000008",
  "5901234123457",
]);

// Nazwa produktu A→Z (bierzemy nazwę pierwszej oferty w grupie).
const sByName = d.sortDuplicateGroups(S.groups, "name");
checkTrue(
  "S: sortowanie po nazwie (Krem przed Perfumy)",
  sByName[0].offers[0].name.startsWith("Krem"),
  sByName.map((g) => g.offers[0].name).join(" | "),
);

// Rozrzut cen — grupa z większym stosunkiem cen na górze.
const P = d.buildDedupReport([
  offer({ id: "60", name: "Tusz A", rawEan: "5900000000008", price: 40 }),
  offer({ id: "61", name: "Tusz A", rawEan: "5900000000008", price: 44 }), // 1,1×
  offer({ id: "62", name: "Krem B", rawEan: "5901234123457", price: 30 }),
  offer({ id: "63", name: "Krem B", rawEan: "5901234123457", price: 90 }), // 3,0×
]);
const pBySpread = d.sortDuplicateGroups(P.groups, "priceSpread");
check(
  "P: największy rozrzut cen pierwszy",
  pBySpread[0].ean,
  "5901234123457",
);
// Grupa bez cen nie może wypchnąć grup z danymi na koniec listy.
const P2 = d.buildDedupReport([
  offer({ id: "64", name: "Bez ceny", rawEan: "5900000000008" }),
  offer({ id: "65", name: "Bez ceny", rawEan: "5900000000008" }),
  offer({ id: "66", name: "Z ceną", rawEan: "5901234123457", price: 20 }),
  offer({ id: "67", name: "Z ceną", rawEan: "5901234123457", price: 60 }),
]);
check(
  "P2: grupa bez cen ląduje po grupie z rozrzutem",
  d.sortDuplicateGroups(P2.groups, "priceSpread")[0].ean,
  "5901234123457",
);

// Nieznana wartość sortowania (np. stara wartość z pamięci przeglądarki)
// nie może wywalić widoku — wracamy do porządku domyślnego.
check(
  "S: nieznany porządek → domyślny (czyste najpierw)",
  d.sortDuplicateGroups(S.groups, "cos-czego-nie-ma")[0].status,
  "DUPLIKAT",
);
// Sortowanie nie może modyfikować raportu w miejscu.
const beforeSort = S.groups.map((g) => g.ean).join(",");
d.sortDuplicateGroups(S.groups, "ean");
check(
  "S: sortowanie nie zmienia tablicy wejściowej",
  S.groups.map((g) => g.ean).join(","),
  beforeSort,
);

// --- K. Wskazanie oferty ODSTAJĄCEJ w grupie {A, A, B} ----------------------
// To jest powód, dla którego `titleSimilarity` liczymy do NAJLEPSZEGO bliźniaka,
// a nie do najgorszego: przy minimum wszystkie trzy oferty dostałyby tę samą
// niską wartość i użytkownik nie wiedziałby, która odstaje.
const K = d.buildDedupReport([
  offer({ id: "31", name: "Krem Nivea Soft 50 ml", rawEan: "5901234123457" }),
  offer({ id: "32", name: "Krem Nivea Soft 50 ml", rawEan: "5901234123457" }),
  offer({ id: "33", name: "Zupełnie inny produkt Garnier", rawEan: "5901234123457" }),
]);
const K31 = K.groups[0].offers.find((o) => o.offerId === "31").titleSimilarity;
const K33 = K.groups[0].offers.find((o) => o.offerId === "33").titleSimilarity;
checkTrue(
  "K: grupa wykrywa rozjazd tytułów mimo dwóch identycznych ofert",
  K.groups[0].titlesDiverge === true && K.groups[0].minTitleSimilarity < 0.9,
  `minTitleSimilarity=${K.groups[0].minTitleSimilarity}`,
);
check("K: oferta z bliźniakiem ma podobieństwo 1", K31, 1);
checkTrue(
  "K: oferta odstająca ma wyraźnie niższe podobieństwo",
  K33 < K31 && K33 < 0.9,
  `31 → ${K31}, 33 → ${K33}`,
);

// --- L. Dane kontekstowe do ręcznej decyzji przechodzą do raportu -----------
const L = d.buildDedupReport([
  offer({
    id: "34",
    name: "Krem Nivea 50 ml",
    rawEan: "5901234123457",
    price: 29.99,
    currency: "PLN",
    stockAvailable: 12,
    sold30d: 4,
    startedAt: "2025-03-01T10:00:00Z",
    watchersCount: 7,
    visitsCount: 130,
    externalId: "SKU-123",
    thumbnail: "https://a.allegroimg.com/x.jpg",
  }),
  offer({ id: "35", name: "Krem Nivea 50 ml", rawEan: "5901234123457", price: 30 }),
]);
const l34 = L.groups[0].offers.find((o) => o.offerId === "34");
check("L: cena", l34.price, 29.99);
check("L: stan", l34.stockAvailable, 12);
check("L: sprzedaż 30 dni", l34.sold30d, 4);
check("L: data publikacji", l34.startedAt, "2025-03-01T10:00:00Z");
check("L: obserwujący", l34.watchersCount, 7);
check("L: wizyty", l34.visitsCount, 130);
check("L: sygnatura", l34.externalId, "SKU-123");
check("L: miniatura", l34.thumbnail, "https://a.allegroimg.com/x.jpg");
check("L: status oferty", l34.status, "ACTIVE");
// Puste dane nie mogą pojawić się jako null/»« — UI ma je po prostu pominąć.
const l35 = L.groups[0].offers.find((o) => o.offerId === "35");
check("L: brakująca sprzedaż jest nieokreślona", l35.sold30d, undefined);
check("L: brakująca miniatura jest nieokreślona", l35.thumbnail, undefined);

// --- M. Odporność na dane zdegenerowane ------------------------------------
check("M: pusta lista ofert", d.buildDedupReport([]).groups.length, 0);
check("M: pusta lista — brak wyjątku", d.buildDedupReport([]).totalOffers, 0);
const M = d.buildDedupReport([
  offer({ id: "36", name: "", rawEan: "5901234123457" }),
  offer({ id: "37", name: "", rawEan: "5901234123457" }),
]);
check("M: puste tytuły nie wysadzają analizy", M.groups.length, 1);
check("M: puste tytuły uznane za identyczne", M.groups[0].titlesDiverge, false);

/* ============================================================================
 * 7. Konfigurowalność progów (wymóg: listy i progi do dostrojenia)
 * ==========================================================================*/

const luznyProg = { ...d.DEFAULT_DEDUP_CONFIG, titleSimilarityThreshold: 0.3 };
const N = d.buildDedupReport(
  [
    offer({ id: "38", name: "Szampon Loreal Elseve 400 ml", rawEan: "5900000000015" }),
    offer({ id: "39", name: "Odżywka Loreal Elseve 200 ml", rawEan: "5900000000015" }),
  ],
  luznyProg,
);
check("N: luźniejszy próg tytułów zmienia wynik", N.groups[0].titlesDiverge, false);

const wlasneSlowa = {
  ...d.DEFAULT_DEDUP_CONFIG,
  set: { ...d.DEFAULT_DEDUP_CONFIG.set, setWords: ["kufer"] },
};
const O = d.buildDedupReport(
  [
    offer({ id: "40", name: "Kufer perfum Chanel", rawEan: "5901234123457" }),
    offer({ id: "41", name: "Perfumy Chanel 100 ml", rawEan: "5901234123457" }),
  ],
  wlasneSlowa,
);
check(
  "O: własne słowo kluczowe działa",
  O.groups[0].offers.find((o) => o.offerId === "40").kind,
  "ZESTAW",
);
check(
  "O: usunięcie »zestaw« ze słownika też działa (lista jest w pełni wymienna)",
  d.buildDedupReport(
    [
      offer({ id: "42", name: "Zestaw perfum", rawEan: "5901234123457" }),
      offer({ id: "43", name: "Perfumy 100 ml", rawEan: "5901234123457" }),
    ],
    wlasneSlowa,
  ).groups[0].hasSet,
  false,
);

const surowaCena = { ...d.DEFAULT_DEDUP_CONFIG, priceOutlierRatio: 1.1 };
checkTrue(
  "P: zaostrzony próg ceny wykrywa mniejszą różnicę (sygnał przy ofercie)",
  d
    .buildDedupReport(
      [
        offer({ id: "44", name: "Tusz Maybelline", rawEan: "5901234123457", price: 39 }),
        offer({ id: "45", name: "Tusz Maybelline", rawEan: "5901234123457", price: 45 }),
      ],
      surowaCena,
    )
    .groups[0].offers.find((o) => o.offerId === "45")
    .setSignals.some((s) => s.kind === "priceOutlier"),
);

/* ============================================================================
 * 8. Gwarancja twardego ograniczenia: moduł nie ma żadnej zależności od AI
 *    ani od klienta Allegro. Sprawdzamy to na skompilowanym pliku.
 * ==========================================================================*/
const fs = require("fs");
const compiled = fs.readFileSync(path.join(OUT, "dedup-detect.js"), "utf8");
checkTrue(
  "moduł nie importuje klienta Allegro",
  !compiled.includes("allegro") || !/require\(.*allegro/.test(compiled),
  "w skompilowanym module znaleziono require do allegro",
);
checkTrue(
  "moduł nie importuje Anthropic ani modułów AI",
  !/require\(.*(anthropic|description-ai|image-analysis)/.test(compiled),
);
checkTrue("moduł nie wywołuje fetch", !/\bfetch\s*\(/.test(compiled));


/* ---------- T. Oferty NIEAKTYWNE nie są duplikatami ---------- */
// Regresja zgłoszona przez użytkownika: „wygaszam duplikaty, a przy kolejnym
// sprawdzeniu te same są znowu do usunięcia". Powód: raport grupował po EAN-ie
// bez patrzenia na status publikacji, a skan z listy ID pobiera ofertę po
// numerze — czyli w DOWOLNYM statusie. Wygaszona oferta wracała jako kandydat.
const zywy = (id, status) =>
  offer({
    id,
    name: "Perfumy Dior Sauvage woda toaletowa 100 ml",
    rawEan: "5901234123457",
    status,
    price: 300,
    stockAvailable: 5,
  });

check(
  "T: dwie ACTIVE tworzą grupę",
  d.buildDedupReport([zywy("111", "ACTIVE"), zywy("222", "ACTIVE")]).groups.length,
  1,
);
check(
  "T: ACTIVE + ENDED = BRAK grupy",
  d.buildDedupReport([zywy("111", "ACTIVE"), zywy("222", "ENDED")]).groups.length,
  0,
);
check(
  "T: dwie ENDED = BRAK grupy",
  d.buildDedupReport([zywy("111", "ENDED"), zywy("222", "ENDED")]).groups.length,
  0,
);
check(
  "T: szkic (INACTIVE) nie jest duplikatem",
  d.buildDedupReport([zywy("111", "ACTIVE"), zywy("222", "INACTIVE")]).groups.length,
  0,
);
// ACTIVATING = oferta właśnie wchodzi do sprzedaży, więc LICZY SIĘ.
check(
  "T: ACTIVATING liczy się jako żywa oferta",
  d.buildDedupReport([zywy("111", "ACTIVE"), zywy("222", "ACTIVATING")]).groups
    .length,
  1,
);
// ⚠️ Brak statusu NIE może wykluczać — ukrycie realnego duplikatu przy braku
// danych jest gorsze niż pokazanie jednej oferty za dużo.
check(
  "T: brak statusu NIE wyklucza oferty",
  d.buildDedupReport([zywy("111", "ACTIVE"), zywy("222", undefined)]).groups.length,
  1,
);
check(
  "T: licznik nieaktywnych w raporcie",
  d.buildDedupReport([
    zywy("111", "ACTIVE"),
    zywy("222", "ENDED"),
    zywy("333", "INACTIVE"),
  ]).notActive,
  2,
);
checkTrue(
  "T: pominięcie ma uzasadnienie ze statusem",
  d
    .buildDedupReport([zywy("111", "ACTIVE"), zywy("222", "ENDED")])
    .skipped.some((x) => x.offerId === "222" && x.reason.includes("ENDED")),
);
// Wykluczenie nie może „zjeść" grupy, w której zostają DWIE aktywne oferty.
check(
  "T: grupa 3 ofert po wygaszeniu jednej wciąż jest duplikatem",
  d.buildDedupReport([
    zywy("111", "ACTIVE"),
    zywy("222", "ACTIVE"),
    zywy("333", "ENDED"),
  ]).groups.length,
  1,
);
check(
  "T: w takiej grupie zostają tylko dwie aktywne oferty",
  d
    .buildDedupReport([
      zywy("111", "ACTIVE"),
      zywy("222", "ACTIVE"),
      zywy("333", "ENDED"),
    ])
    .groups[0].offers.map((o) => o.offerId),
  ["111", "222"],
);
// isLiveOffer bezpośrednio.
check("T: isLiveOffer ACTIVE", d.isLiveOffer("ACTIVE"), true);
check("T: isLiveOffer active (małe litery)", d.isLiveOffer("active"), true);
check("T: isLiveOffer ENDED", d.isLiveOffer("ENDED"), false);
check("T: isLiveOffer INACTIVE", d.isLiveOffer("INACTIVE"), false);
check("T: isLiveOffer brak", d.isLiveOffer(undefined), true);
check("T: isLiveOffer pusty string", d.isLiveOffer("   "), true);

/* ============================================================================
 * U. OCHRONA WARIANTÓW — token różnicujący (znalezisko D-16)
 *
 * 🔴 NAJGROŹNIEJSZY rodzaj pomyłki w tej funkcji: dwie oferty tego samego
 * produktu w RÓŻNYCH wariantach (kolor, pojemność, odcień), którym sprzedawca
 * wpisał WSPÓLNY EAN. Grupowanie po EAN-ie wrzuca je do jednej grupy, a próg
 * podobieństwa tytułów ich nie ratuje, bo Levenshtein na sklejonych tokenach
 * jest zależny od DŁUGOŚCI tytułu: im dłuższy tytuł Allegro (a mają 75 znaków
 * i są wypchane słowami kluczowymi), tym mniej znaczy jednosłowna różnica.
 *
 * Zmierzone PRZED naprawą (próg 0,90):
 *   OPI …BIG APPLE RED / PINK 15 ml        -> 0,9310  => grupa „czysty DUPLIKAT"
 *   Lancome …50 ml / 100 ml                -> 0,9726  => grupa „czysty DUPLIKAT"
 *   Maybelline …odcien 132 / 148           -> 0,9655  => grupa „czysty DUPLIKAT"
 *
 * Detektor działa NIEZALEŻNIE od miary podobieństwa: gdy OBA tytuły mają własny
 * znacznik wariantu tego samego rodzaju (liczba, liczba z jednostką, nazwa koloru),
 * a znaczniki się różnią, grupa idzie do weryfikacji. Znacznik tylko po jednej
 * stronie to od D-29 (29.10) inaczej napisany tytuł — patrz sekcja X.
 * ========================================================================== */

const variantOffer = (id, name, ean, extra) =>
  Object.assign(
    { id, name, status: "ACTIVE", rawEan: ean, eanSource: "parameter", price: 100 },
    extra || {},
  );

/** Buduje grupę dwóch ofert o tym samym EAN i zwraca jej status. */
function groupStatusFor(nameA, nameB) {
  const r = d.buildDedupReport([
    variantOffer("1", nameA, "5901234123457"),
    variantOffer("2", nameB, "5901234123457"),
  ]);
  return r.groups.length === 1 ? r.groups[0].status : "BRAK_GRUPY";
}

// --- Przypadki zmierzone: wszystkie MUSZĄ trafić do weryfikacji -------------
check(
  "U: kolor w nazwie (RED / PINK) -> DO_WERYFIKACJI mimo podobienstwa 0,93",
  groupStatusFor(
    "Lakier do paznokci OPI Infinite Shine BIG APPLE RED 15 ml",
    "Lakier do paznokci OPI Infinite Shine BIG APPLE PINK 15 ml",
  ),
  "DO_WERYFIKACJI",
);
check(
  // D-32: sprzeczna pojemność to twarda różnica — inny produkt, nie „do weryfikacji”.
  "U: pojemnosc (50 ml / 100 ml) -> ROZNE mimo podobienstwa 0,97",
  groupStatusFor(
    "Perfumy damskie Lancome La Vie Est Belle woda perfumowana 50 ml oryginal",
    "Perfumy damskie Lancome La Vie Est Belle woda perfumowana 100 ml oryginal",
  ),
  "ROZNE",
);
check(
  "U: numer odcienia (132 / 148) -> ROZNE mimo podobienstwa 0,97 (D-32)",
  groupStatusFor(
    "Szminka Maybelline Color Sensational odcien 132 Sweet Pink",
    "Szminka Maybelline Color Sensational odcien 148 Sweet Pink",
  ),
  "ROZNE",
);
check(
  "U: kolor po polsku (czarny / bialy) -> DO_WERYFIKACJI",
  groupStatusFor(
    "DORCEL Wibrator Mini Magic Stick czarny",
    "DORCEL Wibrator Mini Magic Stick bialy",
  ),
  "DO_WERYFIKACJI",
);
check(
  "U: polska odmiana koloru (czerwona / niebieska) -> DO_WERYFIKACJI",
  groupStatusFor(
    "Szczoteczka soniczna Philips One edycja czerwona",
    "Szczoteczka soniczna Philips One edycja niebieska",
  ),
  "DO_WERYFIKACJI",
);

// --- Czyste duplikaty NIE MOGĄ zostać zepsute przez detektor ----------------
check(
  "U: identyczne tytuly -> nadal czysty DUPLIKAT",
  groupStatusFor("Krem nawilzajacy Nivea Soft 100 ml", "Krem nawilzajacy Nivea Soft 100 ml"),
  "DUPLIKAT",
);
check(
  "U: te same liczby, inna kolejnosc slow -> nadal czysty DUPLIKAT",
  groupStatusFor(
    "Krem nawilzajacy Nivea Soft 100 ml oryginal",
    "Nivea Soft krem nawilzajacy oryginal 100 ml",
  ),
  "DUPLIKAT",
);
// Uwaga: ta para ma podobienstwo 0,8571 i trafialaby do weryfikacji RÓWNIEŻ
// przed dolozeniem detektora (prog tytulow 0,90). Sprawdzamy wiec dokladnie to,
// co sprawdzic mozna: detektor wariantu NIE dokłada tu wlasnego powodu.
check(
  "U: roznica w slowie BEZ cyfry i BEZ koloru NIE jest wariantem",
  d.findVariantDifferences(
    "Krem nawilzajacy Nivea Soft 100 ml oryginal",
    "Krem nawilzajacy Nivea Soft 100 ml",
  ).length,
  0,
);
checkTrue(
  "U: grupa z taka roznica nie ma flagi variantMismatch",
  d.buildDedupReport([
    variantOffer("1", "Krem nawilzajacy Nivea Soft 100 ml oryginal", "5901234123457"),
    variantOffer("2", "Krem nawilzajacy Nivea Soft 100 ml", "5901234123457"),
  ]).groups[0].variantMismatch === false,
);
check(
  "U: ta sama liczba po obu stronach (SPF 50) -> nadal czysty DUPLIKAT",
  groupStatusFor(
    "Krem z filtrem SPF 50 Nivea Sun 50 ml",
    "Nivea Sun krem z filtrem SPF 50 50 ml",
  ),
  "DUPLIKAT",
);

// --- findVariantDifferences bezpośrednio ------------------------------------
checkTrue(
  "U: findVariantDifferences wskazuje TOKEN, nie tylko fakt roznicy",
  d
    .findVariantDifferences("Krem Nivea 50 ml", "Krem Nivea 100 ml")
    .some((v) => v.token === "100" || v.token === "50"),
  JSON.stringify(d.findVariantDifferences("Krem Nivea 50 ml", "Krem Nivea 100 ml")),
);
check(
  "U: identyczne tytuly nie daja zadnej roznicy",
  d.findVariantDifferences("Krem Nivea 50 ml", "Krem Nivea 50 ml").length,
  0,
);
check(
  "U: roznica wylacznie w slowie opisowym nie jest wariantem",
  d.findVariantDifferences("Krem Nivea oryginal", "Krem Nivea").length,
  0,
);
checkTrue(
  "U: kazda roznica niesie ZRODLO po polsku",
  d
    .findVariantDifferences("Lakier OPI RED 15 ml", "Lakier OPI PINK 15 ml")
    .every((v) => typeof v.label === "string" && v.label.length > 0),
);
check(
  "U: liczba zlaczona z jednostka (50ml / 100ml) tez jest wariantem",
  d.findVariantDifferences("Zel MYLOVE 50ml", "Zel MYLOVE 100ml").length > 0,
  true,
);

// --- Grupa 3 ofert: jedna odstaje wariantem --------------------------------
// D-32: oferta z inną pojemnością odpada z klastra jako »inny produkt«, para 100 ml zostaje dublem.
{
  const g = d.buildDedupReport([
    variantOffer("1", "Krem Nivea Soft 100 ml", "5901234123457"),
    variantOffer("2", "Krem Nivea Soft 100 ml", "5901234123457"),
    variantOffer("3", "Krem Nivea Soft 250 ml", "5901234123457"),
  ]).groups[0];
  check("U: 3 oferty, jedna z inną pojemnością — klaster dwóch 100 ml", g.clusters.map((c) => c.offerIds), [["1", "2"]]);
  check("U: oferta 250 ml to »inny produkt«", g.offers.find((o) => o.offerId === "3").role, "distinct");
  checkTrue(
    "U: powód wskazuje pojemność",
    (g.offers.find((o) => o.offerId === "3").roleReason || "").includes("250"),
    g.offers.find((o) => o.offerId === "3").roleReason,
  );
  check("U: grupa nadal DUPLIKAT (para 100 ml)", g.status, "DUPLIKAT");
}

// --- Raport niesie informację o rozpoznanych różnicach ----------------------
checkTrue(
  "U: grupa niesie liste roznic wariantu do pokazania uzytkownikowi",
  (d
    .buildDedupReport([
      variantOffer("1", "Lakier OPI BIG APPLE RED 15 ml", "5901234123457"),
      variantOffer("2", "Lakier OPI BIG APPLE PINK 15 ml", "5901234123457"),
    ])
    .groups[0].variantDifferences || []).length > 0,
);

/* ============================================================================
 * W. OFERTA Z WIELOMA KODAMI EAN (znalezisko D-12)
 *
 * Parametr GTIN bywa wielowartosciowy — tak Allegro opisuje oferte niosaca
 * kilka kodow. Wczesniej brano po cichu PIERWSZA wartosc, wiec taka oferta
 * ladowala w grupie EAN-u swojego pierwszego skladnika i wygladala tam jak
 * zwykly duplikat.
 * ========================================================================== */
const ambiguousOffer = (id, name, ean, count) => ({
  id,
  name,
  status: "ACTIVE",
  rawEan: ean,
  eanSource: "parameter",
  eanValueCount: count,
  price: 100,
});

check(
  "W: oferta z DWOMA kodami EAN -> grupa DO_WERYFIKACJI, nie czysty duplikat",
  d.buildDedupReport([
    ambiguousOffer("1", "Krem Nivea Soft 100 ml", "5901234123457", 2),
    ambiguousOffer("2", "Krem Nivea Soft 100 ml", "5901234123457", 1),
  ]).groups[0].status,
  "DO_WERYFIKACJI",
);
check(
  "W: jeden kod EAN po obu stronach -> nadal czysty DUPLIKAT",
  d.buildDedupReport([
    ambiguousOffer("1", "Krem Nivea Soft 100 ml", "5901234123457", 1),
    ambiguousOffer("2", "Krem Nivea Soft 100 ml", "5901234123457", 1),
  ]).groups[0].status,
  "DUPLIKAT",
);
checkTrue(
  "W: grupa niesie flage ambiguousEan i uzasadnienie",
  (() => {
    const g = d.buildDedupReport([
      ambiguousOffer("1", "Krem Nivea Soft 100 ml", "5901234123457", 3),
      ambiguousOffer("2", "Krem Nivea Soft 100 ml", "5901234123457", 1),
    ]).groups[0];
    return g.ambiguousEan === true && g.reasons.some((r) => r.includes("WIĘCEJ NIŻ JEDEN"));
  })(),
);
check(
  "W: brak informacji o liczbie kodow nie podnosi statusu",
  d.buildDedupReport([
    { id: "1", name: "Krem Nivea Soft 100 ml", status: "ACTIVE", rawEan: "5901234123457", eanSource: "parameter", price: 100 },
    { id: "2", name: "Krem Nivea Soft 100 ml", status: "ACTIVE", rawEan: "5901234123457", eanSource: "parameter", price: 100 },
  ]).groups[0].status,
  "DUPLIKAT",
);

/* ---------- X. D-29 (29.10): inny tytuł bez dodatków = czysty duplikat ---------- */
// Prośba użytkownika: „jeżeli NIE MA żadnych dodatkowych informacji typu »+ krem«,
// »gratis«, tylko tytuł trochę inny — flaguj tak samo" (jako czysty duplikat).
// Do weryfikacji kierują już tylko: zestaw/gratis/„+", sprzeczny wariant, kilka EAN-ów.
const X1 = d.buildDedupReport([
  offer({ id: "1", name: "Dior Sauvage EDT 100ml woda toaletowa męska ORYGINAŁ", rawEan: "5901234123457", price: 399 }),
  offer({ id: "2", name: "DIOR SAUVAGE WODA TOALETOWA DLA MĘŻCZYZN 100 ML", rawEan: "5901234123457", price: 389 }),
]);
checkTrue("X: tytuły tej pary faktycznie są poniżej progu", X1.groups[0].titlesDiverge === true, String(X1.groups[0].minTitleSimilarity));
check("X: inny tytuł, ten sam EAN, bez dodatków -> DUPLIKAT", X1.groups[0].status, "DUPLIKAT");
checkTrue(
  "X: różnica tytułów zostaje jako INFORMACJA w uzasadnieniu",
  X1.groups[0].reasons.some((r) => r.includes("Tytuły różnią się") && r.includes("nie blokuje")),
  JSON.stringify(X1.groups[0].reasons),
);
check(
  "X: liczba tylko w JEDNYM tytule (50 ml vs brak) -> DUPLIKAT",
  groupStatusFor("Krem nawilżający Nivea Soft 50 ml", "Nivea Soft krem do twarzy i ciała nawilżający"),
  "DUPLIKAT",
);
check(
  "X: rok tylko w jednym tytule, ta sama pojemność -> DUPLIKAT",
  groupStatusFor("Lancome Idole woda perfumowana 50 ml", "Lancome Idole EDP 50ml nowość 2026"),
  "DUPLIKAT",
);
check(
  "X: kolor tylko w jednym tytule -> DUPLIKAT",
  groupStatusFor("Lakier OPI Infinite Shine Big Apple Red 15 ml", "Lakier do paznokci OPI Infinite Shine 15 ml"),
  "DUPLIKAT",
);
check(
  "X: findVariantDifferences — znacznik tylko po jednej stronie to nie wariant",
  d.findVariantDifferences("Krem Nivea 50 ml", "Krem Nivea").length,
  0,
);
check(
  "X: sprzeczna pojemność (50 vs 100) -> ROZNE (D-32)",
  groupStatusFor("Krem Nivea Soft 50 ml", "Nivea Soft krem nawilżający 100 ml"),
  "ROZNE",
);
check(
  "X: »+ krem« bez gramatury -> ZESTAW, grupa ROZNE (D-32)",
  groupStatusFor("Perfumy Dior Sauvage 100 ml + krem", "Perfumy Dior Sauvage 100 ml"),
  "ROZNE",
);
checkTrue(
  "X: sygnał »+ słowo« wskazuje dodatek i źródło",
  d
    .detectSetSignals({ id: "1", name: "Perfumy Dior Sauvage 100 ml + kosmetyczka" })
    .some((sig) => sig.kind === "bonus" && sig.label.includes("+ kosmetyczka") && sig.label.includes("TYTULE")),
);
check(
  "X: »Anti-Age+ krem« (plus w nazwie) NIE jest dodatkiem",
  d.detectSetSignals({ id: "1", name: "Ziaja Anti-Age+ krem na noc 50 ml" }).length,
  0,
);
check(
  "X: »Vitamin C + E« NIE jest dodatkiem",
  d.detectSetSignals({ id: "1", name: "Serum Vitamin C + E 30 ml" }).length,
  0,
);
check(
  "X: »+ słowo« w OPISIE nie zapala sygnału (składniki)",
  d.detectSetSignals({
    id: "1",
    name: "Serum nawilżające 30 ml",
    descriptionText: "Skład: kwas hialuronowy + witamina E, aloes.",
  }).length,
  0,
);
check(
  "X: gratis -> ROZNE (D-32: oferta z gratisem to inny produkt)",
  groupStatusFor("Krem Ziaja 50 ml + gratis", "Krem Ziaja nawilżający 50 ml"),
  "ROZNE",
);

/* ---------- Poprawki 04.11 (audyt duplikatów, Etap 4) ---------- */
// 1. Wariant liczony z licznościami, nie jako zbiór słów.
check(
  "P1: »SPF 30 50 ml« vs »SPF 50 50 ml« -> ROZNE (różny SPF to inny produkt, D-32)",
  groupStatusFor("Krem do twarzy SPF 30 50 ml", "Krem do twarzy SPF 50 50 ml"),
  "ROZNE",
);
check(
  "P1: wskazane tokeny różnicy",
  d.findVariantDifferences("Krem do twarzy SPF 30 50 ml", "Krem do twarzy SPF 50 50 ml").map((x) => x.token),
  ["30", "50"],
);
check(
  "P1: ta sama liczba zapisana dwa razy po jednej stronie to nie sprzeczność",
  groupStatusFor("Krem 50 ml 50ml nawilżający", "Krem 50 ml nawilżający"),
  "DUPLIKAT",
);

// 2. EAN z samych zer nie jest kodem produktu.
check("P2: EAN-8 z zer odrzucony", d.normalizeEan("00000000").valid, false);
check("P2: EAN-13 z zer odrzucony z powodem", d.normalizeEan("0000000000000").reason, "EAN z samych zer (wypełniacz, nie kod produktu)");
check(
  "P2: dwie różne oferty z EAN-em z zer nie tworzą grupy",
  d.buildDedupReport([variantOffer("1", "Krem A 50 ml", "0000000000000"), variantOffer("2", "Szampon B 400 ml", "0000000000000")]).groups.length,
  0,
);
check("P2: same zera w opisie nie są EAN-em", d.findEansInText("kod 0000000000000"), []);

// 3. Słownik zestawów: nierozpoznane zestawy i fałszywe sygnały.
const isSetTitle = (name) => d.detectSetSignals({ id: "1", name }, { ...d.DEFAULT_DEDUP_CONFIG.set, scanDescription: false }).length > 0;
check("P3: »100ml+krem« (bez spacji) to zestaw", isSetTitle("Perfumy Alfa EDP 100ml+krem"), true);
check("P3: »2-pack« to zestaw", isSetTitle("Płatki kosmetyczne 2-pack"), true);
check("P3: »duo« to zestaw", isSetTitle("Lancome Idole duo perfumy i balsam"), true);
check("P3: »coffret« to zestaw", isSetTitle("Dior Sauvage coffret EDT 100 ml"), true);
check("P3: »giftset« to zestaw", isSetTitle("Hugo Boss giftset EDT"), true);
check("P3: »kpl« to zestaw", isSetTitle("Pędzle do makijażu kpl 12"), true);
check("P3: »z kosmetyczką« to zestaw", isSetTitle("Perfumy damskie 50 ml z kosmetyczką"), true);
check("P3: »opakowanie 50 ml« to NIE zestaw", isSetTitle("Krem nawilżający opakowanie 50 ml"), false);
check("P3: »2 opakowania« to zestaw", isSetTitle("Krem nawilżający 2 opakowania"), true);
check("P3: »paleta cieni« to NIE zestaw", isSetTitle("Paleta cieni do powiek Nude 12 kolorów"), false);
check("P3: »X 50« w nazwie to NIE zestaw", isSetTitle("Lakier Kolor X 50 ml"), false);
check("P3: »x2« to zestaw", isSetTitle("Szampon 400 ml x2"), true);
check("P3: »SPF 50+ krem« to NIE dodatek po plusie", isSetTitle("Krem do opalania SPF 50+ krem dla dzieci"), false);
check("P3: »Anti-Age+ krem« nadal NIE dodatek", isSetTitle("Serum Anti-Age+ krem 30 ml"), false);

/* ---------- D-32 (23.11.2026): porównanie par, klastry, oferty bez EAN-u, AI ---------- */
{
  const o = (id, name, extra) => ({ id, name, status: "ACTIVE", rawEan: "5901234123457", eanSource: "parameter", ...(extra || {}) });

  // compareOffers — trzy wyniki i twardość.
  const same = d.compareOffers(o("1", "Krem Nivea Soft 100 ml"), o("2", "NIVEA SOFT krem nawilżający 100ml"));
  check("D32: ten sam produkt innym tytułem → SAME", [same.relation, same.link], ["SAME", "ean"]);
  const cap = d.compareOffers(o("1", "Krem Nivea Soft 50 ml"), o("2", "Krem Nivea Soft 0,1 l"));
  check("D32: 50 ml vs 0,1 l → twarde DIFFERENT (litry na ml)", [cap.relation, cap.hard], ["DIFFERENT", true]);
  const capSame = d.compareOffers(o("1", "Szampon 1 l"), o("2", "Szampon 1000 ml"));
  check("D32: 1 l = 1000 ml → nie jest różnicą", capSame.relation, "SAME");
  const tester = d.compareOffers(o("1", "Dior Sauvage EDT 100 ml"), o("2", "Dior Sauvage EDT 100 ml TESTER"));
  check("D32: tester tylko w jednej ofercie → twarde DIFFERENT", [tester.relation, tester.hard], ["DIFFERENT", true]);
  const conc = d.compareOffers(o("1", "Dior Sauvage EDT 100 ml"), o("2", "Dior Sauvage EDP 100 ml"));
  check("D32: EDT vs EDP → twarde DIFFERENT", [conc.relation, conc.hard], ["DIFFERENT", true]);
  const shade = d.compareOffers(o("1", "Podkład Estee Lauder Double Wear odcień 1W2"), o("2", "Podkład Estee Lauder Double Wear odcień 2C0"));
  check("D32: różny odcień (kod) → twarde DIFFERENT", [shade.relation, shade.hard], ["DIFFERENT", true]);
  const color = d.compareOffers(o("1", "Lakier OPI czerwony 15 ml"), o("2", "Lakier OPI różowy 15 ml"));
  check("D32: różne nazwy kolorów → UNSURE (nie twarde)", [color.relation, color.hard], ["UNSURE", false]);
  const diffEan = d.compareOffers(o("1", "Krem A 50 ml"), o("2", "Krem A 50 ml", { rawEan: "4006381333931" }));
  check("D32: różne poprawne EAN-y → zawsze DIFFERENT", [diffEan.relation, diffEan.hard], ["DIFFERENT", true]);
  const many = d.compareOffers(o("1", "Mydło 100 g 24 szt"), o("2", "Mydło 100 g"));
  check("D32: »24 szt« (karton) to nie wielopak-zestaw", many.relation, "SAME");

  // Oferty bez EAN-u.
  const noEan = (id, name, extra) => o(id, name, { rawEan: null, eanSource: "none", ...(extra || {}) });
  const R1 = d.buildDedupReport([
    o("1", "Krem A 50 ml", { productId: "p-1" }),
    o("2", "Krem A 50 ml", { productId: "p-1" }),
    noEan("3", "Krem A 50 ml", { productId: "p-1" }),
  ]);
  check("D32: oferta bez EAN-u dołącza do grupy EAN-u po karcie produktu", R1.groups[0].offers.map((x) => x.offerId).sort(), ["1", "2", "3"]);
  check("D32: …i jest w klastrze pewnych dubli", R1.groups[0].clusters[0].offerIds.sort(), ["1", "2", "3"]);
  check("D32: licznik ofert dołączonych bez EAN-u", R1.linkedWithoutEan, 1);
  check("D32: nadwyżka = oferty do zamknięcia (3 − 1)", R1.surplus, 2);

  const R2 = d.buildDedupReport([
    o("1", "Krem A 50 ml", { externalId: "KR-A-50" }),
    o("2", "Krem A 50 ml", { rawEan: "4006381333931", externalId: "KR-A-50" }),
    noEan("3", "Krem A 50 ml", { externalId: "KR-A-50" }),
  ]);
  checkTrue(
    "D32: sygnatura wskazująca DWA różne EAN-y nie dołącza oferty (niejednoznaczne)",
    R2.skipped.some((x) => x.offerId === "3" && x.reason.includes("sygnatur")),
    JSON.stringify(R2.skipped),
  );
  check("D32: dwie oferty z różnymi EAN-ami nie tworzą grupy", R2.groups.length, 0);

  const R3 = d.buildDedupReport([noEan("1", "Serum B 30 ml", { externalId: "SER B 30" }), noEan("2", "Serum B 30 ml", { externalId: "ser-b-30".toUpperCase().replace(/-/g, " ") })]);
  check("D32: dwie oferty bez EAN-u z tą samą sygnaturą → grupa po sygnaturze", R3.groups.map((g) => [g.basis, g.status]), [["signature", "DUPLIKAT"]]);
  check("D32: klucz grupy po sygnaturze", R3.groups[0].key, "s:serb30");

  const R4 = d.buildDedupReport([noEan("1", "Serum B 30 ml", { externalId: "SB30" }), noEan("2", "Zupełnie inny tytuł oferty", { externalId: "SB30" })]);
  check("D32: sygnatura + różne tytuły → do weryfikacji, nie pewny dubel", R4.groups[0].status, "DO_WERYFIKACJI");

  check("D32: krótka sygnatura (< 3 znaki) nie łączy", d.signatureKey("A1"), null);

  // Rozstrzygnięcia AI.
  const lak = [o("1", "Lakier OPI czerwony 15 ml"), o("2", "Lakier OPI różowy 15 ml")];
  const aiSame = d.buildDedupReport(lak, d.DEFAULT_DEDUP_CONFIG, { pairOverrides: new Map([[d.pairId("1", "2"), "SAME"]]) });
  check("D32: AI »ten sam« zamienia niepewną parę w pewny dubel", [aiSame.groups[0].status, aiSame.groups[0].clusters[0].viaAi], ["DUPLIKAT", true]);
  const aiDiff = d.buildDedupReport(lak, d.DEFAULT_DEDUP_CONFIG, { pairOverrides: new Map([[d.pairId("2", "1"), "DIFFERENT"]]) });
  check("D32: AI »inny« zamienia niepewną parę w różne produkty", aiDiff.groups[0].status, "ROZNE");
  const aiHard = d.buildDedupReport(
    [o("1", "Krem Nivea Soft 50 ml"), o("2", "Krem Nivea Soft 100 ml")],
    d.DEFAULT_DEDUP_CONFIG,
    { pairOverrides: new Map([[d.pairId("1", "2"), "SAME"]]) },
  );
  check("D32: AI NIE nadpisuje twardej różnicy (50 ml / 100 ml)", aiHard.groups[0].status, "ROZNE");

  // Raport: powtórzone ID liczone raz.
  const dup = d.buildDedupReport([o("1", "Krem A 50 ml"), o("1", "Krem A 50 ml"), o("2", "Krem A 50 ml")]);
  check("D32: powtórzone ID oferty liczone raz", dup.groups[0].offers.map((x) => x.offerId), ["1", "2"]);

  // Klastry, które mogą być jednym produktem — informacja w uzasadnieniu.
  const split = d.buildDedupReport([
    o("1", "Krem A 50 ml", { productId: "p-9" }),
    o("2", "Krem A 50 ml", { productId: "p-9" }),
    noEan("3", "Krem A", { productId: "p-9" }),
    noEan("4", "Krem A", { productId: "p-9" }),
  ]);
  checkTrue(
    "D32: klastry bez twardej różnicy — uzasadnienie »mogą być tym samym produktem«",
    split.groups[0].clusters.length < 2 || split.groups[0].reasons.some((r) => r.includes("mogą być tym samym produktem")),
    JSON.stringify(split.groups[0].reasons),
  );
}

/* ---------- Podsumowanie ---------- */
console.log(`\nZaliczone: ${pass}`);
if (failures.length > 0) {
  console.log(`NIEZALICZONE: ${failures.length}\n`);
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log("Wszystkie testy przeszły.\n");
