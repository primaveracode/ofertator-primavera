/**
 * TRYB PLIKOWY MAGAZYNU (`.data/`) — klucze z dwukropkiem na Windowsie (21.12.2026).
 *
 * Klucze w rodzaju `dedup-snapshot:{konto}:{oferta}` mają dwukropek, a Windows nie pozwala
 * na niego w nazwie pliku. Lokalnie zapis kopii oferty w 06 kończył się błędem („Nie udało się
 * zapisać kopii oferty przed zmianą”). Produkcja (Upstash) nie była dotknięta.
 *
 * Pilnuje, że:
 *  - na Windowsie `:` w nazwie pliku zamienia się na `%3A`, na innych systemach nazwa bez zmian,
 *  - zapis, odczyt i usunięcie klucza z dwukropkiem działają w trybie plikowym,
 *  - kopia oferty 06 (`saveDedupSnapshot`) zapisuje się lokalnie.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/storage-local-file.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(name);
    console.error(`NIE PRZESZEDL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

async function main() {
  // Tryb plikowy: puste UPSTASH_*, katalog roboczy w katalogu tymczasowym.
  const env = loadServerModules({ apiOrigin: "http://127.0.0.1:9" });
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const dedupStore = require(path.join(OUT_DIR, "lib", "dedup-store.js"));
  const dataDir = path.join(env.dataDir, ".data");
  const KEY = "dedup-snapshot:konto-testowe:56000000021";

  await test("tryb plikowy (bez Upstash)", () => {
    assert.strictEqual(storage.usesSharedStore(), false);
  });

  await test("nazwa pliku: Windows zamienia dwukropek, inne systemy bez zmian", () => {
    assert.strictEqual(storage.localFileName(KEY, "win32"), "dedup-snapshot%3Akonto-testowe%3A56000000021.json");
    assert.strictEqual(storage.localFileName(KEY, "linux"), `${KEY}.json`);
    assert.strictEqual(storage.localFileName(KEY, "darwin"), `${KEY}.json`);
    // Klucze bez dwukropka — bez zmian wszędzie (istniejące pliki `.data/` dalej się czytają).
    assert.strictEqual(storage.localFileName("allegro-accounts", "win32"), "allegro-accounts.json");
    assert.strictEqual(storage.localFileName("dedup-audit", "linux"), "dedup-audit.json");
  });

  await test("zapis, odczyt i usunięcie klucza z dwukropkiem", async () => {
    await storage.writeJson(KEY, { ok: 1 });
    assert.ok(fs.existsSync(path.join(dataDir, storage.localFileName(KEY))), fs.readdirSync(dataDir).join(", "));
    assert.deepStrictEqual(await storage.readJson(KEY), { ok: 1 });
    assert.deepStrictEqual(await storage.readJsonMany([KEY, "brak:klucza"]), [{ ok: 1 }, null]);
    await storage.deleteKey(KEY);
    assert.strictEqual(await storage.readJson(KEY), null);
  });

  await test("06: kopia oferty przed zamknięciem zapisuje się lokalnie", async () => {
    const saved = await dedupStore.saveDedupSnapshot("konto-testowe", "56000000022", { id: "56000000022", name: "Zestaw" });
    assert.strictEqual(saved, true, "saveDedupSnapshot zwrócił false — kopia się nie zapisała");
    const back = await storage.readJson("dedup-snapshot:konto-testowe:56000000022");
    assert.strictEqual(back?.offer?.name, "Zestaw");
  });

  console.log(`\nstorage-local-file: ${passed} testów OK, ${failures.length} nie przeszło`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
