/*
 * Testy zestawu reguł i kontraktu odpowiedzi modelu (`lib/image-ruleset.ts`).
 *
 * 🔴 SEDNO TEGO PLIKU: żadna wadliwa odpowiedź modelu nie może zamienić się
 * w werdykt „zdjęcie czyste”. Poprzednia implementacja
 * (`lib/image-analysis.ts:336`) robiła dokładnie to — nierozpoznana wartość
 * pola `klasyfikacja` cicho stawała się „OK”. Zaśmiecone zdjęcie znikało
 * z raportu bez śladu i bez błędu. Bloki „ODRZUCENIE…” niżej pilnują, żeby
 * ta klasa błędu nie wróciła.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/image-ruleset.test.js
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

/** Skrót: parsuj odpowiedź dla paczki, w której zdjęcie 0 jest miniaturką. */
const MAIN_FIRST = (n) => Array.from({ length: n }, (_, i) => i === 0);
/** Paczka bez miniaturki — same zdjęcia galerii. */
const GALLERY_ONLY = (n) => Array.from({ length: n }, () => false);

const okRow = (i, extra = {}) =>
  JSON.stringify({
    photo_index: i,
    verdict: "CLEAN",
    categories: [],
    confidence: 0.9,
    evidence: "packshot na białym tle",
    ...extra,
  });

/* =========================================================================
 * POPRAWNE ODPOWIEDZI
 * ========================================================================= */

{
  const r = rs.parseAssessments(`[${okRow(0)},${okRow(1)}]`, MAIN_FIRST(2));
  checkTrue("poprawna odpowiedź dla 2 zdjęć", r.ok, r.ok ? "" : r.message);
  check("…dwie oceny", r.ok && r.assessments.length, 2);
  check("…werdykty", r.ok && r.assessments.map((a) => a.verdict), ["CLEAN", "CLEAN"]);
}
{
  const body = `[${okRow(0, {
    verdict: "VIOLATION",
    categories: ["INFOGRAPHIC"],
    confidence: 0.95,
    evidence: "plansza z opisami cech",
  })}]`;
  const r = rs.parseAssessments(body, MAIN_FIRST(1));
  checkTrue("VIOLATION z kategorią przechodzi", r.ok, r.ok ? "" : r.message);
  check("…kategoria", r.ok && r.assessments[0].categories, ["INFOGRAPHIC"]);
  check("…pewność", r.ok && r.assessments[0].confidence, 0.95);
}
{
  // Model bywa gadatliwy — blok kodu i proza wokół JSON-a nie mogą psuć odczytu.
  const body = "Oto ocena:\n```json\n[" + okRow(0) + "]\n```\nGotowe.";
  const r = rs.parseAssessments(body, MAIN_FIRST(1));
  checkTrue("JSON w bloku kodu z prozą wokół", r.ok, r.ok ? "" : r.message);
}
{
  // Odpowiedź w odwrotnej kolejności musi zostać posortowana po indeksie,
  // inaczej werdykty rozjadą się ze zdjęciami.
  const r = rs.parseAssessments(`[${okRow(1)},${okRow(0)}]`, MAIN_FIRST(2));
  checkTrue("kolejność odwrotna jest sortowana", r.ok, r.ok ? "" : r.message);
  check("…indeksy rosnąco", r.ok && r.assessments.map((a) => a.photoIndex), [0, 1]);
}
{
  const r = rs.parseAssessments(
    `[${okRow(0, { verdict: "UNCERTAIN", confidence: 0.4, evidence: "nie mam pewności" })}]`,
    MAIN_FIRST(1),
  );
  checkTrue("UNCERTAIN bez kategorii przechodzi", r.ok, r.ok ? "" : r.message);
  check("…werdykt", r.ok && r.assessments[0].verdict, "UNCERTAIN");
}
{
  // Duplikaty kategorii scalamy — to nie jest powód do odrzucenia odpowiedzi.
  const r = rs.parseAssessments(
    `[${okRow(0, { verdict: "VIOLATION", categories: ["INFOGRAPHIC", "INFOGRAPHIC"] })}]`,
    MAIN_FIRST(1),
  );
  check("powtórzona kategoria jest scalana", r.ok && r.assessments[0].categories, [
    "INFOGRAPHIC",
  ]);
}

