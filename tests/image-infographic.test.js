/*
 * Testy trybu „tylko infografiki" (`lib/image-infographic.ts`).
 *
 * 🔴 SEDNO: tak jak w pełnym rulesecie, żadna wadliwa odpowiedź modelu nie może
 * zamienić się w „brak infografiki". Tryb odpowiada jedną literą na zdjęcie,
 * więc najgroźniejszy błąd to przesunięcie — za mało liter i zdjęcia dostają
 * cudze werdykty. Blok „ODRZUCENIE" pilnuje, żeby to było zawsze błędem.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/image-infographic.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const inf = require(path.join(OUT, "image-infographic.js"));
const cost = require(path.join(OUT, "image-cost.js"));
const rs = require(path.join(OUT, "image-ruleset.js"));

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

const HAIKU = "claude-haiku-4-5-20251001";
const SONNET5 = "claude-sonnet-5";
const IMG = "https://a.allegroimg.com/original/1100aa/6d0eb78f492d9adc8679a9ab5852/SAMOCHOD";

/* =========================================================================
 * ADRES ZMNIEJSZONEGO ZDJĘCIA
 * ========================================================================= */

check(
  "original → s512",
  inf.resizedAllegroImageUrl(IMG, 512),
  "https://a.allegroimg.com/s512/1100aa/6d0eb78f492d9adc8679a9ab5852/SAMOCHOD",
);
check(
  "istniejący wariant s720 → s512",
  inf.resizedAllegroImageUrl(IMG.replace("/original/", "/s720/"), 512),
  "https://a.allegroimg.com/s512/1100aa/6d0eb78f492d9adc8679a9ab5852/SAMOCHOD",
);
check(
  "adres bez nazwy pliku (sam hash) też działa",
  inf.resizedAllegroImageUrl("https://a.allegroimg.com/original/1100aa/6d0eb7", 360),
  "https://a.allegroimg.com/s360/1100aa/6d0eb7",
);
check(
  "wielkie litery w hoście",
  inf.resizedAllegroImageUrl("https://A.AllegroImg.com/original/11/22", 512),
  "https://a.allegroimg.com/s512/11/22",
);
check(
  "query zostaje",
  inf.resizedAllegroImageUrl("https://a.allegroimg.com/original/11/22?v=3", 512),
  "https://a.allegroimg.com/s512/11/22?v=3",
);
check("obcy host → null (wysyłamy oryginał)", inf.resizedAllegroImageUrl("https://example.com/original/11/22", 512), null);
check(
  "host podszywający się — brak kropki granicznej",
  inf.resizedAllegroImageUrl("https://a.allegroimg.com.zly.net/original/11/22", 512),
  null,
);
check("host z przedrostkiem bez kropki", inf.resizedAllegroImageUrl("https://niealegroimg.com/original/11/22", 512), null);
check("http → null", inf.resizedAllegroImageUrl("http://a.allegroimg.com/original/11/22", 512), null);
check("rozmiar spoza listy → null", inf.resizedAllegroImageUrl(IMG, 500), null);
check("nieznany pierwszy segment → null", inf.resizedAllegroImageUrl("https://a.allegroimg.com/foo/11/22", 512), null);
check("za krótka ścieżka → null", inf.resizedAllegroImageUrl("https://a.allegroimg.com/original", 512), null);
check("śmieci zamiast adresu → null", inf.resizedAllegroImageUrl("nie-adres", 512), null);
checkTrue(
  "domyślny rozmiar trybu jest na liście wariantów Allegro",
  inf.ALLEGRO_IMAGE_SIZES.includes(inf.INFOGRAPHIC_IMAGE_PX),
);

/* =========================================================================
 * PROMPT
 * ========================================================================= */

