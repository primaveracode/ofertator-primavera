/*
 * Testy modułu „Dodatkowe akapity" — uruchamiane na wyjściu tsc.
 *
 * `lib/content-blocks.ts` i `lib/content-blocks-locate.ts` są CZYSTE (bez sieci,
 * bez AI, bez `node:crypto`), więc cała logika wstawiania, fingerprintu
 * i — przede wszystkim — WYCOFYWANIA bloku daje się sprawdzić czystym Nodem,
 * bez konta Allegro i bez ani jednej realnej oferty.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/content-blocks.test.js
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

const cb = require(path.join(OUT, "content-blocks.js"));
const loc = require(path.join(OUT, "content-blocks-locate.js"));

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

/* ---------- Skróty pomocnicze ---------- */
const IMG = "https://a.allegroimg.com/original/aaaa/karton-eko";
const OTHER_IMG = "https://a.allegroimg.com/original/bbbb/perfumy";

const text = (content) => ({ type: "TEXT", content });
const image = (url) => ({ type: "IMAGE", url });
const section = (...items) => ({ items });
const desc = (...sections) => ({ sections });

const BLOCK_A = {
  type: "IMAGE_TEXT",
  imageUrl: IMG,
  contentHtml:
    "<h2>Pakujemy ekologicznie.</h2><p>Twoje zamówienie wysyłamy w kartoniku z makulatury.</p>",
};
const BLOCK_B = {
  type: "TEXT_ONLY",
  contentHtml: "<p><b>Przed świętami doręczamy paczki zamówione do czwartku.</b></p>",
};

/* ============================================================================
 * 1. SHA-256 — wektory testowe NIST
 * Skrót jest własną implementacją (moduł musi działać też w przeglądarce),
 * więc sprawdzamy go OPUBLIKOWANYMI wektorami, a nie własnym algorytmem.
 * ==========================================================================*/

check(
  "SHA-256 pustego tekstu",
  cb.sha256Hex(""),
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);
check(
  "SHA-256 „abc”",
  cb.sha256Hex("abc"),
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
);
check(
  "SHA-256 wektor 448-bitowy",
  cb.sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
  "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
);
check(
  "SHA-256 wektor 896-bitowy (dwa bloki)",
  cb.sha256Hex(
    "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
  ),
  "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
);
checkTrue(
  "SHA-256 tekstu z polskimi znakami ma 64 znaki hex",
  /^[0-9a-f]{64}$/.test(cb.sha256Hex("zażółć gęślą jaźń")),
);
checkTrue(
  "SHA-256 rozróżnia polskie znaki",
  cb.sha256Hex("zażółć") !== cb.sha256Hex("zazolc"),
);
checkTrue(
  "SHA-256 długiego tekstu (wielokrotność 64 B + reszta)",
  /^[0-9a-f]{64}$/.test(cb.sha256Hex("x".repeat(1000))),
);

/* ============================================================================
 * 2. Kanonizacja — RÓŻNE BIAŁE ZNAKI DAJĄ TEN SAM FINGERPRINT
 * To jest warunek działania całego wycofywania: opis wraca z Allegro
 * sformatowany inaczej, niż go wysłaliśmy, a blok musi się dać rozpoznać.
 * ==========================================================================*/

const sec1 = section(image(IMG), text("<p>Pakujemy   ekologicznie.</p>"));
const sec2 = section(image(IMG), text("<p>Pakujemy\n\tekologicznie.</p>"));
check(
  "różne białe znaki → ten sam fingerprint",
  cb.sectionFingerprint(sec1),
  cb.sectionFingerprint(sec2),
);

check(
  "białe znaki między znacznikami → ten sam fingerprint",
  cb.sectionFingerprint(section(text("<p>A</p><p>B</p>"))),
  cb.sectionFingerprint(section(text("<p>A</p>\n  <p>B</p>"))),
);

check(
  "cudzysłowy typograficzne ujednolicone",
  cb.sectionFingerprint(section(text("<p>to „jest” test</p>"))),
  cb.sectionFingerprint(section(text('<p>to "jest" test</p>'))),
);

check(
  "encja &amp; i znak & to ta sama treść",
  cb.sectionFingerprint(section(text("<p>A &amp; B</p>"))),
  cb.sectionFingerprint(section(text("<p>A & B</p>"))),
);

check(
  "<strong> znormalizowane do <b> → ten sam fingerprint",
  cb.sectionFingerprint(section(text("<p><strong>Uwaga</strong></p>"))),
  cb.sectionFingerprint(section(text("<p><b>Uwaga</b></p>"))),
);

check(
  "parametry zapytania w adresie zdjęcia pomijane",
  cb.sectionFingerprint(section(image(IMG + "?v=2"))),
  cb.sectionFingerprint(section(image(IMG))),
);
check(
  "kotwica w adresie zdjęcia pomijana",
  cb.sectionFingerprint(section(image(IMG + "#x"))),
  cb.sectionFingerprint(section(image(IMG))),
);
check(
  "host zdjęcia bez znaczenia dla wielkości liter",
  cb.canonicalImageUrl("https://A.ALLEGROIMG.COM/original/aaaa/Karton"),
  "https://a.allegroimg.com/original/aaaa/Karton",
);
checkTrue(
  "ścieżka zdjęcia ZACHOWUJE wielkość liter (różne zdjęcia)",
  cb.canonicalImageUrl(IMG) !== cb.canonicalImageUrl(IMG.toUpperCase()),
);