/* =========================================================================
 * 🔴 ODRZUCENIE — nic z tego nie może dać „zdjęcia czystego”
 * ========================================================================= */

const REJECTIONS = [
  ["to nie jest JSON", "Nie mogę ocenić tego zdjęcia.", MAIN_FIRST(1), "not_json"],
  ["pusty tekst", "", MAIN_FIRST(1), "not_json"],
  ["obiekt zamiast tablicy", '{"verdict":"CLEAN"}', MAIN_FIRST(1), "not_array"],
  [
    "za mało ocen (model pominął zdjęcie)",
    `[${okRow(0)}]`,
    MAIN_FIRST(3),
    "wrong_count",
  ],
  ["za dużo ocen", `[${okRow(0)},${okRow(1)}]`, MAIN_FIRST(1), "wrong_count"],
  [
    "powtórzony photo_index",
    `[${okRow(0)},${okRow(0)}]`,
    MAIN_FIRST(2),
    "bad_index",
  ],
  [
    "photo_index poza zakresem",
    `[${okRow(7)}]`,
    MAIN_FIRST(1),
    "bad_index",
  ],
  [
    "brak photo_index",
    '[{"verdict":"CLEAN","categories":[],"confidence":1}]',
    MAIN_FIRST(1),
    "bad_index",
  ],
  [
    "werdykt po angielsku spoza listy (DIRTY)",
    `[${okRow(0, { verdict: "DIRTY" })}]`,
    MAIN_FIRST(1),
    "bad_verdict",
  ],
  [
    "werdykt ze starej wersji (ZASMIECONE)",
    `[${okRow(0, { verdict: "ZASMIECONE" })}]`,
    MAIN_FIRST(1),
    "bad_verdict",
  ],
  [
    "brak pola verdict",
    '[{"photo_index":0,"categories":[],"confidence":1}]',
    MAIN_FIRST(1),
    "bad_verdict",
  ],
  [
    "pusty verdict",
    `[${okRow(0, { verdict: "" })}]`,
    MAIN_FIRST(1),
    "bad_verdict",
  ],
  [
    "kategoria wymyślona przez model",
    `[${okRow(0, { verdict: "VIOLATION", categories: ["UGLY_PHOTO"] })}]`,
    MAIN_FIRST(1),
    "unknown_category",
  ],
  [
    "kategoria z literówką",
    `[${okRow(0, { verdict: "VIOLATION", categories: ["INFOGRAPHICS"] })}]`,
    MAIN_FIRST(1),
    "unknown_category",
  ],
  [
    "VIOLATION bez kategorii",
    `[${okRow(0, { verdict: "VIOLATION", categories: [] })}]`,
    MAIN_FIRST(1),
    "categories_mismatch",
  ],
  [
    "CLEAN z kategorią",
    `[${okRow(0, { verdict: "CLEAN", categories: ["INFOGRAPHIC"] })}]`,
    MAIN_FIRST(1),
    "categories_mismatch",
  ],
  [
    "UNCERTAIN z kategorią",
    `[${okRow(0, { verdict: "UNCERTAIN", categories: ["INFOGRAPHIC"] })}]`,
    MAIN_FIRST(1),
    "categories_mismatch",
  ],
];

for (const [name, body, positions, expectedCode] of REJECTIONS) {
  const r = rs.parseAssessments(body, positions);
  checkTrue(`ODRZUCENIE: ${name}`, r.ok === false, "odpowiedź została przyjęta!");
  if (r.ok === false) check(`ODRZUCENIE: ${name} — kod`, r.code, expectedCode);
  checkTrue(
    `ODRZUCENIE: ${name} — jest podpowiedź do ponowienia`,
    r.ok === false && typeof r.retryHint === "string" && r.retryHint.length > 10,
  );
}

/* =========================================================================
 * 🔴 KATEGORIE MAIN_* ZALEŻĄ OD POZYCJI
 * ========================================================================= */