{
  const a = inf.buildInfographicSystemPrompt();
  const b = inf.buildInfographicSystemPrompt();
  check("prompt stały co do bajtu", a, b);
  checkTrue("prompt bez 'undefined'", !a.includes("undefined"));
  checkTrue("prompt rozróżnia nadruk na opakowaniu", /opakowania/.test(a) && /etykieta/.test(a));
  checkTrue("prompt zna trzy litery", a.includes("C, I albo N"));
  checkTrue("prompt: nadruk na pudełku obok produktu to C", a.includes("również gdy pudełko stoi obok produktu"));
  checkTrue("prompt: grafika bez napisów to C", a.includes("grafika BEZ napisów"));
  checkTrue("prompt: logo marki to C (wyjątek Allegro)", a.includes("samo logo albo sama nazwa marki"));
  checkTrue("prompt pokazuje format obiektowy", a.includes('{"oceny":{"1":"C"'));
  checkTrue(
    "prompt krótki (poniżej progu cache'owania — nie ma czego cache'ować)",
    inf.infographicPromptTokensEstimate() < 1024,
    `szacunek: ${inf.infographicPromptTokensEstimate()}`,
  );
}
check("podpis zdjęcia numerowany od 1", inf.infographicImageLabel(0), "Zdjęcie 1:");
checkTrue("instrukcja podaje zakres numerów", inf.buildInfographicUserInstruction(6).includes("klucze od 1 do 6"));
checkTrue("instrukcja dla 1 zdjęcia — liczba pojedyncza", inf.buildInfographicUserInstruction(1).includes("1 zdjęcie"));
check("limit odpowiedzi dla 6 zdjęć (v1 miało 240 i Sonnet 5 obciął odpowiedź)", inf.infographicMaxTokens(6), 360);
checkTrue("limit tokenów rośnie z liczbą zdjęć", inf.infographicMaxTokens(8) > inf.infographicMaxTokens(1));
check("ponowienie podwaja limit", inf.infographicMaxTokens(4, 1), inf.infographicMaxTokens(4) * 2);

/* =========================================================================
 * POPRAWNE ODPOWIEDZI
 * ========================================================================= */

{
  const r = inf.parseInfographicAnswer(
    '{"oceny":"CICN","uzasadnienia":{"2":"lista cech obok butelki","4":"napis przy krawędzi pudełka"}}',
    4,
  );
  check("4 oceny — ok", r.ok, true);
  check("werdykty w kolejności", r.assessments.map((a) => a.verdict), ["CLEAN", "VIOLATION", "CLEAN", "UNCERTAIN"]);
  check("infografika ma kategorię INFOGRAPHIC", r.assessments[1].categories, ["INFOGRAPHIC"]);
  check("uzasadnienie przypięte do właściwego zdjęcia (klucz 2 → indeks 1)", r.assessments[1].evidence, "lista cech obok butelki");
  check("niepewne bez kategorii", r.assessments[3].categories, []);
  check("niepewne z uzasadnieniem", r.assessments[3].evidence, "napis przy krawędzi pudełka");
  check("czyste bez kategorii i opisu", [r.assessments[0].categories, r.assessments[0].evidence], [[], ""]);
  check("indeksy 0..n-1", r.assessments.map((a) => a.photoIndex), [0, 1, 2, 3]);
}
{
  const r = inf.parseInfographicAnswer('{"oceny":"CCC"}', 3);
  check("brak pola uzasadnień — ok", r.ok, true);
  check("wszystkie czyste", r.assessments.map((a) => a.verdict), ["CLEAN", "CLEAN", "CLEAN"]);
}
{
  const r = inf.parseInfographicAnswer('{"oceny":"I"}', 1);
  check("infografika bez uzasadnienia dostaje opis domyślny", r.assessments[0].evidence.length > 0, true);
}
{
  const r = inf.parseInfographicAnswer('```json\n{"oceny":"c, i ,n"}\n```', 3);
  check("blok kodu, małe litery, przecinki i spacje tolerowane", r.ok && r.assessments.map((a) => a.verdict), ["CLEAN", "VIOLATION", "UNCERTAIN"]);
}
{
  const r = inf.parseInfographicAnswer('Oto wynik: {"oceny":"IC"} — gotowe.', 2);
  check("proza wokół obiektu tolerowana", r.ok, true);
}
{
  const r = inf.parseInfographicAnswer('{"oceny":"CC","uzasadnienia":{"1":"packshot"}}', 2);
  check("uzasadnienie przy czystym zdjęciu ignorowane", r.ok && r.assessments[0].evidence, "");
}
{
  const long = "x".repeat(500);
  const r = inf.parseInfographicAnswer(`{"oceny":"I","uzasadnienia":{"1":"${long}"}}`, 1);
  check("uzasadnienie przycięte do 200 znaków", r.ok && r.assessments[0].evidence.length, 200);
}
{
  // Zgodność z resztą aplikacji: filtr pełnego rulesetu nie może złagodzić
  // infografiki (pewność 1, pusty zbiór kategorii = wszystkie).
  const r = inf.parseInfographicAnswer('{"oceny":"I"}', 1);
  const filtered = rs.applyDetectionFilter(r.assessments[0], { sensitivity: "high", enabledCategories: [] });
  check("infografika przechodzi przez applyDetectionFilter bez zmian", filtered.verdict, "VIOLATION");
}

