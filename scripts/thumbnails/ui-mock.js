/**
 * Atrapa API Allegro do testu zakładki 08 „Poprawa miniatur” W PRZEGLĄDARCE —
 * oferty zbudowane z PRAWDZIWYCH, publicznych zdjęć z a.allegroimg.com (adresy
 * z tests/fixtures/thumbnails/manifest.json), więc Web Worker liczy prawdziwe
 * piksele, a klasyfikacja (jeśli ją uruchomisz) widzi prawdziwe zdjęcia.
 *
 * Nie jest częścią aplikacji ani buildu. Użyte 2026-10-06 (docs/THUMBNAIL_FIX.md 10.5)
 * i 2026-10-07 (etap 2 — ścieżki A/B/C, karty produktów w `products`).
 *
 * Uruchomienie:
 *   node scripts/thumbnails/ui-mock.js      → wypisuje „ATRAPA http://127.0.0.1:PORT”
 * Potem (IZOLACJA — obowiązkowa, usuń po teście):
 *   .env.development.local:
 *     APP_PASSWORD=
 *     ALLEGRO_CLIENT_ID=podglad-ui
 *     ALLEGRO_CLIENT_SECRET=podglad-ui
 *     ALLEGRO_REDIRECT_URI=http://localhost:3000/api/allegro/callback
 *     ALLEGRO_ENV=sandbox
 *     ALLEGRO_API_BASE_OVERRIDE=http://127.0.0.1:PORT
 *     UPSTASH_REDIS_REST_URL=
 *     UPSTASH_REDIS_REST_TOKEN=
 *   (ANTHROPIC_API_KEY bierze się z .env.local — klucz testowy użytkownika; ocena 12 ofert ≈ $0,01–0,02)
 *   .data/allegro-accounts.json — dwa konta-atrapy (env "sandbox", expiresAt 99999999999999),
 *     np. id "atrapa" i "atrapa2" — drugie konto widzi te same oferty = test cache między kontami.
 * Po teście: usuń .env.development.local, .data/allegro-accounts.json, .data/thumb-cls.*.json,
 * .data/allegro-category.*.json; zatrzymaj atrapę i serwer dev PRZED `npm run build`.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startAllegroMock } = require(path.join(__dirname, "..", "..", "tests", "helpers", "allegro-mock.js"));

const M = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "thumbnails", "manifest.json"), "utf8"),
);
const U = (name) => M.fixtures.find((f) => f.name === name).url;
const ESS = "ESSENCE Poutline Soft Glide Lip Pencil miękka konturówka do ust 04 Cocoa";

const categories = {
  "1": { name: "Uroda", parent: null },
  "45657": { name: "Makijaż", parent: "1" },
  "45674": { name: "Konturówki", parent: "45657" },
  "2": { name: "Zdrowie", parent: null },
  "63757": { name: "Erotyka", parent: "2" },
  "63758": { name: "Akcesoria erotyczne", parent: "63757" },
};

/** Oczekiwane wyniki (06.10, Haiku 4.5) w komentarzach. */
const offers = [
  // ZŁA KOLEJNOŚĆ, kandydat 2 (oferta wzorcowa — usta na 1., jak w panelu sprzedawcy)
  { id: "18982111806", name: ESS, categoryId: "45674", ean: "4059729585226", productId: "afc0a7c0-d7de-4b9c-b0c6-ad1716804df9",
    images: ["essence-2-usta", "essence-1-konturowka", "essence-3-piec-kredek-roz", "essence-4-konturowka-szare", "essence-5-modelka", "essence-6-dwie-kredki-roz"].map(U) },
  // OK z samego sita (biała miniatura)
  { id: "14835583804", name: "MAYBELLINE SUPERSTAY VINYL INK POMADKA 130", categoryId: "45674",
    images: ["vinyl-1", "vinyl-2", "vinyl-3", "vinyl-4", "vinyl-5", "vinyl-6", "vinyl-7", "vinyl-8"].map(U) },
  // ZŁA KOLEJNOŚĆ, kandydat 2 (kolaż na 1.)
  { id: "18358155577", name: "Maybelline Cloudtopia 08 Enchanted Mauve Róż do Policzków i Pomadka do Ust", categoryId: "45674",
    images: ["cloud-3", "cloud-1", "cloud-2", "cloud-4", "cloud-5", "cloud-7", "cloud-8", "cloud-9", "cloud-10", "cloud-12"].map(U) },
  // DO OBRÓBKI, kandydat 2 (packshot na jasnoszarym 242) — dobry przypadek dla etapu 2
  { id: "18919135263", name: "Dior Addict Lip Maximizer Błyszczyk do ust 001 Pink 6 ml", categoryId: "45674",
    images: ["dior-4", "dior-3"].map(U) },
  // DO OBRÓBKI, kandydat 2 (konturówka na złamanej bieli 247) — dobry przypadek dla etapu 2
  { id: "18900000001", name: ESS, categoryId: "45674", images: ["essence-2-usta", "essence-4-konturowka-szare", "essence-5-modelka"].map(U) },
  // BRAK PACKSHOTU (etap 2: ścieżka C — katalog: EAN jednego produktu, packshot na białym → gotowe)
  { id: "18900000002", name: "ESSENCE konturówka do ust zestaw próbek", categoryId: "45674", ean: "4059729585226", images: ["essence-2-usta", "essence-5-modelka", "loreal-3"].map(U) },
  // BRAK PACKSHOTU, karta z packshotem na SZARYM (dior-3) → obróbka zdjęcia karty
  { id: "18900000006", name: "Dior Addict Lip Maximizer Błyszczyk do ust 001 Pink 6 ml (próbki)", categoryId: "45674", ean: "3348901601009", images: ["dior-4", "essence-2-usta"].map(U) },
  // BRAK PACKSHOTU, dwa produkty pod jednym EAN → wymaga decyzji
  { id: "18900000007", name: "L'Oréal Color Riche pomadka (próbki kolorów)", categoryId: "45674", ean: "3600523000000", images: ["loreal-4", "loreal-5"].map(U) },
  // pominięta — zakaz NIVEA
  { id: "18900000003", name: "NIVEA Soft krem 200 ml", categoryId: "45674", images: ["loreal-1"].map(U) },
  // zdjęcia z karty produktu (brak własnych)
  { id: "18900000004", name: "Oferta na zdjęciach z karty produktu", categoryId: "45674", images: [], productImages: [U("maxfactor-1")] },
  // ZŁA KOLEJNOŚĆ wg zasad Erotyki (osoba na miniaturze), kandydat 2
  { id: "18900000005", name: "GOLDEN ROSE Matte Lipstick Crayon nr 10 (kategoria Erotyka — test reguł)", categoryId: "63758",
    images: ["essence-5-modelka", "crayon-1"].map(U) },
  // 03.11 — TagoMago 18979934061 (Eveline gąbka): 5 aranżacji na fiolecie + packshot na bieli (zdjęcie 6).
  // Sędzia (Sonnet 5.5): ZŁA KOLEJNOŚĆ, kandydat 6. Haiku 5.5 mylił się w 2 z 3 przebiegów.
  { id: "18979934061", name: "EVELINE COSMETICS Better Than Perfect gąbka do makijażu", categoryId: "45674",
    images: ["115c0a/23b966b54c719c9931ffcf024486", "112239/47db8817495fac99f94bd0f5f54d", "11c030/50cf6553410ab85808f450e69368",
      "11260d/4b67631b4add9437e7eced8aed44", "116d35/cd33855c4f33b8dad2890c8c9d34", "1104ff/93fc52aa4d90baef360070794574"]
      .map((p) => `https://a.allegroimg.com/original/${p}`) },
  // 03.11 — próbka koloru NA BIAŁYM jako miniatura: sito pikseli → „OK”; sprawdzenie treści → zastrzeżenie,
  // galeria, sędzia → ZŁA KOLEJNOŚĆ, kandydat 2.
  { id: "18900000008", name: "Maybelline Cloudtopia 08 Enchanted Mauve Róż (miniatura = próbka na bieli)", categoryId: "45674",
    images: ["cloud-10", "cloud-1", "cloud-2"].map(U) },
  // OK z sita
  { id: "18015192493", name: "Max Factor Colour Elixir Pomadka - 050 PINK BRANDY 4g", categoryId: "45674", images: ["maxfactor-1", "maxfactor-2"].map(U) },
];

/** Karty produktów (ścieżka C): GET /sale/products?mode=GTIN i /sale/products/{id}. */
const products = {
  "prod-essence-04": { name: "essence POUTline Soft Glide Lip Pencil 04 Cocoa", images: ["essence-1-konturowka", "essence-2-usta"].map(U), gtins: ["4059729585226"] },
  "prod-dior-001": { name: "Dior Addict Lip Maximizer 001 Pink", images: ["dior-3", "dior-4"].map(U), gtins: ["3348901601009"] },
  "prod-loreal-a": { name: "L'Oréal Color Riche 550", images: [U("loreal-10")], gtins: ["3600523000000"] },
  "prod-loreal-b": { name: "L'Oréal Color Riche 302", images: [U("loreal-1")], gtins: ["3600523000000"] },
};

startAllegroMock({ offers, categories, products }).then((m) => {
  fs.writeFileSync(path.join(os.tmpdir(), "ofertator-ui-mock-origin.txt"), m.origin);
  console.log("ATRAPA", m.origin);
  setInterval(() => {}, 1 << 30);
});
