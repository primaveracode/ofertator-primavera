"use client";

/**
 * Zakładka 08 · Poprawa miniatur — ETAP 1: WYKRYWANIE (tylko odczyt).
 *
 * Kolejność metod od najtańszej (zlecenie użytkownika):
 *  1. lista aktywnych ofert każdego konta (`primaryImage` = miniatura) — 0 $,
 *  2. sito pikseli miniatury w Web Workerze (wariant s80, 128 px) — 0 $,
 *  3. pełna galeria tylko dla ofert, które sito odrzuciło — 0 $ (API Allegro),
 *  4. ocena galerii modelem — PŁATNA, po dialogu kosztu, z cache po pHash.
 *
 * Nic nie jest zapisywane w Allegro. Publikacja zmian to etap 4.
 *
 * Wydajność (lekcja z Duplikatów, docs/PERFORMANCE_AUDIT.md): piksele liczy
 * Web Worker, dane skanu siedzą w referencji sesji (nie w stanie Reacta),
 * odświeżenie widoku jest dławione, raport stronicowany, karty `React.memo`.
 * Skan trwa w tle po przełączeniu zakładki (lib/session-state.ts).
 */
import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Info,
  Loader2,
  ScanSearch,
  Sparkles,
  X,
} from "lucide-react";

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
import { PanelHeader, SectionHeader, Stat, StatGrid, SubPanel } from "@/components/ui/section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { VISION_MODELS } from "@/config/models";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import { exportThumbnailsToCsv, exportThumbnailsToXlsx } from "@/lib/export-thumbnails";
import { extractIdsFromPastedText, plOffers, uniqueNonEmptyLines } from "@/lib/parse-offer-ids";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { CLASSIFY_DEFAULT_MODEL, RULES_VERIFIED_AT } from "@/lib/thumbnail-config";
import { IMAGE_TYPE_LABEL, parseImageCode } from "@/lib/thumbnail-contract";
import type { BackgroundClass } from "@/lib/thumbnail-heuristics";
import {
  BUCKET_LABEL,
  BUCKET_ORDER,
  estimateClassifyCostUsd,
  needsClassification,
  needsGallery,
  offerBucket,
  planClassifyWaves,
  type ReportBucket,
  type ScanImage,
  type ScanOffer,
} from "@/lib/thumbnail-report";
import type { OfferDecision } from "@/lib/thumbnail-verdict";
import type { WorkerJob, WorkerResult } from "@/lib/thumbnail-worker";
import type {
  ApiErrorBody,
  ThumbnailClassifyResponse,
  ThumbnailGalleriesResponse,
  ThumbnailListResponse,
} from "@/types";

const sk = (k: string) => `thumbnails:${k}`;

/** Strona listy ofert Allegro (maks. 1000) i pułap stron na konto (100 tys. ofert). */
const LIST_PAGE = 1000;
const MAX_LIST_PAGES = 100;
/** Muszą zgadzać się z limitami tras API. */
const GALLERY_BATCH = 20;
const GALLERY_PARALLEL = 3;
const CLASSIFY_BATCH = 5;
const CLASSIFY_PARALLEL = 2;
const REPORT_PAGE = 50;
/** Poniżej tej liczby ofert ocena modelem rusza bez dialogu (grosze). */
const COST_CONFIRM_MIN_OFFERS = 5;
/** Dławienie odświeżania widoku w trakcie skanu. */
const RENDER_THROTTLE_MS = 400;

/** Modele do wyboru — dwa najtańsze z białej listy analizy zdjęć. */
const CLASSIFY_MODELS = VISION_MODELS.filter(
  (m) => m.id === "claude-haiku-4-5-20251001" || m.id === "claude-sonnet-5",
);
const MODEL_NOTE: Record<string, string> = {
  "claude-haiku-4-5-20251001":
    "Domyślny. Pomiar 06.10 na 43 zdjęciach: te same werdykty co Sonnet 5 (12/12), ok. $0,52 za 1000 zdjęć.",
  "claude-sonnet-5":
    "Dokładniej rozpoznaje, czy widać produkt z oferty (40/43 wobec 31/43), ok. 2× drożej ($1,14 za 1000 zdjęć).",
};

type Phase = "idle" | "listing" | "galleries" | "pixels" | "classify";

interface Progress {
  listed: number;
  listTotal: number;
  pixelsDone: number;
  pixelsTotal: number;
  galleriesDone: number;
  galleriesTotal: number;
  classifyDone: number;
  classifyTotal: number;
}

const EMPTY_PROGRESS: Progress = {
  listed: 0,
  listTotal: 0,
  pixelsDone: 0,
  pixelsTotal: 0,
  galleriesDone: 0,
  galleriesTotal: 0,
  classifyDone: 0,
  classifyTotal: 0,
};

/** Kategorie raportu, które pokazujemy domyślnie — to, czym trzeba się zająć. */
const PROBLEM_BUCKETS: ReportBucket[] = [
  "ZLA_KOLEJNOSC",
  "DO_OBROBKI",
  "BRAK_PACKSHOTU",
  "DO_KLASYFIKACJI",
  "NIE_SPRAWDZONO",
  "BLAD",
];

