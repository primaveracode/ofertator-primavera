"use client";

/**
 * Przywracanie zdjęć ZESTAWÓW zmienionych przez „Poprawę miniatur" (04.11).
 *
 * Zespół zgłosił, że 08 zamieniało miniaturę zestawu (4x, Zestaw, 4 sztuki) na
 * zdjęcie pojedynczego produktu. Od 04.11 08 zestawów nie rusza
 * (lib/thumbnail-multipack.ts); tu cofamy zmiany zrobione wcześniej.
 *
 * Bez nowej ścieżki zapisu: to te same „Cofnij" z historii (`/api/ean-photos/undo`)
 * — galeria wraca DOKŁADNIE do kopii sprzed publikacji, a serwer odmawia, gdy
 * ktoś zmienił galerię po publikacji. Lista do przejrzenia z podglądem
 * „przed → po”; najpierw „Sprawdź bez zapisu”, od 25 ofert potwierdzenie liczbą.
 */
import * as React from "react";
import { toast } from "sonner";
import { ExternalLink, Loader2, Search, ShieldCheck, Undo2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import type { OpItem, OpRecord, OpSummary } from "@/lib/ean-photo-history";
import { APPLY_MAX_OFFERS, TYPED_CONFIRM_FROM, UNDO_STATUS_LABEL, canUndo, type UndoStatus } from "@/lib/ean-photo-publish";
import { multipackReason } from "@/lib/thumbnail-multipack";
import { THUMBNAIL_OP_MODE } from "@/lib/thumbnail-publish";

interface Candidate {
  key: string;
  op: OpRecord;
  item: OpItem;
  reason: string;
}

const keyOf = (opId: string, it: { accountId: string; offerId: string }) => `${opId}|${it.accountId}:${it.offerId}`;

function Thumbs({ urls }: { urls: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {urls.slice(0, 6).map((u, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${u}#${i}`}
          src={allegroThumbnailUrl(u) ?? u}
          alt=""
          loading="lazy"
          className="h-10 w-10 rounded bg-white object-contain ring-1 ring-hairline/70"
        />
      ))}
      {urls.length > 6 && <span className="self-center text-[11px] text-muted-foreground">+{urls.length - 6}</span>}
    </span>
  );
}

export function MultipackRestore({ ops, onDone }: { ops: OpSummary[]; onDone: () => void }) {
  const thumbOps = React.useMemo(() => ops.filter((o) => o.mode === THUMBNAIL_OP_MODE), [ops]);
  const [candidates, setCandidates] = React.useState<Candidate[] | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [results, setResults] = React.useState<Map<string, { status: UndoStatus; message: string }>>(new Map());
  const [busy, setBusy] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [checkResult, setCheckResult] = React.useState<string | null>(null);

  if (thumbOps.length === 0) return null;

  const find = async () => {
    setBusy(true);
    setResults(new Map());
    try {
      const found: Candidate[] = [];
      for (const s of thumbOps) {
        const res = await fetch(`/api/ean-photos/history?id=${encodeURIComponent(s.id)}`, { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.op) throw new Error(body?.error ?? `HTTP ${res.status}`);
        const op = body.op as OpRecord;
        for (const it of op.items) {
          const reason = canUndo(it) ? multipackReason(it.title) : null;
          if (reason) found.push({ key: keyOf(op.id, it), op, item: it, reason });
        }
      }
      setCandidates(found);
      // Zaznaczone wszystkie: regułę (tytuł zestawu) podał użytkownik; lista jest do przejrzenia przed zapisem.
      setSelected(new Set(found.map((c) => c.key)));
    } catch (err) {
      toast.error(`Nie udało się przejrzeć historii: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const chosen = (candidates ?? []).filter((c) => selected.has(c.key));

  /** Cofnięcie paczkami: jedno żądanie = jedna operacja, ≤ APPLY_MAX_OFFERS ofert. */
  const undo = async (list: Candidate[], dryRun: boolean): Promise<Record<string, number>> => {
    const tally: Record<string, number> = {};
    const restored: string[] = [];
    const byOp = new Map<string, Candidate[]>();
    for (const c of list) byOp.set(c.op.id, [...(byOp.get(c.op.id) ?? []), c]);
    const next = new Map(results);
    // Audyt 07.12 (M13): błąd kolejnej paczki nie może zgubić wyników paczek, które już przywróciły oferty.
    try {
      for (const [opId, group] of byOp) {
        for (let i = 0; i < group.length; i += APPLY_MAX_OFFERS) {
          const chunk = group.slice(i, i + APPLY_MAX_OFFERS);
          const res = await fetch("/api/ean-photos/undo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              opId,
              dryRun,
              items: chunk.map((c) => ({ accountId: c.item.accountId, offerId: c.item.offerId })),
            }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body) {
            throw new Error(body?.error ?? `HTTP ${res.status}${dryRun ? "" : " — sprawdź oferty (stan nieznany)"}`);
          }
          for (const r of body.results as Array<{ accountId: string; offerId: string; undo: { status: UndoStatus; message: string } }>) {
            tally[r.undo.status] = (tally[r.undo.status] ?? 0) + 1;
            if (!dryRun) next.set(keyOf(opId, r), r.undo);
            if (!dryRun && r.undo.status === "ok") restored.push(keyOf(opId, r));
          }
        }
      }
    } finally {
      if (!dryRun) {
        setResults(next);
        // Przywrócone znikają z zaznaczenia — ponowne „Przywróć” dotyczy tylko reszty.
        setSelected((prev) => new Set([...prev].filter((k) => !restored.includes(k))));
      }
    }
    return tally;
  };

  const check = async () => {
    setBusy(true);
    setCheckResult(null);
    try {
      const t = await undo(chosen, true);
      setCheckResult(
        `Można przywrócić: ${t["dry-run"] ?? 0} z ${chosen.length}.` +
          (t.stale ? ` Pominięte (galeria zmieniona po publikacji): ${t.stale}.` : "") +
          (t.skipped ? ` Nie dotyczy (już przywrócone albo bez kopii): ${t.skipped}.` : "") +
          (t.error ? ` Błędy odczytu: ${t.error}.` : "") +
          " Nic nie zostało zmienione.",
      );
    } catch (err) {
      setCheckResult(`Sprawdzenie nie powiodło się: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    const list = chosen;
    setConfirmOpen(false);
    setTyped("");
    setCheckResult(null);
    setBusy(true);
    try {
      const t = await undo(list, false);
      const ok = t.ok ?? 0;
      const msg =
        `Przywrócono zdjęcia zestawów: ${ok} z ${list.length} — potwierdzone odczytem z Allegro.` +
        (t.stale ? ` Pominięto (galeria zmieniona po publikacji): ${t.stale}.` : "") +
        (t.pending ? ` Niepotwierdzone: ${t.pending}.` : "") +
        (t.error ? ` Błędy: ${t.error}.` : "");
      if (ok === list.length) toast.success(msg);
      else toast.warning(msg);
    } catch (err) {
      toast.error(`Przywracanie przerwane: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      onDone();
    }
  };

  const needTyped = chosen.length >= TYPED_CONFIRM_FROM;
  const typedOk = !needTyped || typed.trim() === String(chosen.length);

  return (
    <div className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-[220px] flex-1 text-[13px] text-warning-ink">
          Zestawy (np. „4x”, „Zestaw”, „4 sztuki”) zmienione przez Poprawę miniatur. Od 04.11 zakładka 08 nie zmienia
          zdjęć zestawów; tu można przywrócić galerię sprzed wcześniejszych zmian.
        </p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void find()}>
          {busy && candidates === null ? <Loader2 className="animate-spin" /> : <Search />} Znajdź zestawy do przywrócenia
        </Button>
      </div>

      {candidates !== null && (
        <>
          <p className="text-[13px]">
            {candidates.length === 0
              ? "W historii Poprawy miniatur nie ma zmienionych zestawów do przywrócenia."
              : `Znaleziono ${candidates.length}. Zaznaczone: ${chosen.length}. Obejrzyj „przed → po” i odznacz oferty, które mają zostać po zmianie.`}
          </p>
          {candidates.length > 0 && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected(new Set(candidates.map((c) => c.key)))}>
                  Zaznacz wszystkie
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>
                  Odznacz wszystkie
                </Button>
                <Button
                  size="sm"
                  disabled={busy || chosen.length === 0}
                  onClick={() => {
                    setTyped("");
                    setCheckResult(null);
                    setConfirmOpen(true);
                  }}
                >
                  <Undo2 /> Przywróć zaznaczone ({chosen.length})…
                </Button>
              </div>
              <div className="max-h-[480px] space-y-2 overflow-y-auto pr-1">
                {candidates.map((c) => {
                  const r = results.get(c.key);
                  return (
                    <label
                      key={c.key}
                      className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-hairline/60 bg-surface p-2.5 text-[13px]"
                    >
                      <Checkbox
                        checked={selected.has(c.key)}
                        disabled={busy}
                        onCheckedChange={(v) =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (v === true) next.add(c.key);
                            else next.delete(c.key);
                            return next;
                          })
                        }
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-medium text-foreground">{c.item.accountLabel}</span>
                          <a
                            href={`https://allegro.pl/oferta/${c.item.offerId}`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="num inline-flex items-center gap-1 text-champagne-ink hover:underline"
                          >
                            {c.item.offerId} <ExternalLink className="h-3 w-3" />
                          </a>
                          {r && <Badge variant={r.status === "ok" ? "success" : r.status === "error" ? "destructive" : "warning"}>{UNDO_STATUS_LABEL[r.status] ?? r.status}</Badge>}
                        </span>
                        <span className="block line-clamp-1 text-foreground/85">{c.item.title}</span>
                        <span className="block text-muted-foreground">Powód: {c.reason}</span>
                        <span className="flex flex-wrap items-center gap-2">
                          <Thumbs urls={c.item.before} />
                          <span className="text-muted-foreground">→</span>
                          <Thumbs urls={c.item.actual ?? c.item.target} />
                        </span>
                        {r?.message && <span className="block text-muted-foreground">{r.message}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      <Dialog
        open={confirmOpen}
        onOpenChange={(o) => {
          if (!o) {
            setConfirmOpen(false);
            setCheckResult(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Przywrócić zdjęcia zestawów? Zaznaczone: {chosen.length}</DialogTitle>
            <DialogDescription>
              Galeria każdej oferty wróci dokładnie do stanu sprzed zmiany z Poprawy miniatur (z kopii). Oferty, w których
              ktoś zmienił zdjęcia już po publikacji, zostaną pominięte. Jeśli w opisie podmieniono zdjęcie, wróci stare.
            </DialogDescription>
          </DialogHeader>
          {checkResult && <p className="rounded-lg border border-hairline/60 bg-surface/50 px-3 py-2 text-[13px]">{checkResult}</p>}
          {needTyped && (
            <div className="space-y-1.5">
              <Label htmlFor="multipack-typed">Wpisz liczbę ofert ({chosen.length}), żeby potwierdzić</Label>
              <Input id="multipack-typed" inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value)} className="w-32" />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void check()}>
              {busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Sprawdź bez zapisu
            </Button>
            <Button disabled={busy || !typedOk} onClick={() => void run()}>
              <Undo2 /> Przywróć {chosen.length}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