{
  const body = `[${okRow(0, {
    verdict: "VIOLATION",
    categories: ["MAIN_NOT_WHITE_BG"],
  })}]`;
  const r = rs.parseAssessments(body, [true]);
  checkTrue("MAIN_NOT_WHITE_BG na miniaturce — przechodzi", r.ok, r.ok ? "" : r.message);
}
{
  const body = `[${okRow(0, {
    verdict: "VIOLATION",
    categories: ["MAIN_NOT_WHITE_BG"],
  })}]`;
  const r = rs.parseAssessments(body, [false]);
  checkTrue("MAIN_NOT_WHITE_BG na zdjęciu galerii — ODRZUCONE", r.ok === false);
  if (r.ok === false) check("…kod", r.code, "main_category_misplaced");
}
{
  // Paczka mieszana: miniaturka + galeria. MAIN_* wolno tylko na indeksie 0.
  const body = `[${okRow(0, {
    verdict: "VIOLATION",
    categories: ["MAIN_HAS_TEXT_OR_GRAPHICS"],
  })},${okRow(1, { verdict: "VIOLATION", categories: ["MAIN_HAS_TEXT_OR_GRAPHICS"] })}]`;
  const r = rs.parseAssessments(body, MAIN_FIRST(2));
  checkTrue("MAIN_* na zdjęciu galerii w paczce mieszanej — ODRZUCONE", r.ok === false);
}
{
  // Paczka bez miniaturki (np. drugie i trzecie zdjęcie oferty) — żadnego MAIN_*.
  const body = `[${okRow(0, { verdict: "VIOLATION", categories: ["MAIN_NOT_WHITE_BG"] })}]`;
  const r = rs.parseAssessments(body, GALLERY_ONLY(1));
  checkTrue("paczka bez miniaturki nie przyjmuje MAIN_*", r.ok === false);
}
{
  // Kategoria „dla każdego zdjęcia” działa na obu pozycjach.
  for (const isMain of [true, false]) {
    const body = `[${okRow(0, { verdict: "VIOLATION", categories: ["CONTACT_DATA"] })}]`;
    const r = rs.parseAssessments(body, [isMain]);
    checkTrue(
      `CONTACT_DATA dozwolone na pozycji ${isMain ? "głównej" : "galerii"}`,
      r.ok,
    );
  }
}

/* ---------- Pomocnicze: zakres kategorii ---------- */
check("zasięg MAIN_NOT_WHITE_BG", rs.categoryDefinition("MAIN_NOT_WHITE_BG").scope, "main");
check("zasięg INFOGRAPHIC", rs.categoryDefinition("INFOGRAPHIC").scope, "all");
check("MAIN_* niedozwolone w galerii", rs.categoryAllowedAt("MAIN_NOT_WHITE_BG", false), false);
check("MAIN_* dozwolone na miniaturce", rs.categoryAllowedAt("MAIN_NOT_WHITE_BG", true), true);
check("INFOGRAPHIC dozwolone wszędzie", rs.categoryAllowedAt("INFOGRAPHIC", false), true);
check("nieznany kod nie jest kategorią", rs.isViolationCategory("NOPE"), false);
check("pusty string nie jest kategorią", rs.isViolationCategory(""), false);
check("null nie jest kategorią", rs.isViolationCategory(null), false);
check("liczba kategorii w ruleście", rs.CATEGORY_DEFINITIONS.length, 12);
check(
  "usunięto kryterium „fotka telefonem”",
  rs.CATEGORY_DEFINITIONS.some((d) => /telefon|amator/i.test(d.code + d.label)),
  false,
);

/* =========================================================================
 * PEWNOŚĆ — brak wartości nie może awansować zdjęcia
 * ========================================================================= */
{
  const r = rs.parseAssessments(
    '[{"photo_index":0,"verdict":"VIOLATION","categories":["INFOGRAPHIC"],"evidence":"x"}]',
    MAIN_FIRST(1),
  );
  check("brak confidence → 0, nie 0,5", r.ok && r.assessments[0].confidence, 0);
  // Przy braku pewności żaden próg czułości nie może uznać tego za naruszenie.
  for (const sensitivity of ["low", "medium", "high"]) {
    const filtered = rs.applyDetectionFilter(r.assessments[0], { sensitivity });
    check(
      `brak confidence + czułość ${sensitivity} → UNCERTAIN`,
      filtered.verdict,
      "UNCERTAIN",
    );
  }
}
{
  const r = rs.parseAssessments(
    `[${okRow(0, { verdict: "VIOLATION", categories: ["INFOGRAPHIC"], confidence: 5 })}]`,
    MAIN_FIRST(1),
  );
  check("confidence poza zakresem jest przycinane do 1", r.ok && r.assessments[0].confidence, 1);
}
{
  const r = rs.parseAssessments(
    `[${okRow(0, { verdict: "VIOLATION", categories: ["INFOGRAPHIC"], confidence: -3 })}]`,
    MAIN_FIRST(1),
  );
  check("ujemne confidence → 0", r.ok && r.assessments[0].confidence, 0);
}

