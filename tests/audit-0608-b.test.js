/*
 * Audyt 06/08 z 07.12.2026, pakiet B („08 uczciwe wyniki”) — czysta logika:
 *  - M1: pełna galeria (nowa wersja zastępuje oryginał) → zmiana opisu w tej samej pozycji zapisu,
 *  - M4: nieudana ocena modelem nie zamyka oferty jako „ocenionej”, da się ją ponowić,
 *  - M5: awaria sędziego nie kasuje zastrzeżenia ze sprawdzenia białej miniatury,
 *  - M6: zestawy w 08 („2 opakowania”, „2 op.”, „zgrzewka”),
 *  - M7, D11: eksport CSV 08 i 06 bez formuł Excela.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/audit-0608-b.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};

const tp = require(path.join(OUT, "thumbnail-publish.js"));
const fp = require(path.join(OUT, "thumbnail-fix-plan.js"));
const pub = require(path.join(OUT, "ean-photo-publish.js"));
const rp = require(path.join(OUT, "thumbnail-report.js"));
const mp = require(path.join(OUT, "thumbnail-multipack.js"));
const exThumb = require(path.join(OUT, "export-thumbnails.js"));
const exDup = require(path.join(OUT, "export-duplicates.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

const IMG = (n) => `https://a.allegroimg.com/original/1a/c0ffee${n.toString(16).padStart(2, "0")}`;
const NEW = fp.NEW_IMAGE;
const NEW_URL = "https://a.allegroimg.com/original/bb/0a0b0c";
const gal = (urls, extra = {}) => ({
  images: urls.map((u) => (typeof u === "string" ? { url: u, bg: "white" } : u)),
  catalogImages: [],
  usesCatalogImages: false,
  erotica: false,
  productId: null,
  ean: null,
  ...extra,
});
const base = { key: "k1:100000001", accountId: "k1", accountLabel: "Konto", offerId: "100000001", title: "Szampon", thumbUrl: IMG(1), categoryId: null };

/* ---------------- M1: pełna galeria → oryginał podmieniony także w opisie ---------------- */
{
  const proc = { previewUrl: "blob:http://localhost/abc", sourceUrl: IMG(2) };
  // 16 zdjęć, obrabiane zdjęcie 2 zastąpione nową wersją (decyzja 11.8-1 A).
  const full = Array.from({ length: 16 }, (_, i) => IMG(i + 1));
  const plan = fp.planInsertNew(full, { newImage: NEW, originalIndex: 1, catalogCount: 0, maxImages: 16 });
  check("M1: plan pełnej galerii zastępuje oryginał", [plan.ok, plan.replaced, plan.order.length], [true, IMG(2), 16]);
  const replacedOffer = {
    ...base,
    gallery: gal(full),
    fix: { path: "B", status: "READY", reasons: [], lowConfidence: false, order: plan.order, replaced: plan.replaced, newImage: NEW, processed: proc },
  };
  const b = tp.buildPublishItem(replacedOffer, NEW_URL);
  check("M1: pozycja niesie zmianę opisu: oryginał → nowa wersja", b.ok && b.item.description, [{ oldId: "1a/c0ffee02", newUrl: NEW_URL }]);
  check("M1: nowa wersja jest w galerii (wymóg serwera dla zdjęcia opisu)", b.ok && b.item.target.includes(NEW_URL), true);
  const dry = tp.buildPublishItem(replacedOffer, tp.DRY_RUN_PLACEHOLDER);
  check("M1: tryb próbny — ten sam opis z adresem zastępczym", dry.ok && dry.item.description, [{ oldId: "1a/c0ffee02", newUrl: tp.DRY_RUN_PLACEHOLDER }]);

  // Serwer (ta sama funkcja co w /api/ean-photos/apply): oryginał w opisie → podmieniony.
  const desc = { sections: [{ items: [{ type: "TEXT", content: "<p>Opis</p>" }, { type: "IMAGE", url: `${IMG(2)}/nazwa-pliku.jpg` }] }] };
  const edit = pub.applyDescriptionActions(desc, b.item.description ?? [], b.item.target[0]);
  check("M1: serwer podmienia oryginał w opisie (po pliku, nie po adresie)", edit && edit.replaced.map((r) => r.newUrl), [NEW_URL]);
  check("M1: tekst opisu bez zmian", edit && edit.next.sections[0].items[0], { type: "TEXT", content: "<p>Opis</p>" });
  const otherDesc = { sections: [{ items: [{ type: "IMAGE", url: IMG(5) }] }] };
  check("M1: oryginału nie ma w opisie → opis bez zmian", pub.applyDescriptionActions(otherDesc, b.item.description ?? [], b.item.target[0]), null);

  // Oryginał zostaje (miejsce w galerii) → bez zmiany opisu.
  const keepOffer = {
    ...base,
    gallery: gal([IMG(1), IMG(2), IMG(3)]),
    fix: { path: "B", status: "READY", reasons: [], lowConfidence: false, order: [NEW, IMG(1), IMG(2), IMG(3)], replaced: null, newImage: NEW, processed: proc },
  };
  const k = tp.buildPublishItem(keepOffer, NEW_URL);
  check("M1: oryginał zostaje → pozycja bez opisu", k.ok && "description" in k.item, false);
  const aOffer = { ...base, gallery: gal([IMG(1), IMG(2)]), fix: { path: "A", status: "READY", reasons: [], lowConfidence: false, order: [IMG(2), IMG(1)], replaced: null, newImage: IMG(2) } };
  check("M1: ścieżka A → bez opisu", "description" in tp.buildPublishItem(aOffer, null).item, false);

  check("M1: podsumowanie liczy pełne galerie", tp.publishSummary([replacedOffer, keepOffer, aOffer]).replaced, 1);
  check("M1: bez pełnych galerii → 0", tp.publishSummary([keepOffer, aOffer]).replaced, 0);
}

