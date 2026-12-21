"use client";

/**
 * Zakładka „Oferty z wznawianiem" — oferty z włączoną opcją „po zakończeniu wystaw
 * ponownie ofertę z pełną liczbą sztuk" (`publication.republish`) na wszystkich
 * kontach. TYLKO ODCZYT: niczego nie zmienia w ofertach.
 *
 * Źródło: indeks ofert z zakładki „Zmiana zdjęć po EAN" (pole `rp` wiersza).
 * „Szukaj" pokazuje wynik z indeksu od razu, a gdy któreś konto ma oferty bez
 * sprawdzonego wznawiania (wiersze sprzed 02.11.2026) albo niezbudowany indeks —
 * dosprawdza je w tle pętlą `POST /api/ean-index/sync` (`checkRepublish` tylko
 * w pierwszym kroku konta) i odświeża wynik po każdym koncie. Pętla żyje w stanie
 * sesji — zmiana zakładki jej nie przerywa.
 */
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowDown, ArrowUp, ExternalLink, Loader2, Pause, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { MountInSteps } from "@/components/ui/show-more";
import { PanelHeader, SectionHeader, Stat, StatGrid } from "@/components/ui/section";
import {
  countByAccount,
  filterByAccount,
  sortByAccount,
  statusLabel,
  type RepublishAccountSummary,
  type RepublishSearchResponse,
  type SortDir,
} from "@/lib/republish-offers";
import { useSessionRef, useSessionState } from "@/lib/session-state";

/** Ile ponowień kroku po błędzie sieci, zanim konto zostanie pominięte. */
const STEP_RETRIES = 3;
/** Wierszy tabeli na stronę. */
const PAGE = 100;

interface StepResult {
  accountId: string;
  busy: boolean;
  queue: number;
  count: number;
  done: boolean;
  fetched: number;
  message?: string;
}

interface CheckState {
  running: boolean;
  accountId: string | null;
  /** Oferty odczytane w tym przebiegu (wszystkie konta). */
  fetched: number;
  /** Ile czeka w kolejce bieżącego konta. */
  queue: number;
}

const IDLE_CHECK: CheckState = { running: false, accountId: null, fetched: 0, queue: 0 };

function fmtNum(n: number): string {
  return n.toLocaleString("pl-PL");
}

/** „1 oferta", „3 oferty", „5 ofert" — z liczbą. */
function plOffers(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  const word = n === 1 ? "oferta" : ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? "oferty" : "ofert";
  return `${fmtNum(n)} ${word}`;
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}

function statusBadge(s: string) {
  const variant = s === "ACTIVE" ? "success" : s === "ENDED" ? "destructive" : "secondary";
  return <Badge variant={variant}>{statusLabel(s)}</Badge>;
}

/** Konto wymaga dosprawdzenia: oferty bez sprawdzonego wznawiania albo indeks niezbudowany. */
function needsCheck(a: RepublishAccountSummary): boolean {
  return a.unchecked > 0 || !a.indexBuilt;
}

/**
 * Ile ofert konta czeka na odczyt wznawiania: wiersze bez pola + (przy niezbudowanym
 * indeksie) oferty, których w indeksie jeszcze nie ma.
 */
function pendingOf(a: RepublishAccountSummary): number {
  const missing = !a.indexBuilt && a.listTotal !== null ? Math.max(0, a.listTotal - a.indexed) : 0;
  return a.unchecked + missing;
}

