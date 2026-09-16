/**
 * Uruchamianie WARSTWY SERWEROWEJ w teście — w pełnej izolacji od produkcji.
 *
 * Trzy bariery, wszystkie konieczne:
 *  1. `UPSTASH_REDIS_REST_URL/TOKEN` PUSTE → `lib/storage.ts` przechodzi na pliki,
 *     więc test nie dotyka produkcyjnego Redisa z kontami i tokenami.
 *  2. Katalog roboczy przestawiony na katalog tymczasowy → pliki `.data/` powstają
 *     TAM, a nie w repozytorium.
 *  3. `ALLEGRO_ENV=sandbox` → konta produkcyjne (env: "production") są niewidoczne,
 *     a podmiana adresu API działa wyłącznie poza produkcją.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const OUT_DIR = path.join(__dirname, "..", "out-server");

let aliasInstalled = false;

/** Mapuje `@/lib/x` na skompilowany plik w tests/out-server. */
function installPathAlias() {
  if (aliasInstalled) return;
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (typeof request === "string" && request.startsWith("@/")) {
      return original.call(this, path.join(OUT_DIR, request.slice(2)), ...rest);
    }
    return original.call(this, request, ...rest);
  };
  aliasInstalled = true;
}

/**
 * Przygotowuje środowisko i zwraca moduły serwerowe.
 * @param {Object} opts
 * @param {string} opts.apiOrigin  adres atrapy API Allegro
 */
function loadServerModules(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ofertator-dedup-test-"));
  fs.mkdirSync(path.join(dir, ".data"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".data", "allegro-accounts.json"),
    JSON.stringify({
      accounts: [
        {
          id: "konto-testowe",
          label: "ATRAPA",
          env: "sandbox",
          accessToken: "test-token",
          refreshToken: "test-refresh",
          // Daleka przyszłość — token NIE jest odświeżany, więc test nigdy nie
          // dotknie ścieżki rotacji (utrata zrotowanego tokenu jest nieodwracalna).
          expiresAt: 99999999999999,
        },
      ],
      activeId: "konto-testowe",
    }),
    "utf8",
  );

  process.chdir(dir);
  process.env.ALLEGRO_CLIENT_ID = "test-client";
  process.env.ALLEGRO_CLIENT_SECRET = "test-secret";
  process.env.ALLEGRO_REDIRECT_URI = "http://localhost:3000/api/allegro/callback";
  process.env.ALLEGRO_ENV = "sandbox";
  process.env.ALLEGRO_API_BASE_OVERRIDE = opts.apiOrigin;
  process.env.UPSTASH_REDIS_REST_URL = "";
  process.env.UPSTASH_REDIS_REST_TOKEN = "";

  installPathAlias();

  // Wymagane DOPIERO po ustawieniu zmiennych — `lib/storage.ts` czyta je przy
  // pierwszym załadowaniu modułu i zapamiętuje wybór magazynu.
  return {
    dataDir: dir,
    accountId: "konto-testowe",
    allegro: require(path.join(OUT_DIR, "lib", "allegro.js")),
    dedupApply: require(path.join(OUT_DIR, "lib", "dedup-apply.js")),
    dedupFetch: require(path.join(OUT_DIR, "lib", "dedup-fetch.js")),
    blocksApply: require(path.join(OUT_DIR, "lib", "content-blocks-apply.js")),
  };
}

/**
 * Przełącza atrapę między scenariuszami. Działa, bo `getAllegroConfig()` czyta
 * zmienne przy KAŻDYM wywołaniu — inaczej każdy scenariusz wymagałby osobnego
 * procesu Node.
 */
function useMock(apiOrigin) {
  process.env.ALLEGRO_API_BASE_OVERRIDE = apiOrigin;
}

/** Czyści magazyn między scenariuszami (lista wyjątków, dziennik, zrzuty). */
function resetStore(dataDir) {
  const dir = path.join(dataDir, ".data");
  for (const file of fs.readdirSync(dir)) {
    if (file === "allegro-accounts.json") continue;
    fs.rmSync(path.join(dir, file), { force: true });
  }
}

module.exports = { loadServerModules, useMock, resetStore, OUT_DIR };