checkTrue(
  "WIELKOŚĆ LITER w treści to zmiana, nie formatowanie",
  cb.sectionFingerprint(section(text("<p>Pakujemy</p>"))) !==
    cb.sectionFingerprint(section(text("<p>PAKUJEMY</p>"))),
);
checkTrue(
  "inna treść → inny fingerprint",
  cb.sectionFingerprint(section(text("<p>A</p>"))) !==
    cb.sectionFingerprint(section(text("<p>B</p>"))),
);
checkTrue(
  "kolejność elementów ma znaczenie (zdjęcie+tekst ≠ tekst+zdjęcie)",
  cb.sectionFingerprint(section(image(IMG), text("<p>A</p>"))) !==
    cb.sectionFingerprint(section(text("<p>A</p>"), image(IMG))),
);

check(
  "stableStringify sortuje klucze",
  cb.stableStringify({ b: 1, a: 2 }),
  '{"a":2,"b":1}',
);
check(
  "stableStringify sortuje rekurencyjnie",
  cb.stableStringify({ z: { y: 1, x: 2 } }),
  '{"z":{"x":2,"y":1}}',
);
check("stableStringify zachowuje kolejność tablicy", cb.stableStringify([2, 1]), "[2,1]");

/* ============================================================================
 * 3. Budowa sekcji z bloku
 * ==========================================================================*/

const builtA = cb.buildBlockSection(BLOCK_A);
check("IMAGE_TEXT to jedna sekcja o dwóch elementach", builtA.items.length, 2);
check("IMAGE_TEXT: zdjęcie PIERWSZE (renderuje się po lewej)", builtA.items[0].type, "IMAGE");
check("IMAGE_TEXT: tekst DRUGI", builtA.items[1].type, "TEXT");

const builtB = cb.buildBlockSection(BLOCK_B);
check("TEXT_ONLY to jeden element tekstowy", builtB.items.length, 1);
check("TEXT_ONLY: element jest tekstem", builtB.items[0].type, "TEXT");

const builtC = cb.buildBlockSection({ type: "IMAGE_ONLY", imageUrl: IMG });
check("IMAGE_ONLY to jeden element obrazu", builtC.items.length, 1);
check("IMAGE_ONLY: element jest obrazem", builtC.items[0].type, "IMAGE");

check(
  "treść bloku jest normalizowana do podzbioru Allegro",
  cb.buildBlockSection({ type: "TEXT_ONLY", contentHtml: "<div>Tekst</div>" }).items[0]
    .content,
  "<p>Tekst</p>",
);
check(
  "TEXT_ONLY ignoruje podany adres zdjęcia",
  cb.buildBlockSection({ type: "TEXT_ONLY", imageUrl: IMG, contentHtml: "<p>A</p>" })
    .items.length,
  1,
);

/* ============================================================================
 * 4. Walidacja bloku
 * ==========================================================================*/

check("poprawny blok IMAGE_TEXT nie ma zastrzeżeń", cb.validateBlockDraft({
  name: "Ekologiczne pakowanie",
  type: "IMAGE_TEXT",
  imageUrl: IMG,
  contentHtml: "<p>Tekst</p>",
  defaultPosition: "BOTTOM",
}), []);

checkTrue(
  "blok bez nazwy odrzucony",
  cb.validateBlockDraft({
    name: "  ",
    type: "TEXT_ONLY",
    contentHtml: "<p>A</p>",
    defaultPosition: "TOP",
  }).length > 0,
);
checkTrue(
  "blok TEXT_ONLY bez treści odrzucony",
  cb.validateBlockDraft({
    name: "X",
    type: "TEXT_ONLY",
    contentHtml: "   ",
    defaultPosition: "TOP",
  }).length > 0,
);
checkTrue(
  "nieznany typ odrzucony",
  cb.validateBlockDraft({
    name: "X",
    type: "COKOLWIEK",
    contentHtml: "<p>A</p>",
    defaultPosition: "TOP",
  }).length > 0,
);
checkTrue(
  "zła pozycja odrzucona",
  cb.validateBlockDraft({
    name: "X",
    type: "TEXT_ONLY",
    contentHtml: "<p>A</p>",
    defaultPosition: "SRODEK",
  }).length > 0,
);
check(
  "blok ze zdjęciem BEZ adresu przechodzi przy zapisie w bibliotece",
  cb.validateBlockDraft({
    name: "X",
    type: "IMAGE_ONLY",
    defaultPosition: "TOP",
    contentHtml: "",
  }),
  [],
);
checkTrue(
  "…ale NIE przechodzi przed zastosowaniem do ofert",
  cb.validateBlockDraft(
    { name: "X", type: "IMAGE_ONLY", defaultPosition: "TOP", contentHtml: "" },
    { requireImageUrl: true },
  ).length > 0,
);
checkTrue(
  "nieczytelna data wygaśnięcia odrzucona",
  cb.validateBlockDraft({
    name: "X",
    type: "TEXT_ONLY",
    contentHtml: "<p>A</p>",
    defaultPosition: "TOP",
    expiresAt: "kiedyś",
  }).length > 0,
);
check(
  "poprawna data wygaśnięcia przechodzi",
  cb.validateBlockDraft({
    name: "X",
    type: "TEXT_ONLY",
    contentHtml: "<p>A</p>",
    defaultPosition: "TOP",
    expiresAt: "2026-12-27",
  }),
  [],
);
checkTrue(
  "zbyt długa treść odrzucona",
  cb.validateBlockDraft({
    name: "X",
    type: "TEXT_ONLY",
    contentHtml: "<p>" + "a".repeat(cb.MAX_BLOCK_CONTENT_CHARS + 50) + "</p>",
    defaultPosition: "TOP",
  }).length > 0,
);

