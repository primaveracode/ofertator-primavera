"use client";

/**
 * Zakładka 06 — „Duble na wszystkich kontach". TYLKO ODCZYT.
 *
 * Raport liczy serwer z indeksu ofert 09 (`POST /api/dup-audit/report`, grupowanie
 * po kluczu O(n), definicja z `docs/DUPLICATES_AUDIT.md`). Daty utworzenia
 * i sygnatury ofert z grup dociąga osobny przycisk (`POST /api/dup-audit/details`,
 * po 60 ofert, jedno żądanie naraz; 429 → przerwa minutę). Stan żyje w stanie
 * sesji — zmiana zakładki nie przerywa dociągania.
 */
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, Download, ExternalLink, Loader2, Pause, ScanSearch, Eraser } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PanelHeader, Stat, StatGrid } from "@/components/ui/section";
import {
  BASIS_LABEL,
  GAP_LABEL,
  auditCsv,
  groupTiming,
  summarizeTiming,
  type AuditGroup,
  type GapBucket,
  type OfferDetail,
} from "@/lib/dup-audit";
import type { DetailsResponse, DupAuditResponse } from "@/lib/dup-audit-server";
import { useSessionRef, useSessionState } from "@/lib/session-state";

const DETAILS_BATCH = 60;
/** Po 429 Allegro blokuje aplikację na minutę. */
const RATE_LIMIT_WAIT_MS = 60_000;
/** Ile razy z rzędu czekamy po 429, zanim przerwiemy dociąganie. */
const MAX_LIMIT_ROUNDS = 3;
/** Ile razy ponawiamy porcję, której serwer nie zdążył (budżet czasu / błąd sieci). */
const MAX_BATCH_RETRIES = 3;
const GROUPS_PAGE = 50;

type KindFilter = "hard" | "probable" | "cross";

interface DetailsRun {
  running: boolean;
  done: number;
  total: number;
  /** Czekanie po limicie zapytań (epoch ms końca przerwy). */
  waitUntil: number | null;
  gone: number;
  errors: number;
  /** Ile ofert zostało nieodczytanych po przerwaniu / wyczerpaniu prób. */
  left: number;
}

const IDLE_RUN: DetailsRun = { running: false, done: 0, total: 0, waitUntil: null, gone: 0, errors: 0, left: 0 };

