/*
 * Testy oceny AI dubli (`lib/dedup-ai.ts`, D-32 z 23.11.2026). Czysta logika, bez sieci.
 *
 * Uruchomienie: npm test (albo npx tsc -p tests/tsconfig.json && node tests/dedup-ai.test.js)
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};

const ai = require(path.join(OUT, "dedup-ai.js"));
const d = require(path.join(OUT, "dedup-detect.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

const o = (id, name, extra = {}) => ({ id, name, status: "ACTIVE", rawEan: "5901234123457", eanSource: "parameter", price: 20, ...extra });

const red = o("1", "Lakier OPI czerwony 15 ml", { descriptionText: "Lakier w odcieniu czerwonym. ".repeat(60) });
const pink = o("2", "Lakier OPI różowy 15 ml");
const red2 = o("3", "Lakier OPI czerwony 15 ml");
const big = o("4", "Lakier OPI czerwony 30 ml");
const group = { key: "05901234123457", offers: [red, pink, red2] };

/* 1. Parsowanie odpowiedzi. */
{
  const text = JSON.stringify({
    grupy: [
      {
        klucz: "05901234123457",
        produkty: [
          { oferty: ["1", "3"], pewnosc: "wysoka", uzasadnienie: "ten sam czerwony lakier 15 ml" },
          { oferty: ["2"], pewnosc: "Wysoka", uzasadnienie: "inny kolor" },
        ],
      },
    ],
  });
  const r = ai.parseDedupAiResponse(text, [group]).get(group.key);
  check("parsowanie: dwa produkty", r.products.length, 2);
  check("parsowanie: pewność bez wielkich liter", r.products[1].confidence, "wysoka");

  const fenced = "```json\n" + text + "\n```";
  check("parsowanie: blok kodu też", ai.parseDedupAiResponse(fenced, [group]).get(group.key).products.length, 2);

  const sr = ai.parseDedupAiResponse(
    JSON.stringify({ grupy: [{ klucz: group.key, produkty: [{ oferty: ["1", "2", "3"], pewnosc: "średnia", uzasadnienie: "?" }] }] }),
    [group],
  );
  check("parsowanie: »średnia« z polskim znakiem", sr.get(group.key).products[0].confidence, "srednia");

  const missing = ai.parseDedupAiResponse(
    JSON.stringify({ grupy: [{ klucz: group.key, produkty: [{ oferty: ["1", "3"], pewnosc: "wysoka" }] }] }),
    [group],
  );
  check("parsowanie: brakująca oferta → błąd", missing.get(group.key).error, "AI nie przypisało wszystkich ofert grupy");

  const foreign = ai.parseDedupAiResponse(
    JSON.stringify({ grupy: [{ klucz: group.key, produkty: [{ oferty: ["1", "2", "3", "99"], pewnosc: "wysoka" }] }] }),
    [group],
  );
  check("parsowanie: obca oferta → błąd", foreign.get(group.key).error, "AI wskazało ofertę spoza grupy (99)");

  const twice = ai.parseDedupAiResponse(
    JSON.stringify({ grupy: [{ klucz: group.key, produkty: [{ oferty: ["1", "3"], pewnosc: "wysoka" }, { oferty: ["2", "3"], pewnosc: "wysoka" }] }] }),
    [group],
  );
  check("parsowanie: oferta w dwóch produktach → błąd", twice.get(group.key).error, "AI przypisało ofertę 3 do dwóch produktów");

  check("parsowanie: tekst bez JSON-a → błąd", ai.parseDedupAiResponse("Nie wiem.", [group]).get(group.key).error, "AI nie zwróciło poprawnego JSON-a");
  check(
    "parsowanie: pominięta grupa → błąd",
    ai.parseDedupAiResponse(JSON.stringify({ grupy: [] }), [group]).get(group.key).error,
    "AI pominęło tę grupę",
  );
}

