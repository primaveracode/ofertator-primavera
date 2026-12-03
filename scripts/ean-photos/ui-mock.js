/**
 * Atrapa API Allegro do testu zakładki 09 „Zmiana zdjęć po EAN” W PRZEGLĄDARCE — pełny serwer
 * (`next dev`) rozmawia z atrapą przez `ALLEGRO_API_BASE_OVERRIDE`, więc działa cały łańcuch:
 * indeks EAN, wyszukiwanie, odczyt na żywo, upload binarny, zapis, historia i „Cofnij”.
 *
 * Reguła Allegro z 09.11 włączona (`descriptionImagesInGallery`): każde zdjęcie z OPISU zostaje
 * w galerii — dokładnie ten błąd, który naprawia zapis „galeria + opis jednym PATCH-em”.
 * Zdjęcia ofert to prawdziwe, publiczne pliki a.allegroimg.com (tests/fixtures/thumbnails/manifest.json).
 *
 * Uruchomienie: `node scripts/ean-photos/ui-mock.js` → „ATRAPA http://127.0.0.1:PORT”.
 * Izolacja (docs/TESTY_UI.md) — `.env.development.local`:
 *   APP_PASSWORD=
 *   ALLEGRO_ENV=sandbox
 *   ALLEGRO_CLIENT_ID=atrapa
 *   ALLEGRO_CLIENT_SECRET=atrapa
 *   ALLEGRO_REDIRECT_URI=http://localhost:3000/api/allegro/callback
 *   ALLEGRO_API_BASE_OVERRIDE=http://127.0.0.1:PORT
 *   UPSTASH_REDIS_REST_URL=
 *   UPSTASH_REDIS_REST_TOKEN=
 *   ANTHROPIC_API_KEY=
 * i `.data/allegro-accounts.json` z dwoma kontami (`ACCOUNTS_JSON` niżej; tokeny = właściciele ofert) —
 * zapisze go sama atrapa z flagą `--write-accounts`.
 * Test: `scripts/ean-photos/ui-test.js`. Po teście sprzątanie z docs/TESTY_UI.md.
 */
const fs = require("fs");
const path = require("path");
const { startAllegroMock } = require(path.join(__dirname, "..", "..", "tests", "helpers", "allegro-mock.js"));

const M = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", "thumbnails", "manifest.json"), "utf8"));
const U = (name) => M.fixtures.find((f) => f.name === name).url;

function ean13(base12) {
  let sum = 0;
  for (let i = 11, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(base12[i]) * w;
  return base12 + ((10 - (sum % 10)) % 10);
}

const EAN = ean13("590123456789");
const FRONT = U("essence-1-konturowka"); // „stary przód”
const BACK = U("essence-2-usta"); // „stary tył”
const EXTRA = U("essence-3-piec-kredek-roz");
const T = (html) => ({ type: "TEXT", content: html });
const I = (url) => ({ type: "IMAGE", url });

const ACCOUNTS_JSON = {
  accounts: [
    { id: "atrapa-a", label: "KONTO A", env: "sandbox", accessToken: "tok-a", refreshToken: "x", expiresAt: 99999999999999 },
    { id: "atrapa-b", label: "KONTO B", env: "sandbox", accessToken: "tok-b", refreshToken: "x", expiresAt: 99999999999999 },
  ],
  activeId: "atrapa-a",
};

const offers = [
  // Przypadek ze zgłoszenia 09.11: przód i tył w galerii I w opisie; nowy jest tylko przód.
  {
    id: "70100000001",
    token: "tok-a",
    name: "Oway Soothing Remedy krem kojący 50 ml",
    ean: EAN,
    images: [FRONT, BACK],
    description: { sections: [{ items: [T("<h1>Oway Soothing Remedy</h1>")] }, { items: [I(FRONT), T("<p>Krem kojący</p>")] }, { items: [I(BACK)] }, { items: [T("<p>Skład: aqua</p>")] }] },
  },
  // Drugie konto, ten sam EAN: w opisie tylko przód, w galerii trzy zdjęcia.
  {
    id: "70200000001",
    token: "tok-b",
    name: "OWAY Soothing Remedy 50ml",
    ean: EAN,
    images: [FRONT, BACK, EXTRA],
    description: { sections: [{ items: [I(FRONT), T("<p>Oway — krem kojący</p>")] }] },
  },
];

// `--many=N` (test wydajności „wybranych zdjęć”, 03.12): N dodatkowych ofert z tym samym EAN-em na obu kontach,
// po 8 zdjęć w galerii i 2 w opisie — duża grupa, przy której liczy się, czy klik przerysowuje wszystkie wiersze.
const manyArg = process.argv.find((a) => a.startsWith("--many="));
const MANY = manyArg ? Math.max(0, Math.min(400, Number(manyArg.slice(7)) || 0)) : 0;
const POOL = M.fixtures.slice(0, 24).map((f) => f.url);
for (let i = 0; i < MANY; i++) {
  const imgs = Array.from({ length: 8 }, (_, k) => POOL[(i + k) % POOL.length]);
  offers.push({
    id: String(70300000000 + i),
    token: i % 2 === 0 ? "tok-a" : "tok-b",
    name: `Oway Soothing Remedy 50 ml — wariant ${i + 1}`,
    ean: EAN,
    images: imgs,
    description: { sections: [{ items: [I(imgs[0]), T(`<p>Opis ${i + 1}</p>`)] }, { items: [I(imgs[3])] }] },
  });
}

(async () => {
  const mock = await startAllegroMock({ offers, descriptionImagesInGallery: true });
  if (process.argv.includes("--write-accounts")) {
    const dir = path.join(__dirname, "..", "..", ".data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "allegro-accounts.json"), JSON.stringify(ACCOUNTS_JSON));
  }
  console.log(`ATRAPA ${mock.origin} EAN ${EAN}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
