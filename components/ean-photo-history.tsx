"use client";

/**
 * Zakładka 09, krok 4 — historia zmian zdjęć po EAN i „Cofnij" (ETAP 4).
 *
 * Każda publikacja to operacja z notatką BOK; w niej oferty z wynikiem, kopią
 * galerii sprzed zmiany i stanem cofnięcia. „Cofnij" przywraca galerię DOKŁADNIE
 * do kopii — serwer odmawia, gdy ktoś zmienił galerię po publikacji (żeby nie
 * skasować jego pracy). Cofnięcie też wymaga potwierdzenia w dialogu.
 */
import * as React from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, ExternalLink, History, Loader2, RefreshCw, ShieldCheck, Undo2 } from "lucide-react";

import { MultipackRestore } from "@/components/multipack-restore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import type { OpItem, OpRecord, OpSummary } from "@/lib/ean-photo-history";
import {
  APPLY_MAX_OFFERS,
  PUBLISH_STATUS_LABEL,
  UNDO_STATUS_LABEL,
  canUndo,
  type PublishStatus,
  type UndoStatus,
} from "@/lib/ean-photo-publish";
import { useSessionState } from "@/lib/session-state";

const STATUS_BADGE: Record<PublishStatus, "success" | "warning" | "destructive" | "secondary"> = {
  ok: "success",
  pending: "warning",
  stale: "warning",
  error: "destructive",
  skipped: "secondary",
  "dry-run": "secondary",
};
const UNDO_BADGE: Record<UndoStatus, "success" | "warning" | "destructive" | "secondary"> = {
  ok: "secondary",
  pending: "warning",
  stale: "warning",
  error: "destructive",
  skipped: "secondary",
  "dry-run": "secondary",
};

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

function Thumbs({ urls }: { urls: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {urls.slice(0, 8).map((u, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${u}#${i}`}
          src={allegroThumbnailUrl(u) ?? u}
          alt=""
          loading="lazy"
          className="h-8 w-8 rounded bg-white object-contain ring-1 ring-hairline/70"
        />
      ))}
      {urls.length > 8 && <span className="self-center text-[11px] text-muted-foreground">+{urls.length - 8}</span>}
    </span>
  );
}

