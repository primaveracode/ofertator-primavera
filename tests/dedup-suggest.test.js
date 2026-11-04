/*
 * Testy podpowiedzi „którą ofertę-duplikat zamknąć” i paczek zamykania
 * (`lib/dedup-suggest.ts`, decyzja D-28 z 21.10). Czysta logika, bez sieci.
 *
 * Uruchomienie: npm test (albo npx tsc -p tests/tsconfig.json && node tests/dedup-suggest.test.js)
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};

const d = require(path.join(OUT, "dedup-detect.js"));
const s = require(path.join(OUT, "dedup-suggest.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

const EAN = "5901234123457";
const EAN2 = "4006381333931";
const offer = (id, stats, extra = {}) => ({
  id,
  name: "Krem Nivea Soft nawilżający 100 ml",
  status: "ACTIVE",
  rawEan: EAN,
  eanSource: "parameter",
  price: 20,
  sold30d: stats[0],
  visitsCount: stats[1],
  watchersCount: stats[2],
  // D-30: promowanie i data utworzenia — domyślnie równe, żeby nie rozstrzygały.
  promoted: false,
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});
const groupOf = (offers) => {
  const r = d.buildDedupReport(offers);
  if (r.groups.length !== 1) throw new Error("oczekiwano jednej grupy, jest " + r.groups.length);
  return r.groups[0];
};

/* Kolejność D-30 (04.11): sprzedane → obserwujący → promowanie → wizyty → starsza. */

/* 1. Przykład użytkownika z 21.10: 1 wizyta vs 0 (reszta równa) → zamknąć ofertę z 0. */
{
  const g = groupOf([offer("100", [0, 0, 0]), offer("200", [0, 1, 0])]);
  const r = s.suggestInGroup(g);
  check("1 wizyta vs 0: rodzaj", r.kind, "suggest");
  check("1 wizyta vs 0: zostaje 200", r.keepId, "200");
  check("1 wizyta vs 0: zamknąć 100", r.end.map((e) => e.offerId), ["100"]);
  check("1 wizyta vs 0: powód", r.end[0].reason, "wizyty: 0 (zostaje oferta z 1)");
}

/* 2. Sprzedaż ma pierwszeństwo przed wszystkim. */
{
  const g = groupOf([offer("100", [5, 10, 0]), offer("200", [1, 900, 50], { promoted: true })]);
  const r = s.suggestInGroup(g);
  check("sprzedaż pierwsza: zostaje 100", r.keepId, "100");
  check("sprzedaż pierwsza: powód", r.end[0].reason, "sprzedane: 1 (zostaje oferta z 5)");
}

/* 3. Obserwujący przed wizytami (zmiana względem D-28). */
{
  const r = s.suggestInGroup(groupOf([offer("100", [2, 900, 3]), offer("200", [2, 7, 4])]));
  check("obserwujący przed wizytami", [r.keepId, r.end[0].offerId], ["200", "100"]);
  check("obserwujący: powód", r.end[0].reason, "obserwujący: 3 (zostaje oferta z 4)");
}

/* 4. Promowanie przed wizytami. */
{
  const r = s.suggestInGroup(groupOf([offer("100", [0, 900, 0]), offer("200", [0, 1, 0], { promoted: true })]));
  check("promowanie przed wizytami", r.keepId, "200");
  check("promowanie: powód", r.end[0].reason, "promowanie: nie (zostaje oferta z tak)");
}

/* 5. Na końcu starsza oferta — remis 0/0/0 nie blokuje już podpowiedzi. */
{
  const r = s.suggestInGroup(
    groupOf([offer("100", [0, 0, 0], { createdAt: "2026-03-01T10:00:00Z" }), offer("200", [0, 0, 0], { createdAt: "2025-01-10T10:00:00Z" })]),
  );
  check("starsza zostaje", r.keepId, "200");
  check("starsza: powód", r.end[0].reason, "utworzona 2026-03-01 (zostaje starsza z 2025-01-10)");
}

/* 6. Pełny remis (także ta sama data) → nic nie zaznaczamy. */
{
  const r = s.suggestInGroup(groupOf([offer("100", [0, 0, 0]), offer("200", [0, 0, 0])]));
  check("remis wszędzie: brak podpowiedzi", r.kind, "none");
  const r2 = s.suggestInGroup(groupOf([offer("100", [3, 5, 1]), offer("200", [3, 5, 1]), offer("300", [0, 0, 0])]));
  check("remis na górze przy 3 ofertach: brak podpowiedzi", r2.kind, "none");
}

/* 7. Brak danych — tylko gdy porównanie do nich dochodzi. */
{
  const r = s.suggestInGroup(groupOf([offer("100", [0, 0, 0]), offer("200", [null, 5, 0])]));
  check("brak sprzedanych: brak podpowiedzi", r.kind, "none");
  check("brak sprzedanych: powód", r.why, "brak danych „sprzedane” potrzebnych do wyboru — wybierz ręcznie");
  const r2 = s.suggestInGroup(groupOf([offer("100", [0, 0, 0], { promoted: undefined }), offer("200", [0, 5, 0])]));
  check("brak promowania przy remisie wyżej: brak podpowiedzi", r2.kind, "none");
  const r3 = s.suggestInGroup(groupOf([offer("100", [0, 0, 0], { promoted: undefined, createdAt: undefined }), offer("200", [3, 5, 0])]));
  check("brak promowania i daty, ale sprzedane rozstrzygają: podpowiedź", r3.keepId, "200");
}