/* ---------------- M4: nieudana ocena modelem ≠ ocena ---------------- */
{
  // Miniatura biała, ocena nie wyszła (awaria zostaje `undefined` + aiError).
  const failedThumb = { ...base, gallery: gal([{ url: IMG(1), bg: "white", aiError: "Anthropic 529" }, { url: IMG(2), bg: "mixed" }]) };
  const r = rp.offerBucket(failedThumb);
  check("M4: awaria oceny miniatury → do oceny (nie „OK z pikseli”)", r.bucket, "DO_KLASYFIKACJI");
  check("M4: powód wymienia awarię", /nie ocenił miniatury.*Anthropic 529/.test(r.decision.reasons[0]), true);
  check("M4: da się ponowić bez nowego skanu (także bez trybu dokładnego)", rp.needsClassification(failedThumb, false), true);
  check("M4: ponowienie wysyła nieocenioną miniaturę", rp.nextClassifyUrls(failedThumb), [IMG(1)]);
  check("M4: awaria galerii nie uruchamia sprawdzenia miniatury", rp.needsScreen(failedThumb, false), false);

  // Miniatura oceniona, zdjęcie z białym tłem nie — werdykt niepełny.
  const failedOther = {
    ...base,
    gallery: gal([
      { url: IMG(1), bg: "mixed", code: "S S 0 0 0 9" },
      { url: IMG(2), bg: "white", aiError: "timeout" },
    ]),
  };
  const r2 = rp.offerBucket(failedOther);
  check("M4: awaria zdjęcia-kandydata → do oceny, nie DO_OBRÓBKI/BRAK", [r2.bucket, /1 zdj\. galerii/.test(r2.decision.reasons[0])], ["DO_KLASYFIKACJI", true]);
  check("M4: ponowienie tylko nieocenionego zdjęcia", rp.nextClassifyUrls(failedOther), [IMG(2)]);
  check("M4: szacunek kosztu liczy zdjęcie do ponowienia", rp.classifyImageCounts(failedOther), { first: 1, all: 1 });

  // Po udanym ponowieniu: zwykły werdykt.
  const retried = { ...failedOther, classified: true, gallery: gal([{ url: IMG(1), bg: "mixed", code: "S S 0 0 0 9" }, { url: IMG(2), bg: "white", code: "P W 0 1 0 9" }]) };
  check("M4: po ponowieniu → zwykły werdykt", rp.offerBucket(retried).bucket, "ZLA_KOLEJNOSC");
}