function fmtNum(n: number): string {
  return n.toLocaleString("pl-PL");
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  return Number.isFinite(t)
    ? new Date(t).toLocaleString("pl-PL", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "—";
}

function fmtGap(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1).replace(".", ",")} h`;
  return `${Math.round(ms / 86_400_000)} dni`;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

export function DupAuditPanel({
  onCleanup,
  busy = false,
}: {
  /** Przenosi oferty z grup twardych konta do skanu 06 (tam podpowiedzi, kopie i zamykanie). */
  onCleanup?: (accountId: string, accountLabel: string, offerIds: string[]) => void;
  /** Skan albo zamykanie w 06 trwa — przycisk sprzątania nieaktywny. */
  busy?: boolean;
} = {}) {
  const [result, setResult] = useSessionState<DupAuditResponse | null>("dupaudit.result", null);
  const [loading, setLoading] = useSessionState<boolean>("dupaudit.loading", false);
  const [error, setError] = useSessionState<string | null>("dupaudit.error", null);
  const [details, setDetails] = useSessionState<Record<string, OfferDetail>>("dupaudit.details", {});
  /** Oferty, których Allegro już nie ma (404) — nie wracają do dociągania. */
  const [gone, setGone] = useSessionState<Record<string, true>>("dupaudit.gone", {});
  const [run, setRun] = useSessionState<DetailsRun>("dupaudit.run", IDLE_RUN);
  const [kind, setKind] = useSessionState<KindFilter>("dupaudit.kind", "hard");
  const [accFilter, setAccFilter] = useSessionState<string | null>("dupaudit.acc", null);
  const [shown, setShown] = useSessionState<number>("dupaudit.shown", GROUPS_PAGE);
  const abortRef = useSessionRef<AbortController | null>("dupaudit.abort", null);

  const detailMap = React.useMemo(() => new Map(Object.entries(details)), [details]);

  const count = async () => {
    if (loading || run.running) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/dup-audit/report", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || `HTTP ${res.status}`);
      setResult(data as DupAuditResponse);
      setDetails({});
      setGone({});
      setRun(IDLE_RUN);
      setShown(GROUPS_PAGE);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  /** Oferty z pokazanych grup bez odczytu, porcjami po koncie. */
  const pendingBatches = React.useCallback((): Array<{ accountId: string; ids: string[] }> => {
    if (!result) return [];
    const byAcc = new Map<string, Set<string>>();
    for (const g of result.groups) {
      for (const o of g.offers) {
        if (details[o.id] || gone[o.id]) continue;
        const set = byAcc.get(g.accountId) ?? new Set<string>();
        set.add(o.id);
        byAcc.set(g.accountId, set);
      }
    }
    const out: Array<{ accountId: string; ids: string[] }> = [];
    for (const [accountId, set] of byAcc) {
      const ids = [...set];
      for (let i = 0; i < ids.length; i += DETAILS_BATCH) out.push({ accountId, ids: ids.slice(i, i + DETAILS_BATCH) });
    }
    return out;
  }, [result, details, gone]);

  const pendingCount = React.useMemo(() => pendingBatches().reduce((n, b) => n + b.ids.length, 0), [pendingBatches]);

  const fetchDetails = async () => {
    if (run.running) return;
    const queue = pendingBatches().map((b) => ({ ...b, tries: 0 }));
    const total = queue.reduce((n, b) => n + b.ids.length, 0);
    if (total === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    let state: DetailsRun = { ...IDLE_RUN, running: true, total };
    setRun(state);
    let limitRounds = 0;
    const collected: Record<string, OfferDetail> = {};

    while (queue.length > 0 && !controller.signal.aborted) {
      const batch = queue.shift()!;
      let body: DetailsResponse | null = null;
      try {
        const res = await fetch("/api/dup-audit/details", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accountId: batch.accountId, offerIds: batch.ids }),
          signal: controller.signal,
        });
        body = (await res.json().catch(() => null)) as DetailsResponse | null;
        if (!res.ok || !body) body = null;
      } catch {
        body = null;
      }
      if (controller.signal.aborted) {
        queue.unshift(batch);
        break;
      }
      if (!body) {
        // Brak odpowiedzi to tylko odczyt — można spokojnie ponowić.
        if (batch.tries + 1 < MAX_BATCH_RETRIES) queue.push({ ...batch, tries: batch.tries + 1 });
        else state = { ...state, errors: state.errors + batch.ids.length };
        setRun(state);
        continue;
      }
      for (const d of body.details) collected[d.id] = d;
      setDetails((prev) => ({ ...prev, ...collected }));
      if (body.gone.length > 0) {
        const ids = body.gone;
        setGone((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, true as const])) }));
      }
      state = {
        ...state,
        done: state.done + body.details.length + body.gone.length + body.errors.length,
        gone: state.gone + body.gone.length,
        errors: state.errors + body.errors.length,
      };
      if (body.notAttempted.length > 0) {
        const retry = { accountId: batch.accountId, ids: body.notAttempted, tries: batch.tries + 1 };
        if (body.rateLimited) {
          limitRounds++;
          if (limitRounds > MAX_LIMIT_ROUNDS) {
            queue.unshift(retry);
            toast.error("Allegro wciąż odmawia (limit zapytań) — dociąganie przerwane. Spróbuj ponownie za kilka minut.");
            break;
          }
          queue.unshift(retry);
          state = { ...state, waitUntil: Date.now() + RATE_LIMIT_WAIT_MS };
          setRun(state);
          await sleep(RATE_LIMIT_WAIT_MS, controller.signal);
          state = { ...state, waitUntil: null };
        } else if (retry.tries < MAX_BATCH_RETRIES) {
          queue.push(retry);
        } else {
          state = { ...state, errors: state.errors + retry.ids.length };
        }
      } else {
        limitRounds = 0;
      }
      setRun(state);
    }
    const left = queue.reduce((n, b) => n + b.ids.length, 0);
    setRun({ ...state, running: false, waitUntil: null, left });
    abortRef.current = null;
  };

  const stop = () => abortRef.current?.abort();

  const exportCsv = () => {
    if (!result) return;
    const blob = new Blob([auditCsv(result.groups, detailMap)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `duble-wszystkie-konta-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const hardGroups = React.useMemo(() => result?.groups.filter((g) => g.kind === "hard") ?? [], [result]);
  const timingHard = React.useMemo(() => summarizeTiming(hardGroups, detailMap), [hardGroups, detailMap]);
  const timingAll = React.useMemo(() => summarizeTiming(result?.groups ?? [], detailMap), [result, detailMap]);
  const listed = React.useMemo(
    () => (result?.groups ?? []).filter((g) => (kind === "hard" ? g.kind === "hard" : g.kind === "probable") && (!accFilter || g.accountId === accFilter)),
    [result, kind, accFilter],
  );
  const crossListed = React.useMemo(
    () => (result?.cross ?? []).filter((c) => !accFilter || c.accounts.some((a) => a.accountId === accFilter)),
    [result, accFilter],
  );

  const totals = React.useMemo(() => {
    const acc = result?.accounts ?? [];
    return {
      hard: acc.reduce((n, a) => n + a.hardGroups, 0),
      surplus: acc.reduce((n, a) => n + a.hardSurplus, 0),
      probable: acc.reduce((n, a) => n + a.probableGroups, 0),
    };
  }, [result]);
  /** Oferty z grup twardych konta (do skanu 06). */
  const hardIdsByAccount = React.useMemo(() => {
    const map = new Map<string, string[]>();
    for (const g of hardGroups) {
      const list = map.get(g.accountId) ?? [];
      for (const o of g.offers) list.push(o.id);
      map.set(g.accountId, list);
    }
    return map;
  }, [hardGroups]);
  const notBuilt = result?.coverage.filter((c) => !c.built || c.error) ?? [];
  const oldestStep = result?.coverage.reduce<number | null>((min, c) => (c.lastStepAt && (min === null || c.lastStepAt < min) ? c.lastStepAt : min), null) ?? null;
  const detailsDone = Object.keys(details).length;

  return (
    <>
      <Card>
        <CardHeader>
          <PanelHeader
            title="Duble na wszystkich kontach"
            description={
              <>
                Liczy duble na wszystkich kontach naraz z indeksu ofert (ten sam co w „Zmianie zdjęć po EAN”). Tylko
                odczyt — nic nie jest zmieniane w Allegro. <strong>Twardy</strong>: to samo konto, ten sam EAN, bez
                zestawu i sprzecznego wariantu. <strong>Prawdopodobny</strong>: do oceny człowieka (zestaw / wariant
                przy tym samym EAN-ie albo brak EAN-u i ta sama karta, sygnatura lub miniatura). Ten sam EAN na różnych
                kontach nie jest dublem — od 3 takich ofert pokazujemy ryzyko limitu Allegro (2 oferty produktu
                w podkategorii na sprzedającego, niezależnie od kont).
              </>
            }
            actions={
              <Button onClick={() => void count()} disabled={loading || run.running}>
                {loading ? <Loader2 className="animate-spin" /> : <ScanSearch />} Policz duble
              </Button>
            }
          />
        </CardHeader>
        <CardContent className="space-y-5">
          {error && <p className="text-[13px] text-destructive-ink">Nie udało się policzyć dubli: {error}</p>}

          {result && (
            <>
              {notBuilt.length > 0 && (
                <p className="flex items-start gap-1.5 text-[13px] text-warning-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  Wynik niepełny — indeks nie jest gotowy na kontach: {notBuilt.map((c) => c.accountLabel).join(", ")}. Zbuduj
                  go w zakładce „Zmiana zdjęć po EAN”.
                </p>
              )}
              {result.groupsShown < result.groupsTotal && (
                <p className="flex items-start gap-1.5 text-[13px] text-warning-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  Lista grup skrócona do {fmtNum(result.groupsShown)} z {fmtNum(result.groupsTotal)} (limit odpowiedzi
                  serwera). Liczniki niżej są pełne.
                </p>
              )}
              {result.crossShown < result.crossTotal && (
                <p className="flex items-start gap-1.5 text-[13px] text-warning-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  Lista „Różne konta” skrócona do {fmtNum(result.crossShown)} z {fmtNum(result.crossTotal)} EAN-ów (limit
                  odpowiedzi serwera).
                </p>
              )}
              <StatGrid>
                <Stat label="Grupy twarde" value={fmtNum(totals.hard)} tone={totals.hard > 0 ? "warning" : "success"} />
                <Stat label="Oferty nadmiarowe" value={fmtNum(totals.surplus)} hint="ponad jedną w grupie twardej" />
                <Stat label="Grupy prawdopodobne" value={fmtNum(totals.probable)} hint="do oceny człowieka" />
                <Stat
                  label="Ryzyko limitu Allegro"
                  value={fmtNum(result.crossTotal)}
                  hint="EAN-y z ≥ 3 ofertami na różnych kontach"
                />
              </StatGrid>
              <p className="text-[12px] text-muted-foreground">
                Stan indeksu: najstarsza aktualizacja konta{" "}
                {oldestStep ? new Date(oldestStep).toLocaleString("pl-PL") : "—"}; raport z{" "}
                {new Date(result.at).toLocaleTimeString("pl-PL")}. Zestaw rozpoznawany tylko z tytułu (indeks nie ma opisu).
              </p>

              <div className="overflow-x-auto rounded-lg border border-hairline/60">
                <table className="w-full min-w-[760px] text-[13px]">
                  <thead>
                    <tr className="border-b border-hairline/60 text-left">
                      {["Konto", "Żywe oferty", "Grupy twarde", "Nadmiarowe", "Prawdopodobne", "Indeks", "Sprzątanie"].map((h) => (
                        <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.coverage.map((c) => {
                      const a = result.accounts.find((x) => x.accountId === c.accountId);
                      return (
                        <tr key={c.accountId} className="border-b border-hairline/40 last:border-0">
                          <td className="px-3 py-2 font-medium text-foreground">{c.accountLabel}</td>
                          <td className="num px-3 py-2">{a ? fmtNum(a.live) : "—"}</td>
                          <td className="num px-3 py-2">{a ? fmtNum(a.hardGroups) : "—"}</td>
                          <td className="num px-3 py-2">{a ? fmtNum(a.hardSurplus) : "—"}</td>
                          <td className="num px-3 py-2">{a ? fmtNum(a.probableGroups) : "—"}</td>
                          <td className="px-3 py-2 text-[12px]">
                            {c.error ? (
                              <span className="text-destructive-ink">{c.error}</span>
                            ) : c.built ? (
                              <span className="text-muted-foreground">gotowy</span>
                            ) : (
                              <span className="text-warning-ink">niezbudowany</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {onCleanup && (hardIdsByAccount.get(c.accountId)?.length ?? 0) > 0 ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy || run.running}
                                onClick={() => onCleanup(c.accountId, c.accountLabel, hardIdsByAccount.get(c.accountId) ?? [])}
                                title="Przełącza konto i skanuje oferty z grup twardych w „Skanie konta” niżej — tam podpowiedzi, tryb próbny i zamykanie z kopią."
                              >
                                <Eraser /> Sprzątaj ({fmtNum(hardIdsByAccount.get(c.accountId)?.length ?? 0)})
                              </Button>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* ---- Daty utworzenia ---- */}
              <div className="space-y-3 rounded-lg border border-hairline/60 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="text-[13px]">
                    <p className="font-medium text-foreground">Kiedy powstały duble</p>
                    <p className="text-muted-foreground">
                      Odczytuje z Allegro datę utworzenia i sygnaturę każdej oferty z listy grup (1 odczyt na ofertę,
                      tylko odczyt). Odstęp sekund wskazuje ponowienie lub podwójne kliknięcie, godzin i dni — zgubiony
                      numer, synchronizację albo ręczne wystawienie. Kopie z zakładki „Kopiowanie” nie mają sygnatury.
                    </p>
                  </div>
                  {run.running ? (
                    <Button variant="outline" onClick={stop} className="shrink-0">
                      <Pause /> Przerwij
                    </Button>
                  ) : (
                    <Button variant="outline" onClick={() => void fetchDetails()} disabled={pendingCount === 0 || loading} className="shrink-0">
                      <CalendarClock /> {pendingCount > 0 ? `Dociągnij daty (${fmtNum(pendingCount)})` : "Daty dociągnięte"}
                    </Button>
                  )}
                </div>
                {(run.running || run.total > 0) && (
                  <p className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
                    {run.running && <Loader2 className="h-4 w-4 animate-spin text-champagne-ink" />}
                    {run.waitUntil
                      ? "Limit zapytań Allegro — czekam minutę i wracam."
                      : `Odczytano ${fmtNum(run.done)} z ${fmtNum(run.total)}`}
                    {run.gone > 0 && ` · zniknęły: ${fmtNum(run.gone)}`}
                    {run.errors > 0 && ` · błędy: ${fmtNum(run.errors)}`}
                    {!run.running && run.left > 0 && ` · nieodczytane: ${fmtNum(run.left)} (przerwano)`}
                  </p>
                )}
                {detailsDone > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-hairline/60">
                    <table className="w-full min-w-[520px] text-[13px]">
                      <thead>
                        <tr className="border-b border-hairline/60 text-left">
                          {["Najkrótszy odstęp", "Grupy twarde", "Wszystkie grupy"].map((h) => (
                            <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(Object.keys(GAP_LABEL) as GapBucket[]).map((b) => (
                          <tr key={b} className="border-b border-hairline/40 last:border-0">
                            <td className="px-3 py-2">{GAP_LABEL[b]}</td>
                            <td className="num px-3 py-2">{fmtNum(timingHard.byBucket[b])}</td>
                            <td className="num px-3 py-2">{fmtNum(timingAll.byBucket[b])}</td>
                          </tr>
                        ))}
                        <tr className="border-b border-hairline/40 last:border-0">
                          <td className="px-3 py-2">Najnowsza oferta bez sygnatury / z sygnaturą</td>
                          <td className="num px-3 py-2">
                            {fmtNum(timingHard.newestWithoutSignature)} / {fmtNum(timingHard.newestWithSignature)}
                          </td>
                          <td className="num px-3 py-2">
                            {fmtNum(timingAll.newestWithoutSignature)} / {fmtNum(timingAll.newestWithSignature)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <Button variant="outline" size="sm" onClick={exportCsv} disabled={result.groups.length === 0}>
                  <Download /> Eksport CSV
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {result && (
        <Card>
          <CardHeader>
            <PanelHeader title="Grupy dubli" description="Numer oferty otwiera ją na Allegro. Nic nie jest tu zaznaczane ani kończone." />
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="text-muted-foreground">Rodzaj:</span>
              {(
                [
                  ["hard", `Twarde (${fmtNum(totals.hard)})`],
                  ["probable", `Prawdopodobne (${fmtNum(totals.probable)})`],
                  ["cross", `Różne konta (${fmtNum(result.crossTotal)})`],
                ] as Array<[KindFilter, string]>
              ).map(([k, label]) => (
                <Button key={k} size="sm" variant={kind === k ? "selected" : "outline"} onClick={() => { setKind(k); setShown(GROUPS_PAGE); }}>
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="text-muted-foreground">Konto:</span>
              <Button size="sm" variant={accFilter === null ? "selected" : "outline"} onClick={() => { setAccFilter(null); setShown(GROUPS_PAGE); }}>
                Wszystkie
              </Button>
              {result.coverage.map((c) => (
                <Button
                  key={c.accountId}
                  size="sm"
                  variant={accFilter === c.accountId ? "selected" : "outline"}
                  onClick={() => { setAccFilter(c.accountId); setShown(GROUPS_PAGE); }}
                >
                  {c.accountLabel}
                </Button>
              ))}
            </div>

            {kind === "cross" ? (
              crossListed.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">Brak EAN-ów z 3 lub więcej ofertami na różnych kontach.</p>
              ) : (
                <>
                  <div className="overflow-x-auto rounded-lg border border-hairline/60">
                    <table className="w-full min-w-[520px] text-[13px]">
                      <thead>
                        <tr className="border-b border-hairline/60 text-left">
                          {["EAN", "Żywe oferty", "Konta"].map((h) => (
                            <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {crossListed.slice(0, shown).map((c) => (
                          <tr key={c.ean} className="border-b border-hairline/40 last:border-0">
                            <td className="num px-3 py-2">{c.ean}</td>
                            <td className="num px-3 py-2">{fmtNum(c.total)}</td>
                            <td className="px-3 py-2">{c.accounts.map((a) => `${a.accountLabel}: ${a.count}`).join(", ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {crossListed.length > shown && (
                    <Button variant="outline" size="sm" onClick={() => setShown(shown + GROUPS_PAGE)}>
                      Pokaż kolejne {fmtNum(Math.min(GROUPS_PAGE, crossListed.length - shown))}
                    </Button>
                  )}
                </>
              )
            ) : listed.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">Brak grup tego rodzaju.</p>
            ) : (
              <>
                <div className="space-y-3">
                  {listed.slice(0, shown).map((g) => (
                    <GroupBlock key={g.key} group={g} details={detailMap} gone={gone} />
                  ))}
                </div>
                {listed.length > shown && (
                  <Button variant="outline" size="sm" onClick={() => setShown(shown + GROUPS_PAGE)}>
                    Pokaż kolejne {fmtNum(Math.min(GROUPS_PAGE, listed.length - shown))} (z {fmtNum(listed.length - shown)})
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </>
  );
}

const GroupBlock = React.memo(function GroupBlock({
  group,
  details,
  gone,
}: {
  group: AuditGroup;
  details: ReadonlyMap<string, OfferDetail>;
  gone: Record<string, true>;
}) {
  const timing = groupTiming(group.offers.map((o) => o.id), details);
  return (
    <div className="rounded-lg border border-hairline/60">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline/60 px-3 py-2 text-[13px]">
        <Badge variant={group.kind === "hard" ? "warning" : "secondary"}>{group.kind === "hard" ? "Twardy" : "Prawdopodobny"}</Badge>
        <span className="font-medium text-foreground">{group.accountLabel}</span>
        {group.ean && <span className="num text-muted-foreground">EAN {group.ean}</span>}
        <span className="text-muted-foreground">{group.basis.map((b) => BASIS_LABEL[b]).join(", ")}</span>
        {timing.minGapMs != null && <span className="text-muted-foreground">odstęp: {fmtGap(timing.minGapMs)}</span>}
      </div>
      {group.kind === "probable" && (
        <p className="px-3 pt-2 text-[12px] text-muted-foreground">{group.reasons.join("; ")}</p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-[13px]">
          <tbody>
            {group.offers.map((o) => {
              const d = details.get(o.id);
              const ext = d ? d.ext : o.ext;
              return (
                <tr key={o.id} className="border-b border-hairline/40 align-top last:border-0">
                  <td className="w-[130px] px-3 py-2">
                    <a
                      href={`https://allegro.pl/oferta/${o.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
                    >
                      {o.id} <ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <p className="line-clamp-2 text-foreground">{o.t}</p>
                  </td>
                  <td className="w-[150px] px-3 py-2 text-[12px] text-muted-foreground">
                    {d ? fmtDate(d.createdAt) : gone[o.id] ? "brak w Allegro (404)" : "data: —"}
                  </td>
                  <td className="w-[140px] px-3 py-2 text-[12px]">
                    {ext ? <span className="text-foreground">sygn. {ext}</span> : <span className="text-muted-foreground">bez sygnatury</span>}
                  </td>
                  <td className="w-[90px] px-3 py-2 text-[12px] text-muted-foreground">{d?.status || o.s || "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
});
