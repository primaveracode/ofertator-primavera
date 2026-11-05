/*
 * Testy czystej logiki checkera dubli na żywo (`lib/dup-watch.ts`, Etap 3 audytu).
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/dup-watch.test.js
 */
const path = require("path");
const Module = require("module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/") ? path.join(__dirname, "out", request.slice(2)) : request;
  return originalResolve.call(this, mapped, ...rest);
};
const audit = require(path.join(__dirname, "out", "lib", "dup-audit.js"));
const w = require(path.join(__dirname, "out", "lib", "dup-watch.js"));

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
  id, t: "Perfumy Alfa 50 ml", s: "ACTIVE", ean: null, pid: null, ext: null, th: null,
  accountId: "a1", accountLabel: "Sklep A", ...over,
});
const groups = (rows) => audit.buildDupAudit(rows).groups;

// 1. Punkt startu: istniejące duble nie są zdarzeniami.
const start = w.diffGroups(w.emptyWatchState(), groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A })]), 1000);
check("start: bez zdarzeń", start.added.length, 0);
check("start: punkt startu konta i stan", [start.state.baselined, Object.values(start.state.known)], [["a1"], [["1", "2"]]]);
check("klucz grupy", Object.keys(start.state.known)[0], `a1|hard|ean:0${EAN_A}`);

// 2. Bez zmian → nic nowego.
const same = w.diffGroups(start.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A })]), 2000);
check("bez zmian: brak zdarzeń", same.added.length, 0);

// 3. Nowa oferta dopisana do istniejącej grupy → zdarzenie tylko z nią jako nową.
const grow = w.diffGroups(same.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A })]), 3000);
check("dopisana oferta: jedno zdarzenie", grow.added.length, 1);
check("dopisana oferta: nowa = 3", grow.added[0].newOfferIds, ["3"]);
check("dopisana oferta: źródło zewnętrzne", grow.added[0].source, "external");

// 4. Zupełnie nowa grupa, nowa oferta z dziennika kopii → „ofertator”.
const fresh = w.diffGroups(
  grow.state,
  groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("7", { ean: EAN_B }), row("8", { ean: EAN_B })]),
  4000,
  new Set(["8"]),
);
check("nowa grupa: zdarzenie", fresh.added.map((e) => [e.groupKey.split("|")[2], e.newOfferIds]), [[`ean:0${EAN_B}`, ["7", "8"]]]);
check("nowa grupa: źródło ofertator", fresh.added[0].source, "ofertator");
check("licznik: 2 nieprzejrzane", w.pendingCount(fresh.state), 2);

// 5. Ten sam EAN na innym koncie nie jest dublem.
const other = w.diffGroups(fresh.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("7", { ean: EAN_B }), row("8", { ean: EAN_B }), row("9", { ean: EAN_A, accountId: "a2", accountLabel: "Sklep B" })]), 5000);
check("inne konto: brak zdarzenia", other.added.length, 0);

// 6. Grupa zniknęła (posprzątana) → zdarzenie rozwiązane, licznik maleje.
const cleaned = w.diffGroups(other.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("7", { ean: EAN_B })]), 6000);
check("posprzątana: rozwiązane", cleaned.state.events.filter((e) => e.resolvedAt).map((e) => e.groupKey.split("|")[2]), [`ean:0${EAN_B}`]);
check("posprzątana: licznik 1", w.pendingCount(cleaned.state), 1);

// 7. Przejrzenie.
const acked = w.acknowledge(cleaned.state, [cleaned.state.events.find((e) => !e.resolvedAt).id]);
check("przejrzane: licznik 0", w.pendingCount(acked), 0);
check("przejrzane wszystkie", w.acknowledge(fresh.state, "all").events.every((e) => e.acknowledged), true);

// 8. Daty z odczytu wskazują nowszą ofertę w nowej grupie.
{
  const ev = fresh.added[0];
  const d = new Map([
    ["7", { id: "7", createdAt: "2026-03-01T10:00:00Z", status: "ACTIVE", ext: "S7", products: 1 }],
    ["8", { id: "8", createdAt: "2026-11-05T09:00:00Z", status: "ACTIVE", ext: null, products: 1 }],
  ]);
  const [withDates] = w.attachDetails([ev], d);
  check("daty: nowa = najpóźniej utworzona", withDates.newOfferIds, ["8"]);
  check("daty: sygnatura i data dopisane", withDates.offers.map((o) => [o.id, o.ext, o.createdAt]), [["7", "S7", "2026-03-01T10:00:00Z"], ["8", null, "2026-11-05T09:00:00Z"]]);
}

// 9. Klucze innych podstaw.
{
  const st = w.diffGroups(w.emptyWatchState(), groups([row("1", { pid: "P1" }), row("2", { pid: "P1" }), row("3", { ext: "SKU-9" }), row("4", { ext: "sku-9" })]), 1);
  check("klucze: karta i sygnatura", Object.keys(st.state.known).sort(), ["a1|probable|pid:P1", "a1|probable|sig:sku-9"]);
}

// 9b. Konto niegotowe (błąd odczytu / budowa indeksu): stan przenoszony, bez „zniknięć” i bez „nowych”.
{
  const base = w.diffGroups(w.emptyWatchState(), groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("5", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("6", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" })]), 1, new Set(), new Set(["a1", "a2"]));
  const withEvent = w.diffGroups(base.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("5", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("6", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" })]), 2, new Set(), new Set(["a1", "a2"]));
  // a1 nie dało się odczytać: brak jego wierszy.
  const failed = w.diffGroups(withEvent.state, groups([row("5", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("6", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" })]), 3, new Set(), new Set(["a2"]));
  check("niegotowe: zdarzenie a1 nie rozwiązane", failed.state.events.filter((e) => e.resolvedAt).length, 0);
  check("niegotowe: stan a1 przeniesiony", failed.state.known[`a1|hard|ean:0${EAN_A}`], ["1", "2", "3"]);
  const back = w.diffGroups(failed.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("5", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("6", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" })]), 4, new Set(), new Set(["a1", "a2"]));
  check("powrót konta: bez fałszywych nowych", back.added.length, 0);
  // Nowe konto (zbudowany indeks po raz pierwszy) — punkt startu, nie zdarzenia.
  const newAcc = w.diffGroups(back.state, groups([row("1", { ean: EAN_A }), row("2", { ean: EAN_A }), row("3", { ean: EAN_A }), row("5", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("6", { ean: EAN_B, accountId: "a2", accountLabel: "Sklep B" }), row("11", { ean: EAN_A, accountId: "a3", accountLabel: "Sklep C" }), row("12", { ean: EAN_A, accountId: "a3", accountLabel: "Sklep C" })]), 5, new Set(), new Set(["a1", "a2", "a3"]));
  check("nowe konto: punkt startu", [newAcc.added.length, newAcc.state.baselined], [0, ["a1", "a2", "a3"]]);
}

// 10. Pułap zdarzeń: nieprzejrzane zostają.
{
  const ev = (i, acknowledged) => ({ id: String(i), acknowledged, groupKey: "k" + i });
  const list = [ev(1, false), ev(2, true), ev(3, false), ev(4, true)];
  check("pułap: zostają nieprzejrzane + najnowsze", w.trimEvents(list, 3).map((e) => e.id), ["1", "2", "3"]);
}

if (failures.length) {
  console.error(`dup-watch: ${failures.length} błędów, ${pass} OK\n` + failures.join("\n"));
  process.exit(1);
}
console.log(`dup-watch: ${pass} testów OK`);