/* ============================================================================
 * 5. Wstawianie sekcji — reszta opisu MUSI zostać nietknięta
 * ==========================================================================*/

const base = desc(
  section(text("<p>Opis własny sprzedawcy</p>")),
  section(image(OTHER_IMG)),
);

const top = cb.insertBlockSection(base, builtA, "TOP");
check("TOP: indeks wstawienia to 0", top.sectionIndex, 0);
check("TOP: opis ma o jedną sekcję więcej", top.description.sections.length, 3);
check(
  "TOP: sekcje sprzedawcy przesunięte, ale nietknięte",
  top.description.sections.slice(1),
  base.sections,
);

const bottom = cb.insertBlockSection(base, builtA, "BOTTOM");
check("BOTTOM: indeks wstawienia to długość opisu", bottom.sectionIndex, 2);
check(
  "BOTTOM: sekcje sprzedawcy nietknięte i na swoich miejscach",
  bottom.description.sections.slice(0, 2),
  base.sections,
);

check(
  "wstawianie NIE modyfikuje opisu wejściowego",
  base.sections.length,
  2,
);

const empty = cb.insertBlockSection(null, builtB, "TOP");
check("oferta bez opisu dostaje opis z samym blokiem", empty.description.sections.length, 1);
check("…z indeksem 0", empty.sectionIndex, 0);

/* ============================================================================
 * 6. BRAMKA `verifyOnlyChange` — zmiana DOKŁADNIE jednej sekcji
 * To odpowiednik reguły „obrazy muszą zostać identyczne" z edycji opisów.
 * ==========================================================================*/

const fpA = cb.sectionFingerprint(builtA);

check(
  "poprawne wstawienie przechodzi bramkę",
  cb.verifyOnlyChange(base, top.description, {
    kind: "insert",
    index: 0,
    fingerprint: fpA,
  }),
  null,
);
check(
  "poprawne wstawienie na końcu przechodzi bramkę",
  cb.verifyOnlyChange(base, bottom.description, {
    kind: "insert",
    index: 2,
    fingerprint: fpA,
  }),
  null,
);
checkTrue(
  "wstawienie + podmiana cudzej sekcji ODRZUCONE",
  cb.verifyOnlyChange(
    base,
    desc(builtA, section(text("<p>PODMIENIONE</p>")), section(image(OTHER_IMG))),
    { kind: "insert", index: 0, fingerprint: fpA },
  ) !== null,
);
checkTrue(
  "wstawienie dwóch sekcji naraz ODRZUCONE",
  cb.verifyOnlyChange(
    base,
    desc(builtA, builtB, ...base.sections),
    { kind: "insert", index: 0, fingerprint: fpA },
  ) !== null,
);
checkTrue(
  "wstawiona sekcja o innej treści niż blok ODRZUCONA",
  cb.verifyOnlyChange(base, desc(builtB, ...base.sections), {
    kind: "insert",
    index: 0,
    fingerprint: fpA,
  }) !== null,
);
checkTrue(
  "przestawienie kolejności pozostałych sekcji ODRZUCONE",
  cb.verifyOnlyChange(
    base,
    desc(builtA, section(image(OTHER_IMG)), section(text("<p>Opis własny sprzedawcy</p>"))),
    { kind: "insert", index: 0, fingerprint: fpA },
  ) !== null,
);

const withBlock = top.description;
check(
  "poprawne usunięcie przechodzi bramkę",
  cb.verifyOnlyChange(withBlock, cb.removeSectionAt(withBlock, 0), {
    kind: "remove",
    index: 0,
  }),
  null,
);
checkTrue(
  "usunięcie + zmiana cudzej sekcji ODRZUCONE",
  cb.verifyOnlyChange(
    withBlock,
    desc(section(text("<p>ZMIENIONE</p>")), section(image(OTHER_IMG))),
    { kind: "remove", index: 0 },
  ) !== null,
);
checkTrue(
  "usunięcie dwóch sekcji naraz ODRZUCONE",
  cb.verifyOnlyChange(withBlock, desc(section(image(OTHER_IMG))), {
    kind: "remove",
    index: 0,
  }) !== null,
);
checkTrue(
  "usunięcie NIE TEJ sekcji, co zapowiedziano, ODRZUCONE",
  cb.verifyOnlyChange(withBlock, cb.removeSectionAt(withBlock, 1), {
    kind: "remove",
    index: 0,
  }) !== null,
);
checkTrue(
  "indeks poza opisem ODRZUCONY",
  cb.verifyOnlyChange(base, top.description, {
    kind: "insert",
    index: 99,
    fingerprint: fpA,
  }) !== null,
);

