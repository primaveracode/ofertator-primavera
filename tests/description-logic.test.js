/* Testy logiki edycji opisów — uruchamiane na skompilowanym wyjściu tsc. */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

// tsc nie przepisuje aliasów „@/…" w emitowanym JS — mapujemy je tutaj.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const html = require(path.join(OUT, "allegro-description-html.js"));
const edit = require(path.join(OUT, "description-edit.js"));
const diff = require(path.join(OUT, "description-diff.js"));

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

// ---------- 1. Normalizacja HTML ----------
const n = (s) => html.normalizeDescriptionHtml(s).html;

check("strong -> b", n("<p>Ala <strong>ma</strong> kota</p>"), "<p>Ala <b>ma</b> kota</p>");
check("div -> p", n('<div style="color:red">Tekst</div>'), "<p>Tekst</p>");
check("goły tekst -> p", n("Sam tekst"), "<p>Sam tekst</p>");
check("h3 -> h2", n("<h3>Nagłówek</h3>"), "<h2>Nagłówek</h2>");
check("h1 zostaje", n("<h1>Perfumy Dior</h1>"), "<h1>Perfumy Dior</h1>");
check(
  "lista bez zmian",
  n("<ul><li>Pierwszy</li><li>Drugi</li></ul>"),
  "<ul><li>Pierwszy</li><li>Drugi</li></ul>",
);
check("em usunięty, tekst zostaje", n("<p>Ala <em>ma</em> kota</p>"), "<p>Ala ma kota</p>");
check("link rozpakowany", n('<p>Zobacz <a href="http://x.pl">tutaj</a></p>'), "<p>Zobacz tutaj</p>");
check("img wyrzucony", n('<p>A<img src="http://x/y.jpg">B</p>'), "<p>AB</p>");
check("script wyrzucony z treścią", n("<p>A</p><script>alert(1)</script><p>B</p>"), "<p>A</p><p>B</p>");
check("atrybuty zdjęte", n('<p class="x" id="y">Tekst</p>'), "<p>Tekst</p>");
check("br zachowany", n("<p>A<br>B</p>"), "<p>A<br>B</p>");
check("br na brzegach obcięty", n("<p><br>A<br></p>"), "<p>A</p>");
check("pusty akapit usunięty", n("<p></p><p>Treść</p>"), "<p>Treść</p>");
check("białe znaki między blokami", n("<p>A</p>\n\n   <p>B</p>"), "<p>A</p><p>B</p>");
check("li bez listy -> ul", n("<li>Punkt</li>"), "<ul><li>Punkt</li></ul>");
check("tabela na tekst", n("<table><tr><td>A</td><td>B</td></tr></table>"), "<p>A B</p>");
check("span rozpakowany", n('<p><span style="a">X</span>Y</p>'), "<p>XY</p>");
check("zagnieżdżony blok rozbity", n("<div><p>A</p><p>B</p></div>"), "<p>A</p><p>B</p>");
check("encje zachowane", n("<p>Cena 10 &amp; 20</p>"), "<p>Cena 10 &amp; 20</p>");
check("samotny ampersand escapowany", n("<p>A & B</p>"), "<p>A &amp; B</p>");
check("nagłówek z pogrubieniem", n("<h2>A <b>B</b></h2>"), "<h2>A <b>B</b></h2>");
check("pusty wynik dla samych śmieci", n('<img src="x">'), "");

checkTrue(
  "notes wspominają o strong",
  html.normalizeDescriptionHtml("<strong>x</strong>").notes.some((x) => x.includes("strong")),
);

// ---------- 2. Walidacja ----------
const v = (s) => html.validateDescriptionHtml(s);
check("poprawny HTML przechodzi", v("<h1>A</h1><p>B <b>C</b><br>D</p><ul><li>E</li></ul>"), []);
checkTrue("strong odrzucony", v("<p><strong>x</strong></p>").length > 0);
checkTrue("div odrzucony", v("<div>x</div>").length > 0);
checkTrue("atrybut odrzucony", v('<p style="color:red">x</p>').length > 0);
checkTrue("tekst poza blokiem odrzucony", v("Sam tekst").length > 0);
checkTrue("li poza listą odrzucone", v("<li>x</li>").length > 0);
checkTrue("tekst w ul odrzucony", v("<ul>tekst<li>x</li></ul>").length > 0);
checkTrue("niedomknięty tag odrzucony", v("<p>x").length > 0);
checkTrue("blok w bloku odrzucony", v("<p><p>x</p></p>").length > 0);
checkTrue("obraz w treści odrzucony", v('<p><img src="x"></p>').length > 0);
checkTrue("pusta treść odrzucona", v("   ").length > 0);
checkTrue(
  "zdanie ze słowem style nie jest błędem",
  v("<p>Ten zapach ma styl i style = klasa</p>").length === 0,
  JSON.stringify(v("<p>Ten zapach ma styl i style = klasa</p>")),
);

// ---------- 3. HTML -> tekst ----------
check(
  "tekst z HTML",
  html.descriptionHtmlToText("<h1>Tytuł</h1><p>Ala <b>ma</b> kota</p><ul><li>A</li><li>B</li></ul>"),
  "Tytuł\nAla ma kota\nA\nB",
);
check("encje dekodowane", html.descriptionHtmlToText("<p>10&nbsp;ml &amp; wi&oacute;cej</p>"), "10 ml & wiócej");