/* ---------- Format v2: oceny pod numerami zdjęć ---------- */
{
  const r = inf.parseInfographicAnswer('{"oceny":{"1":"C","2":"I","3":"n"},"uzasadnienia":{"2":"lista cech obok flakonu"}}', 3);
  check("v2: obiekt z numerami — ok", r.ok && r.assessments.map((a) => a.verdict), ["CLEAN", "VIOLATION", "UNCERTAIN"]);
  check("v2: uzasadnienie przy właściwym zdjęciu", r.ok && r.assessments[1].evidence, "lista cech obok flakonu");
}
{
  const r = inf.parseInfographicAnswer('{"oceny":{"3":"I","1":"C","2":"C"}}', 3);
  check("v2: kolejność kluczy nie ma znaczenia — decyduje numer", r.ok && r.assessments.map((a) => a.verdict), ["CLEAN", "CLEAN", "VIOLATION"]);
}
{
  // Prawdziwa odpowiedź Haiku 4.5 z testu 30.09: pierwszy blok z błędną
  // liczbą ocen, zdanie samopoprawki i drugi, poprawny blok.
  const text = '```json\n{"oceny":"CCCCCCCNC","uzasadnienia":{"9":"x"}}\n```\n\nCzekaj, przeliczam — mam 8 zdjęć, więc 8 liter.\n\n```json\n{"oceny":"CCCCCCCC","uzasadnienia":{}}\n```';
  const r = inf.parseInfographicAnswer(text, 8);
  check("samopoprawka modelu: bierzemy OSTATNI blok", r.ok, true);
}
{
  const text = '```json\n{"oceny":"CI"}\n```\nPoprawka:\n```json\n{"oceny":"C"}\n```';
  const r = inf.parseInfographicAnswer(text, 2);
  check("ostatni blok też przechodzi pełną walidację (zła liczba → odrzucenie)", [r.ok, r.code], [false, "wrong_count"]);
}

/* =========================================================================
 * ODRZUCENIE — żadna z tych odpowiedzi nie może dać „brak infografiki"
 * ========================================================================= */

const reject = (name, text, count, code) => {
  const r = inf.parseInfographicAnswer(text, count);
  check(`ODRZUCENIE: ${name}`, [r.ok, r.code], [false, code]);
  checkTrue(`ODRZUCENIE: ${name} — ma podpowiedź do ponowienia`, !r.ok && r.retryHint.length > 0);
};

reject("proza zamiast JSON", "Wszystkie zdjęcia są czyste.", 3, "not_json");
reject("pusta odpowiedź", "", 2, "not_json");
reject("tablica zamiast obiektu", '["C","C"]', 2, "not_array");
reject("brak pola oceny", '{"wynik":"CC"}', 2, "bad_verdict");
reject("oceny jako tablica", '{"oceny":["C","C"]}', 2, "bad_verdict");
reject("obca litera", '{"oceny":"CXC"}', 3, "bad_verdict");
reject("słowo zamiast liter", '{"oceny":"CLEAN"}', 5, "bad_verdict");
reject("za mało liter (przesunięcie!)", '{"oceny":"CI"}', 3, "wrong_count");
reject("za dużo liter", '{"oceny":"CICC"}', 3, "wrong_count");
reject("pusty napis ocen", '{"oceny":""}', 1, "wrong_count");
reject("uzasadnienie dla zdjęcia 0 (numeracja od 1)", '{"oceny":"IC","uzasadnienia":{"0":"x"}}', 2, "bad_index");
reject("uzasadnienie spoza zakresu", '{"oceny":"IC","uzasadnienia":{"3":"x"}}', 2, "bad_index");
reject("uzasadnienie z nienumerycznym kluczem", '{"oceny":"IC","uzasadnienia":{"pierwsze":"x"}}', 2, "bad_index");
reject("uzasadnienia jako tablica", '{"oceny":"IC","uzasadnienia":["x"]}', 2, "not_array");
reject("obcięty JSON", '{"oceny":"CI', 2, "not_json");
reject("v2: brakujący numer zdjęcia", '{"oceny":{"1":"C","2":"C"}}', 3, "wrong_count");
reject("v2: numer spoza zakresu", '{"oceny":{"1":"C","3":"C"}}', 2, "bad_index");
reject("v2: numer 0", '{"oceny":{"0":"C","1":"C"}}', 2, "bad_index");
reject("v2: obca wartość", '{"oceny":{"1":"C","2":"X"}}', 2, "bad_verdict");
reject("v2: wartość-słowo", '{"oceny":{"1":"CLEAN"}}', 1, "bad_verdict");
reject("v2: za dużo ocen", '{"oceny":{"1":"C","2":"C","3":"C"}}', 2, "wrong_count");