/* =========================================================================
 * FILTR CZUŁOŚCI I KRYTERIÓW — lokalny, darmowy, tylko łagodzi
 * ========================================================================= */

const violation = (confidence, categories = ["INFOGRAPHIC"]) => ({
  photoIndex: 0,
  verdict: "VIOLATION",
  categories,
  confidence,
  evidence: "plansza",
});

check(
  "czułość niska: pewność 0,7 nie wystarcza → UNCERTAIN",
  rs.applyDetectionFilter(violation(0.7), { sensitivity: "low" }).verdict,
  "UNCERTAIN",
);
check(
  "czułość średnia: pewność 0,7 wystarcza → VIOLATION",
  rs.applyDetectionFilter(violation(0.7), { sensitivity: "medium" }).verdict,
  "VIOLATION",
);
check(
  "czułość wysoka: pewność 0,35 wystarcza → VIOLATION",
  rs.applyDetectionFilter(violation(0.35), { sensitivity: "high" }).verdict,
  "VIOLATION",
);
check(
  "czułość wysoka: pewność 0,1 nadal nie wystarcza",
  rs.applyDetectionFilter(violation(0.1), { sensitivity: "high" }).verdict,
  "UNCERTAIN",
);
check(
  "wyłączona kategoria → zdjęcie przestaje interesować (CLEAN)",
  rs.applyDetectionFilter(violation(0.99), {
    sensitivity: "high",
    enabledCategories: ["CONTACT_DATA"],
  }).verdict,
  "CLEAN",
);
check(
  "częściowe dopasowanie kategorii zostawia tylko włączone",
  rs.applyDetectionFilter(violation(0.99, ["INFOGRAPHIC", "CONTACT_DATA"]), {
    sensitivity: "high",
    enabledCategories: ["CONTACT_DATA"],
  }).categories,
  ["CONTACT_DATA"],
);
check(
  "pusta lista kryteriów = wszystkie włączone",
  rs.applyDetectionFilter(violation(0.99), {
    sensitivity: "high",
    enabledCategories: [],
  }).verdict,
  "VIOLATION",
);

/*
 * 🔴 Filtr wolno tylko ŁAGODZIĆ. Podniesienie czułości nie może wyprodukować
 * naruszenia, którego model nie zgłosił — inaczej suwak „wysoka czułość”
 * zacząłby zmyślać wyniki.
 */
for (const sensitivity of ["low", "medium", "high"]) {
  const clean = {
    photoIndex: 0,
    verdict: "CLEAN",
    categories: [],
    confidence: 0.99,
    evidence: "packshot",
  };
  check(
    `czułość ${sensitivity} nie zamienia CLEAN w naruszenie`,
    rs.applyDetectionFilter(clean, { sensitivity }).verdict,
    "CLEAN",
  );
  const uncertain = { ...clean, verdict: "UNCERTAIN", confidence: 0.99 };
  check(
    `czułość ${sensitivity} nie awansuje UNCERTAIN do naruszenia`,
    rs.applyDetectionFilter(uncertain, { sensitivity }).verdict,
    "UNCERTAIN",
  );
}

