/**
 * AUDYT: izolowany `next dev` na atrapie Allegro (bez .env.local, bez Upstash, bez klucza Anthropic).
 * - atrapa Allegro z tests/helpers/allegro-mock.js na 127.0.0.1 (losowy port), oferty z polskimi znakami,
 * - .data/allegro-accounts.json z kontem-atrapą (sandbox),
 * - next dev na porcie 3005 z blokadą sieci (wyjątek: fonty Google dla next/font).
 * Zatrzymanie: zabić drzewo procesu tego skryptu. Sprzątanie .data/ — ręcznie po teście.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const ROOT = path.join(__dirname, "..", "..");
const { startAllegroMock } = require(path.join(ROOT, "tests", "helpers", "allegro-mock"));

if (fs.existsSync(path.join(ROOT, ".env.local")) || fs.existsSync(path.join(ROOT, ".env.development.local"))) {
  console.error("ODMOWA: istnieje .env.local / .env.development.local — izolacja niepewna.");
  process.exit(1);
}

const LONG = "Bardzo długa nazwa oferty z polskimi znakami zażółć gęślą jaźń ".repeat(3).trim();
const offers = [
  { id: "10000000001", name: "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml", ean: "5900000000011", stockAvailable: 7, republish: true },
  { id: "10000000002", name: "Krem nawilżający do twarzy z kwasem hialuronowym 50 ml", ean: "5900000000011", stockAvailable: 3 },
  { id: "10000000003", name: "NIVEA Creme krem uniwersalny 150 ml", ean: "4005808000000", stockAvailable: 4 },
  { id: "10000000004", name: "Żel pod prysznic Łagodny Ślimak 400 ml", ean: "5900000000028", stockAvailable: 0, status: "ENDED" },
  { id: "10000000005", name: "Zestaw prezentowy: perfumy 50 ml + balsam 100 ml", ean: "5900000000035", stockAvailable: 2, republish: true },
  { id: "10000000006", name: LONG.slice(0, 75), ean: "5900000000042", stockAvailable: 12 },
].map((o) => ({
  token: "atrapa-token",
  description: { sections: [{ items: [{ type: "TEXT", content: `<p>Opis: ${o.name}. Zażółć gęślą jaźń.</p>` }] }] },
  images: [],
  price: 49.99,
  ...o,
}));

(async () => {
  const mock = await startAllegroMock({ offers, listFiltersAndPages: true });
  const dataDir = path.join(ROOT, ".data");
  fs.mkdirSync(dataDir, { recursive: true });
  const acc = path.join(dataDir, "allegro-accounts.json");
  if (!fs.existsSync(acc)) {
    fs.writeFileSync(acc, JSON.stringify({
      accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: "atrapa-token", refreshToken: "atrapa-refresh", expiresAt: 99999999999999 }],
      activeId: "atrapa",
    }));
  }
  fs.writeFileSync(path.join(__dirname, "..", "logi", "atrapa-dev.json"), JSON.stringify({ origin: mock.origin, pid: process.pid }));
  const guard = process.env.AUDYT_GUARD; // ścieżka do siec-blokada.cjs bez spacji
  const env = {
    ...process.env,
    APP_PASSWORD: "",
    ALLEGRO_ENV: "sandbox",
    ALLEGRO_CLIENT_ID: "atrapa",
    ALLEGRO_CLIENT_SECRET: "atrapa",
    ALLEGRO_REDIRECT_URI: "http://localhost:3005/api/allegro/callback",
    ALLEGRO_API_BASE_OVERRIDE: mock.origin,
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
    ANTHROPIC_API_KEY: "",
    CRON_SECRET: "atrapa-cron",
    NEXT_TELEMETRY_DISABLED: "1",
    AUDYT_SIEC_ZEZWOL: "fonts.googleapis.com,fonts.gstatic.com",
    NODE_OPTIONS: guard ? `--require ${guard}` : "",
  };
  const child = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", "3005"], { cwd: ROOT, env, stdio: "inherit" });
  // Co 20 s zapis dziennika atrapy (do asercji „zero zapisów”).
  const dump = () => fs.writeFileSync(path.join(__dirname, "..", "logi", "atrapa-dev-calls.json"), JSON.stringify(mock.calls, null, 0));
  const t = setInterval(dump, 5000);
  const stop = () => { clearInterval(t); dump(); try { child.kill(); } catch {} mock.close(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  child.on("exit", (code) => { clearInterval(t); dump(); console.log("next dev zakończony", code); mock.close(); process.exit(code ?? 0); });
})();