/* ---------------- M5: awaria sędziego nie kasuje zastrzeżenia ---------------- */
{
  // Sprawdzenie miniatury: aranżacja na bieli; sędzia galerii nie ocenił miniatury (stan sprzed 07.12: code null).
  const flagged = {
    ...base,
    thumb: { bg: "white" },
    screen: { code: "L W 0 1 1 8" },
    classified: true,
    gallery: gal([{ url: IMG(1), bg: "white", code: null }, { url: IMG(2), bg: "white", code: "P W 0 1 0 9" }]),
  };
  const r = rp.offerBucket(flagged);
  check("M5: zastrzeżenie + miniatura bez oceny sędziego → nie sprawdzono (nie „OK”)", r.bucket, "NIE_SPRAWDZONO");
  check("M5: powód zachowuje zastrzeżenie", /aranżacja/.test(r.decision.reasons[0]), true);
  // Bez zastrzeżenia zachowanie bez zmian (OK z niską pewnością z pikseli).
  const clean = { ...flagged, screen: { code: "P W 0 1 0 9" } };
  check("M5: bez zastrzeżenia — dotychczasowy werdykt", [rp.offerBucket(clean).bucket, rp.offerBucket(clean).decision.lowConfidence], ["OK", true]);
  // Nowa ścieżka (M4): awaria jako undefined + aiError — zastrzeżenie nadal widoczne.
  const flaggedNew = { ...flagged, classified: false, gallery: gal([{ url: IMG(1), bg: "white", aiError: "x" }, { url: IMG(2), bg: "white", code: "P W 0 1 0 9" }]) };
  const r3 = rp.offerBucket(flaggedNew);
  check("M5+M4: awaria sędziego → do oceny, zastrzeżenie w powodach", [r3.bucket, r3.decision.reasons.some((x) => /aranżacja/.test(x))], ["DO_KLASYFIKACJI", true]);
}

/* ---------------- M6: zestawy w 08 ---------------- */
{
  for (const t of ["Szampon 400 ml 2 opakowania", "Krem 2 op. 50 ml", "Mydło 3op", "Woda micelarna zgrzewka 6", "Chusteczki w zgrzewce", "Pasta 10 opakowań"]) {
    check(`M6: zestaw »${t}«`, mp.multipackReason(t) !== null, true);
  }
  for (const t of ["Krem w opakowaniu 50 ml", "Szampon 1 opakowanie 400 ml", "Lakier opalizujący 02", "Perfumy 100 ml EDP", "Paleta cieni 2 opcje"]) {
    check(`M6: nie zestaw »${t}«`, mp.multipackReason(t), null);
  }
}

/* ---------------- M7, D11: CSV bez formuł ---------------- */
{
  const evil = '=HYPERLINK("http://x";"klik")';
  const thumbOffer = { ...base, title: evil, thumb: { bg: "white" } };
  const csv = exThumb.thumbnailsCsvText([thumbOffer]);
  const lines = csv.split("\r\n");
  check("M7: CSV 08 — nagłówek + wiersz", lines.length, 2);
  check("M7: tytuł-formuła poprzedzony apostrofem", lines[1].includes(`"'=HYPERLINK(""http://x"";""klik"")"`), true);
  check("M7: żadna komórka nie zaczyna się od =", lines[1].split(";").some((c) => c.startsWith("=")), false);
  check("M7: publikacja — komunikat z „-” też zneutralizowany", exThumb.thumbnailsCsvText([thumbOffer], () => ({ status: "błąd", message: "-cmd|x" })).includes(";'-cmd|x"), true);

  const group = {
    ean: "5900000000000",
    key: "5900000000000",
    status: "duplicate",
    reasons: ["+opis"],
    offers: [{ offerId: "100000001", name: "@SUM(A1)", role: "duplicate", kind: "single", setSignals: [], titleSimilarity: 1, eanSource: "parameter", price: -5 }],
  };
  const dup = exDup.duplicatesCsvText([group]).split("\r\n");
  check("D11: CSV 06 — nazwa-formuła z apostrofem", dup[1].includes(";'@SUM(A1);"), true);
  check("D11: uzasadnienie z „+” z apostrofem", dup[1].includes(";'+opis;"), true);
  check("D11: liczba ujemna bez zmian", dup[1].includes(";-5;"), true);
  check("D11: kolumn = nagłówków", dup[1].split(";").length, dup[0].split(";").length);
}

console.log(`\naudit-0608-b: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n` + failures.join("\n"));
  process.exit(1);
}