export function EanPhotoHistory() {
  const [version] = useSessionState("ean.history.version", 0);
  const [ops, setOps] = React.useState<OpSummary[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<OpRecord | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<{ op: OpRecord; items: OpItem[] } | null>(null);
  /** Wynik „Sprawdź bez zapisu” w oknie cofania (pakiet P3c) — nic nie zapisuje ani nie trafia do historii. */
  const [checkResult, setCheckResult] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch("/api/ean-photos/history", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setOps(body.ops as OpSummary[]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const loadDetail = React.useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/ean-photos/history?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setDetail(body.op as OpRecord);
    } catch (err) {
      toast.error(`Nie udało się wczytać operacji: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load, version]);
  React.useEffect(() => {
    if (open) void loadDetail(open);
    else setDetail(null);
  }, [open, loadDetail, version]);

  /** Paczki do trasy „Cofnij”; zwraca liczby wg statusu. */
  const undoChunks = async (op: OpRecord, items: OpItem[], dryRun: boolean): Promise<Record<string, number>> => {
    const tally: Record<string, number> = {};
    for (let i = 0; i < items.length; i += APPLY_MAX_OFFERS) {
      const chunk = items.slice(i, i + APPLY_MAX_OFFERS);
      const res = await fetch("/api/ean-photos/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          opId: op.id,
          dryRun,
          items: chunk.map((it) => ({ accountId: it.accountId, offerId: it.offerId })),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        throw new Error(body?.error ?? `HTTP ${res.status}${dryRun ? "" : " — sprawdź oferty (stan nieznany)"}`);
      }
      for (const r of body.results as Array<{ undo: { status: UndoStatus } }>) tally[r.undo.status] = (tally[r.undo.status] ?? 0) + 1;
    }
    return tally;
  };

  /** „Sprawdź bez zapisu”: świeży odczyt każdej oferty, bez zmiany w Allegro i bez wpisu w historii. */
  const checkUndo = async (op: OpRecord, items: OpItem[]) => {
    setBusy(true);
    setCheckResult(null);
    try {
      const tally = await undoChunks(op, items, true);
      setCheckResult(
        `Można cofnąć: ${tally["dry-run"] ?? 0} z ${items.length}.` +
          (tally.stale ? ` Zostaną pominięte (galeria zmieniona po publikacji): ${tally.stale}.` : "") +
          (tally.error ? ` Błędy odczytu: ${tally.error}.` : "") +
          (tally.skipped ? ` Nie dotyczy: ${tally.skipped}.` : "") +
          " Nic nie zostało zmienione.",
      );
    } catch (err) {
      setCheckResult(`Sprawdzenie nie powiodło się: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const runUndo = async (op: OpRecord, items: OpItem[]) => {
    setBusy(true);
    try {
      const tally = await undoChunks(op, items, false);
      const ok = tally.ok ?? 0;
      const msg = `Cofnięto ${ok} z ${items.length}.${tally.stale ? ` Pominięto (galeria zmieniona później): ${tally.stale}.` : ""}${tally.pending ? ` Niepotwierdzone: ${tally.pending}.` : ""}${tally.error ? ` Błędy: ${tally.error}.` : ""}`;
      if (ok === items.length) toast.success(msg);
      else toast.warning(msg);
    } catch (err) {
      toast.error(`Cofanie przerwane: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      await load();
      await loadDetail(op.id);
    }
  };

  if (error) {
    return (
      <p className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-[13px] text-destructive-ink">
        Nie udało się wczytać historii: {error}
      </p>
    );
  }
  if (ops === null) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Wczytywanie historii…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">
          {ops.length === 0
            ? "Jeszcze nie opublikowano żadnej zmiany zdjęć."
            : `Ostatnie operacje: ${ops.length}. Kopie galerii są przechowywane 180 dni.`}
        </p>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy}>
          <RefreshCw /> Odśwież
        </Button>
      </div>

      <MultipackRestore
        ops={ops}
        onDone={() => {
          void load();
          if (open) void loadDetail(open);
        }}
      />

      {ops.map((op) => {
        const isOpen = open === op.id;
        const undoable = isOpen && detail?.id === op.id ? detail.items.filter((i) => canUndo(i)) : [];
        return (
          <div key={op.id} className="inset-surface overflow-hidden rounded-lg">
            <button
              type="button"
              onClick={() => setOpen(isOpen ? null : op.id)}
              aria-expanded={isOpen}
              className="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left hover:bg-surface-3/40"
            >
              {isOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
              <span className="num text-[12px] text-muted-foreground">{fmtDate(op.at)}</span>
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">{op.title}</span>
              <span className="text-[12px] text-muted-foreground">
                {op.mode} · kont: {op.accounts}
              </span>
              <Badge variant="success">zmieniono {op.counts.ok}</Badge>
              {op.counts.pending > 0 && <Badge variant="warning">niepotwierdzone {op.counts.pending}</Badge>}
              {op.counts.failed > 0 && <Badge variant="destructive">bez zmiany {op.counts.failed}</Badge>}
              {op.counts.undone > 0 && <Badge variant="secondary">cofnięto {op.counts.undone}</Badge>}
            </button>
            {isOpen && (
              <div className="space-y-3 border-t border-hairline/40 p-3">
                {op.note && (
                  <p className="text-[13px]">
                    <span className="text-muted-foreground">Notatka: </span>
                    {op.note}
                  </p>
                )}
                {op.files.length > 0 && <p className="text-[12px] text-muted-foreground">Nowe pliki: {op.files.join(", ")}</p>}
                {!detail || detail.id !== op.id ? (
                  <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Wczytywanie…
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="outline" disabled={busy || undoable.length === 0} onClick={() => setConfirm({ op: detail, items: undoable })}>
                        {busy ? <Loader2 className="animate-spin" /> : <Undo2 />} Cofnij całą operację ({undoable.length})
                      </Button>
                    </div>
                    <div className="space-y-2">
                      {detail.items.map((it) => (
                        <div key={`${it.accountId}:${it.offerId}`} className="rounded-lg border border-hairline/60 p-2.5 text-[13px]">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-medium text-foreground">{it.accountLabel}</span>
                            <a
                              href={`https://allegro.pl/oferta/${it.offerId}`}
                              target="_blank"
                              rel="noreferrer"
                              className="num inline-flex items-center gap-1 text-champagne-ink hover:underline"
                            >
                              {it.offerId} <ExternalLink className="h-3 w-3" />
                            </a>
                            <Badge variant={STATUS_BADGE[it.status] ?? "secondary"}>{PUBLISH_STATUS_LABEL[it.status] ?? it.status}</Badge>
                            {it.undo && <Badge variant={UNDO_BADGE[it.undo.status] ?? "secondary"}>{UNDO_STATUS_LABEL[it.undo.status] ?? it.undo.status}</Badge>}
                            {canUndo(it) && (
                              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ op: detail, items: [it] })}>
                                <Undo2 /> Cofnij
                              </Button>
                            )}
                          </div>
                          {it.title && <div className="mt-0.5 line-clamp-1 text-foreground/85">{it.title}</div>}
                          <div className="mt-1 text-muted-foreground">{it.message}</div>
                          {it.description && (
                            <div className="text-muted-foreground">
                              Opis:{" "}
                              {it.description.status === "ok"
                                ? `zmieniony razem z galerią — podmienione zdjęcia: ${it.description.replaced.length}${
                                    it.description.removed?.length ? `, usunięte z opisu: ${it.description.removed.length}` : ""
                                  }.`
                                : it.description.message ?? it.description.status}
                            </div>
                          )}
                          {it.otherChanged && it.otherChanged.length > 0 && (
                            <div className="text-warning-ink">W trakcie zmieniły się też: {it.otherChanged.join(", ")}.</div>
                          )}
                          {it.undo?.message && <div className="text-muted-foreground">Cofnięcie: {it.undo.message}</div>}
                          {it.before.length > 0 && (it.status === "ok" || it.status === "pending") && (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <Thumbs urls={it.before} />
                              <span className="text-muted-foreground">→</span>
                              <Thumbs urls={it.actual ?? it.target} />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}

      <Dialog
        open={confirm !== null}
        onOpenChange={(o) => {
          if (!o) {
            setConfirm(null);
            setCheckResult(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Cofnąć zmianę zdjęć {confirm && confirm.items.length === 1 ? `w ofercie ${confirm.items[0].offerId}` : `w ${confirm?.items.length ?? 0} ofertach`}?
            </DialogTitle>
            <DialogDescription>
              Galeria wróci dokładnie do stanu sprzed publikacji (z kopii). Oferty, w których ktoś zmienił zdjęcia już po
              publikacji, zostaną pominięte — cofnięcie skasowałoby tamte zmiany. Jeśli zmieniono też zdjęcia w opisie, opis
              wróci razem z galerią.
            </DialogDescription>
          </DialogHeader>
          {checkResult && (
            <p className="rounded-lg border border-hairline/60 bg-surface/50 px-3 py-2 text-[13px]">{checkResult}</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Anuluj
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (confirm) void checkUndo(confirm.op, confirm.items);
              }}
            >
              {busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Sprawdź bez zapisu
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                setCheckResult(null);
                if (c) void runUndo(c.op, c.items);
              }}
            >
              <History /> Cofnij
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
