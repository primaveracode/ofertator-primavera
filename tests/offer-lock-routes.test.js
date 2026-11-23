/*
 * Blokada zamkniętych ofert (06) na ATRAPIE API Allegro: `lib/offer-lock-server.ts`, trasy
 * `/api/offer-lock/*`, strażnicy aktywacji w 03 (`/api/allegro/publication`) i 06
 * (`/api/dedup/restore`) oraz krok strażnika w cronie.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.server.json && node tests/offer-lock-routes.test.js
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startAllegroMock } = require("./helpers/allegro-mock");
const { loadServerModules, OUT_DIR } = require("./helpers/server-env");

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed.push(name);
    console.error(`  ✗ ${name}\n    ${err && err.stack ? err.stack.split("\n").slice(0, 3).join("\n    ") : err}`);
  }
}

const T1 = "test-token";
const T2 = "token-2";
const BAD = "bad-token";

const origLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === "string" && /^\[(offer-lock|ean-index|dedup|allegro)\]/.test(a[0])) return;
  origLog(...a);
};

(async () => {
  const mock = await startAllegroMock({
    offers: [
      { id: "1001", token: T1, name: "Perfumy Alfa 50 ml", status: "ENDED" },
      { id: "1002", token: T1, name: "Perfumy Alfa 50 ml", status: "ENDED", republish: true },
      { id: "1003", token: T1, name: "Krem Beta", status: "ACTIVE" },
      { id: "1005", token: T1, name: "Tusz Gamma", status: "ENDED" },
      { id: "1006", token: T1, name: "Balsam Delta", status: "ACTIVE", applyEnd: false },
      { id: "1007", token: T1, name: "Szampon Epsilon", status: "ACTIVE", taskStatus: "FAIL", taskMessage: "Brak uprawnień" },
      { id: "1008", token: T1, name: "Mydło Zeta", status: "ENDED" },
      { id: "1009", token: T1, name: "Tusz Eta", status: "ENDED" },
      { id: "2001", token: T2, name: "Krem Beta", status: "ENDED" },
      { id: "3001", token: BAD, name: "Wygasłe", status: "ENDED" },
    ],
    listFiltersAndPages: true,
    unauthorizedTokens: [BAD],
  });
  const env = loadServerModules({ apiOrigin: mock.origin });
  const account = (id, label, accessToken) => ({ id, label, env: "sandbox", accessToken, refreshToken: `r-${id}`, expiresAt: 99999999999999 });
  fs.writeFileSync(
    path.join(env.dataDir, ".data", "allegro-accounts.json"),
    JSON.stringify({ accounts: [account(env.accountId, "Sklep A", T1), account("konto-2", "Sklep B", T2), account("konto-zle", "Wygasłe", BAD)], activeId: env.accountId }),
    "utf8",
  );
  const A1 = env.accountId;
  const lockSrv = require(path.join(OUT_DIR, "lib", "offer-lock-server.js"));
  const storage = require(path.join(OUT_DIR, "lib", "storage.js"));
  const dedupStore = require(path.join(OUT_DIR, "lib", "dedup-store.js"));
  const route = (...p) => require(path.join(OUT_DIR, "app", "api", ...p, "route.js"));
  const tickRoute = route("offer-lock", "tick");
  const lockRoute = route("offer-lock", "lock");
  const unlockRoute = route("offer-lock", "unlock");
  const statusRoute = route("offer-lock", "status");
  const candRoute = route("offer-lock", "journal-candidates");
  const pubRoute = route("allegro", "publication");
  const restoreRoute = route("dedup", "restore");
  const cronRoute = route("cron", "ean-index");

  const req = (body) =>
    new Request("http://localhost/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const post = async (r, body) => {
    const res = await r.POST(req(body));
    return { status: res.status, body: await res.json() };
  };
  const get = async (r, url) => {
    const res = await r.GET(new Request(url));
    return { status: res.status, body: await res.json() };
  };
  const writes = () => mock.calls.filter((c) => c.method !== "GET").length;
  const puts = () => mock.calls.filter((c) => c.method === "PUT").length;

  console.log("Blokada zamkniętych ofert — atrapa Allegro");

  await test("1. tryb próbny blokady: podgląd stanu, zero zapisów (Allegro i rejestr)", async () => {
    const w = writes();
    const r = await post(lockRoute, { accountId: A1, offerIds: ["1001", "1003", "9999"] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.dryRun, true);
    assert.deepStrictEqual(r.body.active.map((o) => o.offerId), ["1003"]);
    assert.deepStrictEqual(r.body.ended.map((o) => [o.offerId, o.status]), [["1001", "ENDED"]]);
    assert.deepStrictEqual(r.body.unknown.map((o) => o.offerId), ["9999"]);
    assert.strictEqual(writes(), w, "żadnego zapisu do Allegro");
    assert.strictEqual((await lockSrv.getLockedIds(A1)).size, 0, "nic w blokadzie");
    assert.deepStrictEqual(await lockSrv.listLockEvents(50), []);
  });

  await test("2. strażnik: zakończone oferty nietknięte (0 zapisów), konto z wygasłym tokenem nie zatrzymuje innych", async () => {
    const a = await lockSrv.lockOffers(A1, [{ offerId: "1001", name: "Perfumy Alfa 50 ml", ean: "5901234123457" }, { offerId: "1002" }], "dedup");
    assert.deepStrictEqual([a.added, a.already], [["1001", "1002"], []]);
    assert.deepStrictEqual((await lockSrv.lockOffers(A1, [{ offerId: "1001" }], "manual")).already, ["1001"]);
    await lockSrv.lockOffers("konto-2", [{ offerId: "2001" }], "dedup");
    await lockSrv.lockOffers("konto-zle", [{ offerId: "3001" }], "dedup");
    // Klucz rejestru bez „:” — lokalnie (i w testach) klucz = nazwa pliku w `.data/` (na Windows „:” to strumień NTFS).
    const dataFiles = fs.readdirSync(path.join(env.dataDir, ".data"));
    assert.ok(dataFiles.includes(`offer-lock.${A1}.json`), `rejestr jako zwykły plik; są: ${dataFiles.join(", ")}`);
    assert.ok(!dataFiles.some((f) => f.includes(":")), "żadnej nazwy z dwukropkiem");
    const w = writes();
    const r = await post(tickRoute, { force: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.busy, false);
    assert.strictEqual(r.body.skipped, false);
    const acc = r.body.run.accounts;
    assert.deepStrictEqual([acc[A1].checked, acc[A1].active, acc[A1].reEnded], [2, 0, 0]);
    assert.deepStrictEqual([acc["konto-2"].checked, acc["konto-2"].active], [1, 0]);
    assert.match(acc["konto-zle"].error || "", /401/);
    assert.strictEqual(acc["konto-zle"].checked, 0);
    assert.strictEqual(writes(), w, "zakończone oferty: zero zapisów");
    const st = await lockSrv.getLockState(A1);
    assert.strictEqual(st.offers["1001"].lastStatus, "ENDED");
    assert.ok(st.offers["1002"].lastCheckedAt > 0);
    assert.strictEqual(st.offers["1002"].name, "Perfumy Alfa 50 ml", "tytuł uzupełniony z odczytu");
    assert.strictEqual((await lockSrv.getWatchState()).lastRunAt, r.body.watch.lastRunAt);
  });

  await test("3. oferta wróciła: END, potwierdzenie odczytem, wznawianie Allegro wyłączone", async () => {
    mock.setOfferStatus("1002", "ACTIVE");
    mock.setOfferStatus("2001", "ACTIVE");
    const p = puts();
    const r = await post(tickRoute, { force: true });
    assert.strictEqual(r.status, 200);
    const o1002 = r.body.offers.find((o) => o.offerId === "1002");
    const o2001 = r.body.offers.find((o) => o.offerId === "2001");
    assert.deepStrictEqual([o1002.action, o1002.result, o1002.statusAfter], ["RE_ENDED", "CONFIRMED", "ENDED"]);
    assert.deepStrictEqual([o2001.action, o2001.result], ["RE_ENDED", "CONFIRMED"]);
    assert.match(o1002.message, /POTWIERDZONE odczytem.*Wznawianie Allegro wyłączone/);
    assert.strictEqual(mock.offerStatus("1002"), "ENDED");
    assert.strictEqual(mock.offerStatus("2001"), "ENDED");
    assert.ok(puts() >= p + 2, "polecenie END na każdym koncie");
    assert.deepStrictEqual(mock.republishPatchLog("1002"), [false]);
    assert.strictEqual(mock.offerRepublish("1002"), false);
    assert.deepStrictEqual(r.body.run.accounts[A1].republishOff, { done: 1, failed: 0, notTried: 0 });
    assert.match(r.body.run.accounts["konto-zle"].error || "", /401/, "zły token nadal raportowany per konto");
    const e = (await lockSrv.getLockState(A1)).offers["1002"];
    assert.deepStrictEqual([e.reEnds, e.lastReEndResult, e.lastStatus], [1, "CONFIRMED", "ENDED"]);
    const ev = await lockSrv.listLockEvents(10, A1);
    assert.deepStrictEqual(ev.slice(0, 2).map((x) => [x.kind, x.offerId]).sort(), [["REACTIVATED", "1002"], ["RE_END_CONFIRMED", "1002"]]);
    assert.ok(mock.republishPatchLog("1001").length === 0, "zakończona oferta nietknięta");
  });

  await test("4. krok z karty < 9 min od poprzedniego: pominięty, bez zapytań do Allegro", async () => {
    const calls = mock.calls.length;
    const r = await post(tickRoute, {});
    assert.strictEqual(r.body.skipped, true);
    assert.ok(r.body.watch.lastRunAt);
    assert.strictEqual(mock.calls.length, calls);
  });

  await test("5. drugi przebieg w trakcie trwającego: busy, bez pracy", async () => {
    const release = await storage.tryLock("offer-lock-watch", 60_000);
    const calls = mock.calls.length;
    const r = await post(tickRoute, { force: true });
    await release();
    assert.strictEqual(r.body.busy, true);
    assert.strictEqual(mock.calls.length, calls);
  });

  await test("6. blokada ręczna (dryRun: false): wystawiona oferta zamknięta od razu, potwierdzona odczytem", async () => {
    const r = await post(lockRoute, { accountId: A1, offerIds: ["1003"], dryRun: false });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.added, ["1003"]);
    const o = r.body.watch.offers.find((x) => x.offerId === "1003");
    assert.deepStrictEqual([o.action, o.result], ["RE_ENDED", "CONFIRMED"]);
    assert.strictEqual(mock.offerStatus("1003"), "ENDED");
    assert.strictEqual((await lockSrv.getLockState(A1)).offers["1003"].source, "manual");
    assert.match(r.body.message, /potwierdzone odczytem: 1/);
  });

  await test("7. END bez skutku = NIEPOTWIERDZONE, odmowa Allegro = nieudane — nigdy „potwierdzone”", async () => {
    const r = await post(lockRoute, { accountId: A1, offerIds: ["1006", "1007"], dryRun: false });
    assert.strictEqual(r.status, 200);
    const o6 = r.body.watch.offers.find((x) => x.offerId === "1006");
    const o7 = r.body.watch.offers.find((x) => x.offerId === "1007");
    assert.deepStrictEqual([o6.result, o6.statusAfter], ["PENDING", "ACTIVE"]);
    assert.strictEqual(o7.result, "FAILED");
    assert.match(o7.message, /Brak uprawnień/);
    assert.match(r.body.message, /NIEPOTWIERDZONE: 2/);
    const st = await lockSrv.getLockState(A1);
    assert.deepStrictEqual([st.offers["1006"].lastReEndResult, st.offers["1007"].lastReEndResult], ["PENDING", "FAILED"]);
    const kinds = (await lockSrv.listLockEvents(50, A1)).map((e) => `${e.kind}:${e.offerId}`);
    assert.ok(kinds.includes("RE_END_PENDING:1006") && kinds.includes("RE_END_FAILED:1007"), kinds.join(","));
  });

  await test("8. 03: aktywacja zablokowanej oferty odrzucona (409 offer_locked), nic nie wysłano", async () => {
    const p = puts();
    const r = await post(pubRoute, { accountId: A1, offerIds: ["1001"], action: "ACTIVATE", dryRun: false });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.code, "offer_locked");
    assert.match(r.body.error, /zablokowana/);
    assert.strictEqual(puts(), p, "żadnego polecenia");
    assert.strictEqual(mock.offerStatus("1001"), "ENDED");
    const ev = await lockSrv.listLockEvents(5, A1);
    assert.deepStrictEqual([ev[0].kind, ev[0].offerId], ["BLOCKED_ACTIVATE", "1001"]);
  });

  await test("9. 03: lista mieszana — dozwolona przywrócona, zablokowana odrzucona per oferta; tryb próbny bez zapisu", async () => {
    let p = puts();
    const dry = await post(pubRoute, { accountId: A1, offerIds: ["1001", "1005"], action: "ACTIVATE" });
    assert.strictEqual(dry.status, 200);
    assert.strictEqual(dry.body.dryRun, true);
    assert.match(dry.body.message, /Tryb próbny: 1 ofert.*Pominięto zablokowane.*: 1/);
    assert.strictEqual(puts(), p);
    p = puts();
    const r = await post(pubRoute, { accountId: A1, offerIds: ["1001", "1005"], action: "ACTIVATE", dryRun: false });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.ok, false);
    assert.strictEqual(r.body.requested, 2);
    assert.strictEqual(r.body.success, 1);
    assert.ok(r.body.errors.some((e) => e.offerId === "1001" && e.code === "offer_locked"));
    assert.ok(r.body.offers.some((o) => o.offerId === "1001" && o.status === "error"));
    assert.strictEqual(mock.offerStatus("1005"), "ACTIVE");
    assert.strictEqual(mock.offerStatus("1001"), "ENDED");
    assert.strictEqual(puts(), p + 1, "jedno polecenie (bez zablokowanej)");
  });

  await test("10. 06: przywrócenie zablokowanej odrzucone (RESTORE_FAILED), bez wpisu RESTORE w dzienniku", async () => {
    const p = puts();
    const r1 = await post(restoreRoute, { accountId: A1, offerIds: ["1001"], dryRun: false });
    assert.strictEqual(r1.status, 200);
    assert.deepStrictEqual(r1.body.results.map((x) => [x.offerId, x.status]), [["1001", "RESTORE_FAILED"]]);
    assert.match(r1.body.results[0].message, /zablokowana/);
    assert.strictEqual(puts(), p, "nic nie wysłano");
    const r2 = await post(restoreRoute, { accountId: A1, offerIds: ["1008", "1001"], dryRun: false });
    assert.deepStrictEqual(r2.body.results.map((x) => [x.offerId, x.status]), [["1008", "RESTORED"], ["1001", "RESTORE_FAILED"]]);
    assert.strictEqual(mock.offerStatus("1008"), "ACTIVE");
    assert.strictEqual(mock.offerStatus("1001"), "ENDED");
    const journal = await dedupStore.listDedupAudit(A1);
    assert.ok(!journal.some((e) => e.offerId === "1001" && e.decision === "RESTORE"), "brak wpisu RESTORE dla zablokowanej");
    const dry = await post(restoreRoute, { accountId: A1, offerIds: ["1001"] });
    assert.deepStrictEqual(dry.body.results.map((x) => x.status), ["RESTORE_FAILED"]);
  });

  await test("11. zdjęcie blokady wymaga dryRun: false ORAZ wpisania ODBLOKUJ", async () => {
    const w = writes();
    let r = await post(unlockRoute, { accountId: A1, offerIds: ["1001"], dryRun: false });
    assert.deepStrictEqual([r.status, r.body.code], [400, "confirm_required"]);
    r = await post(unlockRoute, { accountId: A1, offerIds: ["1001"], dryRun: false, confirm: "odblokuj" });
    assert.strictEqual(r.status, 400);
    r = await post(unlockRoute, { accountId: A1, offerIds: ["1001", "4444"], confirm: "ODBLOKUJ" });
    assert.deepStrictEqual([r.body.dryRun, r.body.removed, r.body.missing], [true, ["1001"], ["4444"]]);
    assert.ok((await lockSrv.getLockedIds(A1)).has("1001"), "podgląd niczego nie zdjął");
    r = await post(unlockRoute, { accountId: A1, offerIds: ["1001"], dryRun: false, confirm: "ODBLOKUJ" });
    assert.deepStrictEqual([r.status, r.body.removed], [200, ["1001"]]);
    assert.ok(!(await lockSrv.getLockedIds(A1)).has("1001"));
    const ev = await lockSrv.listLockEvents(1, A1);
    assert.deepStrictEqual([ev[0].kind, ev[0].offerId], ["UNLOCK", "1001"]);
    assert.strictEqual(writes(), w, "zdjęcie blokady nie zmienia ofert w Allegro");
  });

  await test("12. pułap 1000 ofert: odmowa CAŁEGO żądania (too_many_offers)", async () => {
    const before = (await lockSrv.getLockedIds(A1)).size;
    const ids = Array.from({ length: 1001 }, (_, i) => String(500000 + i));
    const r = await post(lockRoute, { accountId: A1, offerIds: ids, dryRun: false });
    assert.deepStrictEqual([r.status, r.body.code], [400, "too_many_offers"]);
    assert.strictEqual((await lockSrv.getLockedIds(A1)).size, before);
    const u = await post(unlockRoute, { accountId: A1, offerIds: ids, dryRun: false, confirm: "ODBLOKUJ" });
    assert.deepStrictEqual([u.status, u.body.code], [400, "too_many_offers"]);
  });

  await test("13. kandydaci z dziennika 06: potwierdzone END, bez zablokowanych", async () => {
    const base = { accountId: A1, kind: "POJEDYNCZY_PRODUKT", reason: "test", hasSnapshot: false };
    await dedupStore.appendDedupAudit([
      { ...base, timestamp: Date.now(), offerId: "1009", name: "Tusz Eta", decision: "END", result: "CLOSE_CONFIRMED" },
      { ...base, timestamp: Date.now(), offerId: "1002", decision: "END", result: "CLOSE_CONFIRMED" },
    ]);
    const r = await get(candRoute, `http://localhost/api/offer-lock/journal-candidates?accountId=${A1}`);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.candidates.map((c) => [c.offerId, c.name]), [["1009", "Tusz Eta"]]);
  });

  await test("14. status: konta z licznikami, wpisy od najnowszej blokady, filtr, zdarzenia, stan strażnika", async () => {
    const r = await get(statusRoute, `http://localhost/api/offer-lock/status?accountId=${A1}`);
    assert.strictEqual(r.status, 200);
    const a = r.body.accounts.find((x) => x.accountId === A1);
    assert.deepStrictEqual([a.label, a.locked, a.reEndsTotal], ["Sklep A", 4, 4]);
    assert.strictEqual(r.body.locked, 4);
    assert.strictEqual(r.body.total, 4);
    assert.deepStrictEqual(r.body.entries.map((e) => e.offerId).sort(), ["1002", "1003", "1006", "1007"]);
    for (let i = 1; i < r.body.events.length; i++) assert.ok(r.body.events[i - 1].at >= r.body.events[i].at, "najnowsze na początku");
    assert.ok(r.body.events.every((e) => e.accountId === A1));
    assert.ok(r.body.watch.lastRunAt);
    const f = await get(statusRoute, `http://localhost/api/offer-lock/status?accountId=${A1}&q=balsam`);
    assert.deepStrictEqual([f.body.entries.map((e) => e.offerId), f.body.total, f.body.locked], [["1006"], 1, 4]);
  });

  await test("15. cron: krok strażnika (lockWatch) zamiast checkera dubli; wróconą ofertę zamyka", async () => {
    mock.setOfferStatus("2001", "ACTIVE");
    process.env.CRON_SECRET = "sekret-testowy";
    try {
      const res = await cronRoute.GET(new Request("http://localhost/api/cron/ean-index", { headers: { authorization: "Bearer sekret-testowy" } }));
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.ok(Array.isArray(body.results), "synchronizacja indeksu nadal działa");
      assert.strictEqual(body.dupWatch, undefined);
      assert.strictEqual(body.lockWatch.busy, false);
      assert.deepStrictEqual([body.lockWatch.accounts["konto-2"].reEnded, body.lockWatch.accounts["konto-2"].confirmed], [1, 1]);
      assert.strictEqual(mock.offerStatus("2001"), "ENDED");
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  await mock.close();
  console.log(`\nBlokada zamkniętych ofert (atrapa): ${passed} OK, ${failed.length} błędów`);
  if (failed.length) process.exit(1);
  process.exit(0);
})();
