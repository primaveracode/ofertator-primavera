"use client";

/**
 * Zakładka 09 — „Zmiana zdjęć po EAN".
 *
 * Krok 1: indeks ofert ze wszystkich kont (stan, budowa z przeglądarki,
 * przyrost). Krok 2: wyszukiwanie (`components/ean-search-panel.tsx`). Krok 3:
 * zmiana zdjęć i publikacja (`components/ean-photo-editor.tsx`, etapy 3–4). Krok 4:
 * historia i „Cofnij" (`components/ean-photo-history.tsx`). Plan: docs/EAN_PHOTO_UPDATE.md.
 *
 * Budowa indeksu idzie z PRZEGLĄDARKI: pętla wywołań `POST /api/ean-index/sync`
 * (jeden krok ≤ 25 s na konto), bo plan Vercel Hobby pozwala na cron tylko raz
 * na dobę. Pętla żyje w stanie sesji — zmiana zakładki jej nie przerywa.
 * Z Allegro wyłącznie odczyt.
 */
import * as React from "react";
import { toast } from "sonner";
import { Loader2, Pause, Play, RefreshCw, RotateCcw } from "lucide-react";

import { EDITOR_ANCHOR_ID, EanPhotoEditor } from "@/components/ean-photo-editor";
import { EanPhotoHistory } from "@/components/ean-photo-history";
import { EanSearchPanel } from "@/components/ean-search-panel";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PanelHeader, SectionHeader, Stat, StatGrid } from "@/components/ui/section";
import type { EanIndexAccountStatus } from "@/lib/ean-index";
import { useSessionRef, useSessionState } from "@/lib/session-state";

/** Co ile, przy otwartej zakładce, dociągamy zmiany (plan Hobby — patrz §4.6). */
const AUTO_SYNC_EVERY_MS = 15 * 60 * 1000;
/** Ile razy ponawiamy krok po błędzie sieci, zanim przejdziemy do kolejnego konta. */
const STEP_RETRIES = 3;

interface StepResult {
  accountId: string;
  busy: boolean;
  phase: EanIndexAccountStatus["phase"];
  count: number;
  queue: number;
  listTotal: number | null;
  fullDoneAt: number | null;
  eventsAt: number | null;
  lastStepAt: number | null;
  done: boolean;
  fetched: number;
  message?: string;
}

interface RunState {
  running: boolean;
  /** Konto, na którym trwa krok. */
  accountId: string | null;
  /** Odczytane oferty w tym przebiegu (wszystkie konta). */
  fetched: number;
  startedAt: number | null;
  /** Rodzaj przebiegu — do komunikatów. */
  kind: "build" | "auto" | null;
}

const IDLE_RUN: RunState = { running: false, accountId: null, fetched: 0, startedAt: null, kind: null };

const PHASE_LABEL: Record<EanIndexAccountStatus["phase"], string> = {
  new: "nie zbudowany",
  list: "przegląd listy ofert",
  fetch: "odczyt ofert",
  idle: "gotowy",
};

