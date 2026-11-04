/**
 * Atrapa Allegro W SKALI PRODUKCJI do testu skanu zakładki 08 (04.11: zawieszenie skanu przy powtórzonej
 * ofercie na liście). N ofert na jednym koncie, zdjęcia z tests/fixtures/thumbnails (publiczny CDN Allegro).
 *
 * Uruchomienie:  node scripts/thumbnails/big-mock.js 20000   → „ATRAPA http://127.0.0.1:PORT”
 * Izolacja jak w scripts/thumbnails/ui-mock.js (.env.development.local z ALLEGRO_API_BASE_OVERRIDE, konto-atrapa),
 * sprzątanie wg docs/TESTY_UI.md. Powtórzenie oferty na stronie 2 listy: nadpisanie window.fetch dla
 * /api/thumbnails/list?offset=1000 (dołożyć ofertę ze strony 1) — docs/THUMBNAIL_FIX.md §19.
 */
const fs = require("fs");
const path = require("path");
const REPO = path.join(__dirname, "..", "..");
const { startAllegroMock } = require(path.join(REPO, "tests", "helpers", "allegro-mock.js"));
const M = JSON.parse(fs.readFileSync(path.join(REPO, "tests", "fixtures", "thumbnails", "manifest.json"), "utf8"));
const urls = M.fixtures.filter((f) => f.url).map((f) => f.url);
const N = Number(process.argv[2] ?? 20000);
const offers = [];
for (let i = 0; i < N; i++) {
  const k = i % urls.length;
  offers.push({
    id: String(19000000000 + i),
    name: i % 97 === 0 ? `Zestaw testowy 4x krem ${i}` : `Produkt testowy ${i} krem do twarzy 50 ml`,
    categoryId: "45674",
    images: [urls[k], urls[(k + 1) % urls.length], urls[(k + 2) % urls.length]],
  });
}
const categories = { "1": { name: "Uroda", parent: null }, "45657": { name: "Makijaż", parent: "1" }, "45674": { name: "Konturówki", parent: "45657" } };
startAllegroMock({ offers, categories, listFiltersAndPages: true }).then((m) => {
  console.log("ATRAPA", m.origin, "ofert", N);
  setInterval(() => {}, 1 << 30);
});
