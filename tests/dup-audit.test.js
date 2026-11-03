/*
 * Testy czystej logiki raportu „Duble na wszystkich kontach" (`lib/dup-audit.ts`):
 * definicja dubla z `docs/DUPLICATES_AUDIT.md` (Etap 0, D1–D3 = A).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/dup-audit.test.js
 */
const path = require("path");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const audit = require(path.join(__dirname, "out", "lib", "dup-audit.js"));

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
const row = (id, over = {}) => ({
  id,
  t: `Perfumy Testowe Eau de Parfum 50 ml ${over.suffix ?? ""}`.trim(),
  s: "ACTIVE",
  ean: null,
  pid: null,
  ext: null,
  th: null,
  accountId: "a1",
  accountLabel: "Sklep A",
  ...over,
});
const kinds = (r) => r.groups.map((g) => `${g.kind}:${g.basis.join("+")}:${g.offers.map((o) => o.id).join(",")}`);

// ---- Klucze -----------------------------------------------------------------------------
check("EAN z samych zer nie jest kluczem", audit.auditEanKey("00000000"), null);
check("EAN-13 → GTIN-14", audit.auditEanKey(EAN_A), "0" + EAN_A);
check("brak EAN-u", audit.auditEanKey(null), null);
check("sygnatura: bez odstępów i wielkości liter", audit.signatureKey(" Ab C1 "), "abc1");
check("sygnatura: krótsza niż 3 znaki nie liczy się", audit.signatureKey("A1"), null);

// ---- Dubel twardy ----------------------------------------------------------------------------
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_B })]);
  check("twardy: ten sam EAN, to samo konto", kinds(r), ["hard:ean:1,2"]);
  check("podsumowanie konta", r.accounts[0], {
    accountId: "a1",
    accountLabel: "Sklep A",
    indexed: 3,
    live: 3,
    hardGroups: 1,
    hardOffers: 2,
    hardSurplus: 1,
    probableGroups: 0,
    probableOffers: 0,
  });
}
{
  const r = audit.buildDupAudit([
    row("1", { ean: EAN_A }),
    row("2", { ean: EAN_A, accountId: "a2", accountLabel: "Sklep B" }),
  ]);
  check("ten sam EAN na różnych kontach NIE jest dublem", r.groups.length, 0);
  check("dwie oferty na dwóch kontach — poniżej progu ryzyka", r.cross.length, 0);
}
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A }), row("2", { ean: EAN_A, s: "ENDED" }), row("3", { ean: EAN_A, s: "INACTIVE" })]);
  check("zakończona i szkic nie tworzą dubla", r.groups.length, 0);
  check("żywe: tylko ACTIVE", r.accounts[0].live, 1);
}
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A, s: "ACTIVATING" }), row("2", { ean: EAN_A, s: "" })]);
  check("ACTIVATING i brak statusu liczą się jako żywe", kinds(r), ["hard:ean:1,2"]);
}
{
  const r = audit.buildDupAudit([row("1", { ean: "00000000" }), row("2", { ean: "00000000" })]);
  check("EAN z samych zer nie grupuje", r.groups.length, 0);
}

// ---- Prawdopodobny (a): ten sam EAN, ale zestaw / wariant ----------------------------------
{
  const r = audit.buildDupAudit([
    row("1", { ean: EAN_A }),
    row("2", { ean: EAN_A, t: "Perfumy Testowe Eau de Parfum 50 ml zestaw z balsamem" }),
  ]);
  check("zestaw w tytule → prawdopodobny", kinds(r), ["probable:set:1,2"]);
}
{
  const r = audit.buildDupAudit([
    row("1", { ean: EAN_A, t: "Perfumy Testowe Eau de Parfum 50 ml" }),
    row("2", { ean: EAN_A, t: "Perfumy Testowe Eau de Parfum 100 ml" }),
  ]);
  check("sprzeczna pojemność → prawdopodobny", kinds(r), ["probable:variant:1,2"]);
}

// ---- Prawdopodobny (b): brak EAN-u + karta / sygnatura ------------------------------------
{
  const r = audit.buildDupAudit([row("1", { pid: "P1" }), row("2", { pid: "P1" })]);
  check("brak EAN-u, ta sama karta", kinds(r), ["probable:product:1,2"]);
}
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A, ext: "SKU-1" }), row("2", { ext: "sku-1" })]);
  check("EAN tylko u jednej, ta sama sygnatura", kinds(r), ["probable:signature:1,2"]);
  check("grupa niesie EAN tej, która go ma", r.groups[0].ean, EAN_A);
}
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A, pid: "P1" }), row("2", { ean: EAN_B, pid: "P1" }), row("3", { pid: "P1" })]);
  check("różne poprawne EAN-y na tej samej karcie → nic", r.groups.length, 0);
}
{
  const r = audit.buildDupAudit([row("1", { pid: "P1", ext: "SKU-1" }), row("2", { pid: "P1", ext: "SKU-1" })]);
  check("karta i sygnatura dają JEDNĄ grupę z dwiema podstawami", kinds(r), ["probable:product+signature:1,2"]);
}
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A, pid: "P1" }), row("2", { ean: EAN_A, pid: "P1" })]);
  check("obie z EAN-em i tą samą kartą → tylko grupa twarda", kinds(r), ["hard:ean:1,2"]);
}