export function RepublishOffers() {
  const [result, setResult] = useSessionState<RepublishSearchResponse | null>("republish.result", null);
  const [searching, setSearching] = useSessionState<boolean>("republish.searching", false);
  const [searchError, setSearchError] = useSessionState<string | null>("republish.error", null);
  const [check, setCheck] = useSessionState<CheckState>("republish.check", IDLE_CHECK);
  /** Błędy dosprawdzania per konto (np. wygasły token) — pokazywane przy koncie. */
  const [checkErrors, setCheckErrors] = useSessionState<Record<string, string>>("republish.checkErrors", {});
  const [accFilter, setAccFilter] = useSessionState<string | null>("republish.filter", null);
  const [sortDir, setSortDir] = useSessionState<SortDir>("republish.sort", "asc");
  const [shown, setShown] = useSessionState<number>("republish.shown", PAGE);
  const abortRef = useSessionRef<AbortController | null>("republish.abort", null);

  const search = React.useCallback(async (): Promise<RepublishSearchResponse | null> => {
    setSearching(true);
    try {
      const res = await fetch("/api/republish/search", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setResult(body as RepublishSearchResponse);
      setSearchError(null);
      return body as RepublishSearchResponse;
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setSearching(false);
    }
  }, [setResult, setSearchError, setSearching]);

  /** Jeden krok indeksu dla konta, z ponowieniami przy błędzie sieci. */
  const step = React.useCallback(
    async (accountId: string, signal: AbortSignal, first: boolean): Promise<StepResult | string | null> => {
      let lastError = "";
      for (let attempt = 1; attempt <= STEP_RETRIES; attempt++) {
        try {
          const res = await fetch("/api/ean-index/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId, checkRepublish: first }),
            signal,
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body) throw new Error(body?.error ?? `HTTP ${res.status}`);
          return body as StepResult;
        } catch (err) {
          if (signal.aborted) return null;
          lastError = err instanceof Error ? err.message : String(err);
          if (attempt < STEP_RETRIES) await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
      return lastError || "nieznany błąd";
    },
    [],
  );

  /** Dosprawdzenie w tle: konto po koncie do skutku, wynik odświeżany po każdym koncie. */
  const runCheck = React.useCallback(
    async (targets: RepublishAccountSummary[]) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setCheck({ running: true, accountId: null, fetched: 0, queue: 0 });
      let fetched = 0;
      try {
        for (const acc of targets) {
          if (controller.signal.aborted) break;
          setCheck((c) => ({ ...c, accountId: acc.accountId, queue: pendingOf(acc) }));
          let first = true;
          for (let guard = 0; guard < 10_000; guard++) {
            const r = await step(acc.accountId, controller.signal, first);
            first = false;
            if (r === null) break;
            if (typeof r === "string") {
              setCheckErrors((e) => ({ ...e, [acc.accountId]: `Dosprawdzanie przerwane: ${r}` }));
              break;
            }
            fetched += r.fetched;
            setCheck((c) => ({ ...c, fetched, queue: r.queue }));
            if (r.busy) {
              setCheckErrors((e) => ({
                ...e,
                [acc.accountId]: "Indeks tego konta synchronizuje się teraz gdzie indziej (inne okno albo nocny cron) — spróbuj za kilka minut.",
              }));
              break;
            }
            if (r.message && r.fetched === 0 && !r.done) {
              setCheckErrors((e) => ({ ...e, [acc.accountId]: r.message! }));
              break;
            }
            if (r.done) break;
          }
          if (!controller.signal.aborted) await search();
        }
      } finally {
        abortRef.current = null;
        setCheck(IDLE_CHECK);
      }
      if (controller.signal.aborted) {
        toast.info("Przerwano dosprawdzanie. Postęp jest zapisany — „Szukaj” wznowi od tego miejsca.");
        await search();
      }
    },
    [abortRef, search, setCheck, setCheckErrors, step],
  );

  const onSearch = async () => {
    if (check.running || searching) return;
    setCheckErrors({});
    setShown(PAGE);
    const r = await search();
    if (!r) return;
    const targets = r.accounts.filter((a) => needsCheck(a) && !a.error);
    if (targets.length > 0) void runCheck(targets);
  };

  const stop = () => abortRef.current?.abort();

  const accounts = React.useMemo(() => result?.accounts ?? [], [result]);
  const counts = React.useMemo(
    () => countByAccount(result?.offers ?? [], accounts.map((a) => a.accountId)),
    [result, accounts],
  );
  const rows = React.useMemo(
    () => sortByAccount(filterByAccount(result?.offers ?? [], accFilter), sortDir),
    [result, accFilter, sortDir],
  );
  const total = result?.offers.length ?? 0;
  const pending = accounts.reduce((s, a) => s + pendingOf(a), 0);
  const unknown = accounts.reduce((s, a) => s + a.unknown, 0);
  const errorLabels = accounts.filter((a) => a.error || checkErrors[a.accountId]).map((a) => a.label);
  const accountErrors = errorLabels.length;
  // Konto z błędem ma własny komunikat — nie liczy się tu jako „niezbudowane".
  const notBuilt = accounts.some((a) => !a.indexBuilt && !a.error);
  const incomplete = pending > 0 || notBuilt || check.running;
  const busy = searching || check.running;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Oferty z wznawianiem"
        description={
          <>
            Wyszukuje na wszystkich zalogowanych kontach oferty z opcją „po zakończeniu wystaw ponownie
            ofertę z pełną liczbą sztuk”. Tylko odczyt — nic nie jest zmieniane w Allegro.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader
            title="Wyszukiwanie"
            description={
              <>
                Allegro nie filtruje listy ofert po wznawianiu — ta opcja jest tylko w pełnej ofercie.
                Wynik pochodzi z indeksu ofert (ten sam co w „Zmianie zdjęć po EAN”: oferty aktywne
                i szkice, bez zakończonych). Oferty jeszcze niesprawdzone ofertator dosprawdza w tle;
                tytuł, status i liczbę sztuk znalezionych ofert czyta na żywo z Allegro.
              </>
            }
            actions={
              check.running ? (
                <Button variant="outline" onClick={stop}>
                  <Pause /> Przerwij dosprawdzanie
                </Button>
              ) : (
                <Button onClick={() => void onSearch()} disabled={busy}>
                  {searching ? <Loader2 className="animate-spin" /> : <Search />} Szukaj
                </Button>
              )
            }
          />
        </CardHeader>
        <CardContent className="space-y-5">
          {searchError && (
            <p className="text-[13px] text-destructive-ink">Nie udało się przeszukać ofert: {searchError}</p>
          )}

          {check.running && (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin text-champagne-ink" />
              Dosprawdzam wznawianie —{" "}
              {accounts.find((a) => a.accountId === check.accountId)?.label ?? "…"}: zostało {plOffers(check.queue)};
              odczytano w tym przebiegu: {fmtNum(check.fetched)}. Wynik odświeża się po każdym koncie.
              Możesz przejść do innej zakładki — dosprawdzanie biegnie dalej.
            </p>
          )}

          {result && (
            <>
              <StatGrid>
                <Stat label="Ofert z wznawianiem" value={fmtNum(total)} tone="foil" hint={`stan z ${fmtTime(result.at)}`} />
                <Stat
                  label="Do sprawdzenia"
                  value={fmtNum(pending)}
                  tone={pending > 0 || notBuilt ? "warning" : "success"}
                  hint="oferty bez odczytu wznawiania"
                />
                <Stat label="Konta z błędem" value={fmtNum(accountErrors)} tone={accountErrors > 0 ? "warning" : "default"} />
                <Stat label="Bez danych z Allegro" value={fmtNum(unknown)} hint="Allegro nie podało pola wznawiania" />
              </StatGrid>

              <AccountsTable
                accounts={accounts}
                counts={counts}
                checkErrors={checkErrors}
                activeId={check.running ? check.accountId : null}
              />
            </>
          )}

          {result && accounts.length === 0 && (
            <p className="text-[13px] text-muted-foreground">
              Brak zalogowanych kont Allegro — dodaj konto: na dole nawigacji po lewej, „Zaloguj kolejne konto”.
            </p>
          )}
        </CardContent>
      </Card>

      {result && accounts.length > 0 && (
        <Card>
          <CardHeader>
            <PanelHeader
              title="Wyniki"
              description={
                <>
                  Oferty z włączonym wznawianiem. Numer oferty otwiera ją na Allegro.
                  {incomplete && (
                    <span className="block text-warning-ink">
                      Wynik niepełny{pending > 0 ? `: ${plOffers(pending)} czeka na sprawdzenie wznawiania` : " — indeks nie jest zbudowany na wszystkich kontach"}.
                    </span>
                  )}
                  {accountErrors > 0 && (
                    <span className="block text-warning-ink">Konta z błędem: {errorLabels.join(", ")} — ich oferty mogą nie być widoczne.</span>
                  )}
                </>
              }
            />
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="text-muted-foreground">Konto:</span>
              <Button size="sm" variant={accFilter === null ? "selected" : "outline"} onClick={() => { setAccFilter(null); setShown(PAGE); }}>
                Wszystkie ({fmtNum(total)})
              </Button>
              {accounts.map((a) => (
                <Button
                  key={a.accountId}
                  size="sm"
                  variant={accFilter === a.accountId ? "selected" : "outline"}
                  onClick={() => { setAccFilter(a.accountId); setShown(PAGE); }}
                >
                  {a.label} ({fmtNum(counts[a.accountId] ?? 0)})
                </Button>
              ))}
            </div>

            {rows.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">
                {incomplete ? "Na razie nic — trwa albo czeka dosprawdzanie ofert." : "Brak ofert z włączonym wznawianiem."}
              </p>
            ) : (
              <>
                <div className="overflow-x-auto rounded-lg border border-hairline/60">
                  <table className="w-full min-w-[720px] text-[13px]">
                    <thead>
                      <tr className="border-b border-hairline/60 text-left">
                        <th className="px-3 py-2.5" aria-sort={sortDir === "asc" ? "ascending" : "descending"}>
                          <button
                            type="button"
                            className="overline inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground"
                            onClick={() => setSortDir(sortDir === "asc" ? "desc" : "asc")}
                            title="Sortuj po koncie"
                          >
                            Konto {sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
                          </button>
                        </th>
                        {["ID oferty", "Tytuł", "Liczba sztuk", "Status"].map((h) => (
                          <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <MountInSteps items={rows.slice(0, shown)} step={20}>
                        {(o) => (
                        <tr key={`${o.accountId}:${o.id}`} className="border-b border-hairline/40 align-middle last:border-0">
                          <td className="px-3 py-2 font-medium text-foreground">{o.accountLabel}</td>
                          <td className="px-3 py-2">
                            <a
                              href={`https://allegro.pl/oferta/${o.id}`}
                              target="_blank"
                              rel="noreferrer"
                              className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
                            >
                              {o.id} <ExternalLink className="h-3 w-3" />
                            </a>
                          </td>
                          <td className="max-w-[480px] px-3 py-2">
                            <p className="line-clamp-2 text-foreground/90">{o.title}</p>
                          </td>
                          <td className="num px-3 py-2">
                            {o.stock === null ? <span className="text-muted-foreground" title="Nie udało się odczytać na żywo">—</span> : fmtNum(o.stock)}
                          </td>
                          <td className="px-3 py-2">
                            {statusBadge(o.status)}
                            {!o.live && <span className="ml-1.5 text-[12px] text-muted-foreground">z indeksu</span>}
                          </td>
                        </tr>
                        )}
                      </MountInSteps>
                    </tbody>
                  </table>
                </div>
                {rows.length > shown && (
                  <Button variant="outline" size="sm" onClick={() => setShown(shown + PAGE)}>
                    Pokaż kolejne {fmtNum(Math.min(PAGE, rows.length - shown))} (z {fmtNum(rows.length - shown)})
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

const AccountsTable = React.memo(function AccountsTable({
  accounts,
  counts,
  checkErrors,
  activeId,
}: {
  accounts: RepublishAccountSummary[];
  counts: Record<string, number>;
  checkErrors: Record<string, string>;
  activeId: string | null;
}) {
  if (accounts.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-lg border border-hairline/60">
      <table className="w-full min-w-[640px] text-[13px]">
        <thead>
          <tr className="border-b border-hairline/60 text-left">
            {["Konto", "Z wznawianiem", "Sprawdzone", "Uwagi"].map((h) => (
              <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => {
            const checked = a.indexed - a.unchecked;
            const notes: string[] = [];
            if (!a.indexBuilt) notes.push("Indeks konta nie jest jeszcze zbudowany — wynik niepełny.");
            if (a.listTotal !== null && a.listTotal !== a.indexed) {
              notes.push(`W indeksie ${fmtNum(a.indexed)} z ${plOffers(a.listTotal)} konta.`);
            }
            if (a.unknown > 0) notes.push(`${plOffers(a.unknown)} bez pola wznawiania w odpowiedzi Allegro.`);
            if (a.notLive > 0 && !a.error) {
              notes.push(`${plOffers(a.notLive)} z indeksu — nie zdążono odczytać na żywo.`);
            }
            const error = [a.error, checkErrors[a.accountId]].filter(Boolean).join(" ");
            return (
              <tr key={a.accountId} className="border-b border-hairline/40 align-top last:border-0">
                <td className="px-3 py-2.5 font-medium text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    {activeId === a.accountId && <Loader2 className="h-3.5 w-3.5 animate-spin text-champagne-ink" />}
                    {a.label}
                  </span>
                </td>
                <td className="num px-3 py-2.5">{fmtNum(counts[a.accountId] ?? 0)}</td>
                <td className="num px-3 py-2.5">
                  {fmtNum(checked)} / {fmtNum(a.indexed)}
                </td>
                <td className="px-3 py-2.5">
                  {error && (
                    <p className="flex items-start gap-1.5 text-[12px] leading-snug text-destructive-ink">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {error}
                    </p>
                  )}
                  {notes.map((n) => (
                    <p key={n} className="text-[12px] leading-snug text-muted-foreground">
                      {n}
                    </p>
                  ))}
                  {!error && notes.length === 0 && <span className="text-muted-foreground">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
