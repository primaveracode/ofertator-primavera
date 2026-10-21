#!/usr/bin/env node
/**
 * KOREKTA DANYCH HISTORYCZNYCH — dziennik decyzji o duplikatach.
 *
 * 🔴 SKRYPT NIE ZOSTAŁ URUCHOMIONY. Wymaga wyraźnej zgody właściciela konta.
 *
 * ===========================================================================
 * PO CO TO JEST
 * ===========================================================================
 * Do 2026-09-16 moduł „Duplikaty ofert" zapisywał w dzienniku `result: "ok"`
 * na podstawie samego braku błędu przypisanego do oferty — stan oferty NIGDY
 * nie był po zapisie odczytywany. Każdy taki wpis znaczy więc wyłącznie
 * „polecenie END zostało wysłane", a nie „oferta została zamknięta".
 *
 * `lib/dedup-store.ts` mapuje te wpisy przy ODCZYCIE na `CLOSE_REQUESTED`
 * + `legacy: true`, więc UI już nie kłamie. Ten skrypt idzie krok dalej:
 * sprawdza w Allegro, co się z tymi ofertami NAPRAWDĘ stało, i — wyłącznie
 * na jawne żądanie — zapisuje rozstrzygnięty stan z powrotem do dziennika.
 *
 * ===========================================================================
 * CO ROBI, A CZEGO NIE ROBI
 * ===========================================================================
 * ✅ Czyta dziennik `dedup-audit` z magazynu (Upstash albo `.data/`).
 * ✅ Dla każdego wpisu `legacy` o decyzji END czyta `GET /sale/product-offers/{id}`
 *    i sprawdza `publication.status`.
 * ✅ Wypisuje raport i zapisuje go do pliku JSON.
 * 🔴 NIE wysyła do Allegro NICZEGO poza odczytami. Nie kończy, nie przywraca,
 *    nie zmienia ofert — nawet tych, które okażą się nadal aktywne. Decyzja,
 *    co z nimi zrobić, należy do człowieka.
 * 🔴 Dziennik nadpisuje TYLKO z flagą `--apply`. Bez niej to czysty podgląd.
 *
 * ===========================================================================
 * JAK URUCHOMIĆ
 * ===========================================================================
 *   1) Skompiluj warstwę serwerową (ten sam krok co w testach):
 *        npx tsc -p tests/tsconfig.server.json
 *   2) Podgląd — NIC nie zmienia:
 *        node scripts/dedup-audit-recheck.mjs --account=<ID_KONTA>
 *   3) Zapis skorygowanych statusów (dopiero po przejrzeniu raportu):
 *        node scripts/dedup-audit-recheck.mjs --account=<ID_KONTA> --apply
 *
 * Zmienne środowiskowe: skrypt sam wczytuje `.env.local` z katalogu projektu
 * (od 21.10 — wcześniej NIE wczytywał i bez Upstash czytał pusty `.data/`,
 * meldując fałszywie „nic do korygowania”). Zmienne już ustawione w powłoce wygrywają.
 * ⚠️ Uruchomienie na tym komputerze pracuje na PRODUKCYJNYM Redisie, jeśli
 *    `UPSTASH_REDIS_REST_URL` jest wypełnione. Podgląd jest bezpieczny (czyta),
 *    ale `--apply` zapisuje do produkcyjnego dziennika.
 */
import path from "node:path";
import fs from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "..", "tests", "out-server");

// `.env.local` MUSI być wczytany przed załadowaniem `lib/storage.js` — magazyn
// wybiera Upstash albo pliki przy pierwszym imporcie (pakiet P6).
const ENV_FILE = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(ENV_FILE)) {
  const before = { ...process.env };
  process.loadEnvFile(ENV_FILE);
  for (const [k, v] of Object.entries(before)) process.env[k] = v; // powłoka wygrywa
}
console.log(
  process.env.UPSTASH_REDIS_REST_URL
    ? "Magazyn: Upstash (z .env.local / powłoki) — to mogą być dane PRODUKCYJNE."
    : "Magazyn: pliki .data/ (Upstash nieskonfigurowany).",
);

if (!fs.existsSync(OUT)) {
  console.error(
    "Brak skompilowanej warstwy serwerowej. Uruchom najpierw:\n" +
      "  npx tsc -p tests/tsconfig.server.json",
  );
  process.exit(1);
}

// Alias „@/…" → skompilowane pliki (tsc nie przepisuje aliasów w emitowanym JS).
const require_ = Module.createRequire(import.meta.url);
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === "string" && request.startsWith("@/")) {
    return originalResolve.call(this, path.join(OUT, request.slice(2)), ...rest);
  }
  return originalResolve.call(this, request, ...rest);
};

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const accountArg = args.find((a) => a.startsWith("--account="));
const ACCOUNT_ID = accountArg ? accountArg.slice("--account=".length) : null;

if (!ACCOUNT_ID) {
  console.error("Podaj konto: --account=<ID_KONTA>");
  process.exit(1);
}

const { allegroFetchForAccount } = require_(path.join(OUT, "lib", "allegro.js"));
const storage = require_(path.join(OUT, "lib", "storage.js"));

const AUDIT_KEY = "dedup-audit";
/** Statusy, w których oferta JEST widoczna i sprzedaje się na Allegro. */
const LIVE = new Set(["ACTIVE", "ACTIVATING"]);