/* =========================================================================
 * KOSZT
 * ========================================================================= */

check("obraz 512 px na Haiku 4.5 = 361 tokenów (19×19 kafelków)", inf.infographicVisualTokens(HAIKU), 361);
check("obraz 512 px na Sonnet 5 = 361 tokenów (poniżej sufitu warstwy)", inf.infographicVisualTokens(SONNET5), 361);
{
  const haiku = inf.estimateInfographicUsdPer1k(HAIKU);
  const sonnet = inf.estimateInfographicUsdPer1k(SONNET5);
  // Pełny ruleset na Sonnet 5 przy dużym zdjęciu: pełna warstwa high.
  const fullSonnet =
    cost.estimateImageCost({
      modelId: SONNET5,
      widthPx: 2576,
      heightPx: 2576,
      promptTokens: 1900,
      promptCached: true,
      outputTokens: 150,
    }).totalUsd * 1000;
  // Zmierzone na żywym modelu 30.09 (25 zdjęć z Allegro, reguły v2):
  // Sonnet 5 $1,11/1000, Haiku 4.5 $0,53/1000. Szacunek NIE MOŻE być niższy
  // (użytkownik akceptuje kwotę w dialogu), ale nie powinien być wielokrotnie wyższy.
  checkTrue("Sonnet 5: szacunek ≥ zmierzonego $1,11/1000", sonnet >= 1.11, `wynik: ${sonnet}`);
  checkTrue("Sonnet 5: szacunek < $2/1000", sonnet < 2, `wynik: ${sonnet}`);
  checkTrue("Haiku: szacunek ≥ zmierzonego $0,53/1000", haiku >= 0.53, `wynik: ${haiku}`);
  checkTrue("Haiku: szacunek < $1/1000", haiku < 1, `wynik: ${haiku}`);
  checkTrue("Haiku tańszy od Sonnet 5", haiku < sonnet);
  checkTrue(
    "tryb infografik co najmniej 10× tańszy od pełnego rulesetu na Sonnet 5",
    haiku * 10 < fullSonnet,
    `infografiki: ${haiku}, pełny: ${fullSonnet}`,
  );
  checkTrue(
    "nieznany model szacowany drożej niż Haiku (szacunek nie jest optymistyczny)",
    inf.estimateInfographicUsdPer1k("claude-nieznany") > haiku,
  );
}

/* =========================================================================
 * ZAKAZ ANALIZY: NIVEA (decyzja użytkownika 2026-09-30)
 * ========================================================================= */
{
  const ex = require(path.join(OUT, "analysis-exclusions.js"));
  const banned = (t) => ex.analysisExclusionFor(t) !== null;
  check("NIVEA wielkimi literami", banned("NIVEA Q10 PRZECIWZMARSZCZKOWY Serum 30ml"), true);
  check("Nivea zwykłą pisownią", banned("Krem Nivea Soft 200 ml"), true);
  check("nivea małymi", banned("balsam nivea do ust"), true);
  check("NIVEA MEN", banned("Nivea Men Sensitive pianka do golenia"), true);
  check("sklejone NIVEAMEN", banned("NIVEAMEN żel 250ml"), true);
  check("NIVEA z łącznikiem", banned("NIVEA-Cellular Luminous630 serum"), true);
  check("NIVEA na końcu tytułu", banned("Serum przeciw przebarwieniom 30 ml NIVEA"), true);
  check("inna marka — wolno", banned("L'Oreal Revitalife Filler serum 30 ml"), false);
  check("francuskie „niveau” — nie jest NIVEA", banned("Crème haut niveau hydratation 50 ml"), false);
  check("pusty tytuł — brak podstawy do zakazu", banned(""), false);
  check("brak tytułu — brak podstawy do zakazu", banned(undefined), false);
  const r = ex.analysisExclusionFor("NIVEA Luminous630");
  check("zakaz podaje markę", r && r.brand, "NIVEA");
  checkTrue("zakaz podaje powód dla człowieka", r && r.reason.includes("NIVEA"));
  check("lista marek objętych zakazem", ex.EXCLUDED_BRANDS, ["NIVEA"]);
}

/* ---------- Podsumowanie ---------- */
console.log(`\nimage-infographic: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
