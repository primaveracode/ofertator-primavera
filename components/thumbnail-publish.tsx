"use client";

/**
 * Zakładka 08 · Poprawa miniatur — ETAP 4: PUBLIKACJA poprawek w Allegro.
 *
 * Kolejka akceptacji: nic nie publikuje się samo. Użytkownik zaznacza poprawki
 * „gotowe do akceptacji” (albo „Zaznacz wszystkie gotowe”), widzi podsumowanie
 * w dialogu (od 25 ofert wpisuje ich liczbę) i dopiero wtedy idzie zapis.
 *
 * Zapis idzie ścieżką zakładki 09, sprawdzoną na produkcji:
 *  - nowy plik (ścieżka B / C z obróbką): bajty z tej karty przeglądarki →
 *    `/api/ean-photos/upload` osobno na KAŻDE konto, tuż przed zapisem jego ofert
 *    (Allegro kasuje plik, którego nie użyto w ofercie),
 *  - `/api/ean-photos/apply`: świeży odczyt, odmowa przy galerii zmienionej od
 *    skanu, kopia listy zdjęć, PATCH tylko `images`, potwierdzenie zbioru
 *    i KOLEJNOŚCI, kontrola „inne pola bez zmian”, wpis w historii („Cofnij”).
 * Tryb próbny („Sprawdź bez zapisu”) niczego nie wgrywa ani nie zapisuje —
 * sprawdza tylko, czy galerie w Allegro są nadal takie jak w skanie.
 */
import * as React from "react";
import { toast } from "sonner";
import { Loader2, Send, ShieldCheck, Square, X } from "lucide-react";

import { Button } from "@/components/ui/button";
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
import { SubPanel } from "@/components/ui/section";
import { Textarea } from "@/components/ui/textarea";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  PUBLISH_STATUS_LABEL,
  TYPED_CONFIRM_FROM,
  type PublishStatus,
} from "@/lib/ean-photo-publish";
import { plOffers } from "@/lib/parse-offer-ids";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { prepareUploadBlob } from "@/lib/upload-blob";
import { FIX_PATH_LABEL } from "@/lib/thumbnail-fix-plan";
import {
  DRY_RUN_PLACEHOLDER,
  THUMBNAIL_OP_MODE,
  buildPublishItem,
  needsUpload,
  newPublishOpId,
  publishBlock,
  publishSummary,
  uploadKey,
  type PublishItem,
} from "@/lib/thumbnail-publish";
import type { ScanOffer } from "@/lib/thumbnail-report";

/** Ile ofert w jednym żądaniu zapisu (serwer przyjmuje do 10). */
const APPLY_CHUNK = 5;
/** Ile kont zapisujemy równolegle (oferty jednego konta — paczkami po kolei). */
const ACCOUNT_PARALLEL = 3;

export type PubStatus = PublishStatus | "running";
export interface PubResult {
  status: PubStatus;
  message: string;
  otherChanged?: string[];
}

export const PUB_BADGE: Record<PubStatus, "success" | "warning" | "destructive" | "secondary" | "foil"> = {
  running: "foil",
  ok: "success",
  pending: "warning",
  stale: "warning",
  error: "destructive",
  skipped: "secondary",
  "dry-run": "secondary",
};

export function pubLabel(r: PubResult): string {
  if (r.status === "running") return "publikowanie…";
  if (r.status === "ok") return "opublikowano";
  if (r.status === "dry-run") return "próba: można opublikować";
  return PUBLISH_STATUS_LABEL[r.status];
}

const sk = (k: string) => `thumbnails:pub:${k}`;

/**
 * Bajty obrobionego zdjęcia z tej karty przeglądarki. Plik ponad limit jest
 * zmniejszany tak samo jak w zakładce 09 (pakiet P3c), zamiast odmowy.
 */
async function blobOf(previewUrl: string, offerId: string): Promise<Blob> {
  const blob = await (await fetch(previewUrl)).blob();
  return prepareUploadBlob(blob, `nowa miniatura oferty ${offerId}`);
}