/* ============================================================================
 * 7. KASKADA WYCOFYWANIA — cztery ścieżki z sekcji 5.2 zadania
 * ==========================================================================*/

/* --- Ścieżka 1: dokładnie jedno trafienie fingerprintu --- */
const o1 = loc.locateBlockSection({
  description: desc(builtA, ...base.sections),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś1: strategia „fingerprint”", o1.strategy, "fingerprint");
check("Ś1: właściwy indeks", o1.index, 0);
check("Ś1: bez ręcznej decyzji", o1.manual, false);

/* --- Ścieżka 1: sekcja PRZESUNIĘTA (ktoś dodał sekcję wyżej) --- */
const o2 = loc.locateBlockSection({
  description: desc(section(text("<p>Nowa sekcja od sprzedawcy</p>")), builtA, ...base.sections),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś1: przesunięta sekcja nadal rozpoznana", o2.strategy, "fingerprint");
check("Ś1: indeks uwzględnia przesunięcie", o2.index, 1);
checkTrue("Ś1: raport wspomina o przesunięciu", /przesun/i.test(o2.note));

/* --- Ścieżka 2: dwie identyczne sekcje --- */
const o3 = loc.locateBlockSection({
  description: desc(section(text("<p>X</p>")), builtA, section(text("<p>Y</p>")), builtA),
  expectedFingerprint: fpA,
  recordedIndex: 3,
  imageUrl: IMG,
});
check("Ś2: strategia „fingerprint-multi”", o3.strategy, "fingerprint-multi");
check("Ś2: wybrano trafienie bliższe zapisanej pozycji", o3.index, 3);
check("Ś2: pozostałe trafienie zaraportowane", o3.extraMatches, [1]);
check("Ś2: bez ręcznej decyzji (wycinamy jedną)", o3.manual, false);

const o3b = loc.locateBlockSection({
  description: desc(builtA, section(text("<p>X</p>")), builtA),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś2: przy zapisanej pozycji 0 wybrano sekcję 0", o3b.index, 0);
check("Ś2: zaraportowano drugie trafienie", o3b.extraMatches, [2]);

/* --- Ścieżka 2: REMIS odległości (audyt 10.12, W9) → ręczna decyzja, nic do wycięcia --- */
const o3c = loc.locateBlockSection({
  description: desc(builtA, section(text("<p>X</p>")), builtA),
  expectedFingerprint: fpA,
  recordedIndex: 1,
  imageUrl: IMG,
});
check("W9: remis [A, X, A] przy pozycji 2 → ręczna decyzja", o3c.manual, true);
check("W9: remis → nic do wycięcia", o3c.index, -1);
check("W9: remis → oba trafienia zaraportowane", o3c.extraMatches, [0, 2]);
checkTrue("W9: komunikat mówi, że opis nietknięty", /nietknięty/.test(o3c.note));
const o3d = loc.locateBlockSection({
  description: desc(builtA, section(text("<p>X</p>")), section(text("<p>Y</p>")), builtA),
  expectedFingerprint: fpA,
  recordedIndex: 1,
  imageUrl: IMG,
});
check("W9: bez remisu (odległości 1 i 2) nadal wycinamy bliższą", o3d.index, 0);

/* --- W10: porównanie całego opisu po zapisie --- */
check("W10: ten sam opis → brak różnicy", cb.describeReadBackDiff(desc(builtA, ...base.sections), desc(builtA, ...base.sections)), null);
checkTrue("W10: zgubiona sekcja → różnica", /sekcji/.test(cb.describeReadBackDiff(desc(builtA, ...base.sections), desc(builtA)) || ""));
checkTrue("W10: inna treść sekcji → numer sekcji", /nr 1/.test(cb.describeReadBackDiff(desc(section(text("<p>A</p>")), builtA), desc(section(text("<p>B</p>")), builtA)) || ""));


const modified = section(image(IMG), text("<p>Pakujemy ekologicznie — POPRAWIONE.</p>"));
const o4 = loc.locateBlockSection({
  description: desc(modified, ...base.sections),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś3: strategia „image-anchor”", o4.strategy, "image-anchor");
check("Ś3: właściwy indeks", o4.index, 0);
check("Ś3: bez ręcznej decyzji", o4.manual, false);
checkTrue("Ś3: raport mówi o wariancie zmodyfikowanym", /zmodyfikowan/i.test(o4.note));

/* --- Ścieżka 3: zdjęcie w sekcji, która wchłonęła cudzą treść → RĘCZNIE --- */
const swollen = section(
  image(IMG),
  text("<p>Pakujemy ekologicznie.</p>"),
  text("<p>Dopisek sprzedawcy, którego nie wolno skasować.</p>"),
);
const o5 = loc.locateBlockSection({
  description: desc(swollen, ...base.sections),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś3: rozrośnięta sekcja NIE jest wycinana", o5.index, -1);
check("Ś3: …i trafia do ręcznej decyzji", o5.manual, true);

/* --- Audyt 10.11, L32: blok „samo zdjęcie” + dopisany obok tekst sprzedawcy → RĘCZNIE --- */
{
  const imageOnly = cb.buildBlockSection({ type: "IMAGE_ONLY", imageUrl: IMG });
  const withSellerText = section(image(IMG), text("<p>Tekst sprzedawcy obok zdjęcia.</p>"));
  const l32 = loc.locateBlockSection({
    description: desc(withSellerText, ...base.sections),
    expectedFingerprint: cb.sectionFingerprint(imageOnly),
    recordedIndex: 0,
    imageUrl: IMG,
    blockItemCount: imageOnly.items.length,
  });
  check("L32: zdjęcie bloku + tekst sprzedawcy NIE jest wycinane", l32.index, -1);
  check("L32: …trafia do ręcznej decyzji", l32.manual, true);
  const l32ok = loc.locateBlockSection({
    description: desc(section(image(IMG + "?v=2")), ...base.sections),
    expectedFingerprint: "inny",
    recordedIndex: 0,
    imageUrl: IMG,
    blockItemCount: 1,
  });
  check("L32: sama sekcja ze zdjęciem bloku nadal rozpoznana", l32ok.strategy, "image-anchor");
  const legacy = loc.locateBlockSection({
    description: desc(withSellerText, ...base.sections),
    expectedFingerprint: "inny",
    recordedIndex: 0,
    imageUrl: IMG,
  });
  check("L32: bez kształtu bloku — dawne zachowanie (2 elementy)", legacy.strategy, "image-anchor");
}

/* --- Audyt 10.11, M5: rozstrzygnięcie wpisu „niepotwierdzonego” --- */
{
  const fpOld = cb.sectionFingerprint(builtA);
  const v1 = loc.classifyPendingBlock({
    description: desc(...base.sections, builtA),
    recordedFingerprint: fpOld,
    currentFingerprint: "nowa",
    imageUrl: IMG,
  });
  check("M5: odcisk z ewidencji w opisie → present", [v1.kind, v1.index], ["present", base.sections.length]);
  const builtNew = cb.buildBlockSection({ ...BLOCK_A, contentHtml: "<h2>Nowa wersja</h2>" });
  const v2 = loc.classifyPendingBlock({
    description: desc(builtNew, ...base.sections),
    recordedFingerprint: fpOld,
    currentFingerprint: cb.sectionFingerprint(builtNew),
    imageUrl: IMG,
  });
  check("M5: aktualna wersja bloku (po aktualizacji) → present z NOWYM odciskiem", [v2.kind, v2.fingerprint], ["present", cb.sectionFingerprint(builtNew)]);
  const v3 = loc.classifyPendingBlock({
    description: desc(...base.sections, modified),
    recordedFingerprint: fpOld,
    currentFingerprint: fpOld,
    imageUrl: IMG,
  });
  check("M5: wariant po zdjęciu → variant (nie „bloku nie ma”)", [v3.kind, v3.indexes], ["variant", [base.sections.length]]);
  const v4 = loc.classifyPendingBlock({
    description: desc(...base.sections),
    recordedFingerprint: fpOld,
    currentFingerprint: fpOld,
    imageUrl: IMG,
  });
  check("M5: ani odcisku, ani zdjęcia → absent", v4.kind, "absent");
  const builtTxt = cb.buildBlockSection(BLOCK_B);
  const v5 = loc.classifyPendingBlock({
    description: desc(section(text("<p><b>Przed świętami doręczamy paczki zamówione do piątku.</b></p>")), ...base.sections),
    recordedFingerprint: cb.sectionFingerprint(builtTxt),
    currentFingerprint: cb.sectionFingerprint(builtTxt),
    contentHtml: BLOCK_B.contentHtml,
  });
  check("M5: podredagowany blok tekstowy → variant", v5.kind, "variant");
  const v6 = loc.classifyPendingBlock({
    description: desc(...base.sections),
    recordedFingerprint: cb.sectionFingerprint(builtTxt),
    currentFingerprint: cb.sectionFingerprint(builtTxt),
    contentHtml: BLOCK_B.contentHtml,
  });
  check("M5: blok tekstowy nieobecny → absent", v6.kind, "absent");
}

/* --- Ścieżka 3: zdjęcie w kilku sekcjach, żadna na zapisanej pozycji → RĘCZNIE --- */
const o6 = loc.locateBlockSection({
  description: desc(
    section(text("<p>X</p>")),
    section(image(IMG), text("<p>wariant 1</p>")),
    section(image(IMG), text("<p>wariant 2</p>")),
  ),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś3: wieloznaczne trafienie po zdjęciu → ręcznie", o6.manual, true);
check("Ś3: …opis nietknięty", o6.index, -1);
check("Ś3: …kandydaci zaraportowani", o6.extraMatches, [1, 2]);

/* --- Ścieżka 4: nic nie pasuje → ORPHANED, opis nietknięty --- */
const o7 = loc.locateBlockSection({
  description: base,
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś4: strategia „none”", o7.strategy, "none");
check("Ś4: indeks -1 (nic nie wycinamy)", o7.index, -1);
check("Ś4: wymaga ręcznej decyzji", o7.manual, true);
checkTrue("Ś4: raport zapewnia o nietknięciu opisu", /nietkni/i.test(o7.note));

const o8 = loc.locateBlockSection({
  description: null,
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("Ś4: oferta bez opisu → ręcznie", o8.manual, true);

/* ============================================================================
 * 8. Ścieżka 3b — bloki TEKSTOWE, wyłącznie na zapisanej pozycji
 * ==========================================================================*/

const fpB = cb.sectionFingerprint(builtB);
const textEdited = section(
  text("<p><b>Przed świętami doręczamy paczki zamówione do czwartku!</b></p>"),
);

const t1 = loc.locateBlockSection({
  description: desc(textEdited, ...base.sections),
  expectedFingerprint: fpB,
  recordedIndex: 0,
  contentHtml: BLOCK_B.contentHtml,
});
check("Ś3b: drobna korekta rozpoznana", t1.strategy, "text-similar");
check("Ś3b: właściwy indeks", t1.index, 0);
check("Ś3b: bez ręcznej decyzji", t1.manual, false);
checkTrue("Ś3b: podobieństwo powyżej progu", t1.similarity >= 0.9);

const t2 = loc.locateBlockSection({
  description: desc(
    section(text("<p>Zupełnie inny komunikat, przepisany od zera przez sprzedawcę.</p>")),
    ...base.sections,
  ),
  expectedFingerprint: fpB,
  recordedIndex: 0,
  contentHtml: BLOCK_B.contentHtml,
});
check("Ś3b: przepisany tekst NIE jest wycinany", t2.index, -1);
check("Ś3b: …trafia do ręcznej decyzji", t2.manual, true);

const t3 = loc.locateBlockSection({
  description: desc(section(text("<p>X</p>")), textEdited, ...base.sections),
  expectedFingerprint: fpB,
  recordedIndex: 0,
  contentHtml: BLOCK_B.contentHtml,
});
check(
  "Ś3b: podredagowany blok PRZESUNIĘTY nie jest łapany (kotwica to pozycja)",
  t3.index,
  -1,
);
check("Ś3b: …i wymaga ręcznej decyzji", t3.manual, true);

const t4 = loc.locateBlockSection({
  description: desc(section(image(OTHER_IMG), text("<p>Przed świętami doręczamy paczki zamówione do czwartku.</p>")), ...base.sections),
  expectedFingerprint: fpB,
  recordedIndex: 0,
  contentHtml: BLOCK_B.contentHtml,
});
check("Ś3b: sekcja ze zdjęciem nie jest blokiem tekstowym", t4.index, -1);

/* --- Blok ZE ZDJĘCIEM nie korzysta z kotwicy tekstowej --- */
const t5 = loc.locateBlockSection({
  description: desc(section(text("<p>Pakujemy ekologicznie.</p>")), ...base.sections),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
  contentHtml: BLOCK_A.contentHtml,
});
check("blok ze zdjęciem: brak zdjęcia w opisie → ręcznie, mimo zgodnego tekstu", t5.manual, true);

/* ============================================================================
 * 9. Blok jako JEDYNA sekcja opisu — Allegro nie przyjmuje pustego opisu
 * ==========================================================================*/

const only = loc.locateBlockSection({
  description: desc(builtA),
  expectedFingerprint: fpA,
  recordedIndex: 0,
  imageUrl: IMG,
});
check("jedyna sekcja: NIE wycinamy", only.index, -1);
check("jedyna sekcja: ręczna decyzja", only.manual, true);
checkTrue("jedyna sekcja: raport wyjaśnia powód", /pustego opisu/i.test(only.note));

/* ============================================================================
 * 10. Podobieństwo tekstu
 * ==========================================================================*/

check("identyczne teksty → 1", loc.textSimilarity("abc", "abc"), 1);
check("oba puste → 1", loc.textSimilarity("", ""), 1);
checkTrue(
  "różnice w białych znakach nie obniżają podobieństwa",
  loc.textSimilarity("a  b\nc", "a b c") === 1,
);
checkTrue(
  "wielkość liter nie obniża podobieństwa przy porównaniu",
  loc.textSimilarity("Abc", "abc") === 1,
);
checkTrue(
  "przestawione zdanie to ZMIANA (inaczej niż przy tytułach ofert)",
  loc.textSimilarity(
    "kot siedzi na macie w kuchni",
    "w kuchni na macie siedzi kot",
  ) < 0.9,
);
checkTrue(
  "zupełnie inny tekst → niskie podobieństwo",
  loc.textSimilarity("Pakujemy ekologicznie", "Zwrot w 30 dni") < 0.5,
);

/* ============================================================================
 * 11. Idempotencja i rozmiar opisu
 * ==========================================================================*/

check(
  "fingerprint jest stabilny między wywołaniami",
  cb.sectionFingerprint(cb.buildBlockSection(BLOCK_A)),
  cb.sectionFingerprint(cb.buildBlockSection(BLOCK_A)),
);
check(
  "dwukrotne zbudowanie bloku daje identyczną sekcję",
  cb.buildBlockSection(BLOCK_A),
  cb.buildBlockSection(BLOCK_A),
);
check(
  "opis w normie nie generuje ostrzeżeń o rozmiarze",
  cb.describeDescriptionSize(base),
  [],
);
checkTrue(
  "opis powyżej progu sekcji ostrzega",
  cb.describeDescriptionSize(
    desc(...Array.from({ length: cb.SECTION_COUNT_WARN + 1 }, () => section(text("<p>A</p>")))),
  ).length > 0,
);

/* ============================================================================
 * 12. PEŁNY CYKL ŻYCIA — dodanie → cudza edycja opisu → wycofanie
 *
 * To jest kryterium akceptacji nr 3 i 4 zadania i najważniejsza rzecz w całym
 * module: po wycofaniu bloku pozostała treść opisu musi być IDENTYCZNA z tym,
 * co zostawił w nim człowiek — także w ofertach edytowanych po dodaniu bloku.
 * Każdy scenariusz kończy się porównaniem CAŁEGO opisu, nie samej liczby sekcji.
 * ==========================================================================*/

/** Symuluje jeden przebieg: wstaw blok → (cudza edycja) → znajdź → wytnij. */
function lifecycle(sellerDescription, block, position, editByHuman) {
  const built = cb.buildBlockSection(block);
  const fingerprint = cb.sectionFingerprint(built);
  const applied = cb.insertBlockSection(sellerDescription, built, position);

  // Ewidencja zapisuje kotwice W CHWILI ZASTOSOWANIA.
  const record = {
    sectionIndex: applied.sectionIndex,
    sectionFingerprint: fingerprint,
    anchorImageUrl: cb.blockNeedsImage(block.type) ? block.imageUrl : undefined,
    anchorText: cb.blockNeedsImage(block.type)
      ? undefined
      : built.items.find((i) => i.type === "TEXT")?.content,
  };

  const live = editByHuman ? editByHuman(applied.description) : applied.description;

  const found = loc.locateBlockSection({
    description: live,
    expectedFingerprint: record.sectionFingerprint,
    recordedIndex: record.sectionIndex,
    imageUrl: record.anchorImageUrl,
    contentHtml: record.anchorText,
  });

  if (found.manual || found.index < 0) {
    return { found, live, removed: null, gate: null };
  }
  const removed = cb.removeSectionAt(live, found.index);
  const gate = cb.verifyOnlyChange(live, removed, {
    kind: "remove",
    index: found.index,
  });
  return { found, live, removed, gate };
}

const sellerBase = desc(
  section(text("<h1>Perfumy Primavera</h1>")),
  section(image(OTHER_IMG), text("<p>Opis produktu od sprzedawcy.</p>")),
  section(text("<ul><li>Pojemność 100 ml</li><li>Zapach kwiatowy</li></ul>")),
);

/* --- Scenariusz 1: blok na KOŃCU, opis nietknięty --- */
let s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", null);
check("C1: rozpoznany po fingerprincie", s.found.strategy, "fingerprint");
check("C1: bramka przepuszcza wycięcie", s.gate, null);
check("C1: opis wraca DOKŁADNIE do stanu sprzed dodania", s.removed, sellerBase);

/* --- Scenariusz 2: sprzedawca DOPISAŁ sekcję NAD blokiem (blok się przesunął) --- */
s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", (d) =>
  desc(section(text("<p>PROMOCJA do końca miesiąca!</p>")), ...d.sections),
);
check("C2: przesunięty blok nadal rozpoznany", s.found.strategy, "fingerprint");
check("C2: bramka przepuszcza", s.gate, null);
check(
  "C2: zostaje opis sprzedawcy WRAZ z jego nową sekcją",
  s.removed,
  desc(section(text("<p>PROMOCJA do końca miesiąca!</p>")), ...sellerBase.sections),
);

/* --- Scenariusz 3: sprzedawca PRZEPISAŁ własną sekcję po dodaniu bloku --- */
const rewritten = desc(
  section(text("<h1>Perfumy Primavera — NOWA EDYCJA</h1>")),
  section(image(OTHER_IMG), text("<p>Zupełnie nowy opis produktu.</p>")),
  section(text("<ul><li>Pojemność 100 ml</li></ul>")),
);
s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", (d) =>
  desc(...rewritten.sections, d.sections[d.sections.length - 1]),
);
check("C3: blok rozpoznany mimo przepisanego opisu", s.found.strategy, "fingerprint");
check(
  "C3: 🔴 CUDZE ZMIANY PRZETRWAŁY wycofanie bloku",
  s.removed,
  rewritten,
);

/* --- Scenariusz 4: sprzedawca podredagował TREŚĆ BLOKU (kotwica: zdjęcie) --- */
s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", (d) => {
  const sections = [...d.sections];
  sections[sections.length - 1] = section(
    image(IMG),
    text("<h2>Pakujemy ekologicznie.</h2><p>Kartonik z makulatury — bez folii.</p>"),
  );
  return desc(...sections);
});
check("C4: rozpoznany po zdjęciu bloku", s.found.strategy, "image-anchor");
check("C4: opis sprzedawcy nietknięty", s.removed, sellerBase);

/* --- Scenariusz 5: blok TEKSTOWY na GÓRZE, drobna korekta treści --- */
s = lifecycle(sellerBase, BLOCK_B, "TOP", (d) => {
  const sections = [...d.sections];
  sections[0] = section(
    text("<p><b>Przed świętami doręczamy paczki zamówione do czwartku!</b></p>"),
  );
  return desc(...sections);
});
check("C5: rozpoznany po podobieństwie tekstu", s.found.strategy, "text-similar");
check("C5: opis sprzedawcy nietknięty", s.removed, sellerBase);

/* --- Scenariusz 6: ktoś skasował blok ręcznie → ORPHANED, opis NIETKNIĘTY --- */
s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", () => sellerBase);
check("C6: nie znaleziono", s.found.strategy, "none");
check("C6: wymaga ręcznej decyzji", s.found.manual, true);
check("C6: 🔴 NIC nie zostało wycięte", s.removed, null);

/* --- Scenariusz 7: sekcja bloku wchłonęła treść sprzedawcy → ręcznie --- */
s = lifecycle(sellerBase, BLOCK_A, "BOTTOM", (d) => {
  const sections = [...d.sections];
  sections[sections.length - 1] = section(
    image(IMG),
    text("<h2>Pakujemy ekologicznie.</h2>"),
    text("<p>Wysyłka w 24h — dopisek sprzedawcy.</p>"),
  );
  return desc(...sections);
});
check("C7: rozrośnięta sekcja NIE jest wycinana", s.removed, null);
check("C7: trafia do ręcznej decyzji", s.found.manual, true);

/* --- Scenariusz 8: IDEMPOTENCJA — drugie wstawienie jest wykrywalne --- */
const once = cb.insertBlockSection(sellerBase, cb.buildBlockSection(BLOCK_A), "BOTTOM");
const fpBlockA = cb.sectionFingerprint(cb.buildBlockSection(BLOCK_A));
check(
  "C8: po wstawieniu w opisie jest DOKŁADNIE jedna sekcja bloku",
  cb.fingerprintAll(once.description).filter((f) => f === fpBlockA).length,
  1,
);
check(
  "C8: przed wstawieniem nie ma jej wcale (podstawa pominięcia przy powtórce)",
  cb.fingerprintAll(sellerBase).filter((f) => f === fpBlockA).length,
  0,
);

/* --- Scenariusz 9: blok na GÓRZE i na DOLE to różne pozycje, ta sama treść --- */
const atTop = cb.insertBlockSection(sellerBase, cb.buildBlockSection(BLOCK_A), "TOP");
const atBottom = cb.insertBlockSection(sellerBase, cb.buildBlockSection(BLOCK_A), "BOTTOM");
check("C9: TOP wstawia na 0", atTop.sectionIndex, 0);
check("C9: BOTTOM wstawia na koniec", atBottom.sectionIndex, sellerBase.sections.length);
check(
  "C9: obie wersje wracają do tego samego opisu",
  cb.removeSectionAt(atTop.description, 0),
  cb.removeSectionAt(atBottom.description, atBottom.sectionIndex),
);

/* ============================================================================
 * D-12. AKTUALIZACJA BLOKU — podmiana DOKŁADNIE jednej sekcji (`replace`)
 * ==========================================================================*/
{
  const withA = bottom.description; // [sprzedawca 1, sprzedawca 2, blok A]
  const idx = withA.sections.length - 1;
  const fpB = cb.sectionFingerprint(builtB);
  const replaced = cb.replaceSectionAt(withA, idx, builtB);
  check("D12: podmiana zachowuje liczbę sekcji", replaced.sections.length, withA.sections.length);
  check("D12: pozostałe sekcje to TE SAME obiekty", replaced.sections[0] === withA.sections[0], true);
  check("D12: wejście nietknięte", cb.sectionFingerprint(withA.sections[idx]), fpA);
  check(
    "D12: poprawna podmiana przechodzi bramkę",
    cb.verifyOnlyChange(withA, replaced, { kind: "replace", index: idx, fingerprint: fpB }),
    null,
  );
  checkTrue(
    "D12: podmiana + zmiana cudzej sekcji ODRZUCONA",
    cb.verifyOnlyChange(
      withA,
      desc(section(text("<p>INNE</p>")), withA.sections[1], builtB),
      { kind: "replace", index: idx, fingerprint: fpB },
    ) !== null,
  );
  checkTrue(
    "D12: na wskazanej pozycji nie nowa wersja → ODRZUCONE",
    cb.verifyOnlyChange(withA, withA, { kind: "replace", index: idx, fingerprint: fpB }) !== null,
  );
  checkTrue(
    "D12: inna liczba sekcji → ODRZUCONE",
    cb.verifyOnlyChange(withA, desc(...withA.sections, builtB), { kind: "replace", index: idx, fingerprint: fpB }) !== null,
  );
  checkTrue(
    "D12: indeks poza opisem → ODRZUCONE",
    cb.verifyOnlyChange(withA, replaced, { kind: "replace", index: 9, fingerprint: fpB }) !== null,
  );
  check("D12: indeks poza opisem w replaceSectionAt nic nie zmienia", cb.replaceSectionAt(withA, 9, builtB).sections.length, withA.sections.length);
}

/* ---------- Podsumowanie ---------- */
console.log(`\nZaliczone: ${pass}`);
if (failures.length > 0) {
  console.log(`NIEZALICZONE: ${failures.length}\n`);
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log("Wszystkie testy przeszły.\n");
