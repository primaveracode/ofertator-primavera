"use client";

/**
 * Blokada zamkniętych ofert (06) — strona przeglądarki.
 *
 * `useOfferLockTicker` (montowany raz, w `MainTabs`) co ~10 min prosi serwer o przebieg strażnika;
 * kilka otwartych kart nie dubluje pracy: znacznik w localStorage (karty między sobą) i serwer
 * (pomija przebieg < 9 min od poprzedniego, jeden przebieg naraz).
 * `OfferLockPanel` (zakładka 06) pokazuje blokadę wybranego konta: liczniki, zdarzenia (powroty
 * ofert wyróżnione), listę zablokowanych, dodawanie (ręcznie / z dziennika 06) i zdjęcie blokady.
 */
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, History, Loader2, Lock, LockOpen, RefreshCw, Search, ShieldCheck } from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PanelHeader, Stat, StatGrid } from "@/components/ui/section";
import { usePaged } from "@/components/ui/show-more";
import { Textarea } from "@/components/ui/textarea";
import {
  OFFER_LOCK_MAX_PER_REQUEST,
  OFFER_LOCK_UNLOCK_CONFIRM,
  type LockJournalCandidate,
  type OfferLockEvent,
  type OfferLockRow,
  type OfferLockSource,
} from "@/lib/offer-lock";
import type {
  LockWatchOfferOutcome,
  OfferLockApplyResponse,
  OfferLockCandidatesResponse,
  OfferLockPreviewResponse,
  OfferLockStatusResponse,
  OfferLockTickResponse,
  OfferUnlockResponse,
} from "@/lib/offer-lock-server";
import { extractIdsFromPastedText, plOffers } from "@/lib/parse-offer-ids";
import { useSessionRef, useSessionState } from "@/lib/session-state";

