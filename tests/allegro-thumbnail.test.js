/*
 * Testy adresu miniatury Allegro (`lib/allegro-thumbnail.ts`).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/allegro-thumbnail.test.js
 */
const path = require("path");
const { allegroThumbnailUrl, allegroPreviewUrl, THUMBNAIL_VARIANT, PREVIEW_VARIANT } = require(path.join(__dirname, "out", "lib", "allegro-thumbnail.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  if (actual === expected) pass++;
  else failures.push(`${name}\n   oczekiwano: ${expected}\n   otrzymano:  ${actual}`);
}

const H = "https://a.allegroimg.com";
check("wariant to s80", THUMBNAIL_VARIANT, "s80");
check("oryginał → s80", allegroThumbnailUrl(`${H}/original/4c048f/25fbe1b548aaac59e7bdd73bc69b`), `${H}/s80/4c048f/25fbe1b548aaac59e7bdd73bc69b`);
check("inny wariant → s80", allegroThumbnailUrl(`${H}/s512/11aa22/plik`), `${H}/s80/11aa22/plik`);
check("subdomena allegroimg", allegroThumbnailUrl("https://8.allegroimg.com/original/aa/bb"), "https://8.allegroimg.com/s80/aa/bb");
check("query zostaje", allegroThumbnailUrl(`${H}/original/aa/bb?x=1`), `${H}/s80/aa/bb?x=1`);
check("obcy host bez zmian", allegroThumbnailUrl("https://allegroimg.com.zly.net/original/aa/bb"), "https://allegroimg.com.zly.net/original/aa/bb");
check("host z przyklejoną nazwą bez zmian", allegroThumbnailUrl("https://nieallegroimg.com/original/aa/bb"), "https://nieallegroimg.com/original/aa/bb");
check("http bez zmian", allegroThumbnailUrl("http://a.allegroimg.com/original/aa/bb"), "http://a.allegroimg.com/original/aa/bb");
check("nieznany segment bez zmian", allegroThumbnailUrl(`${H}/photos/aa/bb`), `${H}/photos/aa/bb`);
check("za krótka ścieżka bez zmian", allegroThumbnailUrl(`${H}/original`), `${H}/original`);
check("nie-URL bez zmian", allegroThumbnailUrl("to nie jest adres"), "to nie jest adres");
check("pusty → null", allegroThumbnailUrl(""), null);
check("null → null", allegroThumbnailUrl(null), null);
check("adres lokalny (atrapa) bez zmian", allegroThumbnailUrl("http://127.0.0.1:4471/img/1.svg"), "http://127.0.0.1:4471/img/1.svg");
// Wariant podglądu (kafle 04) — ta sama ochrona hosta, inny rozmiar.
check("wariant podglądu to s512", PREVIEW_VARIANT, "s512");
check("podgląd: oryginał → s512", allegroPreviewUrl(`${H}/original/aa/bb`), `${H}/s512/aa/bb`);
check("podgląd: miniatura → s512", allegroPreviewUrl(`${H}/s80/aa/bb`), `${H}/s512/aa/bb`);
check("podgląd: obcy host bez zmian", allegroPreviewUrl("https://allegroimg.com.zly.net/original/aa/bb"), "https://allegroimg.com.zly.net/original/aa/bb");
check("podgląd: adres lokalny bez zmian", allegroPreviewUrl("http://127.0.0.1:4471/img/1.svg"), "http://127.0.0.1:4471/img/1.svg");
check("podgląd: null → null", allegroPreviewUrl(undefined), null);

if (failures.length) {
  console.error(failures.join("\n"));
  console.error(`\n${pass} OK, ${failures.length} NIE PRZESZŁO`);
  process.exit(1);
}
console.log(`allegro-thumbnail: ${pass} testów OK`);