async function uploadTo(accountId: string, blob: Blob): Promise<string> {
  const res = await fetch(`/api/ean-photos/upload?accountId=${encodeURIComponent(accountId)}&dryRun=false`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "image/jpeg" },
    body: blob,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.url) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body.url as string;
}

export interface ThumbnailPublish {
  selected: Set<string>;
  results: Record<string, PubResult>;
  publishing: boolean;
  toggle: (key: string) => void;
  /** Rośnie po każdej prawdziwej publikacji — historia przeładowuje się wtedy sama. */
  revision: number;
  /** Nowy skan: czyści zaznaczenie i wyniki publikacji (nie w trakcie publikacji). */
  reset: () => void;
  panel: React.ReactNode;
}

/**
 * Stan i widok publikacji. `offers` — wszystkie oferty skanu (dowolna kolejność).
 * `busy` — trwa skan/ocena/przygotowanie (wtedy nie publikujemy).
 */
export function useThumbnailPublish(offers: ScanOffer[], busy: boolean): ThumbnailPublish {
  const [selectedArr, setSelectedArr] = useSessionState<string[]>(sk("selected"), []);
  const [results, setResults] = useSessionState<Record<string, PubResult>>(sk("results"), {});
  /*
   * Stan trwającej publikacji w pamięci SESJI (pakiet P3c): zakładka jest
   * odmontowywana przy przełączeniu, a publikacja biegnie dalej — po powrocie
   * „Przerwij” i postęp muszą nadal działać.
   */
  const [publishing, setPublishing] = useSessionState<boolean>(sk("publishing"), false);
  const [revision, setRevision] = useSessionState<number>(sk("revision"), 0);
  const [progress, setProgress] = useSessionState<{ done: number; total: number } | null>(sk("progress"), null);
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [typed, setTyped] = React.useState("");
  const abortRef = useSessionRef<AbortController | null>(sk("abort"), null);

  const selected = React.useMemo(() => new Set(selectedArr), [selectedArr]);
  const byKey = React.useMemo(() => new Map(offers.map((o) => [o.key, o])), [offers]);

  /** Opublikowana albo właśnie publikowana oferta nie wraca do wyboru. */
  const settledOrRunning = React.useCallback(
    (key: string) => results[key]?.status === "ok" || results[key]?.status === "running",
    [results],
  );
  /** Gotowe do publikacji i jeszcze nieopublikowane. */
  const ready = React.useMemo(
    () => offers.filter((o) => publishBlock(o) === null && !settledOrRunning(o.key)),
    [offers, settledOrRunning],
  );
  /** Zaznaczone, które nadal wolno opublikować (poprawka mogła się zmienić). */
  const chosen = React.useMemo(
    () => selectedArr.map((k) => byKey.get(k)).filter((o): o is ScanOffer => !!o && publishBlock(o) === null && !settledOrRunning(o.key)),
    [selectedArr, byKey, settledOrRunning],
  );

  const reset = React.useCallback(() => {
    if (publishing) return;
    setSelectedArr([]);
    setResults({});
  }, [publishing, setSelectedArr, setResults]);
  const summary = React.useMemo(() => publishSummary(chosen), [chosen]);

  const toggle = React.useCallback(
    (key: string) =>
      setSelectedArr((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])),
    [setSelectedArr],
  );

  const run = async (dryRun: boolean) => {
    const list = chosen;
    if (list.length === 0) return;
    setOpen(false);
    const ac = new AbortController();
    abortRef.current = ac;
    setPublishing(true);
    setProgress({ done: 0, total: list.length });
    const opId = newPublishOpId(Date.now(), Math.random());
    const meta = {
      id: opId,
      note: note.trim(),
      ean: null,
      title: `Poprawa miniatur — ${list.length} ${plOffers(list.length)}`,
      mode: THUMBNAIL_OP_MODE,
      files: [],
    };
    let done = 0;
    const final: Record<string, PubResult> = {};
    const update = (patch: Record<string, PubResult>) => {
      Object.assign(final, patch);
      const settled = Object.values(patch).filter((r) => r.status !== "running").length;
      done += settled;
      setResults((prev) => ({ ...prev, ...patch }));
      setProgress({ done: Math.min(done, list.length), total: list.length });
    };
    const markAll = (os: ScanOffer[], r: PubResult) => update(Object.fromEntries(os.map((o) => [o.key, r])));
    setResults((prev) => ({
      ...prev,
      ...Object.fromEntries(list.map((o) => [o.key, { status: "running" as const, message: "" }])),
    }));

    const byAccount = new Map<string, ScanOffer[]>();
    for (const o of list) byAccount.set(o.accountId, [...(byAccount.get(o.accountId) ?? []), o]);

    await runWithConcurrency([...byAccount.entries()], ACCOUNT_PARALLEL, async ([accountId, accOffers]) => {
      // 1) pliki do wgrania na TO konto (raz na plik), tuż przed zapisem jego ofert
      const urls = new Map<string, string>();
      const failedUploads = new Map<string, string>();
      if (!dryRun) {
        const keys = [...new Set(accOffers.map(uploadKey).filter((k): k is string => !!k))];
        for (const key of keys) {
          if (ac.signal.aborted) break;
          const o = accOffers.find((x) => uploadKey(x) === key)!;
          try {
            urls.set(key, await uploadTo(accountId, await blobOf(o.fix!.processed!.previewUrl, o.offerId)));
          } catch (err) {
            failedUploads.set(key, err instanceof Error ? err.message : String(err));
          }
        }
      }

      // 2) zapis paczkami
      for (let i = 0; i < accOffers.length; i += APPLY_CHUNK) {
        const chunk = accOffers.slice(i, i + APPLY_CHUNK);
        if (ac.signal.aborted) {
          markAll(chunk, { status: "skipped", message: "Przerwano — nie podjęto próby." });
          continue;
        }
        const payload: PublishItem[] = [];
        const sent: ScanOffer[] = [];
        for (const o of chunk) {
          const k = uploadKey(o);
          if (k && failedUploads.has(k)) {
            update({ [o.key]: { status: "error", message: `Nie udało się wgrać nowego zdjęcia: ${failedUploads.get(k)} — oferta bez zmian.` } });
            continue;
          }
          const newUrl = needsUpload(o) ? (dryRun ? DRY_RUN_PLACEHOLDER : (k && urls.get(k)) || null) : null;
          const built = buildPublishItem(o, newUrl);
          if (!built.ok) {
            update({ [o.key]: { status: "error", message: `${built.reason[0].toUpperCase()}${built.reason.slice(1)}.` } });
            continue;
          }
          payload.push(built.item);
          sent.push(o);
        }
        if (payload.length === 0) continue;
        try {
          // Bez sygnału przerwania: zapis, który już wyszedł, musi wrócić z wynikiem.
          const res = await fetch("/api/ean-photos/apply", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              op: meta,
              dryRun,
              // M1: `description` tylko przy pełnej galerii (nowa wersja zastępuje oryginał także w opisie).
              items: payload.map((p) => ({ accountId: p.accountId, offerId: p.offerId, expected: p.expected, target: p.target, description: p.description })),
            }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body) {
            const unknown = !dryRun && (res.status >= 500 || !body);
            markAll(sent, {
              status: unknown ? "pending" : "error",
              message: unknown
                ? `Serwer nie odpowiedział poprawnie (HTTP ${res.status}) — nie wiadomo, czy zapis przeszedł. Sprawdź ofertę w Allegro.`
                : body?.error ?? `HTTP ${res.status}`,
            });
            continue;
          }
          const patch: Record<string, PubResult> = {};
          for (const x of body.results as Array<{ accountId: string; offerId: string; status: PublishStatus; message: string; otherChanged?: string[] }>) {
            const o = sent.find((s) => s.accountId === x.accountId && s.offerId === x.offerId);
            if (o) patch[o.key] = { status: x.status, message: x.message, otherChanged: x.otherChanged };
          }
          for (const o of sent) {
            if (!patch[o.key]) patch[o.key] = { status: "error", message: "Brak wyniku dla tej oferty w odpowiedzi serwera." };
          }
          update(patch);
          if (body.historyError) toast.warning(body.historyError);
        } catch {
          markAll(sent, {
            status: dryRun ? "error" : "pending",
            message: dryRun
              ? "Błąd połączenia."
              : "Brak odpowiedzi serwera — nie wiadomo, czy zapis przeszedł. Sprawdź ofertę w Allegro.",
          });
        }
      }
    });

    setPublishing(false);
    setProgress(null);
    abortRef.current = null;
    const counts = Object.values(final).reduce<Record<string, number>>((acc, r) => {
      acc[r.status] = (acc[r.status] ?? 0) + 1;
      return acc;
    }, {});
    if (dryRun) {
      const okN = counts["dry-run"] ?? 0;
      const staleN = counts.stale ?? 0;
      (staleN || counts.error ? toast.warning : toast.success)(
        `Próba bez zapisu: ${okN} do opublikowania` +
          (staleN ? `, ${staleN} z galerią zmienioną od skanu (przeskanuj je ponownie)` : "") +
          (counts.error ? `, błędy: ${counts.error}` : "") +
          ". Nic nie zostało zmienione w Allegro.",
      );
      return;
    }
    setRevision((n) => n + 1);
    // Opublikowane znikają z zaznaczenia (zostają w raporcie ze statusem).
    setSelectedArr((prev) => prev.filter((k) => final[k]?.status !== "ok"));
    const okN = counts.ok ?? 0;
    const problems = (counts.pending ?? 0) + (counts.stale ?? 0) + (counts.error ?? 0);
    (problems ? toast.warning : toast.success)(
      `Opublikowano: ${okN}.` +
        (counts.pending ? ` Niepotwierdzone: ${counts.pending}.` : "") +
        (counts.stale ? ` Galeria zmieniona od skanu: ${counts.stale}.` : "") +
        (counts.error ? ` Błędy: ${counts.error}.` : "") +
        (counts.skipped ? ` Nie podjęto próby: ${counts.skipped}.` : "") +
        " Szczegóły przy ofertach; cofnięcie — w historii poniżej.",
    );
  };

  const needTyped = summary.total >= TYPED_CONFIRM_FROM;
  const typedOk = !needTyped || typed.trim() === String(summary.total);
  const publishedCount = Object.values(results).filter((r) => r.status === "ok").length;

  const panel = (
    <SubPanel title="Publikacja w Allegro (etap 4)">
      <div className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Zaznacz poprawki „gotowe do akceptacji” (pole przy ofercie) albo wszystkie naraz. Przed zapisem
          ofertator czyta każdą ofertę jeszcze raz — jeśli jej galeria zmieniła się od skanu, oferta zostanie
          pominięta. Zmieniana jest lista zdjęć; oryginał zostaje w galerii — chyba że galeria jest pełna:
          wtedy nowa wersja zastępuje oryginał, także w opisie oferty, jeśli jest tam użyty. Każdą zmianę
          można cofnąć w historii poniżej.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={publishing || ready.length === 0}
            onClick={() => setSelectedArr(ready.map((o) => o.key))}
          >
            Zaznacz wszystkie gotowe ({ready.length})
          </Button>
          <Button variant="outline" size="sm" disabled={publishing || selectedArr.length === 0} onClick={() => setSelectedArr([])}>
            <X className="mr-1.5 h-3.5 w-3.5" />
            Odznacz
          </Button>
          <Button
            size="sm"
            disabled={publishing || busy || chosen.length === 0}
            onClick={() => {
              setTyped("");
              setOpen(true);
            }}
          >
            <Send className="mr-1.5 h-3.5 w-3.5" />
            Opublikuj zaznaczone ({chosen.length})
          </Button>
          {publishing && (
            <Button variant="outline" size="sm" onClick={() => abortRef.current?.abort()}>
              <Square className="mr-1.5 h-3.5 w-3.5" />
              Przerwij
            </Button>
          )}
          {publishedCount > 0 && <span className="text-xs text-muted-foreground">Opublikowano w tej sesji: {publishedCount}</span>}
        </div>
        {busy && chosen.length > 0 && (
          <p className="text-xs text-muted-foreground">Publikacja będzie dostępna po zakończeniu bieżącej operacji.</p>
        )}
        {progress && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {progress.done} / {progress.total}
          </p>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Opublikować {summary.total} {plOffers(summary.total)} w Allegro?
            </DialogTitle>
            <DialogDescription>
              {summary.replaced === 0
                ? "Zmieni się wyłącznie lista zdjęć ofert — nowa miniatura na 1. miejscu, oryginał zostaje w galerii."
                : summary.replaced === summary.total
                  ? "Galerie są pełne — nowa miniatura na 1. miejscu zastąpi oryginał. Jeśli oryginał jest użyty w opisie oferty, zostanie podmieniony także tam."
                  : "Nowa miniatura na 1. miejscu, oryginał zostaje w galerii — z wyjątkiem ofert z pełną galerią (niżej)."}{" "}
              Przed każdą zmianą zapisuje się kopia galerii, a przy zmianie opisu także opisu („Cofnij” w historii).
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-sm">
            {(["A", "B", "C"] as const).filter((p) => summary.byPath[p] > 0).map((p) => (
              <li key={p}>
                {FIX_PATH_LABEL[p]}: <strong>{summary.byPath[p]}</strong>
              </li>
            ))}
            <li>
              Kont: <strong>{summary.accounts}</strong>
              {summary.uploads > 0 && (
                <>
                  {" "}· nowych plików do wgrania: <strong>{summary.uploads}</strong>
                </>
              )}
            </li>
            {summary.replaced > 0 && summary.replaced < summary.total && (
              <li className="text-muted-foreground">
                Pełna galeria: <strong>{summary.replaced}</strong> — nowa wersja zastąpi oryginał, także w opisie
                oferty, jeśli jest tam użyty.
              </li>
            )}
            {summary.manual > 0 && (
              <li className="text-warning-ink">
                Zatwierdzone ręcznie mimo kontroli jakości: <strong>{summary.manual}</strong>
              </li>
            )}
            {summary.shrink > 0 && (
              <li className="text-muted-foreground">
                {summary.shrink} {summary.shrink === 1 ? "plik przekracza" : "pliki przekraczają"} 4 MB — przed
                wgraniem zostanie zmniejszony do 2560 px (JPEG), tak jak w zakładce 09.
              </li>
            )}
          </ul>
          <div className="space-y-1.5">
            <Label htmlFor="thumb-pub-note">Notatka do historii (opcjonalnie)</Label>
            <Textarea id="thumb-pub-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="np. poprawa miniatur DrogeriaPrymulka, październik" />
          </div>
          {needTyped && (
            <div className="space-y-1.5">
              <Label htmlFor="thumb-pub-typed">Wpisz liczbę ofert ({summary.total}), żeby potwierdzić</Label>
              <Input id="thumb-pub-typed" inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value)} className="w-32" />
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Anuluj
            </Button>
            <Button variant="outline" onClick={() => void run(true)}>
              <ShieldCheck className="mr-1.5 h-4 w-4" />
              Sprawdź bez zapisu
            </Button>
            <Button disabled={!typedOk} onClick={() => void run(false)}>
              <Send className="mr-1.5 h-4 w-4" />
              Opublikuj {summary.total}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SubPanel>
  );

  return { selected, results, publishing, toggle, revision, reset, panel };
}
