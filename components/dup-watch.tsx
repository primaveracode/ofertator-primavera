"use client";

/**
 * Checker dubli na żywo (Etap 3 audytu) — strona przeglądarki.
 *
 * `useDupWatchTicker` (montowany raz w `MainTabs`) prosi serwer o krok co
 * `DUP_WATCH_INTERVAL_MS`; serwer wykonuje jeden krok naraz, więc kilka kart nie
 * dubluje pracy. Stan (lista i licznik) żyje w stanie sesji — menu i zakładka 06
 * czytają ten sam.
 */
import * as React from "react";
import { toast } from "sonner";
import { BellRing, Check, CheckCheck, Eraser, ExternalLink, Loader2, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PanelHeader } from "@/components/ui/section";
import { DUP_WATCH_INTERVAL_MS } from "@/config/dup-watch";
import { BASIS_LABEL } from "@/lib/dup-audit";
import type { DupWatchEvent } from "@/lib/dup-watch";
import type { DupWatchStatus } from "@/lib/dup-watch-server";
import { useSessionRef, useSessionState } from "@/lib/session-state";

const STATUS_KEY = "dupwatch.status";

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error((data as { error?: string } | null)?.error || `HTTP ${res.status}`);
  return data as T;
}

/** Wspólny stan checkera (menu + 06). */
export function useDupWatchStatus() {
  return useSessionState<DupWatchStatus | null>(STATUS_KEY, null);
}

/**
 * Cykliczny krok checkera z otwartej karty. Pierwszy krok chwilę po starcie
 * (żeby nie konkurować z ładowaniem aplikacji), potem co `DUP_WATCH_INTERVAL_MS`.
 */
export function useDupWatchTicker(enabled: boolean) {
  const [, setStatus] = useDupWatchStatus();
  const busyRef = useSessionRef<boolean>("dupwatch.inflight", false);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const tick = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        const s = await postJson<DupWatchStatus>("/api/dup-watch/tick");
        if (cancelled) return;
        setStatus(s);
        if (!s.busy && (s.added ?? 0) > 0) {
          toast.warning(`Wykryto nowe duble: ${s.added}. Szczegóły w „Duplikatach ofert”.`, { duration: 10000 });
        }
      } catch {
        // Krok nieudany (sieć, serwer) — następny za interwał; stan zostaje poprzedni.
      } finally {
        busyRef.current = false;
      }
    };
    void postJson<DupWatchStatus>("/api/dup-watch/status").then((s) => !cancelled && setStatus(s)).catch(() => {});
    const first = setTimeout(() => void tick(), 15_000);
    const every = setInterval(() => void tick(), DUP_WATCH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [enabled, setStatus, busyRef]);
}

