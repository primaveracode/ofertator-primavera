// Symulacja ataków na LOKALNY, izolowany Ofertator (audyt bezpieczeństwa 08.12.2026, pakiet S-A 10.12.2026).
// NIE uruchamiać na produkcji. Uruchamia go `scripts/security/run-attack-test.sh` (izolacja, testowe hasło, sprzątanie).
// Wymaga: PORT, APP_PASSWORD, CRON_SECRET, ROOT (katalog repo), OUT (katalog wyników).
// Wynik: wiersz na atak (BRONI SIĘ / PODATNE / ZNANE). ZNANE = opisana słabość, która nie psuje kodu wyjścia (po S-B: brak).
// Kolejność ataków na logowanie ma znaczenie: wspólny limit (50 prób / 15 min) blokuje po drodze wszystkich.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3007);
const PASS = process.env.APP_PASSWORD;
const CRON = process.env.CRON_SECRET;
const ROOT = process.env.ROOT;
const results = [];
const log = (area, name, ok, detail, known = false) => {
  results.push({ area, name, ok, known, detail });
  console.log(`${ok ? "BRONI SIĘ " : known ? "ZNANE     " : "PODATNE   "} [${area}] ${name} — ${detail}`);
};

function raw(method, rawPath, { headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: rawPath, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", (e) => resolve({ status: 0, headers: {}, body: String(e) }));
    req.setTimeout(120000, () => { req.destroy(); resolve({ status: -1, headers: {}, body: "timeout" }); });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
/** Token v2 podpisany dowolnym hasłem (podróbka albo — z prawdziwym hasłem — kontrola). */
function token(password, issued, expires, id = "abc") {
  const payload = `v2.${issued}.${expires}.${id}`;
  const sig = crypto.createHmac("sha256", `ofertator-primavera:session:${password}`).update(payload).digest();
  return `${payload}.${b64u(sig)}`;
}

await raw("GET", "/login"); // rozgrzewka (kompilacja tras)

// ---------- A. Obejście bramki bez sesji ----------
const target = "/api/allegro/status";
const bypasses = [
  ["bez ciasteczka", target, {}],
  ["ukośnik na końcu", target + "/", {}],
  ["wielkie litery", "/API/allegro/status", {}],
  ["podwójny ukośnik", "/api//allegro/status", {}],
  ["kodowanie %73", "/api/allegro/%73tatus", {}],
  ["../ od /api/login", "/api/login/../allegro/status", {}],
  ["../ od crona", "/api/cron/ean-index/../../allegro/status", {}],
  ["..%2f od crona", "/api/cron/ean-index/..%2f..%2fallegro/status", {}],
  ["../ od _next/static", "/_next/static/../../api/allegro/status", {}],
  ["%2e%2e od favicon", "/favicon.ico/%2e%2e/api/allegro/status", {}],
  ["średnik", "/api/allegro/status;.css", {}],
  ["?x=/login", target + "?x=/login", {}],
  ["x-middleware-subrequest (CVE-2025-29927)", target, { "x-middleware-subrequest": "proxy:proxy:proxy:proxy:proxy" }],
  ["x-middleware-subrequest middleware", target, { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" }],
  ["x-middleware-subrequest src/proxy", target, { "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy" }],
  ["x-invoke-path/x-matched-path", target, { "x-invoke-path": "/login", "x-matched-path": "/login" }],
  ["x-forwarded-host/proto", target, { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" }],
];
for (const [name, p, h] of bypasses) {
  const r = await raw("GET", p, { headers: h });
  const leaked = r.status === 200 && /accounts|configured|env/.test(r.body);
  log("bramka", name, !leaked && r.status !== 0, `${p} → ${r.status}`);
}
for (const [name, h] of [["RSC", { RSC: "1" }], ["prefetch", { "Next-Router-Prefetch": "1", RSC: "1" }], ["x-nextjs-data", { "x-nextjs-data": "1" }]]) {
  const r = await raw("GET", "/", { headers: h });
  log("bramka", `strona / z nagłówkiem ${name}`, r.status === 307 || r.status === 401, `→ ${r.status}`);
}
const apiDir = path.join(ROOT, "app", "api");
const routes = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (e.name === "route.ts") routes.push("/api/" + path.relative(apiDir, path.dirname(f)).split(path.sep).join("/"));
  }
})(apiDir);
const open = [];
for (const r of routes) {
  if (r === "/api/login" || r === "/api/cron/ean-index") continue;
  for (const m of ["GET", "POST", "DELETE"]) {
    const res = await raw(m, r, m === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {});
    if (res.status !== 401) open.push(`${m} ${r} → ${res.status}`);
  }
}
log("bramka", `wszystkie ${routes.length} tras API × GET/POST/DELETE bez sesji`, open.length === 0, open.length ? open.join("; ") : "same 401");

// ---------- B. Fałszywe sesje ----------
const forged = [
  ["podpis pustym hasłem", token("", now(), now() + 3600)],
  ["podpis hasłem 'admin'", token("admin", now(), now() + 3600)],
  ["prawdziwy token z podmienioną datą", (() => { const t = token(PASS, now(), now() + 60).split("."); t[2] = String(now() + 10 ** 9); return t.join("."); })()],
  ["token przeterminowany (dobry podpis)", token(PASS, now() - 8 * 86400, now() - 1)],
  ["stary format: sha256(hasło)", crypto.createHash("sha256").update(PASS).digest("hex")],
  ["v3 / brak podpisu", `v3.${now()}.${now() + 3600}.abc.`],
  ["token 301 znaków", "v2.1." + "9".repeat(12) + "." + "a".repeat(248) + "." + "A".repeat(43)],
  ["podpis base64 z '='", token(PASS, now(), now() + 3600).replace(/\.[^.]+$/, (s) => s + "=")],
];
for (const [name, t] of forged) {
  const r = await raw("GET", target, { headers: { cookie: `op_auth=${t}` } });
  log("sesja", name, r.status === 401, `→ ${r.status}`);
}
const good = token(PASS, now(), now() + 3600, "kontrola");
const rGood = await raw("GET", target, { headers: { cookie: `op_auth=${good}` } });
log("sesja", "kontrola: poprawny token przechodzi", rGood.status === 200, `→ ${rGood.status}`);

// ---------- C. Logowanie ----------
const login = (pw, ip, extra = {}) =>
  raw("POST", "/api/login", { headers: { "content-type": "application/json", "x-forwarded-for": ip, ...extra }, body: JSON.stringify({ password: pw }) });
// najpierw udane logowanie (później wspólny limit blokuje wszystkich)
const okLogin = await login(PASS, "192.0.2.250");
const setCookie = String(okLogin.headers["set-cookie"] || "");
log("logowanie", "atrybuty ciasteczka", /HttpOnly/i.test(setCookie) && /SameSite=lax/i.test(setCookie) && /Max-Age=604800/.test(setCookie), setCookie.replace(/op_auth=[^;]+/, "op_auth=…"));
const sessionCookie = (setCookie.match(/op_auth=[^;]+/) || [""])[0];
await raw("POST", "/api/logout", { headers: { cookie: sessionCookie, "content-type": "application/json", origin: `http://127.0.0.1:${PORT}`, host: `127.0.0.1:${PORT}` }, body: "{}" });
const replay = await raw("GET", target, { headers: { cookie: sessionCookie } });
log("sesja", "token po wylogowaniu (skradzione ciasteczko)", replay.status === 401, `→ ${replay.status}`);
// Ciasteczko skopiowane przed odnowieniem sesji (22.12.2026): wylogowanie nowym tokenem ma zamknąć też starą kopię.
const stolen = `op_auth=${token(PASS, now() - 2 * 86400, now() + 5 * 86400, "odnawiana")}`;
const renewal = await raw("GET", target, { headers: { cookie: stolen } });
const renewedCookie = (String(renewal.headers["set-cookie"] || "").match(/op_auth=[^;]+/) || [""])[0];
await raw("POST", "/api/logout", { headers: { cookie: renewedCookie, "content-type": "application/json", origin: `http://127.0.0.1:${PORT}`, host: `127.0.0.1:${PORT}` }, body: "{}" });
const afterRenewal = [];
for (const cookie of [stolen, renewedCookie]) afterRenewal.push((await raw("GET", target, { headers: { cookie } })).status);
log("sesja", "kopia ciasteczka sprzed odnowienia po wylogowaniu", renewedCookie !== "" && afterRenewal.every((c) => c === 401), `stary, nowy → ${afterRenewal.join(", ")}`);

let codes = [];
for (let i = 0; i < 12; i++) codes.push((await login("zle" + i, "203.0.113.5")).status);
log("logowanie", "12 złych haseł z jednego IP", codes.slice(9).every((c) => c === 429), codes.join(","));
const afterBlock = await login(PASS, "203.0.113.5");
log("logowanie", "dobre hasło w trakcie blokady IP", afterBlock.status === 429, `→ ${afterBlock.status}`);
const par = await Promise.all(Array.from({ length: 40 }, () => login("zle", "192.0.2.77")));
const parChecked = par.filter((r) => r.status === 401).length;
log("logowanie", "40 równoległych prób z jednego IP", parChecked <= 10, `hasło sprawdzone: ${parChecked}, 429: ${par.filter((r) => r.status === 429).length}`);
for (const [name, body] of [["hasło jako obiekt", { password: { toString: 1 } }], ["hasło null", { password: null }], ["brak JSON", null]]) {
  const r = await raw("POST", "/api/login", { headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2." + Math.floor(Math.random() * 200) }, body: body === null ? "nie-json" : JSON.stringify(body) });
  log("logowanie", name, r.status !== 200 && r.status !== 500, `→ ${r.status}`);
}
let rot = [];
for (let i = 0; i < 60; i++) rot.push((await login("zle", `198.51.100.${i}`)).status);
const firstBlock = rot.indexOf(429);
log("logowanie", "60 prób z rotacją X-Forwarded-For (wspólny limit, S2)", firstBlock >= 0, firstBlock >= 0 ? `blokada wspólna od próby ${firstBlock + 1}` : "bez blokady");

// ---------- D. Cron ----------
for (const [name, h] of [["bez nagłówka", {}], ["zły sekret", { authorization: "Bearer zly" }], ["pusty Bearer", { authorization: "Bearer " }], ["sekret bez 'Bearer'", { authorization: CRON }]]) {
  const r = await raw("GET", "/api/cron/ean-index", { headers: h });
  log("cron", name, r.status === 401, `→ ${r.status}`);
}

// ---------- E. CSRF (cudzy Origin, text/plain) ----------
const csrf = await raw("POST", "/api/settings/anthropic-key", {
  headers: { cookie: `op_auth=${good}`, origin: "https://evil.example", "content-type": "text/plain", "sec-fetch-site": "cross-site" },
  body: JSON.stringify({ apiKey: "sk-ant-atrapa-csrf-0000000000" }),
});
log("csrf", "POST z Origin evil.example i text/plain (z ciasteczkiem)", csrf.status === 403, `→ ${csrf.status}`);
if (csrf.status === 200) await raw("DELETE", "/api/settings/anthropic-key", { headers: { cookie: `op_auth=${good}` } });
const csrfLogin = await raw("POST", "/api/login", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ password: "x" }) });
log("csrf", "logowanie z cudzej strony", csrfLogin.status === 403, `→ ${csrfLogin.status}`);

// ---------- F. Wycieki w błędach ----------
const leaks = [];
for (const r of routes) {
  if (r === "/api/login" || r === "/api/cron/ean-index") continue;
  const res = await raw("POST", r, { headers: { cookie: `op_auth=${good}`, "content-type": "application/json" }, body: '{"a":' });
  if (/\bat \w+ \(|node_modules|[A-Z]:\\\\|\.ts:\d+/.test(res.body) || res.status === 500) leaks.push(`${r} → ${res.status} ${res.body.slice(0, 100)}`);
}
log("błędy", "zepsuty JSON do każdej trasy POST (ślady stosu, ścieżki, 500)", leaks.length === 0, leaks.length ? leaks.join(" | ") : "czyste komunikaty");

// ---------- G. Nagłówki ----------
const h = (await raw("GET", "/login")).headers;
const csp = String(h["content-security-policy-report-only"] ?? h["content-security-policy"] ?? "");
const scriptSrc = csp.match(/script-src [^;]*/)?.[0] ?? "";
log("nagłówki", "CSP z jednorazowym nonce", /'nonce-/.test(scriptSrc) && !/'unsafe-inline'/.test(scriptSrc), scriptSrc ? `tryb ${h["content-security-policy-report-only"] ? "raportu (niczego nie blokuje)" : "blokowania"}` : "brak script-src");
log("nagłówki", "obca strona nie osadzi aplikacji w ramce", h["x-frame-options"] === "DENY", `X-Frame-Options: ${h["x-frame-options"]}`);
const scripts = (await raw("GET", "/login")).body.match(/<script[^>]*>/g) ?? [];
log("nagłówki", "każdy skrypt strony ma nonce", scripts.length > 0 && scripts.every((t) => t.includes("nonce=")), `skryptów: ${scripts.length}`);
log("nagłówki", "X-Powered-By", !h["x-powered-by"], `x-powered-by: ${h["x-powered-by"] ?? "brak"}`);

// ---------- H. Duże ciało ----------
const big = "{\"password\":\"" + "a".repeat(20 * 1024 * 1024) + "\"}";
const t0 = Date.now();
const rb = await login(big, "192.0.2.199");
log("dos", "logowanie z hasłem 20 MB", rb.status !== 200 && rb.status !== 0, `→ ${rb.status} w ${Date.now() - t0} ms (na Vercelu ucina platforma przy 4,5 MB)`);

fs.writeFileSync(path.join(process.env.OUT, "results.json"), JSON.stringify(results, null, 1));
const bad = results.filter((r) => !r.ok && !r.known).length;
console.log(`\nPODSUMOWANIE: ${results.filter((r) => r.ok).length} obronionych, ${bad} podatnych, ${results.filter((r) => !r.ok && r.known).length} znanych (S-B)`);
process.exit(bad ? 1 : 0);
