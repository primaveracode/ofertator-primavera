/**
 * Atrapa API Allegro do testu UI zakładki 03 „Wyłączanie ofert” (audyt 10.12.2026, T4) — pełny serwer
 * (`next dev`) rozmawia z nią przez `ALLEGRO_API_BASE_OVERRIDE`, więc działa cały łańcuch: polecenia
 * publikacji i ilości, odczyt kontrolny, kopia stanów, historia.
 *
 * Pięć aktywnych ofert jednego konta (stan 7). Dziennik wywołań co 300 ms do pliku `MOCK_CALLS_FILE`
 * (test liczy z niego polecenia PUT — dowód, że podwójne kliknięcie nie wysłało zapisu dwa razy).
 *
 * Uruchomienie: `node scripts/audit/ui-mock-03.js [--write-accounts]` → „ATRAPA http://127.0.0.1:PORT”.
 * Całość (atrapa, serwer, test, sprzątanie): `scripts/audit/run-ui-test-03.sh`.
 */
const fs = require("fs");
const path = require("path");
const { startAllegroMock } = require(path.join(__dirname, "..", "..", "tests", "helpers", "allegro-mock.js"));

const ACCOUNTS_JSON = {
  accounts: [{ id: "atrapa", label: "ATRAPA", env: "sandbox", accessToken: "tok-a", refreshToken: "x", expiresAt: 99999999999999 }],
  activeId: "atrapa",
};

const offers = [1, 2, 3, 4, 5].map((n) => ({
  id: String(80000000000 + n),
  token: "tok-a",
  name: `Krem testowy 03 — oferta ${n}`,
  status: "ACTIVE",
  stockAvailable: 7,
}));

(async () => {
  const mock = await startAllegroMock({ offers, listFiltersAndPages: true });
  if (process.argv.includes("--write-accounts")) {
    const dir = path.join(__dirname, "..", "..", ".data");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "allegro-accounts.json"), JSON.stringify(ACCOUNTS_JSON));
  }
  const callsFile = process.env.MOCK_CALLS_FILE;
  if (callsFile) {
    // Zapis przez plik tymczasowy + rename: test nigdy nie czyta pliku w połowie zapisu.
    const dump = () => {
      try {
        fs.writeFileSync(`${callsFile}.tmp`, JSON.stringify(mock.calls));
        fs.renameSync(`${callsFile}.tmp`, callsFile);
      } catch {
        // Windows: plik akurat czytany (EPERM) — następny zapis za 300 ms.
      }
    };
    dump();
    setInterval(dump, 300);
  }
  console.log(`ATRAPA ${mock.origin}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