function fmtDateTime(value: string | number | null | undefined): string {
  if (value == null || value === "") return "—";
  const t = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(t)
    ? new Date(t).toLocaleString("pl-PL", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "—";
}

/** Panel „Nowe duble” w zakładce 06. */
export function DupWatchPanel({
  onCleanup,
  busy = false,
}: {
  onCleanup?: (accountId: string, accountLabel: string, offerIds: string[]) => void;
  busy?: boolean;
}) {
  const [status, setStatus] = useDupWatchStatus();
  const [checking, setChecking] = React.useState(false);
  const [showAll, setShowAll] = useSessionState<boolean>("dupwatch.showAll", false);

  const checkNow = async () => {
    setChecking(true);
    try {
      const s = await postJson<DupWatchStatus>("/api/dup-watch/tick");
      setStatus(s);
      if (s.busy) toast.info("Sprawdzanie już trwa (inna karta albo zadanie nocne) — pokazuję ostatni stan.");
      else toast.success(s.added ? `Nowe duble: ${s.added}.` : "Brak nowych dubli.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się sprawdzić.");
    } finally {
      setChecking(false);
    }
  };

  const ack = async (ids: string[] | "all") => {
    try {
      setStatus(await postJson<DupWatchStatus>("/api/dup-watch/ack", ids === "all" ? { all: true } : { ids }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zapisać.");
    }
  };

  const events = status?.events ?? [];
  const open = events.filter((e) => !e.acknowledged && !e.resolvedAt);
  const listed = showAll ? events : open;

  return (
    <Card>
      <CardHeader>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              Nowe duble
              {open.length > 0 && <Badge variant="warning">{open.length}</Badge>}
            </span>
          }
          description={
            <>
              Ofertator sam sprawdza wszystkie konta co {Math.round(DUP_WATCH_INTERVAL_MS / 60000)} min, gdy jest
              otwarty, i raz w nocy. Pokazuje duble powstałe od uruchomienia sprawdzania — także wystawione poza
              ofertatorem. Ostatnie sprawdzenie: {fmtDateTime(status?.lastTickAt)}.
            </>
          }
          actions={
            <Button variant="outline" onClick={() => void checkNow()} disabled={checking}>
              {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Sprawdź teraz
            </Button>
          }
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {(status?.accountErrors.length ?? 0) > 0 && (
          <ul className="space-y-1 text-[13px] text-warning-ink">
            {status!.accountErrors.map((e) => (
              <li key={e.accountId}>
                {e.accountLabel}: {e.message} — duble tego konta mogą być niewidoczne do kolejnego udanego sprawdzenia.
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <Button size="sm" variant={showAll ? "outline" : "selected"} onClick={() => setShowAll(false)}>
            Do przejrzenia ({open.length})
          </Button>
          <Button size="sm" variant={showAll ? "selected" : "outline"} onClick={() => setShowAll(true)}>
            Wszystkie ({events.length})
          </Button>
          {open.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => void ack("all")}>
              <CheckCheck /> Oznacz wszystkie jako przejrzane
            </Button>
          )}
        </div>

        {status === null ? (
          <p className="text-[13px] text-muted-foreground">Wczytuję stan sprawdzania…</p>
        ) : listed.length === 0 ? (
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <BellRing className="h-4 w-4" />
            {status.lastTickAt ? "Brak nowych dubli do przejrzenia." : "Pierwsze sprawdzenie jeszcze się nie odbyło."}
          </p>
        ) : (
          <div className="space-y-3">
            {listed.slice(0, 100).map((e) => (
              <EventBlock key={e.id} event={e} busy={busy} onAck={() => void ack([e.id])} onCleanup={onCleanup} />
            ))}
            {listed.length > 100 && <p className="text-[12px] text-muted-foreground">Pokazano 100 z {listed.length}.</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EventBlock({
  event: e,
  busy,
  onAck,
  onCleanup,
}: {
  event: DupWatchEvent;
  busy: boolean;
  onAck: () => void;
  onCleanup?: (accountId: string, accountLabel: string, offerIds: string[]) => void;
}) {
  const fresh = new Set(e.newOfferIds);
  return (
    <div className="rounded-lg border border-hairline/60">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-hairline/60 px-3 py-2 text-[13px]">
        <Badge variant={e.kind === "hard" ? "warning" : "secondary"}>{e.kind === "hard" ? "Twardy" : "Prawdopodobny"}</Badge>
        <Badge variant={e.source === "ofertator" ? "default" : "outline"}>
          {e.source === "ofertator" ? "Z ofertatora (kopiowanie)" : "Zewnętrzne"}
        </Badge>
        <span className="font-medium text-foreground">{e.accountLabel}</span>
        {e.ean && <span className="num text-muted-foreground">EAN {e.ean}</span>}
        <span className="text-muted-foreground">{e.basis.map((b) => BASIS_LABEL[b]).join(", ")}</span>
        <span className="text-muted-foreground">wykryto {fmtDateTime(e.detectedAt)}</span>
        {e.resolvedAt && <span className="text-muted-foreground">grupa już nie istnieje</span>}
        {e.acknowledged && <span className="text-muted-foreground">przejrzane</span>}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {onCleanup && !e.resolvedAt && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onCleanup(e.accountId, e.accountLabel, e.offers.map((o) => o.id))}
              title="Przełącza konto i skanuje oferty tej grupy w „Skanie konta” — tam podpowiedź, tryb próbny i zamknięcie z kopią."
            >
              <Eraser /> Sprzątaj
            </Button>
          )}
          {!e.acknowledged && (
            <Button size="sm" variant="outline" onClick={onAck}>
              <Check /> Przejrzane
            </Button>
          )}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-[13px]">
          <tbody>
            {e.offers.map((o) => (
              <tr key={o.id} className="border-b border-hairline/40 align-top last:border-0">
                <td className="w-[150px] px-3 py-2">
                  <a
                    href={`https://allegro.pl/oferta/${o.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
                  >
                    {o.id} <ExternalLink className="h-3 w-3" />
                  </a>
                  {fresh.has(o.id) && (
                    <Badge variant="warning" className="ml-1.5">
                      nowa
                    </Badge>
                  )}
                </td>
                <td className="px-3 py-2">
                  <p className="line-clamp-2 text-foreground">{o.t}</p>
                </td>
                <td className="w-[150px] px-3 py-2 text-[12px] text-muted-foreground">utworzona {fmtDateTime(o.createdAt)}</td>
                <td className="w-[140px] px-3 py-2 text-[12px]">
                  {o.ext ? <span className="text-foreground">sygn. {o.ext}</span> : <span className="text-muted-foreground">bez sygnatury</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