/* 8. Zwycięzca nie jest na pewno aktywny → brak podpowiedzi. */
{
  const r = s.suggestInGroup(groupOf([offer("100", [0, 0, 0]), offer("200", [5, 0, 0], { status: "ACTIVATING" })]));
  check("najlepsza ACTIVATING: brak podpowiedzi", r.kind, "none");
  const r2 = s.suggestInGroup(groupOf([offer("100", [9, 0, 0]), offer("200", [0, 0, 0], { status: "ACTIVATING" })]));
  check("słabsza ACTIVATING może być podpowiedziana", [r2.keepId, r2.end[0].offerId], ["100", "200"]);
}

/* 9. Grupa 3 ofert: zostaje najlepsza, dwie pozostałe do zamknięcia (nigdy cała grupa). */
{
  const r = s.suggestInGroup(groupOf([offer("100", [0, 3, 0]), offer("200", [4, 1, 0]), offer("300", [0, 3, 0])]));
  check("3 oferty: zostaje 200", r.keepId, "200");
  check("3 oferty: zamknąć 100 i 300", r.end.map((e) => e.offerId).sort(), ["100", "300"]);
}

/* 7. Grupa DO_WERYFIKACJI (warianty o wspólnym EAN-ie) → brak podpowiedzi. */
{
  const g = groupOf([
    offer("100", [0, 0, 0], { name: "OPI Nail Lacquer lakier do paznokci BIG APPLE RED 15 ml" }),
    offer("200", [9, 9, 9], { name: "OPI Nail Lacquer lakier do paznokci BIG APPLE PINK 15 ml" }),
  ]);
  check("warianty: grupa do weryfikacji", g.status, "DO_WERYFIKACJI");
  check("warianty: brak podpowiedzi", s.suggestInGroup(g).kind, "none");
}

/* 8. Zestaw w grupie → brak podpowiedzi. */
{
  const g = groupOf([
    offer("100", [0, 0, 0]),
    offer("200", [9, 9, 9], { name: "Zestaw 3x Krem Nivea Soft nawilżający 100 ml" }),
  ]);
  check("zestaw: brak podpowiedzi", s.suggestInGroup(g).kind, "none");
}

/* 9. suggestOffersToEnd — zbiór po wszystkich grupach. */
{
  const r = d.buildDedupReport([
    offer("100", [0, 0, 0]),
    offer("200", [0, 1, 0]),
    offer("300", [0, 0, 0], { rawEan: EAN2 }),
    offer("400", [0, 0, 0], { rawEan: EAN2 }),
  ]);
  const sum = s.suggestOffersToEnd(r.groups);
  check("zbiorczo: do zamknięcia tylko 100", sum.endIds, ["100"]);
  check("zbiorczo: 1 grupa z podpowiedzią", sum.suggestedGroups, 1);
  check("zbiorczo: druga grupa bez podpowiedzi", sum.byGroup.size, 2);
}

/* 10. planEndBatches — paczki ≤ max, grupy nierozcinane, nic nie ginie. */
{
  const mk = (key, ids) => ({ key, offers: ids.map((offerId) => ({ offerId })) });
  const groups = [mk("a", ["1", "2", "3"]), mk("b", ["4", "5"]), mk("c", ["6", "7", "8"]), mk("d", ["9"])];
  const sel = ["1", "2", "4", "5", "6", "7", "8", "9"];
  const b = s.planEndBatches(sel, groups, 3);
  check("paczki: każda ≤ 3", b.every((x) => x.length <= 3), true);
  check("paczki: wszystkie oferty dokładnie raz", b.flat().sort(), [...sel].sort());
  const whereIs = (id) => b.findIndex((x) => x.includes(id));
  check("paczki: grupa a w jednej paczce", whereIs("1") === whereIs("2"), true);
  check("paczki: grupa b w jednej paczce", whereIs("4") === whereIs("5"), true);
  check("paczki: grupa c w jednej paczce", whereIs("6") === whereIs("7") && whereIs("7") === whereIs("8"), true);

  const big = s.planEndBatches(["1", "2", "3", "4", "5"], [mk("x", ["1", "2", "3", "4", "5"])], 2);
  check("paczki: grupa większa niż max jest dzielona", big.map((x) => x.length), [2, 2, 1]);
  const orphan = s.planEndBatches(["1", "99"], [mk("a", ["1"])], 20);
  check("paczki: oferta spoza raportu nie ginie", orphan.flat().sort(), ["1", "99"]);
  const many = s.planEndBatches(
    Array.from({ length: 45 }, (_, i) => String(i)),
    Array.from({ length: 45 }, (_, i) => mk("g" + i, [String(i)])),
    20,
  );
  check("paczki: 45 pojedynczych → 20/20/5", many.map((x) => x.length), [20, 20, 5]);
}

console.log(`\nZaliczone: ${pass}`);
if (failures.length > 0) {
  console.log(`NIEZALICZONE: ${failures.length}\n`);
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log(`dedup-suggest: ${pass} testów przeszło`);
