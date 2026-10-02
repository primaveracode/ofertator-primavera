/**
 * Używany przez test regresji Duplikatów (tests/dedup-regression.test.js)
 * i przez pomiary wydajności (scripts/perf/).
 *
 * Deterministyczny generator kont testowych dla pomiarów wydajności Duplikatów.
 * Ten sam `size` + `seed` = identyczne oferty (warunek testu regresji wyników).
 *
 * Struktura (zbliżona do perfumerii):
 *  - produkty z EAN-13 (poprawna cyfra kontrolna), na produkt 1–4 oferty:
 *    62 % × 1, 22 % × 2, 11 % × 3, 5 % × 4  → ok. 40 % ofert w grupach,
 *  - duplikaty mają lekko inne tytuły (kolejność słów, dopiski SEO),
 *  - 5 % grup to warianty na wspólnym EAN (inna pojemność/kolor), 4 % to zestawy,
 *  - 3 % ofert bez EAN, 1 % z błędnym EAN, 5 % zakończonych,
 *  - opis 3–5 sekcji (~3–6 kB tekstu) + zdjęcia, galeria 6 zdjęć.
 *    Słownik opisów NIE zawiera słów sygnałów zestawu (np. „opakowanie" pasuje do
 *    wzorca wielopaku) — inaczej każda grupa byłaby „do weryfikacji" i test regresji
 *    nie ćwiczyłby ścieżki czystego duplikatu.
 */
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BRANDS = ["Lancome", "Dior", "Chanel", "Yves Saint Laurent", "Hugo Boss", "Calvin Klein", "Versace", "Armani", "Paco Rabanne", "Givenchy", "Guerlain", "Maybelline", "L'Oreal", "Vichy", "La Roche-Posay", "Bioderma", "OPI", "Essie", "Clinique", "Estee Lauder"];
const LINES = ["Idole", "Sauvage", "Coco Mademoiselle", "Libre", "Bottled", "Eternity", "Eros", "Acqua di Gio", "1 Million", "L'Interdit", "Shalimar", "Color Sensational", "Revitalift", "Mineral 89", "Effaclar", "Sensibio", "Infinite Shine", "Gel Couture", "Moisture Surge", "Advanced Night Repair"];
const TYPES = ["woda perfumowana", "woda toaletowa", "krem do twarzy", "serum", "pomadka", "lakier do paznokci", "tusz do rzęs", "płyn micelarny", "balsam do ciała", "żel pod prysznic"];
const VOLUMES = [15, 30, 50, 75, 100, 125, 200];
const COLORS = ["red", "pink", "nude", "czerwony", "różowy", "beżowy", "black", "gold"];
const SEO = ["oryginał", "nowość", "folia", "dla kobiet", "dla mężczyzn", "prezent", "bestseller", "trwały", "intensywny"];
const WORDS = "zapach nuty głowy serca bazy kompozycja trwałość skóra nawilżenie formuła składniki aktywne witamina olejek ekstrakt delikatny codzienny stosowanie aplikacja efekt cera wrażliwa przebadany dermatologicznie produkt flakon atomizer elegancki klasyczny kwiatowy drzewny orientalny świeży cytrusowy piżmo wanilia bergamotka jaśmin róża paczula".split(" ");

