/*
 * Testy czystej logiki „Poprawy miniatur” — ETAP 4 (publikacja), lib/thumbnail-publish.ts:
 *  - co wolno opublikować (tylko „gotowe do akceptacji”, nie NIVEA, z galerią i kolejnością),
 *  - galeria do wysłania: znacznik nowego zdjęcia → adres na koncie oferty, oryginał zostaje,
 *  - galeria ze skanu jako „expected” (serwer odmówi, gdy Allegro ma inną),
 *  - klucz pliku do wgrania (raz na konto, osobno na każde konto),
 *  - podsumowanie do dialogu.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/thumbnail-publish.test.js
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

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else {
    fail++;
    console.error(`NIE PRZESZEDL: ${name}\n   oczekiwano ${e}\n   otrzymano  ${a}`);
  }
}

const IMG = (n) => `https://a.allegroimg.com/original/aa/zdj-${n}`;
const NEW = fp.NEW_IMAGE;

function offer(extra = {}) {
  const images = extra.images ?? [IMG(1), IMG(2), IMG(3)];
  return {
    key: `${extra.accountId ?? "k1"}:${extra.offerId ?? "100000001"}`,
    accountId: extra.accountId ?? "k1",
    accountLabel: "Konto",
    offerId: extra.offerId ?? "100000001",
    title: "Szampon testowy",
    thumbUrl: images[0],
    categoryId: null,
    excluded: extra.excluded,
    gallery: extra.noGallery
      ? undefined
      : { images: images.map((url) => ({ url, bg: "white" })), catalogImages: [], usesCatalogImages: false, erotica: false, productId: null, ean: null },
    fix: extra.fix === null
      ? undefined
      : {
          path: "A",
          status: "READY",
          reasons: [],
          lowConfidence: false,
          order: [IMG(3), IMG(1), IMG(2)],
          replaced: null,
          newImage: IMG(3),
          ...(extra.fix ?? {}),
        },
  };
}

// ---- co wolno opublikować ----
check("A gotowa → wolno", tp.publishBlock(offer()), null);
check("bez poprawki → nie", tp.publishBlock(offer({ fix: null })), "not_ready");
for (const status of ["REVIEW", "NEEDS_PHOTO", "NEEDS_DECISION", "FAILED", "PENDING"]) {
  check(`status ${status} → nie (tylko gotowe do akceptacji)`, tp.publishBlock(offer({ fix: { status } })), "not_ready");
}
check("NIVEA (zakaz) → nie", tp.publishBlock(offer({ excluded: "NIVEA" })), "excluded");
check("bez galerii ze skanu → nie", tp.publishBlock(offer({ noGallery: true })), "no_gallery");
check("bez kolejności → nie", tp.publishBlock(offer({ fix: { order: null } })), "no_order");
check("B bez obrobionego pliku w karcie → nie", tp.publishBlock(offer({ fix: { path: "B", order: [NEW, IMG(1), IMG(2), IMG(3)], newImage: NEW } })), "no_processed");
const proc = { previewUrl: "blob:http://localhost/abc", sourceUrl: IMG(2) };
check("B z obrobionym plikiem → wolno", tp.publishBlock(offer({ fix: { path: "B", order: [NEW, IMG(1), IMG(2), IMG(3)], newImage: NEW, processed: proc } })), null);
const big = Array.from({ length: 17 }, (_, i) => IMG(i + 1));
check("17 zdjęć → nie (limit Allegro 16)", tp.publishBlock(offer({ images: big.slice(0, 16), fix: { order: big } })), "too_many");
check("to samo zdjęcie 2× → nie", tp.publishBlock(offer({ fix: { order: [IMG(1), IMG(1), IMG(2)] } })), "duplicate");

// ---- galeria do wysłania ----
let b = tp.buildPublishItem(offer(), null);
check("A: expected = galeria ze skanu", b.ok && b.item.expected, [IMG(1), IMG(2), IMG(3)]);
check("A: target = proponowana kolejność, nic nie wgrywane", b.ok && b.item.target, [IMG(3), IMG(1), IMG(2)]);
check("A: ten sam zbiór zdjęć (nic nie znika)", b.ok && [...b.item.target].sort(), [IMG(1), IMG(2), IMG(3)].sort());

const bOffer = offer({ fix: { path: "B", order: [NEW, IMG(1), IMG(2), IMG(3)], newImage: NEW, processed: proc } });
b = tp.buildPublishItem(bOffer, "https://a.allegroimg.com/original/bb/nowa");
check("B: nowe zdjęcie na 1., oryginał zostaje (P-4 A)", b.ok && b.item.target, ["https://a.allegroimg.com/original/bb/nowa", IMG(1), IMG(2), IMG(3)]);
check("B: bez adresu nowego zdjęcia → odmowa (nie wysyłamy znacznika)", tp.buildPublishItem(bOffer, null).ok, false);
b = tp.buildPublishItem(bOffer, tp.DRY_RUN_PLACEHOLDER);
check("B próbnie: adres zastępczy z allegroimg.com", b.ok && b.item.target[0], tp.DRY_RUN_PLACEHOLDER);
check("B: nowy adres = adres już w galerii → odmowa (duplikat)", tp.buildPublishItem(bOffer, IMG(2)).ok, false);
check("galeria identyczna z obecną → odmowa (nie ma czego zapisać)", tp.buildPublishItem(offer({ fix: { order: [IMG(1), IMG(2), IMG(3)] } }), null).ok, false);
check("odmowa niesie czytelny powód", tp.buildPublishItem(offer({ fix: { status: "REVIEW" } }), null).reason, tp.PUBLISH_BLOCK_LABEL.not_ready);

// ---- wgrywanie: raz na plik i konto ----
check("A nie wymaga wgrania", tp.needsUpload(offer()), false);
check("B wymaga wgrania", tp.needsUpload(bOffer), true);
check("klucz pliku A = brak", tp.uploadKey(offer()), null);
const bOther = offer({ offerId: "100000002", fix: { path: "B", order: [NEW, IMG(1)], newImage: NEW, processed: proc } });
check("ten sam plik, to samo konto → ten sam klucz (jedno wgranie)", tp.uploadKey(bOffer) === tp.uploadKey(bOther), true);
const bAcc2 = offer({ accountId: "k2", fix: { path: "B", order: [NEW, IMG(1)], newImage: NEW, processed: proc } });
check("ten sam plik, inne konto → osobne wgranie", tp.uploadKey(bOffer) === tp.uploadKey(bAcc2), false);

// ---- podsumowanie ----
const sum = tp.publishSummary([offer(), bOffer, bOther, bAcc2]);
check("podsumowanie: oferty, ścieżki, konta, pliki", [sum.total, sum.byPath, sum.accounts, sum.uploads], [4, { A: 1, B: 3, C: 0 }, 2, 2]);

// ---- plik ponad limit wgrywania: zmniejszany, nie odrzucany (P3c) ----
check("limit galerii z jednej stałej konfiguracji = 16", tp.MAX_GALLERY_IMAGES, 16);
const bigProc = { ...proc, previewUrl: "blob:http://localhost/duzy", bytes: 5_200_000 };
const bBig = offer({ offerId: "100000003", fix: { path: "B", order: [NEW, IMG(1)], newImage: NEW, processed: bigProc } });
check("plik 5,2 MB → zostanie zmniejszony przed wgraniem", tp.willShrinkUpload(bBig), true);
check("plik 5,2 MB nie blokuje publikacji", tp.publishBlock(bBig), null);
check("plik bez rozmiaru / mały → bez zmniejszania", tp.willShrinkUpload(bOffer), false);
check("ścieżka A (bez pliku) → bez zmniejszania", tp.willShrinkUpload(offer()), false);
check("podsumowanie liczy pliki do zmniejszenia (raz na plik i konto)", tp.publishSummary([bOffer, bBig, bBig]).shrink, 1);
check("podsumowanie bez dużych plików → 0", sum.shrink, 0);

// ---- ręczne zatwierdzenie „do ręcznej weryfikacji” (09.12.2026) ----
const rp = require(path.join(OUT, "thumbnail-report.js"));
const qcFail = { ...proc, qcPassed: false, failures: [{ code: "shadow_kept", message: "cień" }] };
const review = offer({ offerId: "100000009", fix: { path: "B", status: "REVIEW", lowConfidence: true, reasons: ["cień"], order: [NEW, IMG(1)], newImage: NEW, processed: qcFail } });
check("REVIEW bez zatwierdzenia → nie do publikacji", tp.publishBlock(review), "not_ready");
check("REVIEW z kolejnością i plikiem → wolno zatwierdzić", rp.canApproveManually(review.fix), true);
const approved = rp.approveFixManually(review.fix);
check("zatwierdzenie: READY, niska pewność, znacznik, powody zostają",
  [approved.status, approved.lowConfidence, approved.manualApproval, approved.reasons, approved.processed.qcPassed],
  ["READY", true, true, ["cień"], false]);
check("zatwierdzenie nie zmienia oryginału poprawki", review.fix.status, "REVIEW");
const reviewApproved = { ...review, fix: approved };
check("zatwierdzona → do publikacji", tp.publishBlock(reviewApproved), null);
check("zatwierdzonej nie zatwierdza się drugi raz", rp.approveFixManually(approved), null);
check("podsumowanie liczy zatwierdzone ręcznie", tp.publishSummary([reviewApproved, offer()]).manual, 1);
check("podsumowanie bez zatwierdzonych ręcznie → 0", sum.manual, 0);
const revoked = rp.revokeManualApproval(approved);
check("cofnięcie: z powrotem REVIEW, bez znacznika", [revoked.status, "manualApproval" in revoked], ["REVIEW", false]);
check("cofnięta → znów nie do publikacji", tp.publishBlock({ ...review, fix: revoked }), "not_ready");
check("cofnięcie gotowej bez zatwierdzenia → null", rp.revokeManualApproval(offer().fix), null);
check("gotowej (READY) nie zatwierdza się ręcznie", rp.canApproveManually(offer().fix), false);
for (const st of ["NEEDS_PHOTO", "NEEDS_DECISION", "FAILED", "PENDING"]) {
  check(`status ${st} → nie wolno zatwierdzić`, rp.canApproveManually({ ...review.fix, status: st }), false);
}
check("REVIEW bez kolejności → nie wolno", rp.canApproveManually({ ...review.fix, order: null }), false);
check("REVIEW z nową miniaturą bez pliku w karcie → nie wolno", rp.canApproveManually({ ...review.fix, processed: undefined }), false);
check("REVIEW bez nowego pliku (istniejący adres) → wolno", rp.canApproveManually({ ...review.fix, order: [IMG(2), IMG(1)], newImage: IMG(2), processed: undefined }), true);
check("brak poprawki → nie wolno", [rp.canApproveManually(undefined), rp.approveFixManually(undefined)], [false, null]);

// ---- identyfikator operacji (historia wspólna z zakładką 09) ----
const id = tp.newPublishOpId(1760000000000, 0.123456);
check("id operacji spełnia format historii", /^[a-z0-9-]{6,64}$/i.test(id), true);
check("tryb operacji czytelny w historii", tp.THUMBNAIL_OP_MODE.includes("Poprawa miniatur"), true);

if (fail) {
  console.error(`\nthumbnail-publish: ${pass} OK, ${fail} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`thumbnail-publish: ${pass} testów przeszło`);
