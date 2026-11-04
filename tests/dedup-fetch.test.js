/*
 * Odczyt EAN-u i niejednoznaczności oferty w Duplikatach (`offerToDedupInput`,
 * `lib/dedup-fetch.ts`) — poprawki z 04.11 (audyt 30.10, pkt 4 i 5).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/dedup-fetch.test.js
 */
const path = require("node:path");
const Module = require("node:module");
const OUT = path.join(__dirname, "out-server");
const original = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(OUT, request.slice(2)) : request;
  return original.call(this, mapped, ...rest);
};
const { offerToDedupInput } = require(path.join(OUT, "lib", "dedup-fetch.js"));
const detect = require(path.join(OUT, "lib", "dedup-detect.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n   oczekiwano: ${e}\n   otrzymano:  ${a}`);
}

const EAN_A = "5901234123457";
const EAN_B = "4006381333931";
const gtinParam = (v) => ({ id: "225693", name: "EAN (GTIN)", values: Array.isArray(v) ? v : [v], options: { isGTIN: true } });
const product = (ean) => ({ product: { id: `p-${ean}`, parameters: [gtinParam(ean)] } });
const input = (raw, includeDescription = false) => offerToDedupInput({ id: "1", name: "Oferta", ...raw }, { includeDescription });

check("jeden kod → 1", input({ parameters: [gtinParam(EAN_A)] }).eanValueCount, 1);
check("ten sam kod w parametrze i w produkcie → 1", input({ parameters: [gtinParam(EAN_A)], productSet: [product(EAN_A)] }).eanValueCount, 1);
check("różne kody w parametrze i w produkcie → 2", input({ parameters: [gtinParam(EAN_A)], productSet: [product(EAN_B)] }).eanValueCount, 2);
check("dwa produkty w productSet → 2 (niejednoznaczna)", input({ productSet: [product(EAN_A), product(EAN_B)] }).eanValueCount, 2);
check("parametr z kilkoma wartościami → bez zmian (3)", input({ parameters: [gtinParam([EAN_A, EAN_B, "96385074"])] }).eanValueCount, 3);
check(
  "dwa produkty → grupa z tą ofertą idzie do weryfikacji",
  detect.buildDedupReport([
    input({ productSet: [product(EAN_A), product(EAN_B)] }),
    { ...input({ parameters: [gtinParam(EAN_A)] }), id: "2" },
  ]).groups[0].status,
  "DO_WERYFIKACJI",
);

// Własny kod w opisie zapisany jako UPC-12 (bez wiodącego zera) to ten sam kod.
const UPC = "036000291452";
const desc = (text) => ({ sections: [{ items: [{ type: "TEXT", content: `<p>${text}</p>` }] }] });
check(
  "UPC-12 własnego EAN-13 w opisie nie liczy się jako inny EAN",
  input({ parameters: [gtinParam("0" + UPC)], description: desc(`Kod: ${UPC}`) }, true).eansInDescription,
  [],
);
check(
  "inny kod w opisie nadal się liczy",
  input({ parameters: [gtinParam(EAN_A)], description: desc(`Kod: ${EAN_B}`) }, true).eansInDescription,
  [EAN_B],
);

// Sygnał „kilka EAN-ów w opisie” tylko przy włączonym skanie opisu.
const withEans = { id: "1", name: "Krem 50 ml", eansInDescription: [EAN_A, EAN_B] };
check("skan opisu włączony → sygnał", detect.detectSetSignals(withEans, { ...detect.DEFAULT_DEDUP_CONFIG.set, scanDescription: true }).length, 1);
check("skan opisu wyłączony → brak sygnału", detect.detectSetSignals(withEans, { ...detect.DEFAULT_DEDUP_CONFIG.set, scanDescription: false }).length, 0);

// Promowanie (D-30): aktywny pakiet bazowy albo dodatkowy; wygasły się nie liczy.
{
  const { parsePromoOptionsPage } = require(path.join(OUT, "lib", "dedup-fetch.js"));
  const now = Date.parse("2026-11-04T10:00:00Z");
  const page = parsePromoOptionsPage(
    {
      promoOptions: [
        { offerId: "1", basePackage: { id: "emphasized10d", validTo: "2026-11-10T00:00:00Z" } },
        { offerId: "2", basePackage: { id: "emphasized1d", validTo: "2026-11-01T00:00:00Z" } },
        { offerId: "3", extraPackages: [{ id: "departmentPage" }] },
        { offerId: "4" },
      ],
      count: 4,
      totalCount: 4,
    },
    now,
  );
  check("promowanie: aktywny bazowy i bezterminowy dodatkowy", page.promoted, ["1", "3"]);
  check("promowanie: liczniki strony", [page.count, page.totalCount], [4, 4]);
  check("promowanie: pusta odpowiedź", parsePromoOptionsPage(null, now), { promoted: [], count: 0, totalCount: null });
}

if (failures.length) {
  console.error(`dedup-fetch: ${failures.length} błędów, ${pass} OK\n` + failures.join("\n"));
  process.exit(1);
}
console.log(`dedup-fetch: ${pass} testów OK`);