function fmtDate(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("pl-PL", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtNum(n: number): string {
  return n.toLocaleString("pl-PL");
}

function isBuilt(a: EanIndexAccountStatus): boolean {
  return a.fullDoneAt !== null && a.phase === "idle" && a.queue === 0;
}

function statusBadge(a: EanIndexAccountStatus, active: boolean) {
  if (active) {
    return (
      <Badge variant="foil" className="gap-1">
        <Loader2 className="h-3 w-3 animate-spin" />
        {PHASE_LABEL[a.phase === "new" ? "list" : a.phase]}
      </Badge>
    );
  }
  if (isBuilt(a)) return <Badge variant="success">gotowy</Badge>;
  if (a.phase === "new") return <Badge variant="secondary">nie zbudowany</Badge>;
  return <Badge variant="warning">przerwany — {PHASE_LABEL[a.phase]}</Badge>;
}

export function EanPhotos() {
  const [accounts, setAccounts] = useSessionState<EanIndexAccountStatus[] | null>("ean.accounts", null);
  const [run, setRun] = useSessionState<RunState>("ean.run", IDLE_RUN);
  const [loadError, setLoadError] = useSessionState<string | null>("ean.loadError", null);
  const abortRef = useSessionRef<AbortController | null>("ean.abort", null);

  const refresh = React.useCallback(async () => {
    try {
      const res = await fetch("/api/ean-index/status", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setAccounts(body.accounts as EanIndexAccountStatus[]);
      setLoadError(null);
      return body.accounts as EanIndexAccountStatus[];
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [setAccounts, setLoadError]);

  React.useEffect(() => {
    if (accounts === null) void refresh();
  }, [accounts, refresh]);

  /** Jeden krok dla konta, z ponowieniami przy błędzie sieci. */
  const step = React.useCallback(
    async (accountId: string, signal: AbortSignal, restart = false): Promise<StepResult | null> => {
      for (let attempt = 1; attempt <= STEP_RETRIES; attempt++) {
        try {
          const res = await fetch("/api/ean-index/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ accountId, restart }),
            signal,
          });
          const body = await res.json();
          if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
          return body as StepResult;
        } catch (err) {
          if (signal.aborted) return null;
          if (attempt === STEP_RETRIES) {
            toast.error(`Synchronizacja konta przerwana: ${err instanceof Error ? err.message : String(err)}`);
            return null;
          }
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
      return null;
    },
    [],
  );

  /**
   * Przebieg po kontach: każde konto do skutku (`done`), potem następne.
   * `onlyIds` — ograniczenie do wybranych kont; `restartId` — przebudowa od zera.
   */
  const runAll = React.useCallback(
    async (kind: RunState["kind"], opts: { onlyIds?: string[]; restartId?: string } = {}) => {
      if (run.running) return;
      const list = (await refresh()) ?? accounts ?? [];
      const targets = list.filter((a) => !opts.onlyIds || opts.onlyIds.includes(a.accountId));
      if (targets.length === 0) {
        if (kind === "build") toast.info("Brak zalogowanych kont Allegro.");
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setRun({ running: true, accountId: null, fetched: 0, startedAt: Date.now(), kind });
      let fetched = 0;
      const busy: string[] = [];
      try {
        for (const acc of targets) {
          if (controller.signal.aborted) break;
          setRun((r) => ({ ...r, accountId: acc.accountId }));
          let restart = opts.restartId === acc.accountId;
          // Przy przyroście jeden krok na konto wystarczy; przy budowie — do skutku.
          for (let guard = 0; guard < 10_000; guard++) {
            const r = await step(acc.accountId, controller.signal, restart);
            restart = false;
            if (!r) break;
            fetched += r.fetched;
            setRun((s) => ({ ...s, fetched }));
            setAccounts((prev) =>
              prev
                ? prev.map((a) =>
                    a.accountId === r.accountId
                      ? {
                        ...a,
                        phase: r.phase,
                        count: r.count,
                        queue: r.queue,
                        listTotal: r.listTotal,
                        fullDoneAt: r.fullDoneAt,
                        eventsAt: r.eventsAt,
                        lastStepAt: r.lastStepAt,
                      }
                      : a,
                  )
                : prev,
            );
            if (r.busy) {
              busy.push(acc.label);
              break;
            }
            if (r.message && r.fetched === 0 && !r.done) {
              toast.error(`${acc.label}: ${r.message}`);
              break;
            }
            if (r.done || kind === "auto") break;
          }
        }
      } finally {
        abortRef.current = null;
        setRun(IDLE_RUN);
        await refresh();
      }
      if (controller.signal.aborted) {
        toast.info("Przerwano. Postęp jest zapisany — „Zbuduj / dokończ indeks” wznowi od tego miejsca.");
      } else if (kind === "build") {
        toast.success(`Indeks zsynchronizowany. Odczytano ${fmtNum(fetched)} ofert.`);
      }
      if (busy.length > 0 && kind === "build") {
        toast.warning(`Pominięto (synchronizacja już trwa w innym oknie albo w cronie): ${busy.join(", ")}.`);
      }
    },
    [run.running, refresh, accounts, abortRef, setRun, step, setAccounts],
  );

  const stop = () => abortRef.current?.abort();

  // Przyrost co 15 min, gdy zakładka jest otwarta i indeks zbudowany na wszystkich kontach.
  // Karta w tle nie synchronizuje; po powrocie do niej zaległy przyrost rusza od razu.
  const allBuilt = !!accounts && accounts.length > 0 && accounts.every(isBuilt);
  const runAllRef = React.useRef(runAll);
  runAllRef.current = runAll;
  React.useEffect(() => {
    if (!allBuilt) return;
    let last = Date.now();
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      timer = window.setTimeout(() => {
        last = Date.now();
        void runAllRef.current("auto");
        arm();
      }, Math.max(0, last + AUTO_SYNC_EVERY_MS - Date.now()));
    };
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, [allBuilt]);

  const total = accounts?.reduce((s, a) => s + a.count, 0) ?? 0;
  const queued = accounts?.reduce((s, a) => s + a.queue, 0) ?? 0;
  const builtCount = accounts?.filter(isBuilt).length ?? 0;
  const lastEvents = accounts?.reduce<number | null>((m, a) => (a.eventsAt && (!m || a.eventsAt > m) ? a.eventsAt : m), null) ?? null;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Zmiana zdjęć po EAN"
        description={
          <>
            Znajduje wszystkie oferty z tym samym EAN-em na wszystkich zalogowanych kontach i pozwala
            podmienić w nich zdjęcia w jednym przebiegu. Allegro nie wyszukuje ofert po EAN, więc
            ofertator buduje własny <strong className="text-foreground">indeks ofert</strong> — tylko
            odczyt, nic nie jest zmieniane w Allegro.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader
            title="Indeks ofert"
            description={
              <>
                Pierwsza budowa czyta każdą ofertę osobno (oferty aktywne i szkice, bez zakończonych) —
                przy ~50 tys. ofert to ok. 1,5 h. Można przerwać i wznowić; postęp jest zapisywany.
                Potem indeks dociąga zmiany sam: raz na dobę w nocy oraz co 15 min, gdy ta zakładka
                jest otwarta. Przed każdą zmianą zdjęć oferta i tak jest czytana na żywo z Allegro.
              </>
            }
            actions={
              <>
                <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={run.running}>
                  <RefreshCw /> Odśwież stan
                </Button>
                {run.running ? (
                  <Button variant="outline" onClick={stop}>
                    <Pause /> Przerwij
                  </Button>
                ) : (
                  <Button onClick={() => void runAll("build")} disabled={!accounts || accounts.length === 0}>
                    <Play /> {builtCount === (accounts?.length ?? 0) && builtCount > 0 ? "Synchronizuj zmiany" : "Zbuduj / dokończ indeks"}
                  </Button>
                )}
              </>
            }
          />
        </CardHeader>
        <CardContent className="space-y-5">
          {loadError && (
            <p className="text-[13px] text-destructive-ink">Nie udało się odczytać stanu indeksu: {loadError}</p>
          )}

          <StatGrid>
            <Stat label="Ofert w indeksie" value={fmtNum(total)} tone="foil" hint="aktywne i szkice" />
            <Stat
              label="Konta gotowe"
              value={`${builtCount}/${accounts?.length ?? 0}`}
              tone={accounts && builtCount === accounts.length && builtCount > 0 ? "success" : "warning"}
            />
            <Stat label="Czeka na odczyt" value={fmtNum(queued)} hint="kolejka ofert do pobrania" />
            <Stat label="Ostatnie zmiany" value={<span className="text-[1.05rem]">{fmtDate(lastEvents)}</span>} hint="zdarzenia ofert z Allegro" />
          </StatGrid>

          {run.running && (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin text-champagne-ink" />
              {run.kind === "auto" ? "Dociągam zmiany" : "Synchronizuję"} —{" "}
              {accounts?.find((a) => a.accountId === run.accountId)?.label ?? "…"}; odczytano w tym
              przebiegu: {fmtNum(run.fetched)}. Możesz przejść do innej zakładki — synchronizacja
              biegnie dalej.
            </p>
          )}

          {accounts && accounts.length === 0 && (
            <p className="text-[13px] text-muted-foreground">
              Brak zalogowanych kont Allegro — dodaj konto: na dole nawigacji po lewej, „Zaloguj kolejne konto”.
            </p>
          )}

          {accounts && accounts.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-hairline/60">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead>
                  <tr className="border-b border-hairline/60 text-left">
                    {["Konto", "Stan", "W indeksie", "Kolejka", "Pełna budowa", "Ostatni krok", ""].map((h) => (
                      <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((a) => {
                    const active = run.running && run.accountId === a.accountId;
                    const progress =
                      a.phase === "fetch" && a.listTotal
                        ? Math.min(100, Math.round(((a.listTotal - a.queue) / a.listTotal) * 100))
                        : null;
                    return (
                      <tr key={a.accountId} className="border-b border-hairline/40 last:border-0 align-top">
                        <td className="px-3 py-2.5 font-medium text-foreground">{a.label}</td>
                        <td className="px-3 py-2.5">
                          <div className="space-y-1.5">
                            {statusBadge(a, active)}
                            {progress !== null && !isBuilt(a) && (
                              <div className="h-1.5 w-32 overflow-hidden rounded-full bg-surface-3" aria-label={`postęp ${progress}%`}>
                                <div className="h-full bg-champagne" style={{ width: `${progress}%` }} />
                              </div>
                            )}
                            {a.errors.length > 0 && (
                              <p className="max-w-[28ch] text-[12px] leading-snug text-warning-ink" title={a.errors.map((e) => `${e.offerId ? `${e.offerId}: ` : ""}${e.message}`).join("\n")}>
                                {a.errors.length} {a.errors.length === 1 ? "błąd" : "błędy"} — ostatni:{" "}
                                {a.errors[a.errors.length - 1].offerId || "konto"}
                              </p>
                            )}
                          </div>
                        </td>
                        <td className="num px-3 py-2.5">{fmtNum(a.count)}</td>
                        <td className="num px-3 py-2.5">{fmtNum(a.queue)}</td>
                        <td className="px-3 py-2.5 text-muted-foreground">{fmtDate(a.fullDoneAt)}</td>
                        <td className="px-3 py-2.5 text-muted-foreground">{fmtDate(a.lastStepAt)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={run.running}
                            title="Czyta od nowa wszystkie oferty tego konta (stary indeks działa do czasu nadpisania)"
                            onClick={() => {
                              if (window.confirm(`Przebudować indeks konta ${a.label} od zera? To ponowny odczyt wszystkich jego ofert (tylko odczyt z Allegro).`)) {
                                void runAll("build", { onlyIds: [a.accountId], restartId: a.accountId });
                              }
                            }}
                          >
                            <RotateCcw /> Przebuduj
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <PanelHeader
            title="Wyszukiwanie"
            description={
              <>
                Wklej numer albo link oferty z dowolnego konta — ofertator odczyta ją na żywo i pokaże
                wszystkie oferty z tym samym EAN-em na wszystkich kontach. Albo wpisz linię produktów
                (np. „Essence Poutline”) — warianty pogrupowane po EAN. Oferty z innymi zdjęciami niż
                większość są oznaczone.
              </>
            }
          />
        </CardHeader>
        <CardContent>
          <EanSearchPanel />
        </CardContent>
      </Card>

      <Card id={EDITOR_ANCHOR_ID} className="scroll-mt-4">
        <CardHeader>
          <PanelHeader
            title="Zmiana zdjęć"
            description={
              <>
                Oferty z wybranym EAN-em czytane na żywo z Allegro, nowe zdjęcia z dysku (opcjonalnie z białym tłem),
                tryb zmiany i podgląd „przed → po” dla każdej oferty. „Opublikuj” zapisuje zmianę w Allegro dopiero po
                potwierdzeniu — z kopią galerii każdej oferty i odczytem potwierdzającym.
              </>
            }
          />
        </CardHeader>
        <CardContent>
          <EanPhotoEditor />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <PanelHeader
            title="Historia zmian"
            description={
              <>
                Każda publikacja z notatką, wynikiem dla każdej oferty i galerią przed → po. „Cofnij” przywraca galerię
                sprzed zmiany (z kopii) — dla jednej oferty albo całej operacji.
              </>
            }
          />
        </CardHeader>
        <CardContent>
          <EanPhotoHistory />
        </CardContent>
      </Card>
    </div>
  );
}