// ---------- 4. Edycja bez API + ochrona wariantów ----------
const PROT = {
  freezeHeadings: true,
  freezeOfferName: true,
  freezeColorWords: true,
  frozenPhrases: [],
  frozenRegexes: [],
  verifyAfterEdit: true,
};

const descA = {
  sections: [
    { items: [{ type: "TEXT", content: "<h1>Perfumy Dior Sauvage 100ml</h1>" }] },
    { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/original/1111/aaa" }] },
    {
      items: [
        {
          type: "TEXT",
          content:
            "<p>Wysyłka w 48h. Kolor czarny pasuje do Dior Sauvage.</p><ul><li>Wysyłka w 48h</li><li>Gwarancja</li></ul>",
        },
      ],
    },
  ],
};

// 4a. Zwykła zamiana działa.
{
  const out = edit.applyDescriptionOperations({
    description: descA,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [{ type: "replace", find: "Wysyłka w 48h", replaceWith: "Wysyłka w 24h" }],
    protection: PROT,
  });
  const text = edit.descriptionToPlainText(out.description);
  checkTrue("zamiana 48h -> 24h", text.includes("Wysyłka w 24h") && !text.includes("48h"), text);
  check("liczba podmian", out.replacements, 2);
  check(
    "obrazy nietknięte",
    out.description.sections[1].items[0],
    { type: "IMAGE", url: "https://a.allegroimg.com/original/1111/aaa" },
  );
  check("liczba sekcji bez zmian", out.description.sections.length, 3);
}

// 4b. Ochrona: nie da się nadpisać nazwy produktu ani koloru.
{
  const out = edit.applyDescriptionOperations({
    description: descA,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [
      { type: "replace", find: "Dior Sauvage", replaceWith: "INNA MARKA" },
      { type: "replace", find: "czarny", replaceWith: "biały" },
    ],
    protection: PROT,
  });
  const text = edit.descriptionToPlainText(out.description);
  checkTrue("nazwa produktu chroniona", text.includes("Dior Sauvage") && !text.includes("INNA MARKA"), text);
  checkTrue("kolor chroniony", text.includes("czarny") && !text.includes("biały"), text);
  checkTrue(
    "ostrzeżenie tłumaczy kolizję z ochroną",
    out.warnings.some((w) => w.includes("chronionym fragmentem")),
    JSON.stringify(out.warnings),
  );
  check("brak utraconych fraz", edit.findLostPhrases(descA, out.description, out.protectedPhrases), []);
}

// 4c. Ochrona nagłówka: zamiana nie wchodzi do <h1>.
{
  const desc = {
    sections: [
      { items: [{ type: "TEXT", content: "<h1>Zestaw premium</h1><p>Zestaw premium w promocji</p>" }] },
    ],
  };
  const out = edit.applyDescriptionOperations({
    description: desc,
    offerName: "Bez powiązania",
    operations: [{ type: "replace", find: "Zestaw premium", replaceWith: "Zestaw" }],
    protection: PROT,
  });
  const content = out.description.sections[0].items[0].content;
  checkTrue(
    "nagłówek nietknięty, akapit zmieniony",
    content.includes("<h1>Zestaw premium</h1>") && content.includes("<p>Zestaw w promocji</p>"),
    content,
  );
}

// 4d. Zamiana nie psuje znaczników HTML (szukanie „p" nie rusza <p>).
{
  const desc = { sections: [{ items: [{ type: "TEXT", content: "<p>papryka i pieprz</p>" }] }] };
  const out = edit.applyDescriptionOperations({
    description: desc,
    offerName: "",
    operations: [{ type: "replace", find: "p", replaceWith: "X" }],
    protection: { ...PROT, freezeColorWords: false },
  });
  check(
    "znaczniki nietknięte przy zamianie liter",
    out.description.sections[0].items[0].content,
    "<p>XaXryka i XieXrz</p>",
  );
}

// 4e. Dodanie sekcji na końcu i na początku.
{
  const out = edit.applyDescriptionOperations({
    description: descA,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [{ type: "addSection", html: "<h2>Wysyłka</h2><p>Pakujemy tego samego dnia.</p>", position: "end" }],
    protection: PROT,
  });
  check("dodano sekcję na końcu", out.description.sections.length, 4);
  check(
    "treść nowej sekcji znormalizowana",
    out.description.sections[3].items[0].content,
    "<h2>Wysyłka</h2><p>Pakujemy tego samego dnia.</p>",
  );
}

// 4f. Podmiana sekcji po frazie.
{
  const out = edit.applyDescriptionOperations({
    description: descA,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [
      { type: "replaceSection", matchPhrase: "Gwarancja", html: "<p>Nowa treść sekcji.</p>" },
    ],
    protection: PROT,
  });
  check("podmieniono właściwą sekcję", out.description.sections[2].items[0].content, "<p>Nowa treść sekcji.</p>");
  check("nagłówek oferty nietknięty", out.description.sections[0].items[0].content, "<h1>Perfumy Dior Sauvage 100ml</h1>");
  check("obraz nietknięty", out.description.sections[1].items[0].type, "IMAGE");
}

// 4g. Szablon z placeholderami zachowuje warianty i obrazy.
{
  const out = edit.applyDescriptionOperations({
    description: descA,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [
      { type: "template", html: "<h1>{{naglowek}}</h1><p>Kolor: {{kolor}}. Wspólny opis dla wszystkich wariantów.</p>" },
    ],
    protection: PROT,
  });
  const text = edit.descriptionToPlainText(out.description);
  checkTrue("szablon zachował nagłówek warianta", text.includes("Perfumy Dior Sauvage 100ml"), text);
  checkTrue("szablon wstawił kolor warianta", text.includes("Kolor: czarny"), text);
  check(
    "szablon zachował obraz",
    edit.descriptionToPlainText(out.description) && out.description.sections.some((s) => s.items.some((i) => i.type === "IMAGE")),
    true,
  );
}

// 4h. Fraza zamrożona przez użytkownika.
{
  const desc = { sections: [{ items: [{ type: "TEXT", content: "<p>Eau de Parfum 50 ml, wysyłka gratis</p>" }] }] };
  const out = edit.applyDescriptionOperations({
    description: desc,
    offerName: "",
    operations: [{ type: "replace", find: "Parfum", replaceWith: "Toilette" }],
    protection: { ...PROT, frozenPhrases: ["Eau de Parfum"] },
  });
  checkTrue(
    "własna fraza zamrożona",
    out.description.sections[0].items[0].content.includes("Eau de Parfum"),
    out.description.sections[0].items[0].content,
  );
}

// 4i. Wykrywanie utraty chronionej frazy (symulacja wyniku modelu).
{
  const before = { sections: [{ items: [{ type: "TEXT", content: "<p>Dior Sauvage w kolorze czarnym</p>" }] }] };
  const after = { sections: [{ items: [{ type: "TEXT", content: "<p>Zapach uniwersalny</p>" }] }] };
  const phrases = edit.collectProtectedPhrases(before, "Dior Sauvage", PROT);
  const lost = edit.findLostPhrases(before, after, phrases);
  checkTrue("utrata chronionej frazy wykryta", lost.length > 0, JSON.stringify({ phrases, lost }));
}

// ---------- 5. Diff ----------
{
  const before = descA;
  const after = JSON.parse(JSON.stringify(descA));
  after.sections[2].items[0].content = "<p>Wysyłka w 24h.</p>";
  const diffs = diff.diffDescriptions(before, after);
  const modified = diffs.filter((d) => d.kind === "modified");
  check("jedna zmiana w diffie", modified.length, 1);
  check("diff wskazuje sekcję 3", modified[0].sectionIndex, 2);
  checkTrue("diff wykrywa zmiany", diff.hasChanges(diffs));
  checkTrue("brak zmian gdy identyczne", !diff.hasChanges(diff.diffDescriptions(before, before)));

  const words = diff.diffWords("<p>Wysyłka w 48h</p>", "<p>Wysyłka w 24h</p>");
  checkTrue(
    "diff słów oznacza usunięte i dodane",
    words.some((w) => w.kind === "del" && w.value.includes("48h")) &&
      words.some((w) => w.kind === "add" && w.value.includes("24h")),
    JSON.stringify(words),
  );
}

// ---------- 6. Szablon wizualny (układ + zdjęcia oferty) ----------
const tpl = require(path.join(OUT, "description-template.js"));

const imagesOf = (d) =>
  d.sections.flatMap((s) => s.items.filter((i) => i.type === "IMAGE").map((i) => i.url));

// Oferta: 3 zdjęcia rozsiane po opisie.
const descImgs = {
  sections: [
    { items: [{ type: "TEXT", content: "<h1>Perfumy Dior Sauvage 100ml</h1>" }] },
    { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/1" }] },
    { items: [{ type: "TEXT", content: "<p>Kolor czarny, wysyłka 48h</p>" }] },
    { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/2" }] },
    { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/3" }] },
  ],
};

// 6a. Szablon z 2 miejscami na zdjęcia — trzecie musi zostać dopisane, nie zgubione.
{
  const template = {
    sections: [
      { key: "a", layout: "TEXT", texts: ["<h1>{{nazwa}}</h1>"] },
      { key: "b", layout: "IMAGE_TEXT", texts: ["<p>Opis wspólny</p>"] },
      { key: "c", layout: "TEXT_IMAGE", texts: ["<p>Kolor: {{kolor}}</p>"] },
    ],
  };
  const out = tpl.applyLayoutTemplate(descImgs, template, (h) =>
    edit.fillPlaceholders(h, descImgs, "Perfumy Dior Sauvage 100ml"),
  );
  check("szablon: zdjęcia bez zmian (ta sama lista i kolejność)", imagesOf(out.description), imagesOf(descImgs));
  check("szablon: 2 zdjęcia w slotach", out.imagesPlaced, 2);
  check("szablon: 1 zdjęcie dopisane na końcu", out.imagesAppended, 1);
  check("szablon: brak pustych slotów", out.emptySlots, 0);
  checkTrue(
    "szablon: ostrzega o dopisanym zdjęciu",
    out.warnings.some((w) => w.includes("na końcu")),
    JSON.stringify(out.warnings),
  );
  const text = edit.descriptionToPlainText(out.description);
  checkTrue("szablon: {{nazwa}} rozwinięte", text.includes("Perfumy Dior Sauvage 100ml"), text);
  checkTrue("szablon: {{kolor}} rozwinięte", text.includes("Kolor: czarny"), text);
  checkTrue("szablon: stary tekst zniknął", !text.includes("wysyłka 48h"), text);
  check(
    "szablon: układ zdjęcie+tekst w jednej sekcji",
    out.description.sections[1].items.map((i) => i.type),
    ["IMAGE", "TEXT"],
  );
  check(
    "szablon: układ tekst+zdjęcie zachowuje kolejność",
    out.description.sections[2].items.map((i) => i.type),
    ["TEXT", "IMAGE"],
  );
}

// 6b. Szablon z większą liczbą slotów niż zdjęć — nie wstawia pustych obrazów.
{
  const oneImage = {
    sections: [
      { items: [{ type: "TEXT", content: "<p>Tekst</p>" }] },
      { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/9" }] },
    ],
  };
  const template = {
    sections: [
      { key: "a", layout: "IMAGE_IMAGE", texts: [] },
      { key: "b", layout: "IMAGE_TEXT", texts: ["<p>Opis</p>"] },
    ],
  };
  const out = tpl.applyLayoutTemplate(oneImage, template);
  check("szablon: zdjęcia zachowane przy nadmiarze slotów", imagesOf(out.description), imagesOf(oneImage));
  check("szablon: puste sloty policzone", out.emptySlots, 2);
  checkTrue(
    "szablon: żaden element IMAGE bez adresu",
    out.description.sections.every((s) => s.items.every((i) => i.type !== "IMAGE" || Boolean(i.url))),
  );
}

// 6c. Slots i walidacja.
check("slots dla zdjęcie+tekst", tpl.layoutSlots("IMAGE_TEXT"), ["image", "text"]);
check("slots dla dwóch zdjęć", tpl.layoutSlots("IMAGE_IMAGE"), ["image", "image"]);
check("liczba slotów tekstowych", tpl.textSlotCount("IMAGE_IMAGE"), 0);
check(
  "liczba miejsc na zdjęcia w szablonie",
  tpl.countImageSlots({
    sections: [
      { key: "a", layout: "IMAGE_IMAGE", texts: [] },
      { key: "b", layout: "IMAGE_TEXT", texts: [""] },
    ],
  }),
  3,
);
check("resizeTexts dopina brakujące pola", tpl.resizeTexts([], "TEXT"), [""]);
check("resizeTexts nie gubi tekstu", tpl.resizeTexts(["a"], "IMAGE_TEXT"), ["a"]);
// Przełączenie układu na taki bez tekstu i powrót nie może skasować treści.
check(
  "resizeTexts parkuje tekst przy układzie bez tekstu",
  tpl.resizeTexts(tpl.resizeTexts(["moja treść"], "IMAGE_IMAGE"), "IMAGE_TEXT"),
  ["moja treść"],
);
// Nadwyżkowe pola nie mogą wyciekać do gotowego opisu.
{
  const parked = tpl.applyLayoutTemplate(
    { sections: [{ items: [{ type: "IMAGE", url: "https://a.allegroimg.com/x" }] }] },
    { sections: [{ key: "a", layout: "IMAGE", texts: ["zaparkowany tekst"] }] },
  );
  check(
    "zaparkowany tekst nie trafia do opisu",
    parked.description.sections.flatMap((s) => s.items.map((i) => i.type)),
    ["IMAGE"],
  );
  checkTrue(
    "walidacja nie uznaje zaparkowanego tekstu za treść szablonu",
    tpl.validateTemplate({
      sections: [{ key: "a", layout: "IMAGE", texts: ["zaparkowany tekst"] }],
    }).length > 0,
  );
}
checkTrue(
  "walidacja: pusty szablon odrzucony",
  tpl.validateTemplate({ sections: [] }).length > 0,
);
checkTrue(
  "walidacja: szablon bez tekstu odrzucony",
  tpl.validateTemplate({ sections: [{ key: "a", layout: "IMAGE", texts: [] }] }).length > 0,
);
check(
  "walidacja: poprawny szablon przechodzi",
  tpl.validateTemplate({
    sections: [{ key: "a", layout: "IMAGE_TEXT", texts: ["<p>Treść</p>"] }],
  }),
  [],
);

// 6d. Operacja layoutTemplate przez silnik edycji (ścieżka, którą idzie API).
{
  const out = edit.applyDescriptionOperations({
    description: descImgs,
    offerName: "Perfumy Dior Sauvage 100ml",
    operations: [
      {
        type: "layoutTemplate",
        template: {
          sections: [
            { key: "a", layout: "TEXT", texts: ["<h1>{{nazwa}}</h1>"] },
            { key: "b", layout: "IMAGE_TEXT", texts: ["<p>Kolor: {{kolor}}</p>"] },
          ],
        },
      },
    ],
    protection: PROT,
  });
  check("layoutTemplate: zdjęcia nietknięte", imagesOf(out.description), imagesOf(descImgs));
  const lost = edit.findLostPhrases(descImgs, out.description, out.protectedPhrases);
  check("layoutTemplate: nazwa i kolor przetrwały", lost, []);
}

// ---------- 7. Wklejanie ID z Excela ----------
const parse = require(path.join(OUT, "parse-offer-ids.js"));
const NBSP = String.fromCharCode(0x00a0);

const paste = (t) => parse.extractIdsFromPastedText(t);

check("kolumna z Excela (jedno ID w linii)", paste("14587412589\n14587412590").ids, [
  "14587412589",
  "14587412590",
]);
check(
  "nagłówek kolumny pomijany",
  paste("ID oferty\n14587412589").ids,
  ["14587412589"],
);
check("nagłówek policzony jako pominięty", paste("ID oferty\n14587412589").skipped, 1);
check(
  "dwie kolumny (ID + nazwa) rozdzielone tabulatorem",
  paste("14587412589\tLATTAFA Yara Moi 20ml\n14587412590\tDior Sauvage").ids,
  ["14587412589", "14587412590"],
);
check(
  "separator tysięcy zwykłą spacją",
  paste("14 587 412 589").ids,
  ["14587412589"],
);
check(
  "separator tysięcy twardą spacją (Excel)",
  paste(`14${NBSP}587${NBSP}412${NBSP}589`).ids,
  ["14587412589"],
);
check("separator tysięcy przecinkiem", paste("14,587,412,589").ids, ["14587412589"]);
check("separator tysięcy kropką", paste("14.587.412.589").ids, ["14587412589"]);
check(
  "kilka ID w jednej linii po przecinku",
  paste("14587412589, 14587412590").ids,
  ["14587412589", "14587412590"],
);
check(
  "cudzysłowy z CSV zdejmowane",
  paste('"14587412589"\n"14587412590"').ids,
  ["14587412589", "14587412590"],
);
check(
  "adres oferty — ID z końca URL-a",
  paste("https://allegro.pl/oferta/lattafa-yara-moi-olejek-14587412589").ids,
  ["14587412589"],
);
check(
  "adres z parametrem",
  paste("https://allegro.pl/oferta/perfumy-14587412589?bi_s=ads").ids,
  ["14587412589"],
);
check("duplikaty usuwane", paste("14587412589\n14587412589").ids, ["14587412589"]);
check("krótkie liczby (cena) pomijane", paste("199\n49,99").ids, []);
checkTrue(
  "krótkie liczby policzone jako pominięte",
  paste("199\n249").skipped >= 2,
  JSON.stringify(paste("199\n249")),
);
check(
  "zapis wykładniczy NIE jest odtwarzany",
  paste("1,23457E+10").ids,
  [],
);
check("zapis wykładniczy jest raportowany", paste("1,23457E+10").scientific, 1);
check("pusty schowek", paste("").ids, []);
check(
  "mieszanka: nagłówek, ID, URL, śmieć",
  paste(
    "ID oferty\tNazwa\n14587412589\tYara\nhttps://allegro.pl/oferta/x-14587412590\nrazem: 2",
  ).ids,
  ["14587412589", "14587412590"],
);
// Kolejność wklejenia musi być zachowana — użytkownik porównuje z arkuszem.
check(
  "kolejność zachowana",
  paste("14587412592\n14587412589\n14587412590").ids,
  ["14587412592", "14587412589", "14587412590"],
);
// appendIds nie może gubić ani dublować przy dokładaniu kolejnej wklejki.
check(
  "appendIds dokłada bez duplikatów",
  parse.appendIds("14587412589", ["14587412589", "14587412590"]),
  "14587412589\n14587412590",
);


// ---------- 8. Import „ID oferty + tytuł" z pliku (lib/parse-offer-titles.ts) ----------
// Import opiera się na NAGŁÓWKU, bo para ID+tytuł wymaga wiedzy, która kolumna
// jest którą. Zgadywanie po kształcie mogłoby przypisać tytuł do złej oferty.
const titles = require(path.join(OUT, "parse-offer-titles.js"));
const pf = (rows) => titles.parseOfferTitleRows(rows);

// --- rozpoznawanie nagłówka ---
check(
  'A: nagłówek „ID oferty" + „Tytuł"',
  pf([
    ["ID oferty", "Tytuł"],
    ["18467972677", "JESSUP zestaw pędzli T292"],
  ]).rows,
  [{ id: "18467972677", title: "JESSUP zestaw pędzli T292" }],
);
check(
  'A: nagłówek „Numer oferty" + „Nazwa"',
  pf([
    ["Numer oferty", "Nazwa"],
    ["18467972783", "SOLVERX krem do twarzy 50ml"],
  ]).rows,
  [{ id: "18467972783", title: "SOLVERX krem do twarzy 50ml" }],
);
check(
  "A: nagłówek bez ogonków i z wielkich liter",
  pf([
    ["ID OFERTY", "TYTUL"],
    ["18467972677", "Test"],
  ]).rows,
  [{ id: "18467972677", title: "Test" }],
);
check(
  "A: kolumny w odwrotnej kolejności",
  pf([
    ["Tytuł", "ID oferty"],
    ["Perfumy Dior 100ml", "14587412592"],
  ]).rows,
  [{ id: "14587412592", title: "Perfumy Dior 100ml" }],
);
check(
  "A: nagłówek w drugim wierszu (nad tabelą wiersz raportu)",
  pf([
    ["Raport ofert 2026-08-27", ""],
    ["ID oferty", "Tytuł"],
    ["18467972677", "Test"],
  ]).rows,
  [{ id: "18467972677", title: "Test" }],
);
check(
  "A: dodatkowe kolumny nie przeszkadzają",
  pf([
    ["Cena", "ID oferty", "Stan", "Tytuł"],
    ["19,99", "18467972677", "5", "Test produktu"],
  ]).rows,
  [{ id: "18467972677", title: "Test produktu" }],
);

// --- ranking nazw: „Nr" jako liczba porządkowa NIE może wygrać z „ID oferty" ---
check(
  'B: „Nr" (porządkowy) przegrywa z „ID oferty"',
  pf([
    ["Nr", "ID oferty", "Tytuł"],
    ["1", "18467972677", "Pierwszy"],
    ["2", "18467972783", "Drugi"],
  ]).rows,
  [
    { id: "18467972677", title: "Pierwszy" },
    { id: "18467972783", title: "Drugi" },
  ],
);
check(
  'B: „Tytuł oferty" wygrywa z „Nazwa"',
  pf([
    ["ID oferty", "Nazwa", "Tytuł oferty"],
    ["18467972677", "marka", "Prawdziwy tytuł"],
  ]).rows,
  [{ id: "18467972677", title: "Prawdziwy tytuł" }],
);

// --- odmowa importu, gdy nagłówka nie ma (wybór użytkownika: tylko nagłówki) ---
checkTrue(
  "C: brak nagłówka = odmowa importu",
  !!pf([
    ["18467972677", "Jakiś tytuł"],
    ["18467972783", "Inny tytuł"],
  ]).error,
);
checkTrue(
  "C: brak kolumny z tytułem = odmowa z konkretnym komunikatem",
  (pf([["ID oferty", "Cena"], ["18467972677", "19,99"]]).error ?? "").includes(
    "tytułem",
  ),
);
checkTrue(
  "C: brak kolumny z ID = odmowa z konkretnym komunikatem",
  (pf([["Tytuł", "Cena"], ["Coś", "19,99"]]).error ?? "").includes("ID oferty"),
);
checkTrue("C: pusty plik = odmowa", !!pf([]).error);

// --- sygnatura/SKU to NIE numer oferty Allegro (external.id) ---
checkTrue(
  'D: „Sygnatura" nie jest brana jako ID oferty',
  !!pf([
    ["Sygnatura", "Tytuł"],
    ["ABC-123", "Produkt"],
  ]).error,
);

// --- zapis wykładniczy Excela: ODRZUCANY, nigdy odtwarzany ---
const sci = pf([
  ["ID oferty", "Tytuł"],
  ["1,23457E+10", "Zepsute ID"],
  ["18467972677", "Dobre ID"],
]);
check("E: wykładnicze ID odrzucone, dobre zostaje", sci.rows, [
  { id: "18467972677", title: "Dobre ID" },
]);
check("E: licznik zapisu wykładniczego", sci.scientific, 1);
checkTrue(
  "E: same wykładnicze ID = odmowa całego importu",
  !!pf([
    ["ID oferty", "Tytuł"],
    ["1,23457E+10", "Zepsute"],
  ]).error,
);

// --- pomijanie wierszy niekompletnych, z raportem ---
const part = pf([
  ["ID oferty", "Tytuł"],
  ["18467972677", "Ma jedno i drugie"],
  ["", "Brak ID"],
  ["18467972783", ""],
  ["", ""],
]);
check("F: tylko kompletny wiersz wchodzi", part.rows, [
  { id: "18467972677", title: "Ma jedno i drugie" },
]);
check("F: pusty wiersz nie jest raportowany jako pominięty", part.skipped.length, 2);
checkTrue(
  "F: powód pominięcia mówi, czego brakuje",
  part.skipped.some((s) => s.reason.includes("ID")) &&
    part.skipped.some((s) => s.reason.includes("tytułu")),
);

// --- duplikaty ID: pierwszy wygrywa, kolejny raportowany ---
const dup = pf([
  ["ID oferty", "Tytuł"],
  ["18467972677", "Pierwszy"],
  ["18467972677", "Powtórka"],
]);
check("G: duplikat ID pominięty", dup.rows, [
  { id: "18467972677", title: "Pierwszy" },
]);
checkTrue(
  "G: duplikat zaraportowany",
  dup.skipped.some((s) => s.reason.includes("powtarza")),
);

// --- ID wyciągane z pełnego adresu oferty (OSTATNI długi ciąg cyfr) ---
check(
  "H: ID z adresu oferty",
  pf([
    ["ID oferty", "Tytuł"],
    ["https://allegro.pl/oferta/perfumy-12345-18467972677", "Z adresu"],
  ]).rows,
  [{ id: "18467972677", title: "Z adresu" }],
);
check(
  "H: separator tysięcy w ID",
  pf([
    ["ID oferty", "Tytuł"],
    ["18 467 972 677", "Ze spacjami"],
  ]).rows,
  [{ id: "18467972677", title: "Ze spacjami" }],
);

// --- rozpoznane kolumny wracają do UI (użytkownik weryfikuje wzrokiem) ---
check(
  "I: raport rozpoznanych kolumn",
  pf([
    ["ID oferty", "Tytuł"],
    ["18467972677", "Test"],
  ]).columns,
  { id: "id oferty", title: "tytul" },
);

// --- konwersja na format wejściowy zakładki ---
check(
  "J: toIdTitleLines daje ID + TAB + tytuł",
  titles.toIdTitleLines([
    { id: "111", title: "Pierwszy" },
    { id: "222", title: "Drugi" },
  ]),
  "111\tPierwszy\n222\tDrugi",
);

// --- tytuł ze zwielokrotnionymi spacjami / złamaniami linii jest czyszczony ---
check(
  "K: białe znaki w tytule normalizowane",
  pf([
    ["ID oferty", "Tytuł"],
    ["18467972677", "  Dużo   spacji \n i nowa linia  "],
  ]).rows,
  [{ id: "18467972677", title: "Dużo spacji i nowa linia" }],
);

// ---------- Parametr temperature a model (config/models.ts) ----------
{
  const models = require(path.join(__dirname, "out", "config", "models.js"));
  const ok = (id) => models.acceptsTemperature(id);
  check("T: Haiku 4.5 (z datą) przyjmuje temperature", ok("claude-haiku-4-5-20251001"), true);
  check("T: Sonnet 4.6 przyjmuje temperature", ok("claude-sonnet-4-6"), true);
  check("T: Sonnet 5 NIE przyjmuje (400)", ok("claude-sonnet-5"), false);
  check("T: Opus 4.8 NIE przyjmuje (400)", ok("claude-opus-4-8"), false);
  check("T: Fable 5 NIE przyjmuje (400)", ok("claude-fable-5"), false);
  check("T: nieznany nowy model — bez temperature (bezpiecznie)", ok("claude-sonnet-6"), false);
  check("T: Haiku 5.5 NIE przyjmuje (400 — dokumentacja 07.10)", ok("claude-haiku-5-5"), false);
  check("T: Sonnet 5.5 NIE przyjmuje (400)", ok("claude-sonnet-5-5"), false);
  check("T: Opus 5.5 NIE przyjmuje (400)", ok("claude-opus-5-5"), false);
  check(
    "T: każdy model opisów z listy albo przyjmuje, albo jest poza białą listą",
    models.DESCRIPTION_MODELS.map((m) => [m.id, ok(m.id)]),
    [
      ["claude-haiku-5-5", false],
      ["claude-haiku-4-5-20251001", true],
      ["claude-sonnet-5-5", false],
      ["claude-sonnet-5", false],
      ["claude-opus-4-8", false],
    ],
  );

  // Myślenie (zmierzone 08.10: Haiku 5.5 bez pola myśli i potrafi wypisać rozumowanie do treści;
  // Sonnet 5.5 odrzuca `disabled`; Opus 5.5 nie da się wyłączyć).
  const th = (id) => models.thinkingParams(id);
  check("M: Haiku 5.5 → thinking disabled", th("claude-haiku-5-5"), { thinking: { type: "disabled" } });
  check("M: Sonnet 5 → thinking disabled", th("claude-sonnet-5"), { thinking: { type: "disabled" } });
  check("M: Sonnet 5.5 → between_tools (disabled to 400)", th("claude-sonnet-5-5"), { thinking: { type: "between_tools" } });
  check("M: Opus 5.5 → najniższy effort", th("claude-opus-5-5"), { output_config: { effort: "low" } });
  check("M: Haiku 4.5 → nic (bez pola nie myśli)", th("claude-haiku-4-5-20251001"), {});
  check("M: Sonnet 4.6 → nic", th("claude-sonnet-4-6"), {});
  check("M: nieznany model → nic (bez ryzyka 400)", th("claude-sonnet-6"), {});
  check("M: Opus 5.5 myśli zawsze (tytuły dostają większy limit)", models.thinkingAlwaysOn("claude-opus-5-5"), true);
  check("M: Haiku 5.5 nie myśli zawsze", models.thinkingAlwaysOn("claude-haiku-5-5"), false);
  check("M: domyślny model opisów to Haiku 5.5", models.DEFAULT_DESCRIPTION_MODEL_ID, "claude-haiku-5-5");
  checkTrue(
    "M: każdy model z list jest na białej liście swojej funkcji",
    models.VISION_MODELS.every((m) => models.isAllowedVisionModel(m.id)) &&
      models.DESCRIPTION_MODELS.every((m) => models.isAllowedDescriptionModel(m.id)) &&
      models.STATIC_MODELS.every((m) => models.isAllowedTitleModel(m.id)),
  );
}

// ---------- P3: ochrona kolorów bez fałszywych alarmów, ReDoS, $1 w zamianie ----------
{
  const colors = (t) => edit.detectColorWords(t).map((w) => w.toLowerCase());
  check("kolor: Aqua (INCI) → brak alarmu", colors("Skład: Aqua (INCI), Glycerin"), []);
  check("kolor: białko → brak alarmu", colors("Zawiera białko pszeniczne"), []);
  check("kolor: Rosemary → brak alarmu", colors("Olejek Rosemary Oil"), []);
  check("kolor: Golden → brak alarmu", colors("Golden Hour Glow"), []);
  check("kolor: kremowa konsystencja → brak alarmu", colors("kremowa konsystencja żelu"), []);
  check("kolor: odcień Rose → alarm", colors("odcień Rose"), ["rose"]);
  check("kolor: kolor biały → alarm", colors("kolor biały"), ["biały"]);
  check("kolor: czarna kredka (odmiana PL) → alarm", colors("czarna kredka"), ["czarna"]);
  check("kolor: rdzeń w środku słowa (przeczarny) → brak", colors("przeczarny"), []);

  check("ReDoS: (a+)+ odrzucony", edit.hasNestedQuantifier("(a+)+$"), true);
  check("ReDoS: (\\w+\\s?)* odrzucony", edit.hasNestedQuantifier("(\\w+\\s?)*"), true);
  check("ReDoS: (ab)+ dopuszczony", edit.hasNestedQuantifier("(ab)+"), false);
  check("ReDoS: zwykły wzorzec dopuszczony", edit.hasNestedQuantifier("Wysyłka w \\d+h"), false);
  checkTrue("wzorzec użytkownika > 200 znaków → odmowa", !!edit.userRegExp("a".repeat(201), "g").error);
  checkTrue("wzorzec ReDoS → odmowa z komunikatem", /zagnieżdżone/.test(edit.userRegExp("(a+)+", "g").error ?? ""));

  const desc = { sections: [{ items: [{ type: "TEXT", content: "<p>Wysyłka w 48h, zwrot w 14 dni</p>" }] }] };
  const off = { freezeHeadings: false, freezeOfferName: false, freezeColorWords: false, frozenPhrases: [], frozenRegexes: [], verifyAfterEdit: false };
  const r1 = edit.applyDescriptionOperations({ description: desc, offerName: "", protection: off,
    operations: [{ type: "replace", find: "w (\\d+)h", replaceWith: "do $1 godzin", useRegex: true }] });
  check("regex: $1 wstawia grupę", r1.description.sections[0].items[0].content, "<p>Wysyłka do 48 godzin, zwrot w 14 dni</p>");
  const r2 = edit.applyDescriptionOperations({ description: desc, offerName: "", protection: off,
    operations: [{ type: "replace", find: "48h", replaceWith: "cena $1", useRegex: false }] });
  check("bez regex: $1 dosłownie", r2.description.sections[0].items[0].content, "<p>Wysyłka w cena $1, zwrot w 14 dni</p>");
  // Audyt 10.11, L15: zamiana cyfr nie może przestawić numeru w znaczniku frazy chronionej
  // (wcześniej „0” → „1” podstawiało drugi chroniony kolor w miejsce pierwszego).
  const colorsOnly = { ...off, freezeColorWords: true };
  const digits = { sections: [{ items: [{ type: "TEXT", content: "<p>Kolor czarny, biały. Rozmiar 0</p>" }] }] };
  const r15 = edit.applyDescriptionOperations({ description: digits, offerName: "", protection: colorsOnly,
    operations: [{ type: "replace", find: "0", replaceWith: "1" }] });
  check("L15: zamiana cyfr nie przestawia fraz chronionych", r15.description.sections[0].items[0].content, "<p>Kolor czarny, biały. Rozmiar 1</p>");
  const r15b = edit.applyDescriptionOperations({ description: digits, offerName: "", protection: colorsOnly,
    operations: [{ type: "replace", find: "\\d", replaceWith: "9", useRegex: true }] });
  check("L15: regex \\d nie rusza znaczników", r15b.description.sections[0].items[0].content, "<p>Kolor czarny, biały. Rozmiar 9</p>");
  const r3 = edit.applyDescriptionOperations({ description: desc, offerName: "", protection: off,
    operations: [{ type: "replace", find: "(w+ )+48h", replaceWith: "x", useRegex: true }] });
  checkTrue("regex ReDoS w zamianie → pominięta z ostrzeżeniem", r3.warnings.some((w) => /zagnieżdżone/.test(w)));
}

// ---------- Odcisk całego opisu (zapis po podglądzie, odczyt potwierdzający) ----------
{
  const fp = require(path.join(OUT, "description-fingerprint.js"));
  const base = {
    sections: [
      { items: [{ type: "TEXT", content: "<p>Krem   do <strong>twarzy</strong></p>" }] },
      { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/original/a/b.jpg?x=1" }] },
    ],
  };
  const f0 = fp.descriptionFingerprint(base);
  check("F: kanonizacja HTML przez Allegro nie zmienia odcisku (strong→b, spacje, query)",
    fp.descriptionFingerprint({
      sections: [
        { items: [{ type: "TEXT", content: "<p>Krem do <b>twarzy</b></p>" }] },
        { items: [{ type: "IMAGE", url: "https://a.allegroimg.com/original/a/b.jpg" }] },
      ],
    }), f0);
  checkTrue("F: zmiana treści zmienia odcisk",
    fp.descriptionFingerprint({ sections: [
      { items: [{ type: "TEXT", content: "<p>Krem do twarzy i szyi</p>" }] },
      base.sections[1],
    ] }) !== f0);
  checkTrue("F: dodana sekcja (blok z 07) zmienia odcisk",
    fp.descriptionFingerprint({ sections: [...base.sections, { items: [{ type: "TEXT", content: "<p>Eko</p>" }] }] }) !== f0);
  checkTrue("F: zmiana kolejności sekcji zmienia odcisk",
    fp.descriptionFingerprint({ sections: [base.sections[1], base.sections[0]] }) !== f0);
  checkTrue("F: wielkość liter ma znaczenie",
    fp.descriptionFingerprint({ sections: [{ items: [{ type: "TEXT", content: "<p>KREM DO <b>TWARZY</b></p>" }] }, base.sections[1]] }) !== f0);
  check("F: brak opisu = pusty opis = stały odcisk", fp.descriptionFingerprint(null), fp.descriptionFingerprint({ sections: [] }));
  check("F: stała dla braku opisu", fp.descriptionFingerprint(undefined), fp.EMPTY_DESCRIPTION_FINGERPRINT);
}

// ---------- Podsumowanie ----------
console.log(`\nZaliczone: ${pass}`);
if (failures.length > 0) {
  console.log(`NIEZALICZONE: ${failures.length}\n`);
  failures.forEach((f, i) => console.log(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log("Wszystkie testy przeszły.\n");
