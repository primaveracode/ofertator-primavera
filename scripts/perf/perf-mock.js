// Atrapa API Allegro do pomiarów wydajności (tylko odczyt). Port 4479.
// Rozmiar konta przełączany w locie: GET /__size?n=1000
// Opóźnienie każdej odpowiedzi: GET /__latency?ms=40
const http = require("node:http");
const { generateAccount, productOfferPayload, listItem } = require("../../tests/helpers/dedup-perf-data");

let offers = [];
let byId = new Map();
let latencyMs = Number(process.env.LAT ?? 40);
const stats = { productOffer: 0, list: 0, bytes: 0 };

function setSize(n) {
  offers = generateAccount(n);
  byId = new Map(offers.map((o) => [o.id, o]));
}
setSize(Number(process.env.SIZE ?? 100));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const send = (status, body) => {
    const payload = JSON.stringify(body);
    stats.bytes += payload.length;
    setTimeout(() => {
      res.writeHead(status, { "Content-Type": "application/vnd.allegro.public.v1+json" });
      res.end(payload);
    }, latencyMs);
  };
  if (url.pathname === "/__size") {
    setSize(Number(url.searchParams.get("n")));
    stats.productOffer = stats.list = stats.bytes = 0;
    return res.end(JSON.stringify({ size: offers.length, active: offers.filter((o) => o.status === "ACTIVE").length }));
  }
  if (url.pathname === "/__latency") {
    latencyMs = Number(url.searchParams.get("ms"));
    return res.end("ok");
  }
  if (url.pathname === "/__stats") return res.end(JSON.stringify(stats));

  const m = url.pathname.match(/^\/sale\/product-offers\/(\d+)$/);
  if (m && req.method === "GET") {
    stats.productOffer++;
    const o = byId.get(m[1]);
    return o ? send(200, productOfferPayload(o)) : send(404, { errors: [{ userMessage: "Brak oferty" }] });
  }
  if (url.pathname === "/sale/offers" && req.method === "GET") {
    stats.list++;
    const wanted = url.searchParams.getAll("offer.id");
    let list = wanted.length ? wanted.map((id) => byId.get(id)).filter(Boolean) : offers;
    const st = url.searchParams.getAll("publication.status");
    if (!wanted.length && st.length) list = list.filter((o) => st.includes(o.status));
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const page = wanted.length ? list : list.slice(offset, offset + limit);
    return send(200, { offers: page.map(listItem), count: page.length, totalCount: list.length });
  }
  if (url.pathname === "/me") return send(200, { id: "1", login: "ATRAPA" });
  send(404, { errors: [{ userMessage: `Atrapa nie zna ${url.pathname}` }] });
});
server.listen(4479, "127.0.0.1", () => console.log("perf-mock 127.0.0.1:4479 size", offers.length));
