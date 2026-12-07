/*
 * Audyt 06/08 z 07.12.2026, pakiet C („06 wykrywanie i pamięć AI”) — czysta logika:
 *  - D2: liczby z różnych rodzin (goła liczba / miara / numer) i SPF zapisany za liczbą,
 *  - D10: wielopaki „3-pak”, „2op.”, „×2”, stężenie „Parfum”, „1 szt” to nie wielopak,
 *  - D3: odcisk pary obejmuje opis i sygnaturę; odcisk sprzed zmiany bez zmian (czytany przejściowo).
 * Część serwerowa D3 (inny model, kasowanie starego werdyktu, stary klucz) i D12: tests/dedup-ai-routes.test.js.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/audit-0608-c.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const det = require(path.join(OUT, "dedup-detect.js"));
const ai = require(path.join(OUT, "dedup-ai.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

const EAN = "5901234123457";
let seq = 0;
const offer = (name, extra = {}) => ({ id: String(980000000 + ++seq), name, rawEan: EAN, ...extra });
const rel = (x, y) => det.compareOffers(offer(x), offer(y)).relation;

/* ---------------- D2: liczby z różnych rodzin ---------------- */
check("D2: „EDP 100” / „EDP 50 ml” → nie „ten sam”", rel("Perfumy X EDP 100", "Perfumy X EDP 50 ml"), "UNSURE");
check("D2: powód wymienia obie liczby", det.compareOffers(offer("Perfumy X EDP 100"), offer("Perfumy X EDP 50 ml")).reasons[0], "różne liczby w tytułach: 100 (bez jednostki) / 50 (miara albo numer)");
check("D2: „SPF 30” / „50 SPF” → inny produkt (SPF za liczbą)", rel("Krem Z SPF 30", "Krem Z 50 SPF"), "DIFFERENT");
check("D2: „SPF 50” / „50 SPF” → ten sam", rel("Krem Z SPF 50", "Krem Z 50 SPF"), "SAME");
check("D2: „odcień 210” / goła 205 → nie „ten sam”", rel("Lakier 205 8 ml", "Lakier odcień 210 8 ml"), "UNSURE");
// Kontrola: bez zmian.
check("D2 kontrola: „100 ml” / „50 ml” → inny produkt", rel("Perfumy X 100 ml", "Perfumy X 50 ml"), "DIFFERENT");
check("D2 kontrola: „EDP 100 ml” / „EDP 100” → ten sam", rel("Perfumy X EDP 100 ml", "Perfumy X EDP 100"), "SAME");
check("D2 kontrola: „1 l” / „1000 ml” → ten sam", rel("Szampon 1 l", "Szampon 1000 ml"), "SAME");
check("D2 kontrola: goła 12 / „nr 12” → ten sam", rel("Paleta 12 cieni 9 g", "Paleta cieni nr 12 9 g"), "SAME");
check("D2 kontrola: identyczne tytuły z liczbą i miarą → ten sam", rel("Krem 24 50 ml", "Krem 24 50 ml"), "SAME");
check("D2 kontrola: „odcień: 02” / „odcień: 05” → nie „ten sam”", rel("Podkład odcień: 02", "Podkład odcień: 05") === "SAME", false);

/* ---------------- D10: wielopaki i stężenia ---------------- */
check("D10: „3-pak” obok pojedynczego → inny produkt", rel("Szampon Herbal 400 ml 3-pak", "Szampon Herbal 400 ml"), "DIFFERENT");
check("D10: „2op.” obok pojedynczego → inny produkt", rel("Krem Nivea 2op. 50 ml", "Krem Nivea 50 ml"), "DIFFERENT");
// „×2” działa jak „x2” (znacznik z literą na początku = „niepewne”, reguła sprzed audytu) — przedtem znak znikał i para była „ten sam”.
check("D10: „×2” obok pojedynczego → jak „x2” (nie „ten sam”)", [rel("Mydło Dove ×2", "Mydło Dove"), rel("Mydło Dove x2", "Mydło Dove")], ["UNSURE", "UNSURE"]);
check("D10: „2×50 ml” → wielopak", rel("Krem 2×50 ml", "Krem 50 ml"), "DIFFERENT");
check("D10: „Parfum” / „EDT” → inny produkt", rel("Chanel Bleu Parfum 50 ml", "Chanel Bleu EDT 50 ml"), "DIFFERENT");
check("D10: „Parfum” / „Eau de Parfum” → inny produkt", rel("Chanel Bleu Parfum 50 ml", "Chanel Bleu Eau de Parfum 50 ml"), "DIFFERENT");
check("D10 kontrola: „Eau de Parfum” / „EDP” → ten sam", rel("Chanel Bleu Eau de Parfum 50 ml", "Chanel Bleu EDP 50 ml"), "SAME");
check("D10: „1 szt” to nie wielopak (nie „inny produkt”)", rel("Pomadka Rimmel 1 szt", "Pomadka Rimmel") === "DIFFERENT", false);
check("D10 kontrola: „3 szt” obok pojedynczego → inny produkt", rel("Pomadka Rimmel 3 szt", "Pomadka Rimmel"), "DIFFERENT");
check("D10: sygnał zestawu „×2” w raporcie", det.detectSetSignals({ id: "1", name: "Mydło Dove ×2" }, det.DEFAULT_DEDUP_CONFIG.set).length > 0, true);
check("D10: „1 szt” bez sygnału zestawu", det.detectSetSignals({ id: "1", name: "Pomadka Rimmel 1 szt" }, det.DEFAULT_DEDUP_CONFIG.set).length, 0);

/* ---------------- D3: odcisk pary ---------------- */
{
  const a = { id: "1001", name: "Krem 50 ml", rawEan: EAN, productId: "p1", externalId: "ABC-1", descriptionText: "Opis A" };
  const b = { id: "1002", name: "Krem 50 ml", rawEan: EAN, productId: "p1", externalId: "ABC-1", descriptionText: "Opis B" };
  const fp = ai.pairFingerprintSource(a, b);
  check("D3: odcisk niezależny od kolejności", ai.pairFingerprintSource(b, a) === fp, true);
  check("D3: zmiana opisu zmienia odcisk", ai.pairFingerprintSource({ ...a, descriptionText: "Opis A — nowy" }, b) === fp, false);
  check("D3: zmiana sygnatury zmienia odcisk", ai.pairFingerprintSource({ ...a, externalId: "ABC-2" }, b) === fp, false);
  check("D3: sygnatura bez wielkości liter i odstępów (jak w porównaniu)", ai.pairFingerprintSource({ ...a, externalId: "abc - 1" }, b) === ai.pairFingerprintSource({ ...a, externalId: "ABC-1" }, b), true);
  check("D3: nowy odcisk ≠ stary", ai.legacyPairFingerprintSource(a, b) === fp, false);
  // Stary odcisk musi zostać dokładnie taki jak przed zmianą — inaczej zapisane sprzeciwy AI by przepadły.
  const part = (o) => [o.id, String(o.name ?? "").trim(), det.normalizeEan(o.rawEan).key ?? "", String(o.productId ?? "")].join("\u0001");
  check("D3: stary odcisk = wzór sprzed 07.12", ai.legacyPairFingerprintSource(b, a), [a, b].map(part).join("\u0002"));
  check("D3: stary odcisk nie zależy od opisu", ai.legacyPairFingerprintSource({ ...a, descriptionText: "inny" }, b), ai.legacyPairFingerprintSource(a, b));
}

console.log(`\naudit-0608-c: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n` + failures.join("\n"));
  process.exit(1);
}