const BUCKET_BADGE: Record<ReportBucket, "success" | "warning" | "destructive" | "secondary" | "foil" | "default"> = {
  OK: "success",
  ZLA_KOLEJNOSC: "warning",
  DO_OBROBKI: "warning",
  BRAK_PACKSHOTU: "destructive",
  DO_KLASYFIKACJI: "foil",
  NIE_SPRAWDZONO: "secondary",
  BLAD: "secondary",
  KATALOG: "secondary",
  POMINIETE: "secondary",
  W_TOKU: "secondary",
};

const BG_SHORT: Record<BackgroundClass, string> = {
  white: "białe",
  near_white: "szare",
  transparent: "przezr.",
  dark: "ciemne",
  uniform_color: "kolor",
  mixed: "scena",
};

function fmtUsd(v: number): string {
  if (v > 0 && v < 0.01) return "< $0,01";
  return `$${v.toFixed(2).replace(".", ",")}`;
}

async function readError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as ApiErrorBody;
    return data?.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export function ThumbnailFix() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);

  const [chosen, setChosen] = useSessionState<string[] | null>(sk("chosen"), null);
  const [mode, setMode] = useSessionState<"accounts" | "ids">(sk("mode"), "accounts");
  const [idsText, setIdsText] = useSessionState(sk("idsText"), "");
  const [idsAccount, setIdsAccount] = useSessionState<string | null>(sk("idsAccount"), null);
  const [deep, setDeep] = useSessionState(sk("deep"), false);
  const [phase, setPhase] = useSessionState<Phase>(sk("phase"), "idle");
  const [progress, setProgress] = useSessionState<Progress>(sk("progress"), EMPTY_PROGRESS);
  const [notes, setNotes] = useSessionState<string[]>(sk("notes"), []);
  const [version, setVersion] = useSessionState(sk("version"), 0);
  const [spentUsd, setSpentUsd] = useSessionState(sk("spent"), 0);
  const [model, setModel] = useSessionState(sk("model"), CLASSIFY_DEFAULT_MODEL);
  const [filter, setFilter] = useSessionState<ReportBucket | "PROBLEMS" | "ALL">(sk("filter"), "PROBLEMS");
  const [visible, setVisible] = useSessionState(sk("visible"), REPORT_PAGE);
  const [costOpen, setCostOpen] = React.useState(false);
  const [costLimit, setCostLimit] = React.useState("");

  const offersRef = useSessionRef<Map<string, ScanOffer>>(sk("offers"), new Map());
  const abortRef = useSessionRef<AbortController | null>(sk("abort"), null);
  const workerRef = useSessionRef<Worker | null>(sk("worker"), null);
  const callbacksRef = useSessionRef<Map<string, (r: WorkerResult) => void>>(sk("callbacks"), new Map());
  const renderTimerRef = useSessionRef<number | null>(sk("renderTimer"), null);
  /** Liczniki postępu — w referencji; do widoku trafiają razem z dławionym odświeżeniem. */
  const progRef = useSessionRef<Progress>(sk("prog"), { ...EMPTY_PROGRESS });

  const busy = phase !== "idle";
  const chosenAccounts = React.useMemo(
    () => (chosen === null ? accounts.map((a) => a.id) : chosen.filter((id) => accounts.some((a) => a.id === id))),
    [chosen, accounts],
  );
  const labelOf = React.useCallback(
    (id: string) => accounts.find((a) => a.id === id)?.label ?? id,
    [accounts],
  );

  /** Odświeżenie widoku — dławione, działa też po odmontowaniu zakładki. */
  const scheduleRender = React.useCallback(() => {
    if (renderTimerRef.current !== null) return;
    renderTimerRef.current = window.setTimeout(() => {
      renderTimerRef.current = null;
      setProgress({ ...progRef.current });
      setVersion((v) => v + 1);
    }, RENDER_THROTTLE_MS);
  }, [progRef, renderTimerRef, setProgress, setVersion]);

  // ---- Web Worker ----------------------------------------------------------
  const getWorker = React.useCallback((): Worker => {
    if (!workerRef.current) {
      const worker = new Worker(new URL("../lib/thumbnail-worker.ts", import.meta.url));
      worker.onmessage = (event: MessageEvent<WorkerResult>) => {
        const cb = callbacksRef.current.get(event.data.id);
        if (cb) {
          callbacksRef.current.delete(event.data.id);
          cb(event.data);
        }
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  }, [workerRef, callbacksRef]);

  /** Analiza pikseli wielu zdjęć — obietnica rozwiązuje się po ostatnim wyniku albo przerwaniu. */
  const analyzePixels = React.useCallback(
    (jobs: Array<WorkerJob & { apply: (r: WorkerResult) => void }>, signal: AbortSignal): Promise<void> => {
      if (jobs.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        let left = jobs.length;
        const finish = () => {
          left--;
          if (left === 0) resolve();
        };
        for (const job of jobs) {
          callbacksRef.current.set(job.id, (r) => {
            job.apply(r);
            progRef.current.pixelsDone++;
            scheduleRender();
            finish();
          });
        }
        signal.addEventListener("abort", () => {
          for (const job of jobs) callbacksRef.current.delete(job.id);
          resolve();
        });
        progRef.current.pixelsTotal += jobs.length;
        scheduleRender();
        getWorker().postMessage({ type: "jobs", jobs: jobs.map(({ id, url }) => ({ id, url })) });
      });
    },
    [callbacksRef, getWorker, progRef, scheduleRender],
  );

  const pixelJob = React.useCallback(
    (id: string, url: string, apply: (r: WorkerResult) => void) => ({
      id,
      url: allegroThumbnailUrl(url) ?? url,
      apply,
    }),
    [],
  );

  // ---- Galerie -------------------------------------------------------------
  const loadGalleries = React.useCallback(
    async (targets: ScanOffer[], signal: AbortSignal) => {
      const byAccount = new Map<string, ScanOffer[]>();
      for (const o of targets) {
        const list = byAccount.get(o.accountId) ?? [];
        list.push(o);
        byAccount.set(o.accountId, list);
      }
      const batches: ScanOffer[][] = [];
      byAccount.forEach((list) => {
        for (let i = 0; i < list.length; i += GALLERY_BATCH) batches.push(list.slice(i, i + GALLERY_BATCH));
      });
      progRef.current.galleriesTotal += targets.length;

      const pixelJobs: Array<ReturnType<typeof pixelJob>> = [];
      let cursor = 0;
      const runner = async () => {
        while (cursor < batches.length && !signal.aborted) {
          const batch = batches[cursor++];
          try {
            const res = await fetch("/api/thumbnails/galleries", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ accountId: batch[0].accountId, offerIds: batch.map((o) => o.offerId) }),
              signal,
            });
            if (!res.ok) throw new Error(await readError(res));
            const data = (await res.json()) as ThumbnailGalleriesResponse;
            const byId = new Map(data.results.map((r) => [r.offerId, r]));
            for (const o of batch) {
              const r = byId.get(o.offerId);
              if (!r) {
                o.error = "Brak odpowiedzi dla tej oferty.";
                continue;
              }
              if (r.title) o.title = r.title;
              if (r.excluded) {
                o.excluded = r.excluded;
                continue;
              }
              if (!r.ok) {
                o.error = r.error ?? "Nie udało się odczytać oferty.";
                continue;
              }
              const images: ScanImage[] = (r.images ?? []).map((url) => ({ url }));
              o.gallery = {
                images,
                catalogImages: r.catalogImages ?? [],
                usesCatalogImages: r.usesCatalogImages === true,
                erotica: r.erotica ?? null,
                productId: r.productId ?? null,
                ean: r.ean ?? null,
              };
              if (!o.thumbUrl && images[0]) o.thumbUrl = images[0].url;
              images.forEach((img, i) => {
                pixelJobs.push(
                  pixelJob(`${o.key}#${i}`, img.url, (w) => {
                    if (w.ok) {
                      img.bg = w.bg;
                      img.whiteShare = w.whiteShare;
                      img.phash = w.phash;
                    } else {
                      img.bg = null;
                      img.phash = null;
                    }
                  }),
                );
              });
            }
          } catch (err) {
            if ((err as Error)?.name === "AbortError") return;
            for (const o of batch) o.error = err instanceof Error ? err.message : "Błąd pobierania galerii.";
          } finally {
            progRef.current.galleriesDone += batch.length;
            scheduleRender();
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(GALLERY_PARALLEL, batches.length) }, runner));
      if (signal.aborted) return;
      setPhase("pixels");
      await analyzePixels(pixelJobs, signal);
    },
    [analyzePixels, pixelJob, progRef, scheduleRender, setPhase],
  );

  // ---- Skan ----------------------------------------------------------------
  const idsParsed = React.useMemo(
    () => uniqueNonEmptyLines(idsText).filter((l) => /^\d{6,}$/.test(l)),
    [idsText],
  );

  const runScan = React.useCallback(async () => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const { signal } = ctrl;
    const map = new Map<string, ScanOffer>();
    offersRef.current = map;
    setNotes([]);
    progRef.current = { ...EMPTY_PROGRESS };
    setProgress({ ...EMPTY_PROGRESS });
    setVisible(REPORT_PAGE);
    setPhase("listing");
    scheduleRender();
    const addNote = (n: string) => setNotes((prev) => [...prev, n]);

    try {
      if (mode === "ids") {
        const accountId = idsAccount ?? accounts[0]?.id;
        if (!accountId) throw new Error("Nie wybrano konta.");
        for (const offerId of idsParsed) {
          map.set(`${accountId}:${offerId}`, {
            key: `${accountId}:${offerId}`,
            accountId,
            accountLabel: labelOf(accountId),
            offerId,
            title: "",
            thumbUrl: null,
            categoryId: null,
          });
        }
        progRef.current.listed = map.size;
        progRef.current.listTotal = map.size;
        setPhase("galleries");
        await loadGalleries(Array.from(map.values()), signal);
      } else {
        // 1) lista + sito miniatur (strumieniowo: piksele liczą się, gdy kolejne strony jeszcze płyną)
        const sieves: Promise<void>[] = [];
        for (const accountId of chosenAccounts) {
          let offset = 0;
          let total = 0;
          for (let page = 0; page < MAX_LIST_PAGES && !signal.aborted; page++) {
            const params = new URLSearchParams({ accountId, limit: String(LIST_PAGE), offset: String(offset) });
            let data: ThumbnailListResponse;
            try {
              const res = await fetch(`/api/thumbnails/list?${params.toString()}`, { signal });
              if (!res.ok) throw new Error(await readError(res));
              data = (await res.json()) as ThumbnailListResponse;
            } catch (err) {
              if ((err as Error)?.name === "AbortError") throw err;
              addNote(
                `Konto ${labelOf(accountId)}: lista ofert urwała się na stronie ${page + 1} (${
                  err instanceof Error ? err.message : "błąd"
                }). Skan obejmie ${offset} ofert z tego konta — to NIE jest całe konto.`,
              );
              break;
            }
            if (page === 0) {
              total = data.totalCount;
              progRef.current.listTotal += total;
            }
            const jobs: Array<ReturnType<typeof pixelJob>> = [];
            for (const item of data.offers) {
              const key = `${accountId}:${item.id}`;
              const o: ScanOffer = {
                key,
                accountId,
                accountLabel: labelOf(accountId),
                offerId: item.id,
                title: item.name,
                thumbUrl: item.thumbnail ?? null,
                categoryId: item.categoryId ?? null,
                ...(item.excluded ? { excluded: item.excluded } : {}),
              };
              map.set(key, o);
              if (o.excluded) continue;
              if (!o.thumbUrl) {
                o.thumb = { bg: null };
                continue;
              }
              jobs.push(
                pixelJob(`${key}#t`, o.thumbUrl, (w) => {
                  o.thumb = w.ok ? { bg: w.bg, whiteShare: w.whiteShare } : { bg: null };
                }),
              );
            }
            sieves.push(analyzePixels(jobs, signal));
            offset += data.offers.length;
            progRef.current.listed += data.offers.length;
            scheduleRender();
            if (data.offers.length === 0 || offset >= total) break;
            if (page === MAX_LIST_PAGES - 1) {
              addNote(`Konto ${labelOf(accountId)} ma więcej niż ${MAX_LIST_PAGES * LIST_PAGE} aktywnych ofert — skan obejmie pierwsze ${offset}.`);
            }
          }
        }
        setPhase("pixels");
        await Promise.all(sieves);
        if (signal.aborted) return;

        // 2) galerie tylko dla ofert, które nie przeszły sita (albo wszystkich w trybie dokładnym)
        const targets = Array.from(map.values()).filter((o) => needsGallery(o, deep));
        if (targets.length > 0) {
          setPhase("galleries");
          await loadGalleries(targets, signal);
        }
      }
      if (!signal.aborted) {
        const left = Array.from(map.values()).filter((o) => needsClassification(o, deep)).length;
        toast.success(
          left > 0
            ? `Skan zakończony. ${left} ${plOffers(left)} czeka na ocenę modelem.`
            : "Skan zakończony.",
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        toast.error(err instanceof Error ? err.message : "Skan przerwany przez błąd.");
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setPhase("idle");
      setProgress({ ...progRef.current });
      setVersion((v) => v + 1);
    }
  }, [
    progRef,
    abortRef,
    accounts,
    analyzePixels,
    chosenAccounts,
    deep,
    idsAccount,
    idsParsed,
    labelOf,
    loadGalleries,
    mode,
    offersRef,
    pixelJob,
    scheduleRender,
    setNotes,
    setPhase,
    setProgress,
    setVersion,
    setVisible,
  ]);

  const stop = React.useCallback(() => {
    abortRef.current?.abort();
    workerRef.current?.postMessage({ type: "cancel" });
    toast.message("Przerwano. Raport pokazuje to, co zdążyło się policzyć.");
  }, [abortRef, workerRef]);

  // ---- Raport ----------------------------------------------------------------
  const report = React.useMemo(() => {
    void version; // dane siedzą w referencji — `version` mówi, że się zmieniły
    const rows: Array<{ o: ScanOffer; bucket: ReportBucket; decision: OfferDecision | null }> = [];
    const counts = new Map<ReportBucket, number>();
    offersRef.current.forEach((o) => {
      const r = offerBucket(o);
      rows.push({ o, ...r });
      counts.set(r.bucket, (counts.get(r.bucket) ?? 0) + 1);
    });
    const order = new Map(BUCKET_ORDER.map((b, i) => [b, i]));
    rows.sort(
      (a, b) =>
        (order.get(a.bucket) ?? 99) - (order.get(b.bucket) ?? 99) ||
        a.o.accountLabel.localeCompare(b.o.accountLabel) ||
        a.o.offerId.localeCompare(b.o.offerId),
    );
    const toClassify = rows.filter((r) => needsClassification(r.o, deep));
    return { rows, counts, toClassify };
  }, [version, offersRef, deep]);

  const filteredRows = React.useMemo(() => {
    if (filter === "ALL") return report.rows;
    if (filter === "PROBLEMS") return report.rows.filter((r) => PROBLEM_BUCKETS.includes(r.bucket));
    return report.rows.filter((r) => r.bucket === filter);
  }, [report, filter]);

  const count = (b: ReportBucket) => report.counts.get(b) ?? 0;
  const total = report.rows.length;
  const toClassifyImages = report.toClassify.map((r) => r.o.gallery?.images.length ?? 0);
  const fullEstimate = estimateClassifyCostUsd(toClassifyImages, model);

  // ---- Ocena modelem ---------------------------------------------------------
  const runClassify = React.useCallback(
    async (limit: number) => {
      const targets = report.toClassify.slice(0, limit).map((r) => r.o);
      if (targets.length === 0) return;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const { signal } = ctrl;
      setPhase("classify");
      progRef.current.classifyDone = 0;
      progRef.current.classifyTotal = targets.length;
      scheduleRender();

      /** Paczki jednej fali: po koncie (trasa przyjmuje jedno konto), po CLASSIFY_BATCH ofert. */
      const batchesOf = (wave: ScanOffer[]): ScanOffer[][] => {
        const out: ScanOffer[][] = [];
        const byAccount = new Map<string, ScanOffer[]>();
        for (const o of wave) {
          const list = byAccount.get(o.accountId) ?? [];
          list.push(o);
          byAccount.set(o.accountId, list);
        }
        byAccount.forEach((list) => {
          for (let i = 0; i < list.length; i += CLASSIFY_BATCH) out.push(list.slice(i, i + CLASSIFY_BATCH));
        });
        return out;
      };
      // Kopie (to samo zdjęcie i tytuł) w kolejnych falach — trafią w cache zamiast płacić drugi raz.
      const waves = planClassifyWaves(targets);
      let batches: ScanOffer[][] = [];

      let spent = 0;
      let failedOffers = 0;
      const repixel: Array<ReturnType<typeof pixelJob>> = [];
      let cursor = 0;
      const runner = async () => {
        while (cursor < batches.length && !signal.aborted) {
          const batch = batches[cursor++];
          try {
            const res = await fetch("/api/thumbnails/classify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                accountId: batch[0].accountId,
                model,
                offers: batch.map((o) => ({
                  offerId: o.offerId,
                  hashes: Object.fromEntries(
                    (o.gallery?.images ?? []).filter((i) => i.phash).map((i) => [i.url, i.phash as string]),
                  ),
                })),
              }),
              signal,
            });
            if (!res.ok) throw new Error(await readError(res));
            const data = (await res.json()) as ThumbnailClassifyResponse;
            spent += data.costUsd;
            setSpentUsd((v) => v + data.costUsd);
            const byId = new Map(data.results.map((r) => [r.offerId, r]));
            for (const o of batch) {
              const r = byId.get(o.offerId);
              if (!r || !o.gallery) continue;
              if (r.excluded) {
                o.excluded = r.excluded;
                continue;
              }
              if (!r.ok) {
                if (!r.notAttempted) failedOffers++;
                o.error = r.error;
                continue;
              }
              o.error = undefined;
              o.costUsd = (o.costUsd ?? 0) + (r.costUsd ?? 0);
              const server = r.images ?? [];
              const same =
                server.length === o.gallery.images.length &&
                server.every((s, i) => s.url === o.gallery?.images[i].url);
              if (!same) {
                // Oferta zmieniła się od skanu — bierzemy listę z serwera, piksele liczymy od nowa.
                const old = new Map(o.gallery.images.map((i) => [i.url, i]));
                o.gallery.images = server.map((s) => old.get(s.url) ?? { url: s.url });
                o.gallery.images.forEach((img, i) => {
                  if (img.bg === undefined) {
                    repixel.push(
                      pixelJob(`${o.key}#r${i}`, img.url, (w) => {
                        img.bg = w.ok ? w.bg : null;
                        img.whiteShare = w.ok ? w.whiteShare : undefined;
                      }),
                    );
                  }
                });
              }
              server.forEach((s, i) => {
                const img = o.gallery?.images[i];
                if (!img) return;
                img.code = s.code;
                img.aiError = s.error;
              });
              o.classified = true;
            }
          } catch (err) {
            if ((err as Error)?.name === "AbortError") return;
            failedOffers += batch.length;
            for (const o of batch) o.error = err instanceof Error ? err.message : "Błąd oceny modelem.";
          } finally {
            progRef.current.classifyDone += batch.length;
            scheduleRender();
          }
        }
      };
      try {
        for (const wave of waves) {
          if (signal.aborted) break;
          batches = batchesOf(wave);
          cursor = 0;
          await Promise.all(Array.from({ length: Math.min(CLASSIFY_PARALLEL, batches.length) }, runner));
        }
        if (repixel.length > 0 && !signal.aborted) await analyzePixels(repixel, signal);
        if (failedOffers > 0) {
          toast.warning(`Ocena zakończona. Koszt: ${fmtUsd(spent)}. Nie udało się ocenić ${failedOffers} ${plOffers(failedOffers)} — można ponowić.`);
        } else if (!signal.aborted) {
          toast.success(`Ocena zakończona. Koszt: ${fmtUsd(spent)}.`);
        }
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setPhase("idle");
        setProgress({ ...progRef.current });
        setVersion((v) => v + 1);
      }
    },
    [abortRef, analyzePixels, model, pixelJob, progRef, report, scheduleRender, setPhase, setProgress, setSpentUsd, setVersion],
  );

  const requestClassify = () => {
    const n = report.toClassify.length;
    if (n === 0) return;
    if (n < COST_CONFIRM_MIN_OFFERS) {
      void runClassify(n);
      return;
    }
    setCostLimit(String(n));
    setCostOpen(true);
  };
  const limitNumber = Math.max(0, Math.min(report.toClassify.length, Math.floor(Number(costLimit) || 0)));
  const limitedEstimate = estimateClassifyCostUsd(toClassifyImages.slice(0, limitNumber), model);

  const handlePasteIds = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const parsed = extractIdsFromPastedText(e.clipboardData.getData("text"));
    if (parsed.ids.length === 0) return;
    e.preventDefault();
    setIdsText((prev) => [prev.trim(), ...parsed.ids].filter(Boolean).join("\n"));
  };

  const hasScan = total > 0;
  const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);

  return (
    <div className="space-y-7">
      <SectionHeader
        ordinal="08"
        overline="Zdjęcie główne"
        title="Poprawa miniatur"
        description={
          <>
            Szuka ofert, których pierwsze zdjęcie łamie zasady Allegro (tło inne niż białe, sam efekt
            zamiast produktu, napisy), na wszystkich zalogowanych kontach.{" "}
            <strong className="text-foreground">Etap 1: tylko wykrywanie</strong> — nic nie jest
            zmieniane w Allegro.
          </>
        }
      />

      {/* ---------------- Zakres ---------------- */}
      <Card>
        <CardHeader>
          <PanelHeader
            step="1"
            title="Skan"
            description={
              <>
                Najpierw darmowe sito: piksele miniatury z listy ofert. Pełną galerię pobieramy tylko
                dla ofert, które sito odrzuci. Model (płatny) dostaje wyłącznie to, czego piksele nie
                rozstrzygną — dopiero po Twoim potwierdzeniu kosztu.
              </>
            }
          />
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Zakres skanu">
            <Button
              type="button"
              variant={mode === "accounts" ? "default" : "outline"}
              onClick={() => setMode("accounts")}
              disabled={busy}
              aria-pressed={mode === "accounts"}
            >
              Całe konta (aktywne oferty)
            </Button>
            <Button
              type="button"
              variant={mode === "ids" ? "default" : "outline"}
              onClick={() => setMode("ids")}
              disabled={busy}
              aria-pressed={mode === "ids"}
            >
              Wybrane oferty (ID)
            </Button>
          </div>

          {mode === "accounts" ? (
            <SubPanel title="Konta do sprawdzenia">
              {accounts.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Brak zalogowanych kont Allegro — dodaj konto w szynie po lewej.
                </p>
              ) : (
                <div className="flex flex-wrap gap-x-6 gap-y-3">
                  {accounts.map((a) => {
                    const checked = chosenAccounts.includes(a.id);
                    return (
                      <label key={a.id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={checked}
                          disabled={busy}
                          onCheckedChange={(v) => {
                            const set = new Set(chosenAccounts);
                            if (v === true) set.add(a.id);
                            else set.delete(a.id);
                            setChosen(Array.from(set));
                          }}
                        />
                        {a.label}
                      </label>
                    );
                  })}
                </div>
              )}
            </SubPanel>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Label htmlFor="thumb-account">Konto:</Label>
                <div className="w-60">
                  <Select
                    value={idsAccount ?? accounts[0]?.id}
                    onValueChange={(v) => setIdsAccount(v)}
                    disabled={busy}
                  >
                    <SelectTrigger id="thumb-account">
                      <SelectValue placeholder="Wybierz konto" />
                    </SelectTrigger>
                    <SelectContent>
                      {accounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Textarea
                value={idsText}
                onChange={(e) => setIdsText(e.target.value)}
                onPaste={handlePasteIds}
                placeholder="ID ofert, każde w nowej linii (np. 18982111806) — albo wklej kolumnę z Excela."
                className="min-h-[110px] font-mono text-sm"
                disabled={busy}
              />
              <p className="text-xs text-muted-foreground">
                {idsParsed.length} {plOffers(idsParsed.length)}
              </p>
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox checked={deep} onCheckedChange={(v) => setDeep(v === true)} disabled={busy} className="mt-0.5" />
            <span>
              Tryb dokładny — oceniaj modelem także oferty z miniaturą na białym tle.
              <span className="block text-xs text-muted-foreground">
                Piksele widzą tylko tło. Sam efekt (np. rozmaz szminki) albo napis na białym tle wykryje
                dopiero model — ale wtedy ocena obejmie każdą ofertę, więc koszt rośnie wielokrotnie.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={() => void runScan()}
              disabled={
                busy ||
                (mode === "accounts" ? chosenAccounts.length === 0 : idsParsed.length === 0 || accounts.length === 0)
              }
            >
              {busy && phase !== "classify" ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <ScanSearch className="mr-1.5 h-4 w-4" />
              )}
              Skanuj (bez kosztów)
            </Button>
            {busy && (
              <Button variant="destructive" onClick={stop}>
                <X className="mr-1.5 h-4 w-4" />
                Przerwij
              </Button>
            )}
          </div>

          {(busy || progress.listTotal > 0) && (
            <div className="space-y-2 text-xs text-muted-foreground" aria-live="polite">
              <ProgressRow label="Lista ofert" done={progress.listed} total={progress.listTotal} pct={pct(progress.listed, progress.listTotal)} />
              <ProgressRow label="Zdjęcia (piksele)" done={progress.pixelsDone} total={progress.pixelsTotal} pct={pct(progress.pixelsDone, progress.pixelsTotal)} />
              {progress.galleriesTotal > 0 && (
                <ProgressRow label="Galerie" done={progress.galleriesDone} total={progress.galleriesTotal} pct={pct(progress.galleriesDone, progress.galleriesTotal)} />
              )}
              {progress.classifyTotal > 0 && (
                <ProgressRow label="Ocena modelem" done={progress.classifyDone} total={progress.classifyTotal} pct={pct(progress.classifyDone, progress.classifyTotal)} />
              )}
            </div>
          )}

          {notes.length > 0 && (
            <div className="space-y-1 rounded-[10px] border border-warning/40 bg-warning/10 p-3 text-xs text-warning-ink">
              {notes.map((n, i) => (
                <p key={i}>
                  <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" />
                  {n}
                </p>
              ))}
            </div>
          )}

          <p className="text-[11.5px] text-muted-foreground">
            <Info className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
            Zasady: tło miniaturki RGB 255 (Uroda bez wyjątków), bez napisów, logo, ramek i znaków
            wodnych; w Erotyce sam produkt w jednym ujęciu, bez ludzi. Sprawdzone u źródła{" "}
            {RULES_VERIFIED_AT}. Oferty NIVEA są pomijane (stały zakaz).
          </p>
        </CardContent>
      </Card>

      {/* ---------------- Podsumowanie ---------------- */}
      {hasScan && (
        <Card>
          <CardHeader>
            <PanelHeader
              step="2"
              title="Podsumowanie"
              description={`${total} ${plOffers(total)} w skanie.${spentUsd > 0 ? ` Koszt modelu w tej sesji: ${fmtUsd(spentUsd)}.` : ""}`}
              actions={
                <>
                  <Button variant="outline" size="sm" onClick={() => exportThumbnailsToCsv(report.rows.map((r) => r.o))}>
                    <Download className="mr-1.5 h-4 w-4" />
                    CSV
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void exportThumbnailsToXlsx(report.rows.map((r) => r.o))}>
                    <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                    XLSX
                  </Button>
                </>
              }
            />
          </CardHeader>
          <CardContent className="space-y-5">
            <StatGrid>
              <Stat label="OK" value={count("OK")} tone="success" hint="miniatura na białym tle" />
              <Stat label="Zła kolejność" value={count("ZLA_KOLEJNOSC")} tone="warning" hint="dobry packshot dalej w galerii" />
              <Stat label="Do obróbki" value={count("DO_OBROBKI")} tone="warning" hint="packshot z tłem do wymiany" />
              <Stat label="Brak packshotu" value={count("BRAK_PACKSHOTU")} hint="etap 2: katalog Allegro" />
              <Stat label="Do oceny modelem" value={count("DO_KLASYFIKACJI")} hint="piksele nie rozstrzygają" />
              <Stat
                label="Nie sprawdzono"
                value={count("NIE_SPRAWDZONO") + count("BLAD") + count("W_TOKU")}
                hint="błąd odczytu albo skan przerwany"
              />
              <Stat label="Pominięte" value={count("POMINIETE") + count("KATALOG")} hint="NIVEA i oferty na zdjęciach z karty produktu" />
            </StatGrid>

            {report.toClassify.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-[12px] border border-champagne/35 bg-champagne/8 p-4">
                <Sparkles className="h-4 w-4 text-champagne-ink" aria-hidden />
                <p className="min-w-0 flex-1 text-sm">
                  <strong>{report.toClassify.length}</strong> {plOffers(report.toClassify.length)} (
                  {toClassifyImages.reduce((a, b) => a + b, 0)} zdjęć) czeka na ocenę modelem. Szacunek:{" "}
                  <strong>{fmtUsd(fullEstimate)}</strong> — mniej, jeśli zdjęcia są już w cache.
                </p>
                <Button onClick={requestClassify} disabled={busy}>
                  {phase === "classify" ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 h-4 w-4" />
                  )}
                  Oceń modelem…
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Raport ---------------- */}
      {hasScan && (
        <Card>
          <CardHeader>
            <PanelHeader
              step="3"
              title="Raport"
              description="Obecna miniatura → zdjęcie-kandydat na pierwsze miejsce. Ścieżki naprawy (zmiana kolejności, wymiana tła, katalog) to kolejne etapy."
            />
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2" aria-label="Filtr raportu">
              <FilterChip active={filter === "PROBLEMS"} onClick={() => { setFilter("PROBLEMS"); setVisible(REPORT_PAGE); }}>
                Do zajęcia się ({PROBLEM_BUCKETS.reduce((a, b) => a + count(b), 0)})
              </FilterChip>
              {BUCKET_ORDER.filter((b) => count(b) > 0).map((b) => (
                <FilterChip key={b} active={filter === b} onClick={() => { setFilter(b); setVisible(REPORT_PAGE); }}>
                  {BUCKET_LABEL[b]} ({count(b)})
                </FilterChip>
              ))}
              <FilterChip active={filter === "ALL"} onClick={() => { setFilter("ALL"); setVisible(REPORT_PAGE); }}>
                Wszystkie ({total})
              </FilterChip>
            </div>

            {filteredRows.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Brak ofert w tej kategorii.</p>
            ) : (
              <div className="space-y-3">
                {filteredRows.slice(0, visible).map((r) => (
                  <OfferCard
                    key={r.o.key}
                    o={r.o}
                    bucket={r.bucket}
                    decision={r.decision}
                    stamp={`${version}`}
                  />
                ))}
              </div>
            )}

            {filteredRows.length > visible && (
              <div className="flex justify-center">
                <Button variant="outline" onClick={() => setVisible((v) => v + REPORT_PAGE)}>
                  Pokaż kolejne {Math.min(REPORT_PAGE, filteredRows.length - visible)} z {filteredRows.length - visible}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Dialog kosztu ---------------- */}
      <Dialog open={costOpen} onOpenChange={setCostOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ocena galerii modelem — to kosztuje</DialogTitle>
            <DialogDescription>
              Jedno wywołanie na ofertę, zdjęcia w rozmiarze 512 px. Zdjęcia już ocenione (także na innych
              kontach — rozpoznajemy je po treści) nie są wysyłane ponownie.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="thumb-model">Model</Label>
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger id="thumb-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CLASSIFY_MODELS.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{MODEL_NOTE[model] ?? ""}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="thumb-limit">Oceń maksymalnie (ofert)</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="thumb-limit"
                  inputMode="numeric"
                  value={costLimit}
                  onChange={(e) => setCostLimit(e.target.value.replace(/\D/g, ""))}
                  className="w-28"
                />
                {[25, 100, 250].filter((n) => n < report.toClassify.length).map((n) => (
                  <Button key={n} type="button" variant="outline" size="sm" onClick={() => setCostLimit(String(n))}>
                    {n}
                  </Button>
                ))}
                <Button type="button" variant="outline" size="sm" onClick={() => setCostLimit(String(report.toClassify.length))}>
                  wszystkie ({report.toClassify.length})
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Pozostałe oferty zostają w raporcie jako „do oceny modelem” — ocenisz je później.
              </p>
            </div>
            <div className="rounded-[10px] border border-hairline/70 p-3 text-sm">
              {limitNumber} {plOffers(limitNumber)},{" "}
              {toClassifyImages.slice(0, limitNumber).reduce((a, b) => a + b, 0)} zdjęć — szacunek{" "}
              <strong>{fmtUsd(limitedEstimate)}</strong> (górna granica, bez trafień w cache).
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCostOpen(false)}>
              Anuluj
            </Button>
            <Button
              disabled={limitNumber === 0}
              onClick={() => {
                setCostOpen(false);
                void runClassify(limitNumber);
              }}
            >
              <Sparkles className="mr-1.5 h-4 w-4" />
              Oceń {limitNumber} {plOffers(limitNumber)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProgressRow({ label, done, total, pct }: { label: string; done: number; total: number; pct: number }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-36 shrink-0">{label}</span>
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-28 shrink-0 text-right font-mono">
        {done}/{total}
      </span>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button type="button" size="sm" variant={active ? "default" : "outline"} onClick={onClick} aria-pressed={active}>
      {children}
    </Button>
  );
}

function Thumb({ url, alt, size, highlight }: { url: string | null; alt: string; size: number; highlight?: boolean }) {
  const [failed, setFailed] = React.useState(false);
  const src = url ? (failed ? url : allegroThumbnailUrl(url) ?? url) : null;
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-white ${
        highlight ? "ring-2 ring-champagne" : "ring-1 ring-hairline/70"
      }`}
      style={{ width: size, height: size }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={alt}
          loading="lazy"
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-[10px] text-neutral-500">brak</span>
      )}
    </div>
  );
}

const OfferCard = React.memo(
  function OfferCard({
    o,
    bucket,
    decision,
  }: {
    o: ScanOffer;
    bucket: ReportBucket;
    decision: OfferDecision | null;
    stamp: string;
  }) {
    const images = o.gallery?.images ?? [];
    const cand = decision?.candidateIndex ?? null;
    const thumbUrl = images[0]?.url ?? o.thumbUrl;
    return (
      <article className="inset-surface rounded-[12px] p-4">
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex items-center gap-2">
            <Thumb url={thumbUrl} alt="Obecna miniatura" size={88} />
            {cand !== null && cand > 0 && (
              <>
                <ArrowRight className="h-4 w-4 text-muted-foreground" aria-label="zamiana na" />
                <Thumb url={images[cand]?.url ?? null} alt={`Kandydat: zdjęcie ${cand + 1}`} size={88} highlight />
              </>
            )}
          </div>
          <div className="min-w-0 flex-1 basis-60 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={BUCKET_BADGE[bucket]}>{BUCKET_LABEL[bucket]}</Badge>
              {decision?.lowConfidence && <Badge variant="warning">do ręcznej oceny</Badge>}
              {decision?.candidateHasOverlay && <Badge variant="warning">napis na kandydacie</Badge>}
              {o.gallery?.erotica === true && <Badge variant="foil">Erotyka</Badge>}
              <span className="text-xs text-muted-foreground">{o.accountLabel}</span>
            </div>
            <a
              href={`https://allegro.pl/oferta/${o.offerId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm font-medium text-foreground hover:underline"
            >
              {o.title || `Oferta ${o.offerId}`}
              <ExternalLink className="ml-1 inline h-3 w-3 align-[-1px] text-muted-foreground" />
            </a>
            <p className="font-mono text-[11.5px] text-muted-foreground">{o.offerId}</p>
            {(o.excluded || o.error) && (
              <p className="text-xs text-muted-foreground">{o.excluded ?? o.error}</p>
            )}
            {decision && (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {decision.reasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {images.length > 0 && (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="Galeria oferty">
            {images.map((img, i) => {
              const ai = img.code ? parseImageCode(img.code) : null;
              return (
                <figure key={`${img.url}-${i}`} className="w-[64px] shrink-0 space-y-1">
                  <Thumb url={img.url} alt={`Zdjęcie ${i + 1}`} size={64} highlight={i === cand} />
                  <figcaption className="text-[10px] leading-tight text-muted-foreground">
                    {i + 1}. {img.bg === undefined ? "…" : img.bg === null ? "nieczyt." : BG_SHORT[img.bg]}
                    {ai && <span className="block">{IMAGE_TYPE_LABEL[ai.type]}</span>}
                    {img.code === null && <span className="block text-warning-ink">bez oceny</span>}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        )}
      </article>
    );
  },
  (prev, next) => prev.o === next.o && prev.stamp === next.stamp && prev.bucket === next.bucket,
);

