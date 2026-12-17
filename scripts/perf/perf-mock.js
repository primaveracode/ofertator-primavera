// Atrapa API Allegro do pomiarów wydajności WSZYSTKICH narzędzi. Port 4479.
//
// Od 15.12.2026 to nakładka na pełną atrapę testów (`tests/helpers/allegro-mock.js`):
// ta sama logika odczytów, poleceń, PATCH-y i katalogu, plus opóźnienie i przełączanie
// rozmiaru konta w locie. Dane: `tests/helpers/dedup-perf-data.js` (deterministyczne,
// te same co w teście regresji Duplikatów).
//
//   GET /__size?n=1000      — nowe konto z N ofertami (zeruje liczniki)
//   GET /__latency?ms=40    — opóźnienie każdej odpowiedzi
//   GET /__stats            — liczniki: productOffer, list, bytes, perPath
//
// Zapisy (PATCH, polecenia) trafiają wyłącznie do pamięci atrapy — żadnych połączeń z Allegro.
const http = require("node:http");
const path = require("node:path");
const REPO = path.join(__dirname, "..", "..");
const { startAllegroMock } = require(path.join(REPO, "tests", "helpers", "allegro-mock.js"));
const { generateAccount } = require(path.join(REPO, "tests", "helpers", "dedup-perf-data.js"));

let inner = null;
let promoIds = [];
let offersCount = 0;
let active = 0;
let latencyMs = Number(process.env.LAT ?? 40);
const stats = { productOffer: 0, list: 0, bytes: 0, perPath: {} };

const CATEGORIES = {
  "1": { name: "Uroda", parent: null },
  "257682": { name: "Perfumy", parent: "1" },
  "257683": { name: "Perfumy damskie", parent: "257682" },
};

/** Oferta generatora → scenariusz atrapy testów (`OfferSpec`). */
function toSpec(o, i) {
  return {
    republish: i % 7 === 0, // 10: co 7. oferta z wznawianiem
    id: o.id,
    name: o.name,
    status: o.status,
    ean: o.ean ?? undefined,
    price: o.price,
    stockAvailable: o.stock,
    sold: o.sold,
    visitsCount: o.visits,
    watchersCount: o.watchers,
    externalId: o.externalId,
    images: o.images,
    description: o.description,
    categoryId: "257683",
  };
}

async function setSize(n) {
  if (inner) await inner.close();
  const gen = generateAccount(n);
  offersCount = gen.length;
  active = gen.filter((o) => o.status === "ACTIVE").length;
  // Karta produktu dla co 10. EAN-u (08 ścieżka C, 09 wyszukiwanie w katalogu).
  // Promowanie (06): co 20. aktywna oferta ma pakiet bazowy.
  promoIds = gen.filter((o, i) => o.status === "ACTIVE" && i % 20 === 0).map((o) => o.id);
  const products = {};
  gen.forEach((o, i) => {
    if (o.ean && i % 10 === 0) products[`prod-${o.id}`] = { name: o.name, images: o.images.slice(0, 3), gtins: [o.ean] };
  });
  inner = await startAllegroMock({ offers: gen.map((o, i) => toSpec(o, i)), categories: CATEGORIES, products, listFiltersAndPages: true });
  stats.productOffer = stats.list = stats.bytes = 0;
  stats.perPath = {};
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/__size") {
    return setSize(Number(url.searchParams.get("n"))).then(() => res.end(JSON.stringify({ size: offersCount, active })));
  }
  if (url.pathname === "/__latency") {
    latencyMs = Number(url.searchParams.get("ms"));
    return res.end("ok");
  }
  if (url.pathname === "/__stats") return res.end(JSON.stringify(stats));

  const key = `${req.method} ${url.pathname.replace(/\d{6,}/g, "{id}").replace(/[0-9a-f-]{36}/g, "{uuid}")}`;
  stats.perPath[key] = (stats.perPath[key] || 0) + 1;
  if (/^\/sale\/product-offers\/\d+$/.test(url.pathname) && req.method === "GET") stats.productOffer++;
  if (url.pathname === "/sale/offers" && req.method === "GET") stats.list++;

  // GET /sale/offers/promo-options — brak w atrapie testów (06 „promowanie”).
  if (url.pathname === "/sale/offers/promo-options" && req.method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? 5000);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const page = promoIds.slice(offset, offset + limit).map((offerId) => ({ offerId, basePackage: { id: "emphasized10d" } }));
    const payload = JSON.stringify({ promoOptions: page, count: page.length, totalCount: promoIds.length });
    stats.bytes += payload.length;
    return setTimeout(() => { res.writeHead(200, { "Content-Type": "application/vnd.allegro.public.v1+json" }); res.end(payload); }, latencyMs);
  }

  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const target = new URL(req.url, inner.origin);
    const fwd = http.request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (r) => {
      const out = [];
      r.on("data", (c) => out.push(c));
      r.on("end", () => {
        const payload = Buffer.concat(out);
        stats.bytes += payload.length;
        setTimeout(() => {
          res.writeHead(r.statusCode, r.headers);
          res.end(payload);
        }, latencyMs);
      });
    });
    fwd.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    fwd.end(body);
  });
});

setSize(Number(process.env.SIZE ?? 100)).then(() => {
  server.listen(4479, "127.0.0.1", () => console.log("perf-mock 127.0.0.1:4479 size", offersCount));
});