/** Co ile otwarta karta prosi o przebieg strażnika. */
const TICK_INTERVAL_MS = 10 * 60 * 1000;
/** Pierwszy przebieg po otwarciu aplikacji (po checkerze dubli, żeby nie konkurować z ładowaniem). */
const FIRST_TICK_DELAY_MS = 30_000;
/** Znacznik ostatniego przebiegu w localStorage — wspólny dla kart tej przeglądarki. */
const TICK_STAMP_KEY = "ofertator.offerLock.lastTickAt";
/** Od tylu ofert potwierdzenie wymaga wpisania ich liczby (zasada domu 4). */
const TYPE_CONFIRM_FROM = 25;
/** Ile zdarzeń pokazujemy przed „Pokaż wszystkie”. */
const EVENTS_SHOWN = 8;
const LAST_TICK_KEY = "offerlock.lastTick";

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (data === null) throw new Error("Serwer nie oddał raportu (limit czasu?) — stan nieznany, odśwież panel.");
  if (!res.ok) throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`);
  return data as T;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new Error((data as { error?: string } | null)?.error || `HTTP ${res.status}`);
  return data as T;
}

function readStamp(): number {
  try {
    return Number(window.localStorage.getItem(TICK_STAMP_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeStamp(at: number): void {
  try {
    window.localStorage.setItem(TICK_STAMP_KEY, String(at));
  } catch {
    // Prywatne okno / zablokowany magazyn — serwer i tak pomija zbyt częste przebiegi.
  }
}

/** Ostatni przebieg z karty (panel odświeża się po nim). */
function useLastTick() {
  return useSessionState<OfferLockTickResponse | null>(LAST_TICK_KEY, null);
}

/**
 * Cykliczny przebieg strażnika blokady z otwartej karty: pierwszy ~30 s po starcie, potem co
 * ~10 min. Tylko jedna karta naraz (znacznik w localStorage + pominięcie na serwerze).
 */
export function useOfferLockTicker(enabled: boolean) {
  const [, setLastTick] = useLastTick();
  const inflight = useSessionRef<boolean>("offerlock.inflight", false);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const tick = async () => {
      if (inflight.current) return;
      // Inna karta tej przeglądarki zrobiła przebieg niedawno — nie dublujemy.
      if (Date.now() - readStamp() < TICK_INTERVAL_MS - 60_000) return;
      writeStamp(Date.now());
      inflight.current = true;
      try {
        const r = await postJson<OfferLockTickResponse>("/api/offer-lock/tick", {});
        if (cancelled) return;
        setLastTick(r);
        const reEnded = r.offers.filter((o) => o.action === "RE_ENDED");
        if (!r.skipped && !r.busy && reEnded.length > 0) {
          const ok = reEnded.filter((o) => o.result === "CONFIRMED").length;
          toast.warning(
            `Blokada zamkniętych ofert: wróciło do sprzedaży ${reEnded.length} ${plOffers(reEnded.length)} — zamknięto ponownie` +
              ` (potwierdzone odczytem: ${ok}${ok < reEnded.length ? `, NIEPOTWIERDZONE: ${reEnded.length - ok}` : ""}). Szczegóły w „Duplikatach ofert”.`,
            { duration: 12000 },
          );
        }
      } catch {
        // Przebieg nieudany (sieć, serwer) — następny za interwał.
      } finally {
        inflight.current = false;
      }
    };
    const first = setTimeout(() => void tick(), FIRST_TICK_DELAY_MS);
    const every = setInterval(() => void tick(), TICK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [enabled, inflight, setLastTick]);
}

// ---- Pomocnicze widoku ----------------------------------------------------------

function fmtDateTime(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Date(value).toLocaleString("pl-PL", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const SOURCE_LABEL: Record<OfferLockSource, string> = {
  dedup: "zamknięta w 06",
  manual: "ręcznie",
  journal: "z dziennika 06",
};

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "wystawiona",
  ACTIVATING: "wystawiana",
  ENDED: "zakończona",
  INACTIVE: "nieaktywna",
  UNKNOWN: "nieznany",
};

function statusLabel(s: string | null | undefined): string {
  if (!s) return "—";
  return STATUS_LABEL[s] ?? s.toLowerCase();
}

const EVENT_META: Record<
  OfferLockEvent["kind"],
  { label: string; variant: "warning" | "success" | "destructive" | "secondary" | "outline"; alert: boolean }
> = {
  REACTIVATED: { label: "Wróciła do sprzedaży", variant: "warning", alert: true },
  RE_END_CONFIRMED: { label: "Zamknięta ponownie", variant: "success", alert: true },
  RE_END_PENDING: { label: "Zamknięcie niepotwierdzone", variant: "warning", alert: true },
  RE_END_FAILED: { label: "Zamknięcie nieudane", variant: "destructive", alert: true },
  BLOCKED_ACTIVATE: { label: "Odmowa wznowienia", variant: "secondary", alert: false },
  LOCK: { label: "Zablokowano", variant: "secondary", alert: false },
  UNLOCK: { label: "Zdjęto blokadę", variant: "outline", alert: false },
};

const RESULT_META: Record<string, { label: string; variant: "success" | "warning" | "destructive" }> = {
  CONFIRMED: { label: "zamknięta — potwierdzone", variant: "success" },
  PENDING: { label: "niepotwierdzone", variant: "warning" },
  FAILED: { label: "nieudane", variant: "destructive" },
};

function OfferLink({ id }: { id: string }) {
  return (
    <a
      href={`https://allegro.pl/oferta/${id}`}
      target="_blank"
      rel="noreferrer"
      className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
    >
      {id} <ExternalLink className="h-3 w-3" />
    </a>
  );
}

// ---- Panel ------------------------------------------------------------------------