/* =========================================================================
 * PROMPT — stały co do bajtu (warunek działania prompt cachingu)
 * ========================================================================= */
{
  const a = rs.buildSystemPrompt();
  const b = rs.buildSystemPrompt();
  check("prompt systemowy jest identyczny między wywołaniami", a === b, true);
  checkTrue("prompt zawiera wszystkie 12 kodów kategorii",
    rs.CATEGORY_DEFINITIONS.every((d) => a.includes(d.code)));
  checkTrue(
    "prompt zawiera listę „co NIE jest naruszeniem”",
    a.includes("CO NIE JEST NARUSZENIEM"),
  );
  checkTrue(
    "prompt NIE zawiera czułości ani listy kryteriów (to psułoby cache)",
    !/czułoś[ćc]:/i.test(a) && !a.includes("SENSITIVITY"),
  );
  // Pozycja zdjęcia jest zmienna, więc nie ma prawa siedzieć w prompcie.
  checkTrue(
    "prompt NIE zawiera konkretnego indeksu zdjęcia głównego",
    !/indeksie \d/.test(a),
  );
}
{
  // …a informacja o pozycji owszem — w wiadomości użytkownika.
  const u = rs.buildUserInstruction([true, false, false]);
  checkTrue("instrukcja użytkownika wskazuje miniaturkę", u.includes("indeksie 0"));
  checkTrue("instrukcja użytkownika podaje liczbę zdjęć", u.includes("3"));
  const g = rs.buildUserInstruction([false, false]);
  checkTrue(
    "paczka bez miniaturki mówi o tym wprost",
    g.includes("NIE MA zdjęcia głównego"),
  );
}

/* ---------- Wersja i źródło są zapisane w kodzie ---------- */
check("wersja rulesetu", rs.RULESET_VERSION, 3);
check("data weryfikacji źródeł", rs.RULESET_SOURCE.verifiedAt, "2026-09-21");
checkTrue(
  "zapisano, że regulamin potwierdzono pośrednio",
  rs.RULESET_SOURCE.verifiedIndirectly === true,
);
check("klasa pozycji: miniaturka", rs.positionClassFor(true), "main");
check("klasa pozycji: galeria", rs.positionClassFor(false), "gallery");

/* =========================================================================
 * MAPOWANIE PRZEŁĄCZNIKÓW UI NA KATEGORIE
 * ========================================================================= */

const ALL_ON = {
  infographic: true,
  marketingOverlay: true,
  sellerBranding: true,
  contactData: true,
  logistics: true,
  watermark: true,
  collage: true,
  mainPhotoRules: true,
  prohibited: true,
};

checkTrue(
  "wszystkie przełączniki włączone pokrywają CAŁY ruleset",
  rs.coversAllCategories(rs.enabledCategoriesFrom(ALL_ON)),
);
check(
  "wszystkie 12 kategorii jest osiągalnych z 9 przełączników",
  rs.enabledCategoriesFrom(ALL_ON).length,
  12,
);
check(
  "jeden przełącznik może kryć dwie kategorie",
  rs.enabledCategoriesFrom({ contactData: true }),
  ["CONTACT_DATA", "EXTERNAL_LINK"],
);
check(
  "przełącznik miniaturki kryje obie reguły MAIN_*",
  rs.enabledCategoriesFrom({ mainPhotoRules: true }),
  ["MAIN_NOT_WHITE_BG", "MAIN_HAS_TEXT_OR_GRAPHICS"],
);

/*
 * 🔴 PUŁAPKA. W `applyDetectionFilter` pusta lista kategorii znaczy
 * „wszystkie włączone". Gdyby `enabledCategoriesFrom` zwracało pustą listę
 * przy wszystkich przełącznikach WYŁĄCZONYCH, użytkownik zobaczyłby wszystko
 * zamiast niczego — dokładnie odwrotnie, niż poprosił.
 */
{
  const none = rs.enabledCategoriesFrom({});
  checkTrue("nic nie zaznaczone → lista NIE jest pusta", none.length > 0);
  checkTrue(
    "nic nie zaznaczone → lista nie zawiera prawdziwej kategorii",
    none.every((c) => !rs.isViolationCategory(c)),
  );
  const filtered = rs.applyDetectionFilter(
    {
      photoIndex: 0,
      verdict: "VIOLATION",
      categories: ["INFOGRAPHIC"],
      confidence: 0.99,
      evidence: "plansza",
    },
    { sensitivity: "high", enabledCategories: none },
  );
  check("nic nie zaznaczone → zero naruszeń, nie wszystkie", filtered.verdict, "CLEAN");
}

checkTrue(
  "częściowy wybór NIE pokrywa całego rulesetu",
  rs.coversAllCategories(rs.enabledCategoriesFrom({ infographic: true })) === false,
);

/* ---------- Podsumowanie ---------- */
console.log(`\nimage-ruleset: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
