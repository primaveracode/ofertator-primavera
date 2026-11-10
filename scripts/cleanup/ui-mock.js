/**
 * Atrapa API Allegro do testu zakładki 04 „Analiza zaśmieconych ofert” W PRZEGLĄDARCE — pełny serwer
 * (`next dev`) rozmawia z atrapą przez `ALLEGRO_API_BASE_OVERRIDE`: odczyt ofert, usuwanie zdjęć
 * (galeria + opis), kopie i „Przywróć”.
 *
 * Reguła Allegro z 09.11 włączona (`descriptionImagesInGallery`): każde zdjęcie z OPISU zostaje
 * w galerii — dokładnie przyczyna „ofert, które nie chcą się usunąć” (10.11).
 * Zdjęcia to prawdziwe, publiczne pliki a.allegroimg.com (tests/fixtures/thumbnails/manifest.json).
 *
 * Uruchomienie: `node scripts/cleanup/ui-mock.js [--write-accounts]` → „ATRAPA http://127.0.0.1:PORT”.
 * Całość z izolacją i sprzątaniem: `bash scripts/cleanup/run-ui-test.sh`.
 */
const fs = require("fs");
const path = require("path");
const { startAllegroMock } = require(path.join(__dirname, "..", "..", "tests", "helpers", "allegro-mock.js"));

const M = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "thumbnails", "manifest.json"), "utf8"));
const U = (name) => M.fixtures.find((f) => f.name === name).url;

const F1 = U("essence-1-konturowka");
const F2 = U("essence-2-usta");
const F3 = U("essence-3-piec-kredek-roz");
const F4 = U("essence-4-konturowka-szare");
const T = (html) => ({ type: "TEXT", content: html });
const I = (url) => ({ type: "IMAGE", url });

const ACCOUNTS_JSON = {
  accounts: [{ id: "atrapa-a", label: "KONTO A", env: "sandbox", accessToken: "tok-a", refreshToken: "x", expiresAt: 99999999999999 }],
  activeId: "atrapa-a",
};

const offers = [
  // Infografiki F3 i F4 są TAKŻE w opisie (Allegro je zatrzymuje), F2 tylko w galerii.
  {
    id: "70400000001",
    token: "tok-a",
    name: "Kredki do ust zestaw 5 szt.",
    images: [F1, F2, F3, F4],
    description: {
      sections: [{ items: [T("<h1>Kredki do ust</h1>")] }, { items: [I(F3), T("<p>Pięć odcieni</p>")] }, { items: [I(F4)] }],
    },
  },
  // Infografika tylko w galerii — dotychczasowa ścieżka.
  {
    id: "70400000002",
    token: "tok-a",
    name: "Konturówka do ust",
    images: [F1, F2, F3],
    description: { sections: [{ items: [T("<p>Konturówka</p>")] }] },
  },
];

(async () => {
  const mock = await startAllegroMock({ offers, descriptionImagesInGallery: true });
  if (process.argv.includes("--write-accounts")) {
    const dir = path.join(__dirname, "..", "..", ".data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "allegro-accounts.json"), JSON.stringify(ACCOUNTS_JSON));
  }
  console.log(`ATRAPA ${mock.origin}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