/* 2. Podział na produkty → rozstrzygnięcia par. */
{
  // Reguły: 1–3 SAME (te same tytuły), 1–2 i 2–3 UNSURE (różne kolory).
  const products = [
    { offerIds: ["1", "3"], confidence: "wysoka", reason: "ten sam" },
    { offerIds: ["2"], confidence: "wysoka", reason: "inny kolor" },
  ];
  const v = ai.verdictsFromProducts(products, [red, pink, red2]);
  check(
    "pary: niepewne kolory → DIFFERENT, potwierdzone SAME pominięte",
    v.map((x) => `${x.a}|${x.b}|${x.relation}`),
    ["1|2|DIFFERENT", "2|3|DIFFERENT"],
  );

  const sameAll = ai.verdictsFromProducts([{ offerIds: ["1", "2", "3"], confidence: "wysoka", reason: "jeden" }], [red, pink, red2]);
  check("pary: AI łączy niepewne → SAME", sameAll.map((x) => `${x.a}|${x.b}|${x.relation}`), ["1|2|SAME", "2|3|SAME"]);

  const medium = ai.verdictsFromProducts([{ offerIds: ["1", "2", "3"], confidence: "srednia", reason: "?" }], [red, pink, red2]);
  check("pary: pewność »średnia« → nic", medium.length, 0);

  const hard = ai.verdictsFromProducts([{ offerIds: ["1", "4"], confidence: "wysoka", reason: "ten sam" }], [red, big]);
  check("pary: AI nie nadpisuje twardej różnicy (15 ml / 30 ml)", hard.length, 0);

  const split = ai.verdictsFromProducts(
    [
      { offerIds: ["1"], confidence: "wysoka", reason: "a" },
      { offerIds: ["3"], confidence: "wysoka", reason: "b" },
    ],
    [red, red2],
  );
  check("pary: AI może rozdzielić parę uznaną przez reguły za tę samą (bezpieczny kierunek)", split.map((x) => x.relation), ["DIFFERENT"]);

  // Rozstrzygnięcia działają w raporcie.
  const overrides = new Map(sameAll.map((x) => [d.pairId(x.a, x.b), x.relation]));
  const rep = d.buildDedupReport([red, pink, red2], d.DEFAULT_DEDUP_CONFIG, { pairOverrides: overrides });
  check("pary: raport z rozstrzygnięciem AI → jeden klaster trzech ofert", rep.groups[0].clusters.map((c) => c.offerIds.length), [3]);
}

/* 3. Czy grupa ma parę do rozstrzygnięcia. */
check("rozstrzygalne: kolory", ai.hasAiDecidablePair([red, pink]), true);
check("rozstrzygalne: tylko twarde różnice", ai.hasAiDecidablePair([red, big]), false);
check("rozstrzygalne: same pewne duble", ai.hasAiDecidablePair([red, red2]), false);

/* 4. Odcisk pary. */
{
  check("odcisk: niezależny od kolejności", ai.pairFingerprintSource(red, pink), ai.pairFingerprintSource(pink, red));
  const renamed = { ...pink, name: "Lakier OPI różowy 15 ml NOWOŚĆ" };
  check("odcisk: zmiana tytułu zmienia odcisk", ai.pairFingerprintSource(red, pink) === ai.pairFingerprintSource(red, renamed), false);
  const otherEan = { ...pink, rawEan: "4006381333931" };
  check("odcisk: zmiana EAN-u zmienia odcisk", ai.pairFingerprintSource(red, pink) === ai.pairFingerprintSource(red, otherEan), false);
  const samePrice = { ...pink, price: 99 };
  check("odcisk: zmiana ceny NIE zmienia odcisku", ai.pairFingerprintSource(red, pink), ai.pairFingerprintSource(red, samePrice));
}

/* 5. Polecenie. */
{
  const msg = ai.buildDedupAiUserMessage([group]);
  check("polecenie: zawiera klucz grupy", msg.includes(group.key), true);
  check("polecenie: uwagi reguł o kolorach", msg.includes("różne nazwy kolorów"), true);
  const json = JSON.parse(msg.slice(msg.indexOf("["), msg.lastIndexOf("]") + 1));
  check(
    "polecenie: opis przycięty do limitu (+ wielokropek)",
    json[0].oferty[0].opis.length,
    ai.DEDUP_AI_LIMITS.descriptionChars + 1,
  );
  check("polecenie: brak opisu → null", json[0].oferty[1].opis, null);
}

/* 6. Koszt. */
{
  const haiku = ai.estimateDedupAiCost("claude-haiku-5-5", [3, 2, 4]);
  check("koszt: jedno wywołanie dla 3 grup", haiku.calls, 1);
  check("koszt: Haiku — ułamek centa", haiku.totalUsd > 0 && haiku.totalUsd < 0.01, true);
  const sonnet = ai.estimateDedupAiCost("claude-sonnet-5-5", [3, 2, 4]);
  check("koszt: Sonnet 20× droższy", Math.round(sonnet.totalUsd / haiku.totalUsd), 20);
  check("koszt: 9 grup → 2 wywołania", ai.estimateDedupAiCost("claude-haiku-5-5", Array(9).fill(2)).calls, 2);
  check("koszt: grupy < 2 ofert pomijane", ai.estimateDedupAiCost("claude-haiku-5-5", [1, 0]).calls, 0);
  check("koszt rzeczywisty: 1 mln wejścia na Haiku = $0,10", ai.actualDedupAiCost("claude-haiku-5-5", 1_000_000, 0), 0.1);
}

console.log(`\nZaliczone: ${pass}`);
if (failures.length > 0) {
  console.log(`NIEZALICZONE: ${failures.length}\n`);
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log(`dedup-ai: ${pass} testów przeszło`);