function ean13(r) {
  let d = "590";
  for (let i = 0; i < 9; i++) d += Math.floor(r() * 10);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  return d + ((10 - (sum % 10)) % 10);
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const hex = (r, n) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join("");

function paragraph(r, words) {
  const out = [];
  for (let i = 0; i < words; i++) out.push(pick(r, WORDS));
  out[0] = out[0][0].toUpperCase() + out[0].slice(1);
  return out.join(" ") + ".";
}

function generateAccount(size, seed = 42) {
  const r = mulberry32(seed + size);
  const offers = [];
  let nextId = 17000000000;
  while (offers.length < size) {
    const x = r();
    const k = x < 0.62 ? 1 : x < 0.84 ? 2 : x < 0.95 ? 3 : 4;
    const brand = pick(r, BRANDS);
    const line = pick(r, LINES);
    const type = pick(r, TYPES);
    const vol = pick(r, VOLUMES);
    const ean = ean13(r);
    const basePrice = Math.round((20 + r() * 380) * 100) / 100;
    const variantGroup = k > 1 && r() < 0.05;
    const setGroup = k > 1 && r() < 0.04;
    for (let j = 0; j < k && offers.length < size; j++) {
      const id = String(nextId++);
      let v = vol;
      let color = "";
      if (variantGroup && j > 0) v = pick(r, VOLUMES);
      if (variantGroup && type.includes("pomadka")) color = pick(r, COLORS);
      const seo = j === 0 ? "" : " " + pick(r, SEO);
      let name = `${brand} ${line} ${type} ${v} ml${color ? " " + color : ""}${seo}`;
      if (j === 2) name = `${type} ${brand} ${line} ${v}ml${seo}`;
      if (setGroup && j === 1) name = `Zestaw ${brand} ${line} ${type} ${v} ml + balsam 100 ml`;
      name = name.slice(0, 75);
      const roll = r();
      const rawEan = roll < 0.03 ? null : roll < 0.04 ? ean.slice(0, 12) + ((Number(ean[12]) + 1) % 10) : ean;
      const images = Array.from({ length: 6 }, (_, n) => `https://a.allegroimg.com/original/${hex(r, 6)}/${id}-${n + 1}`);
      const sections = [];
      const nSec = 3 + Math.floor(r() * 3);
      for (let s = 0; s < nSec; s++) {
        const items = [{ type: "TEXT", content: `<h2>${paragraph(r, 4)}</h2><p>${paragraph(r, 90 + Math.floor(r() * 80))}</p><ul><li>${paragraph(r, 8)}</li><li>${paragraph(r, 8)}</li></ul>` }];
        if (s % 2 === 0) items.unshift({ type: "IMAGE", url: images[(s % 5) + 1] });
        sections.push({ items });
      }
      offers.push({
        id,
        name,
        status: r() < 0.05 ? "ENDED" : "ACTIVE",
        ean: rawEan,
        price: Math.round(basePrice * (setGroup && j === 1 ? 1.9 : 0.9 + r() * 0.2) * 100) / 100,
        stock: Math.floor(r() * 80),
        sold: Math.floor(r() * 300),
        visits: Math.floor(r() * 40000),
        watchers: Math.floor(r() * 120),
        externalId: String(1000000 + Math.floor(r() * 9000000)),
        images,
        description: { sections },
      });
    }
  }
  return offers;
}

/** Pełna odpowiedź `GET /sale/product-offers/{id}` (bez danych handlowych — jak realne Allegro). */
function productOfferPayload(o) {
  return {
    id: o.id,
    name: o.name,
    publication: { status: o.status },
    sellingMode: { format: "BUY_NOW", price: { amount: String(o.price), currency: "PLN" } },
    stock: { available: o.stock },
    parameters: o.ean
      ? [{ id: "225693", name: "EAN (GTIN)", values: [o.ean], valuesIds: null, rangeValue: null, options: { isGTIN: true } }]
      : [{ id: "17448", name: "Stan", values: ["Nowy"] }],
    images: o.images,
    description: o.description,
    external: { id: o.externalId },
    category: { id: "257683" },
    delivery: { handlingTime: "PT24H" },
  };
}

function listItem(o) {
  return {
    id: o.id,
    name: o.name,
    publication: { status: o.status, startedAt: "2026-01-10T09:00:00Z" },
    sellingMode: { price: { amount: String(o.price), currency: "PLN" } },
    stock: { available: o.stock, sold: o.sold },
    stats: { watchersCount: o.watchers, visitsCount: o.visits },
    external: { id: o.externalId },
    primaryImage: { url: o.images[0] },
  };
}

module.exports = { generateAccount, productOfferPayload, listItem };