// ---- Prawdopodobny (c): brak EAN-u + miniatura + tytuł -----------------------------------
{
  const r = audit.buildDupAudit([
    row("1", { th: "aa/11", t: "Perfumy Testowe Eau de Parfum 50 ml damskie zapach kwiatowy owocowy trwały" }),
    row("2", { th: "aa/11", t: "Perfumy Testowe Eau de Parfum 50 ml damskie zapach kwiatowy owocowy trwały oryginał" }),
    row("3", { th: "aa/11", t: "Szampon do włosów suchych regenerujący 400 ml" }),
  ]);
  check("ta sama miniatura + podobny tytuł; inny tytuł poza grupą", kinds(r), ["probable:thumb:1,2"]);
}
{
  const r = audit.buildDupAudit([row("1", { th: "aa/11" }), row("2", { th: "bb/22" })]);
  check("inna miniatura → nic", r.groups.length, 0);
}

// ---- Ryzyko limitu Allegro (różne konta) ------------------------------------------------------
{
  const r = audit.buildDupAudit([
    row("1", { ean: EAN_A }),
    row("2", { ean: EAN_A, accountId: "a2", accountLabel: "Sklep B" }),
    row("3", { ean: EAN_A, accountId: "a3", accountLabel: "Sklep C" }),
    row("4", { ean: EAN_B }),
    row("5", { ean: EAN_B }),
    row("6", { ean: EAN_B }),
  ]);
  check("≥ 3 oferty na ≥ 2 kontach → ryzyko", r.cross.map((c) => [c.ean, c.total, c.accounts.length]), [[EAN_A, 3, 3]]);
  check("trzy na jednym koncie to dubel, nie ryzyko międzykontowe", kinds(r), ["hard:ean:4,5,6"]);
}

// ---- Szczegóły i czas ----------------------------------------------------------------------------
check(
  "parseOfferDetail",
  audit.parseOfferDetail({ id: 7, createdAt: "2026-10-01T10:00:00Z", publication: { status: "active" }, external: { id: " X1 " }, productSet: [{}, {}] }),
  { id: "7", createdAt: "2026-10-01T10:00:00Z", status: "ACTIVE", ext: "X1", products: 2 },
);
check("parseOfferDetail: bez id → null", audit.parseOfferDetail({}), null);
check("parseOfferDetail: brak sygnatury i daty", audit.parseOfferDetail({ id: "1" }), { id: "1", createdAt: null, status: "", ext: null, products: 0 });

check("przedziały odstępu", [5_000, 600_000, 7_200_000, 90_000_000, null].map(audit.gapBucket), ["lt1m", "lt1h", "lt1d", "ge1d", "unknown"]);
{
  const d = new Map([
    ["1", { id: "1", createdAt: "2026-10-01T10:00:00Z", status: "ACTIVE", ext: "S", products: 1 }],
    ["2", { id: "2", createdAt: "2026-10-01T10:00:20Z", status: "ACTIVE", ext: null, products: 1 }],
    ["3", { id: "3", createdAt: "2026-10-03T10:00:00Z", status: "ACTIVE", ext: "S", products: 1 }],
  ]);
  check("najkrótszy odstęp i najnowsza", audit.groupTiming(["3", "1", "2"], d), {
    minGapMs: 20_000,
    bucket: "lt1m",
    newestId: "3",
    newestWithoutSignature: false,
  });
  check("jedna data → brak", audit.groupTiming(["1", "9"], d).bucket, "unknown");
  const groups = [
    { offers: [{ id: "1" }, { id: "2" }] },
    { offers: [{ id: "1" }, { id: "3" }] },
    { offers: [{ id: "8" }, { id: "9" }] },
  ];
  check("podsumowanie czasu", audit.summarizeTiming(groups, d), {
    groups: 3,
    byBucket: { lt1m: 1, lt1h: 0, lt1d: 0, ge1d: 1, unknown: 1 },
    newestWithoutSignature: 1,
    newestWithSignature: 1,
  });
}

// ---- Eksport CSV ----------------------------------------------------------------------------------
{
  const r = audit.buildDupAudit([row("1", { ean: EAN_A, t: "Krem; \"nowy\"" }), row("2", { ean: EAN_A, t: "Krem; \"nowy\"" })]);
  const d = new Map([["2", { id: "2", createdAt: "2026-10-01T10:01:30Z", status: "ACTIVE", ext: null, products: 1 }], ["1", { id: "1", createdAt: "2026-10-01T10:00:00Z", status: "ACTIVE", ext: "S1", products: 1 }]]);
  const rows = audit.auditCsvRows(r.groups, d);
  check("CSV: wiersz na ofertę", rows.length, 2);
  check("CSV: pierwszy wiersz", rows[0], ["twardy", "ten sam EAN", "Sklep A", EAN_A, "1", "Krem; \"nowy\"", "ACTIVE", "2026-10-01T10:00:00Z", "S1", "1,5", r.groups[0].reasons[0]]);
  const csv = audit.auditCsv(r.groups, d);
  check("CSV: BOM i cudzysłowy", [csv.charCodeAt(0), csv.includes("\"Krem; \"\"nowy\"\"\"")], [0xfeff, true]);
}

// ---- Skala: grupowanie liniowe --------------------------------------------------------------
{
  const big = [];
  for (let i = 0; i < 20_000; i++) {
    big.push(row(String(i), { ean: null, ext: `SKU-${Math.floor(i / 2)}`, t: `Produkt ${i}` }));
  }
  const t0 = Date.now();
  const r = audit.buildDupAudit(big);
  const ms = Date.now() - t0;
  check("20 tys. ofert: 10 tys. grup po sygnaturze", r.groups.length, 10_000);
  check(`20 tys. ofert w < 3 s (${ms} ms)`, ms < 3000, true);
}

if (failures.length) {
  console.error(`dup-audit: ${failures.length} błędów, ${pass} OK\n` + failures.join("\n"));
  process.exit(1);
}
console.log(`dup-audit: ${pass}/${pass} OK`);