async function readStatus(offerId) {
  try {
    const res = await allegroFetchForAccount(
      ACCOUNT_ID,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET", cache: "no-store" },
    );
    if (res.status === 404) return { status: "NIE_ISTNIEJE", ended: true };
    if (!res.ok) return { status: null, ended: null, error: `HTTP ${res.status}` };
    const data = await res.json();
    const status = String(data?.publication?.status ?? "").toUpperCase();
    if (!status) return { status: null, ended: null, error: "brak statusu publikacji" };
    return { status, ended: !LIVE.has(status) };
  } catch (err) {
    return { status: null, ended: null, error: err?.message ?? "błąd odczytu" };
  }
}

async function main() {
  const store = (await storage.readJson(AUDIT_KEY)) ?? { entries: [] };
  const entries = Array.isArray(store.entries) ? store.entries : [];

  // Bierzemy wyłącznie wpisy, które TWIERDZIŁY, że coś zamknięto, a nie mogły
  // tego wiedzieć: stary `result: "ok"` przy decyzji END.
  const suspect = entries.filter(
    (e) => e.accountId === ACCOUNT_ID && e.decision === "END" && e.result === "ok",
  );

  console.log(`Wpisów w dzienniku: ${entries.length}`);
  console.log(`Do sprawdzenia (decyzja END + stary status "ok"): ${suspect.length}`);
  if (suspect.length === 0) {
    console.log("Nie ma czego korygować.");
    return;
  }

  const report = [];
  let confirmed = 0;
  let stillActive = 0;
  let unknown = 0;

  // Sekwencyjnie i powoli — to skrypt jednorazowy, a nie operacja masowa.
  // Nie ma powodu wchodzić w limit zapytań dla korekty dziennika.
  for (const [i, entry] of suspect.entries()) {
    const check = await readStatus(entry.offerId);
    let result;
    if (check.ended === true) {
      result = "CLOSE_CONFIRMED";
      confirmed++;
    } else if (check.ended === false) {
      // 🔴 To są oferty, o których dziennik mówił „zakończono", a które
      // do dziś są wystawione. Dokładnie ten objaw zgłosił użytkownik.
      result = "INCONSISTENT";
      stillActive++;
    } else {
      result = "VERIFICATION_PENDING";
      unknown++;
    }
    report.push({
      offerId: entry.offerId,
      name: entry.name,
      ean: entry.ean,
      kiedy: new Date(entry.timestamp).toISOString(),
      staryStatus: "ok",
      odczytanyStatus: check.status,
      nowyStatus: result,
      blad: check.error,
    });
    process.stdout.write(
      `\r  sprawdzono ${i + 1}/${suspect.length}  (potwierdzone ${confirmed}, ` +
        `nadal aktywne ${stillActive}, nieustalone ${unknown})`,
    );
  }
  process.stdout.write("\n\n");

  const outFile = path.join(
    process.cwd(),
    `dedup-audit-recheck-${ACCOUNT_ID}-${Date.now()}.json`,
  );
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), "utf8");

  console.log(`PODSUMOWANIE dla konta ${ACCOUNT_ID}:`);
  console.log(`  potwierdzone zakończenie .... ${confirmed}`);
  console.log(`  NADAL AKTYWNE (rozbieżność) . ${stillActive}`);
  console.log(`  nie udało się odczytać ...... ${unknown}`);
  console.log(`Raport: ${outFile}`);

  if (stillActive > 0) {
    console.log(
      `\n🔴 ${stillActive} ofert było w dzienniku opisanych jako zakończone, ` +
        "a nadal jest wystawionych. To są duplikaty, które nigdy nie zniknęły.",
    );
  }

  if (!APPLY) {
    console.log(
      "\nTryb PODGLĄDU — dziennik NIE został zmieniony. " +
        "Aby zapisać skorygowane statusy, uruchom ponownie z --apply.",
    );
    return;
  }

  const byId = new Map(report.map((r) => [`${r.offerId}|${r.kiedy}`, r.nowyStatus]));

  // Blokada obejmuje ODCZYT i zapis (pakiet P6): dziennik czytamy na świeżo pod
  // blokadą, żeby nie nadpisać wpisów dopisanych przez aplikację w trakcie
  // sprawdzania (wcześniej zapisywana była lista sprzed kilku minut).
  await storage.withLock(AUDIT_KEY, async () => {
    const fresh = (await storage.readJson(AUDIT_KEY)) ?? { entries: [] };
    const current = Array.isArray(fresh.entries) ? fresh.entries : [];
    const updated = current.map((e) => {
      const key = `${e.offerId}|${new Date(e.timestamp).toISOString()}`;
      const corrected = byId.get(key);
      if (!corrected || e.accountId !== ACCOUNT_ID || e.result !== "ok") return e;
      return {
        ...e,
        result: corrected,
        legacy: true,
        message:
          `[korekta ${new Date().toISOString().slice(0, 10)}] status ustalony ponownym ` +
          "odczytem z Allegro; pierwotny wpis nie był weryfikowany.",
      };
    });
    await storage.writeJson(AUDIT_KEY, { ...fresh, entries: updated });
  });
  console.log("\nDziennik zaktualizowany.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