/** Panel „Blokada zamkniętych ofert” w zakładce 06 (konto wybrane w aplikacji). */
export function OfferLockPanel({ busy = false }: { busy?: boolean }) {
  const { allegro } = useSettings();
  const activeId = allegro?.activeId ?? null;
  const connected = Boolean(allegro?.connected && activeId);
  const sk = (name: string) => `offerlock:${activeId ?? "brak-konta"}:${name}`;

  const [status, setStatus] = useSessionState<OfferLockStatusResponse | null>(sk("status"), null);
  const [query, setQuery] = useSessionState<string>(sk("query"), "");
  const [selected, setSelected] = useSessionState<string[]>(sk("selected"), []);
  const [showAllEvents, setShowAllEvents] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [lockMode, setLockMode] = React.useState<"manual" | "journal" | null>(null);
  const [unlockOpen, setUnlockOpen] = React.useState(false);
  const [lastTick] = useLastTick();
  const reqSeq = React.useRef(0);

  // Wyszukiwanie na serwerze (lista może mieć tysiące wpisów) — z opóźnieniem po pisaniu.
  const [q, setQ] = React.useState(query);
  React.useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const load = React.useCallback(async () => {
    if (!activeId) return;
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ accountId: activeId });
      if (q) params.set("q", q);
      const data = await getJson<OfferLockStatusResponse>(`/api/offer-lock/status?${params.toString()}`);
      if (seq !== reqSeq.current) return;
      setStatus(data);
      setLoadError(null);
    } catch (err) {
      if (seq === reqSeq.current) setLoadError(err instanceof Error ? err.message : "Nie udało się odczytać blokady.");
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [activeId, q, setStatus]);

  React.useEffect(() => {
    void load();
  }, [load, lastTick]);

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await postJson<OfferLockTickResponse>("/api/offer-lock/tick", { force: true });
      writeStamp(Date.now());
      if (r.busy) {
        toast.info("Strażnik właśnie sprawdza oferty (inna karta albo zadanie nocne) — pokazuję ostatni stan.");
      } else {
        const acc = activeId ? r.run?.accounts[activeId] : undefined;
        const reEnded = r.offers.filter((o) => o.accountId === activeId && o.action === "RE_ENDED");
        const ok = reEnded.filter((o) => o.result === "CONFIRMED").length;
        if (acc?.error) toast.warning(`Sprawdzanie konta nie powiodło się w całości: ${acc.error}`);
        else if (reEnded.length > 0) {
          toast.warning(
            `Wróciło do sprzedaży ${reEnded.length} ${plOffers(reEnded.length)} — zamknięto ponownie (potwierdzone odczytem: ${ok}${
              ok < reEnded.length ? `, NIEPOTWIERDZONE: ${reEnded.length - ok}` : ""
            }).`,
          );
        } else toast.success(`Sprawdzono ${acc?.checked ?? 0} ${plOffers(acc?.checked ?? 0)} — żadna nie wróciła do sprzedaży.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się sprawdzić ofert.");
    } finally {
      setChecking(false);
      void load();
    }
  };

  const entries = status?.accountId === activeId ? status?.entries ?? [] : [];
  const { visible, footer } = usePaged(entries);
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);
  const visibleIds = visible.map((e) => e.offerId);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => (on ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)));
  const toggleVisible = (on: boolean) =>
    setSelected((prev) => {
      const set = new Set(prev);
      for (const id of visibleIds) {
        if (on) set.add(id);
        else set.delete(id);
      }
      return Array.from(set);
    });

  const accountRow = status?.accounts.find((a) => a.accountId === activeId);
  const others = (status?.accounts ?? []).filter((a) => a.accountId !== activeId && a.locked > 0);
  const watchAcc = activeId ? status?.watch.accounts[activeId] : undefined;
  const events = status?.accountId === activeId ? status?.events ?? [] : [];
  const shownEvents = showAllEvents ? events : events.slice(0, EVENTS_SHOWN);
  const disabled = busy || !connected;

  return (
    <Card>
      <CardHeader>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              Blokada zamkniętych ofert
              {(accountRow?.reEndsTotal ?? 0) > 0 && <Badge variant="warning">wracały: {accountRow!.reEndsTotal}</Badge>}
            </span>
          }
          description={
            <>
              Zakończone w 06 duble trafiają tu automatycznie. Strażnik co ok. 10 min (przy otwartej karcie
              ofertatora) i raz na dobę sprawdza je i od razu zamyka każdą, która wróciła do sprzedaży, oraz wyłącza
              jej wznawianie w Allegro.
            </>
          }
          actions={
            <Button variant="outline" onClick={() => void checkNow()} disabled={checking || disabled}>
              {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Sprawdź teraz
            </Button>
          }
        />
      </CardHeader>
      <CardContent className="space-y-5">
        {!connected ? (
          <p className="text-[13px] text-muted-foreground">Wybierz i połącz konto Allegro, żeby zobaczyć jego blokadę.</p>
        ) : (
          <>
            <StatGrid>
              <Stat label="Zablokowane oferty" value={status?.accountId === activeId ? status.locked : "—"} />
              <Stat
                label="Ostatnie sprawdzenie"
                value={<span className="text-[14px] leading-8">{fmtDateTime(status?.watch.lastRunAt)}</span>}
                hint={
                  watchAcc
                    ? `sprawdzono ${watchAcc.checked}${watchAcc.notChecked ? `, w kolejce ${watchAcc.notChecked}` : ""}`
                    : undefined
                }
              />
              <Stat
                label="Wróciły i zamknięto ponownie"
                value={accountRow?.reEndsTotal ?? 0}
                tone="warning"
                hint={accountRow?.lastReEndAt ? `ostatnio ${fmtDateTime(accountRow.lastReEndAt)}` : undefined}
              />
            </StatGrid>

            {watchAcc?.error && (
              <p className="flex items-start gap-2 text-[13px] text-warning-ink">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Ostatnie sprawdzenie tego konta nie powiodło się w całości: {watchAcc.error}. Oferty bez odczytu strażnik
                sprawdzi w kolejnym przebiegu.
              </p>
            )}
            {loadError && <p className="text-[13px] text-destructive-ink">{loadError}</p>}
            {others.length > 0 && (
              <p className="text-[12px] text-muted-foreground">
                Inne konta:{" "}
                {others
                  .map((a) => `${a.label} — ${a.locked} w blokadzie${a.reEndsTotal ? `, wracały ${a.reEndsTotal}×` : ""}`)
                  .join("; ")}
                .
              </p>
            )}

            {/* ---- Zdarzenia ---- */}
            <section className="space-y-2">
              <h3 className="text-[14px] font-semibold leading-5 text-foreground">Ostatnie zdarzenia</h3>
              {events.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">
                  {status ? "Brak zdarzeń na tym koncie." : "Wczytuję…"}
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {shownEvents.map((e, i) => (
                    <EventRow key={`${e.at}-${e.kind}-${e.offerId}-${i}`} event={e} />
                  ))}
                </ul>
              )}
              {events.length > EVENTS_SHOWN && (
                <Button variant="ghost" size="sm" onClick={() => setShowAllEvents((v) => !v)}>
                  {showAllEvents ? "Pokaż mniej" : `Pokaż wszystkie (${events.length})`}
                </Button>
              )}
            </section>

            {/* ---- Lista zablokowanych ---- */}
            <section className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="text-[14px] font-semibold leading-5 text-foreground">Zablokowane oferty</h3>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setLockMode("manual")} disabled={disabled}>
                    <Lock /> Zablokuj oferty
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setLockMode("journal")} disabled={disabled}>
                    <History /> Dodaj zamknięte wcześniej w 06
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setUnlockOpen(true)}
                    disabled={disabled || selected.length === 0}
                  >
                    <LockOpen /> Zdejmij blokadę{selected.length ? ` (${selected.length})` : ""}
                  </Button>
                </div>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Szukaj po ID, EAN lub tytule"
                  className="pl-9"
                  aria-label="Szukaj w zablokowanych ofertach"
                />
              </div>
              {status && status.total > entries.length && (
                <p className="text-[12px] text-muted-foreground">
                  Pokazuję {entries.length} najnowszych z {status.total} — zawęź wyszukiwanie, żeby zobaczyć pozostałe.
                </p>
              )}
              {entries.length === 0 ? (
                <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <ShieldCheck className="h-4 w-4" />
                  {loading ? "Wczytuję…" : q ? "Nic nie pasuje do wyszukiwania." : "Na tym koncie nie ma zablokowanych ofert."}
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto rounded-lg border border-hairline/60">
                    <table className="w-full min-w-[760px] text-[13px]">
                      <thead>
                        <tr className="border-b border-hairline/60 text-left text-[12px] text-muted-foreground">
                          <th className="w-9 px-3 py-2">
                            <Checkbox
                              checked={allVisibleSelected}
                              onCheckedChange={(v) => toggleVisible(v === true)}
                              aria-label="Zaznacz widoczne"
                            />
                          </th>
                          <th className="px-3 py-2 font-medium">Oferta</th>
                          <th className="px-3 py-2 font-medium">EAN</th>
                          <th className="px-3 py-2 font-medium">Tytuł</th>
                          <th className="px-3 py-2 font-medium">Od</th>
                          <th className="px-3 py-2 font-medium">Źródło</th>
                          <th className="px-3 py-2 font-medium">Ostatni status</th>
                          <th className="px-3 py-2 font-medium">Wracała</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visible.map((r) => (
                          <EntryRow
                            key={r.offerId}
                            row={r}
                            checked={selectedSet.has(r.offerId)}
                            onToggle={(on) => toggle(r.offerId, on)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {footer}
                </>
              )}
            </section>
          </>
        )}
      </CardContent>

      {activeId && lockMode && (
        <LockDialog
          key={`${activeId}-${lockMode}`}
          accountId={activeId}
          mode={lockMode}
          onClose={() => setLockMode(null)}
          onDone={() => void load()}
        />
      )}
      {activeId && (
        <UnlockDialog
          open={unlockOpen}
          accountId={activeId}
          offerIds={selected}
          onClose={() => setUnlockOpen(false)}
          onDone={(removed) => {
            setSelected((prev) => prev.filter((id) => !removed.includes(id)));
            void load();
          }}
        />
      )}
    </Card>
  );
}

function EventRow({ event: e }: { event: OfferLockEvent }) {
  const meta = EVENT_META[e.kind] ?? EVENT_META.LOCK;
  return (
    <li
      className={
        meta.alert
          ? "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-[13px]"
          : "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-[13px]"
      }
    >
      <span className="num text-[12px] text-muted-foreground">{fmtDateTime(e.at)}</span>
      <Badge variant={meta.variant}>{meta.label}</Badge>
      {e.offerId ? <OfferLink id={e.offerId} /> : <span className="text-foreground">{e.count ?? 0} {plOffers(e.count ?? 0)}</span>}
      {e.detail && <span className="min-w-0 basis-full text-[12px] text-muted-foreground sm:basis-auto">{e.detail}</span>}
    </li>
  );
}

function EntryRow({ row: r, checked, onToggle }: { row: OfferLockRow; checked: boolean; onToggle: (on: boolean) => void }) {
  const returned = (r.reEnds ?? 0) > 0;
  return (
    <tr className="border-b border-hairline/40 align-top last:border-0">
      <td className="px-3 py-2">
        <Checkbox checked={checked} onCheckedChange={(v) => onToggle(v === true)} aria-label={`Zaznacz ofertę ${r.offerId}`} />
      </td>
      <td className="whitespace-nowrap px-3 py-2">
        <OfferLink id={r.offerId} />
      </td>
      <td className="num whitespace-nowrap px-3 py-2 text-[12px] text-muted-foreground">{r.ean ?? "—"}</td>
      <td className="px-3 py-2">
        <p className="line-clamp-2 text-foreground">{r.name ?? "—"}</p>
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-[12px] text-muted-foreground">{fmtDateTime(r.lockedAt)}</td>
      <td className="whitespace-nowrap px-3 py-2 text-[12px] text-muted-foreground">{SOURCE_LABEL[r.source] ?? r.source}</td>
      <td className="whitespace-nowrap px-3 py-2 text-[12px]">
        <span className={r.lastStatus === "ACTIVE" || r.lastStatus === "ACTIVATING" ? "text-warning-ink" : "text-foreground"}>
          {statusLabel(r.lastStatus)}
        </span>
        {r.lastCheckedAt && <span className="block text-muted-foreground">{fmtDateTime(r.lastCheckedAt)}</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-[12px]">
        {returned ? (
          <span className="space-y-0.5">
            <Badge variant="warning">{r.reEnds}×</Badge>
            {r.lastReEndResult && r.lastReEndResult !== "CONFIRMED" && (
              <span className="block text-warning-ink">{RESULT_META[r.lastReEndResult]?.label}</span>
            )}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
    </tr>
  );
}

// ---- Dodawanie do blokady -----------------------------------------------------------

function LockDialog({
  accountId,
  mode,
  onClose,
  onDone,
}: {
  accountId: string;
  mode: "manual" | "journal";
  onClose: () => void;
  onDone: () => void;
}) {
  const [text, setText] = React.useState("");
  const [candidates, setCandidates] = React.useState<LockJournalCandidate[] | null>(null);
  const [candError, setCandError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<OfferLockPreviewResponse | null>(null);
  const [result, setResult] = React.useState<OfferLockApplyResponse | null>(null);
  const [typed, setTyped] = React.useState("");
  const [working, setWorking] = React.useState(false);

  React.useEffect(() => {
    if (mode !== "journal") return;
    let cancelled = false;
    getJson<OfferLockCandidatesResponse>(`/api/offer-lock/journal-candidates?accountId=${encodeURIComponent(accountId)}`)
      .then((r) => !cancelled && setCandidates(r.candidates))
      .catch((err) => !cancelled && setCandError(err instanceof Error ? err.message : "Nie udało się odczytać dziennika 06."));
    return () => {
      cancelled = true;
    };
  }, [mode, accountId]);

  const parsed = React.useMemo(() => extractIdsFromPastedText(text), [text]);
  const ids = mode === "manual" ? parsed.ids : (candidates ?? []).slice(0, OFFER_LOCK_MAX_PER_REQUEST).map((c) => c.offerId);
  const tooMany = mode === "manual" && parsed.ids.length > OFFER_LOCK_MAX_PER_REQUEST;
  const toLock = preview ? preview.requested - preview.alreadyLocked.length : 0;
  const typedOk = toLock < TYPE_CONFIRM_FROM || typed.trim() === String(toLock);

  const runPreview = async () => {
    setWorking(true);
    try {
      setPreview(await postJson<OfferLockPreviewResponse>("/api/offer-lock/lock", { accountId, offerIds: ids }));
      setTyped("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się sprawdzić ofert.");
    } finally {
      setWorking(false);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setWorking(true);
    try {
      const items =
        mode === "journal"
          ? (candidates ?? []).filter((c) => ids.includes(c.offerId)).map((c) => ({ offerId: c.offerId, name: c.name, ean: c.ean }))
          : [...preview.active, ...preview.ended, ...preview.unknown].map((o) => ({ offerId: o.offerId, name: o.name }));
      const r = await postJson<OfferLockApplyResponse>("/api/offer-lock/lock", {
        accountId,
        offerIds: ids,
        items,
        source: mode === "journal" ? "journal" : "manual",
        dryRun: false,
      });
      setResult(r);
      const reEnded = r.watch.offers.filter((o) => o.action === "RE_ENDED");
      const bad = reEnded.filter((o) => o.result !== "CONFIRMED").length;
      if (bad > 0 || r.watch.busy) toast.warning(r.message);
      else toast.success(r.message);
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zablokować ofert.");
    } finally {
      setWorking(false);
    }
  };

  const title = mode === "journal" ? "Dodaj zamknięte wcześniej w 06" : "Zablokuj oferty";

  return (
    <Dialog open onOpenChange={(o) => !o && !working && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Zablokowana oferta nie wróci do sprzedaży: strażnik zamknie ją za każdym razem, gdy ją wystawi Allegro albo
            inny program, a ofertator odmówi jej przywrócenia. Najpierw sprawdzam stan ofert — nic nie zmieniam bez
            potwierdzenia.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <ApplyResult result={result} />
        ) : preview ? (
          <PreviewBlock preview={preview} />
        ) : mode === "manual" ? (
          <div className="space-y-1.5">
            <Label htmlFor="lock-ids">ID ofert (jedno na linię albo wklejone z arkusza)</Label>
            <Textarea
              id="lock-ids"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="min-h-[140px] font-mono text-sm"
              placeholder={"12345678901\n12345678902"}
            />
            <p className="text-[12px] text-muted-foreground">
              Rozpoznano {parsed.ids.length} {plOffers(parsed.ids.length)}
              {parsed.skipped ? `, pominięto ${parsed.skipped} fragmentów bez ID` : ""}.
            </p>
            {parsed.scientific > 0 && (
              <p className="text-[12px] text-warning-ink">
                {parsed.scientific} wartości wygląda na liczby skrócone przez Excela (np. 1,23E+10) — tych ID nie da się
                odtworzyć; sformatuj kolumnę jako tekst i wklej ponownie.
              </p>
            )}
            {tooMany && (
              <p className="text-[12px] text-destructive-ink">
                Maksymalnie {OFFER_LOCK_MAX_PER_REQUEST} ofert naraz — podziel listę.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2 text-[13px]">
            {candError ? (
              <p className="text-destructive-ink">{candError}</p>
            ) : candidates === null ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Czytam dziennik 06…
              </p>
            ) : candidates.length === 0 ? (
              <p className="text-muted-foreground">
                W dzienniku 06 nie ma potwierdzonych zamknięć, których nie byłoby już w blokadzie.
              </p>
            ) : (
              <>
                <p>
                  W dzienniku 06 jest <strong>{candidates.length}</strong> {plOffers(candidates.length)} zamkniętych z
                  potwierdzeniem (i potem nieprzywróconych), których nie ma w blokadzie.
                  {candidates.length > OFFER_LOCK_MAX_PER_REQUEST &&
                    ` Teraz ${OFFER_LOCK_MAX_PER_REQUEST} najnowszych — resztę dodasz kolejnym razem.`}
                </p>
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-hairline/60 p-2">
                  {candidates.slice(0, 50).map((c) => (
                    <li key={c.offerId} className="flex flex-wrap items-center gap-x-2 text-[12px]">
                      <span className="num text-foreground">{c.offerId}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{c.name ?? "—"}</span>
                      <span className="text-muted-foreground">zamknięta {fmtDateTime(c.closedAt)}</span>
                    </li>
                  ))}
                  {candidates.length > 50 && (
                    <li className="text-[12px] text-muted-foreground">…i {candidates.length - 50} więcej.</li>
                  )}
                </ul>
              </>
            )}
          </div>
        )}

        {preview && !result && toLock >= TYPE_CONFIRM_FROM && (
          <div className="space-y-1.5">
            <Label htmlFor="lock-typed" className="text-xs">
              Wpisz liczbę ofert do zablokowania (<strong>{toLock}</strong>), żeby potwierdzić:
            </Label>
            <Input
              id="lock-typed"
              inputMode="numeric"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="w-32 font-mono"
              autoComplete="off"
            />
          </div>
        )}
        {working && preview && !result && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Blokuję i sprawdzam oferty — zamknięcie wystawionych z odczytem kontrolnym może potrwać do ok. 2 min…
          </p>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={onClose}>Zamknij</Button>
          ) : preview ? (
            <>
              <Button variant="outline" onClick={() => setPreview(null)} disabled={working}>
                Wróć
              </Button>
              <Button
                variant={preview.active.length > 0 ? "destructive" : "default"}
                onClick={() => void apply()}
                disabled={working || toLock === 0 || !typedOk}
              >
                {working ? <Loader2 className="animate-spin" /> : <Lock />}
                {preview.active.length > 0
                  ? `Zablokuj i zamknij wystawione (${preview.active.length})`
                  : `Zablokuj ${toLock} ${plOffers(toLock)}`}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={working}>
                Anuluj
              </Button>
              <Button onClick={() => void runPreview()} disabled={working || ids.length === 0 || tooMany}>
                {working ? <Loader2 className="animate-spin" /> : <Search />} Sprawdź stan ofert
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewBlock({ preview: p }: { preview: OfferLockPreviewResponse }) {
  const toLock = p.requested - p.alreadyLocked.length;
  return (
    <div className="space-y-3 text-[13px]">
      {p.active.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-warning/50 bg-warning/10 p-3">
          <p className="font-medium text-foreground">
            Wystawione teraz: {p.active.length} — po zablokowaniu zostaną OD RAZU zamknięte (END), a ich wznawianie
            w Allegro wyłączone.
          </p>
          <ul className="space-y-0.5 text-[12px]">
            {p.active.slice(0, 10).map((o) => (
              <li key={o.offerId} className="flex flex-wrap gap-x-2">
                <span className="num">{o.offerId}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{o.name ?? ""}</span>
              </li>
            ))}
            {p.active.length > 10 && <li className="text-muted-foreground">…i {p.active.length - 10} więcej.</li>}
          </ul>
        </div>
      )}
      <ul className="space-y-1">
        <li>
          Do zablokowania: <strong>{toLock}</strong> {plOffers(toLock)}
        </li>
        <li className="text-muted-foreground">Już poza sprzedażą (tylko trafią do blokady): {p.ended.length}</li>
        {p.unknown.length > 0 && (
          <li className="text-warning-ink">
            Stanu nie udało się odczytać: {p.unknown.length}
            {p.readError ? ` (${p.readError})` : ""} — trafią do blokady, strażnik sprawdzi je w kolejnym przebiegu.
          </li>
        )}
        {p.alreadyLocked.length > 0 && (
          <li className="text-muted-foreground">Już w blokadzie (bez zmian): {p.alreadyLocked.length}</li>
        )}
      </ul>
      {toLock === 0 && <p className="text-muted-foreground">Wszystkie wskazane oferty są już w blokadzie.</p>}
    </div>
  );
}

function ApplyResult({ result: r }: { result: OfferLockApplyResponse }) {
  const reEnded: LockWatchOfferOutcome[] = r.watch.offers.filter((o) => o.action === "RE_ENDED");
  return (
    <div className="space-y-3 text-[13px]">
      <p className="text-foreground">{r.message}</p>
      {reEnded.length > 0 && (
        <ul className="max-h-64 space-y-1.5 overflow-y-auto">
          {reEnded.map((o) => {
            const meta = RESULT_META[o.result ?? "PENDING"];
            return (
              <li key={o.offerId} className="space-y-0.5 rounded-lg border border-hairline/60 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <OfferLink id={o.offerId} />
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                </div>
                {o.message && <p className="text-[12px] text-muted-foreground">{o.message}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---- Zdjęcie blokady -----------------------------------------------------------

function UnlockDialog({
  open,
  accountId,
  offerIds,
  onClose,
  onDone,
}: {
  open: boolean;
  accountId: string;
  offerIds: string[];
  onClose: () => void;
  onDone: (removed: string[]) => void;
}) {
  const [typed, setTyped] = React.useState("");
  const [working, setWorking] = React.useState(false);
  React.useEffect(() => {
    if (open) setTyped("");
  }, [open]);
  const ok = typed.trim() === OFFER_LOCK_UNLOCK_CONFIRM;
  const tooMany = offerIds.length > OFFER_LOCK_MAX_PER_REQUEST;

  const apply = async () => {
    setWorking(true);
    try {
      const r = await postJson<OfferUnlockResponse>("/api/offer-lock/unlock", {
        accountId,
        offerIds,
        confirm: typed.trim(),
        dryRun: false,
      });
      toast.success(r.message);
      onDone(r.removed);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zdjąć blokady.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !working && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Zdjąć blokadę?</DialogTitle>
          <DialogDescription>
            Zaznaczone: <strong>{offerIds.length}</strong> {plOffers(offerIds.length)}. Po zdjęciu blokady strażnik
            przestanie je pilnować, a ofertator pozwoli je wznowić (03, 06). Same oferty w Allegro się nie zmienią —
            zostaną zakończone, dopóki ktoś ich nie wznowi.
          </DialogDescription>
        </DialogHeader>
        <p className="num break-words text-[12px] text-muted-foreground">
          {offerIds.slice(0, 10).join(", ")}
          {offerIds.length > 10 ? ` …i ${offerIds.length - 10} więcej` : ""}
        </p>
        {tooMany && (
          <p className="text-[12px] text-destructive-ink">Maksymalnie {OFFER_LOCK_MAX_PER_REQUEST} ofert naraz.</p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="unlock-typed" className="text-xs">
            Wpisz <strong>{OFFER_LOCK_UNLOCK_CONFIRM}</strong>, żeby potwierdzić:
          </Label>
          <Input
            id="unlock-typed"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="w-40 font-mono"
            autoComplete="off"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={working}>
            Anuluj
          </Button>
          <Button variant="destructive" onClick={() => void apply()} disabled={working || !ok || tooMany || offerIds.length === 0}>
            {working ? <Loader2 className="animate-spin" /> : <LockOpen />} Zdejmij blokadę
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
