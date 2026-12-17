"use client";

/**
 * Zakładka 08 · Poprawa miniatur — ETAP 1: WYKRYWANIE (tylko odczyt)
 * i ETAP 2: PROPOZYCJE POPRAWEK z podglądem (ścieżki A/B/C), ETAP 4: publikacja
 * zaznaczonych poprawek z kolejką akceptacji (components/thumbnail-publish.tsx).
 *
 * Kolejność metod od najtańszej (zlecenie użytkownika):
 *  1. lista aktywnych ofert każdego konta (`primaryImage` = miniatura) — 0 $,
 *  2. sito pikseli miniatury w Web Workerze (wariant s80, 128 px) — 0 $,
 *  3. pełna galeria tylko dla ofert, które sito odrzuciło — 0 $ (API Allegro),
 *  4. ocena galerii modelem — PŁATNA, po dialogu kosztu, z cache po pHash.
 *
 * Etap 2 (docs/THUMBNAIL_FIX.md §11, §15):
 *  A. zła kolejność → kandydat na 1. miejsce (czysta funkcja, od razu),
 *  B. do obróbki → wymiana tła w Web Workerze (lib/thumbnail-fix-worker.ts):
 *     bez modelu, a gdy kontrola jakości odrzuci — model IS-Net (za zgodą,
 *     jednorazowe pobranie), wynik JPEG tylko w pamięci sesji,
 *  C. brak packshotu → karta produktu Allegro (darmowy odczyt) + ocena jej
 *     zdjęć modelem (płatna, ten sam dialog kosztu) → gotowe / obróbka /
 *     „wymaga zdjęcia".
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
  BadgeCheck,
  Cpu,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Info,
  Loader2,
  ScanSearch,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { EanPhotoHistory } from "@/components/ean-photo-history";
import { FixSection } from "@/components/thumbnail-fix-parts";
import { PUB_BADGE, pubLabel, useThumbnailPublish, type PubResult } from "@/components/thumbnail-publish";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { MountInSteps } from "@/components/ui/show-more";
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
import { CLASSIFY_DEFAULT_MODEL, MAX_OFFER_IMAGES, RULES_VERIFIED_AT, SCREEN_MODEL } from "@/lib/thumbnail-config";
import { fixPathFor, type FixPath } from "@/lib/thumbnail-fix-plan";
import { publishBlock } from "@/lib/thumbnail-publish";
import type { FixJob, FixWorkerOut, ProcessedImage } from "@/lib/thumbnail-fix-worker";
import type { EnginePreference } from "@/lib/thumbnail-process";
import { ORT_WASM_BYTES, SEGMENTATION_MODEL } from "@/lib/thumbnail-segmentation";
import { IMAGE_TYPE_LABEL, parseImageCode } from "@/lib/thumbnail-contract";
import type { BackgroundClass } from "@/lib/thumbnail-heuristics";
import {
  BUCKET_LABEL,
  BUCKET_ORDER,
  catalogStep,
  classifyImageCounts,
  approveFixManually,
  canApproveManually,
  estimateClassifyCostUsd,
  estimateScreenCostUsd,
  failedFix,
  fixPathOf,
  needsCatalogClassification,
  needsClassification,
  needsGallery,
  needsScreen,
  nextClassifyUrls,
  offerBucket,
  planClassifyWaves,
  processedFix,
  reorderFix,
  revokeManualApproval,
  screenFlagged,
  type ProcessedInput,
  type ReportBucket,
  type ScanCatalog,
  type ScanImage,
  type ScanOffer,
} from "@/lib/thumbnail-report";
import { STATE_LABEL, type OfferDecision } from "@/lib/thumbnail-verdict";
import type { WorkerJob, WorkerResult } from "@/lib/thumbnail-worker";
import type {
  ApiErrorBody,
  ThumbnailCatalogResponse,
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
const GALLERY_PARALLEL = 5;
const CLASSIFY_BATCH = 5;
/** 13.10: 2 → 4 (serwer ocenia oferty z paczki równolegle; koszt bez zmian). */
const CLASSIFY_PARALLEL = 4;
/** Sprawdzenie białych miniatur: jedno małe zdjęcie na ofertę — więcej paczek naraz. */
const SCREEN_PARALLEL = 6;
/** Tury oceny galerii (etapowanie): 1 — miniatura i zdjęcia z białym tłem, 2 — reszta; 3 — zapas na zmienioną ofertę. */
const CLASSIFY_STAGES = 3;
/** Karta produktu: limit trasy /api/thumbnails/catalog. */
const CATALOG_BATCH = 10;
const CATALOG_PARALLEL = 4;
/** Zadania pikseli wysyłane do wątku porcjami (patrz thumbnail-worker.ts — limit argumentów w wątku). */
const WORKER_POST_CHUNK = 1000;
/** Licznik wysłań do wątku pikseli — część unikalnego identyfikatora zadania (`analyzePixels`). */
let pixelSeq = 0;
/** Jednorazowe pobranie modelu segmentacji: plik modelu + silnik onnxruntime-web (WASM). */
const MODEL_DOWNLOAD_MB = Math.round((SEGMENTATION_MODEL.bytes + ORT_WASM_BYTES) / 1_000_000);

const ENGINE_OPTIONS: Array<{ id: EnginePreference; label: string; note: string }> = [
  {
    id: "auto",
    label: "Automatycznie (zalecane)",
    note: "Tło jednolite: najpierw bez modelu (deterministycznie, piksele produktu bez zmian). Gdy kontrola jakości odrzuci wynik (np. cień, gradient) albo tło jest niejednolite — model IS-Net.",
  },
  {
    id: "fill",
    label: "Tylko bez modelu",
    note: "Wyłącznie tła jednolite (złamana biel, szare, kolor, ciemne). Sceny i cienie trafią do ręcznej weryfikacji.",
  },
  {
    id: "model",
    label: "Tylko model IS-Net",
    note: "Model segmentacji w przeglądarce: z kartą graficzną (WebGPU) ok. 2–3 s na zdjęcie, bez niej ok. 12–15 s.",
  },
];
const REPORT_PAGE = 50;
/** Dławienie odświeżania paska postępu w trakcie skanu. */
const RENDER_THROTTLE_MS = 400;
/**
 * Przebudowa RAPORTU (kategorie, sortowanie, karty) w trakcie pracy — rzadziej niż pasek
 * postępu i tym rzadziej, im większy skan (03.12.2026: przy 20 tys. ofert jedna przebudowa
 * to ~80 ms na szybkim komputerze, kilkaset na laptopie; co 400 ms = główny wątek zajęty
 * prawie bez przerwy). Koniec każdego kroku odświeża raport od razu.
 */
const REPORT_THROTTLE_MIN_MS = 400;
const REPORT_THROTTLE_MAX_MS = 3000;
const reportThrottleMs = (offers: number) =>
  Math.min(REPORT_THROTTLE_MAX_MS, Math.max(REPORT_THROTTLE_MIN_MS, Math.round(offers / 8)));
/**
 * Wątek obróbki (model IS-Net w onnxruntime) zwalniamy po tylu ms bezczynności. Pamięć
 * WebAssembly modelu NIGDY nie maleje (ok. 1–2 GB po pierwszym zdjęciu) — trzymana przez
 * całą sesję karty dusiła laptop 16 GB. Ponowne użycie: model z pamięci przeglądarki, kilka sekund.
 */
const FIX_WORKER_IDLE_MS = 60_000;

/** Modele-sędziowie galerii do wyboru — z białej listy analizy zdjęć (pomiary w MODEL_NOTE). */
const CLASSIFY_MODELS = VISION_MODELS.filter(
  (m) =>
    m.id === "claude-sonnet-5-5" ||
    m.id === "claude-haiku-5-5" ||
    m.id === "claude-haiku-4-5-20251001" ||
    m.id === "claude-sonnet-5",
);
const MODEL_NOTE: Record<string, string> = {
  "claude-sonnet-5-5":
    "Domyślny od 03.11. Na galerii z aranżacjami (Eveline, 6 zdjęć) poprawnie rozpoznał aranżacje i packshot na bieli; Haiku 5.5 — tylko w 1 z 3 przebiegów. Ok. $0,008 za galerię 6 zdjęć (ok. 20× drożej niż Haiku 5.5).",
  "claude-haiku-5-5":
    "Najtańszy (ok. $0,0004 za galerię 6 zdjęć), ale niestabilny: nadruk na opakowaniu bierze za nałożony napis, a aranżacje za packshot — 03.11 poprawnie w 1 z 3 przebiegów na tej samej galerii. Pomiar 08.10: nakładki 35–38/43.",
  "claude-haiku-4-5-20251001":
    "Pomiar 06.10 na 43 zdjęciach: te same werdykty co Sonnet 5 (12/12), najlepiej wykrywa nałożone napisy, ok. $0,52 za 1000 zdjęć.",
  "claude-sonnet-5":
    "Dokładniej rozpoznaje, czy widać produkt z oferty (40/43 wobec 31/43), ok. 2× drożej ($1,14 za 1000 zdjęć).",
};

type Phase = "idle" | "listing" | "galleries" | "pixels" | "classify" | "fixing";

interface Progress {
  listed: number;
  listTotal: number;
  pixelsDone: number;
  pixelsTotal: number;
  galleriesDone: number;
  galleriesTotal: number;
  classifyDone: number;
  classifyTotal: number;
  fixDone: number;
  fixTotal: number;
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
  fixDone: 0,
  fixTotal: 0,
};

/** Kategorie raportu, które pokazujemy domyślnie — to, czym trzeba się zająć. */
const PROBLEM_BUCKETS: ReportBucket[] = [
  "FIX_READY",
  "FIX_REVIEW",
  "FIX_NEEDS_PHOTO",
  "FIX_NEEDS_DECISION",
  "FIX_FAILED",
  "ZLA_KOLEJNOSC",
  "DO_OBROBKI",
  "BRAK_PACKSHOTU",
  "DO_KLASYFIKACJI",
  "NIE_SPRAWDZONO",
  "BLAD",
];

const BUCKET_BADGE: Record<ReportBucket, "success" | "warning" | "destructive" | "secondary" | "foil" | "default"> = {
  FIX_READY: "success",
  FIX_REVIEW: "warning",
  FIX_NEEDS_PHOTO: "destructive",
  FIX_NEEDS_DECISION: "foil",
  FIX_FAILED: "secondary",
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

function fmtMb(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

type ProcessedMsg = Extract<FixWorkerOut, { type: "processed" }>;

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
  /**
   * Płatne funkcje (ocena zdjęć modelem Anthropic) — DOMYŚLNIE WYŁĄCZONE, w każdej nowej
   * sesji karty od nowa. Bez tego zakładka nie wyśle ani jednego zapytania do modelu;
   * po włączeniu każda ocena i tak przechodzi przez dialog kosztu.
   */
  const [paidEnabled, setPaidEnabled] = useSessionState(sk("paidEnabled"), false);
  const [phase, setPhase] = useSessionState<Phase>(sk("phase"), "idle");
  const [progress, setProgress] = useSessionState<Progress>(sk("progress"), EMPTY_PROGRESS);
  const [notes, setNotes] = useSessionState<string[]>(sk("notes"), []);
  const [version, setVersion] = useSessionState(sk("version"), 0);
  const [spentUsd, setSpentUsd] = useSessionState(sk("spent"), 0);
  // Nowy klucz (03.11): stary „model” trzymał w sesji karty Haiku jako sędziego.
  const [model, setModel] = useSessionState(sk("judgeModel"), CLASSIFY_DEFAULT_MODEL);
  const [filter, setFilter] = useSessionState<ReportBucket | "PROBLEMS" | "ALL">(sk("filter"), "PROBLEMS");
  const [visible, setVisible] = useSessionState(sk("visible"), REPORT_PAGE);
  const [costOpen, setCostOpen] = React.useState(false);
  const [costLimit, setCostLimit] = React.useState("");
  /** Co wycenia dialog kosztu: galerie ofert (etap 1) czy zdjęcia kart produktu (ścieżka C). */
  const [costMode, setCostMode] = React.useState<"gallery" | "catalog" | "screen">("gallery");
  const [fixEngine, setFixEngine] = useSessionState<EnginePreference>(sk("fixEngine"), "auto");
  /** Zgoda na pobranie modelu segmentacji (w tej sesji). */
  const [allowModel, setAllowModel] = useSessionState(sk("allowModel"), false);
  /** Model już jest w pamięci przeglądarki (Cache Storage) — `null`: nie sprawdzono. */
  const [modelCached, setModelCached] = useSessionState<boolean | null>(sk("modelCached"), null);
  const [modelProgress, setModelProgress] = useSessionState<{ loaded: number; total: number } | null>(
    sk("modelProgress"),
    null,
  );
  const [consentOpen, setConsentOpen] = React.useState(false);

  const offersRef = useSessionRef<Map<string, ScanOffer>>(sk("offers"), new Map());
  const abortRef = useSessionRef<AbortController | null>(sk("abort"), null);
  const workerRef = useSessionRef<Worker | null>(sk("worker"), null);
  const callbacksRef = useSessionRef<Map<string, (r: WorkerResult) => void>>(sk("callbacks"), new Map());
  const renderTimerRef = useSessionRef<number | null>(sk("renderTimer"), null);
  /** Liczniki postępu — w referencji; do widoku trafiają razem z dławionym odświeżeniem. */
  const progRef = useSessionRef<Progress>(sk("prog"), { ...EMPTY_PROGRESS });
  const fixWorkerRef = useSessionRef<Worker | null>(sk("fixWorker"), null);
  const fixCallbacksRef = useSessionRef<Map<string, (m: ProcessedMsg) => void>>(sk("fixCallbacks"), new Map());
  /** Podglądy obrobionych zdjęć (URL obiektów) — zwalniane przy nowym skanie. */
  const objectUrlsRef = useSessionRef<string[]>(sk("objectUrls"), []);
  /**
   * Miejsce w raporcie ofert przygotowanych przyciskiem na karcie (prośba 02.12.2026):
   * zostają tam, gdzie były, zamiast skakać na górę do „gotowych” — widok nie ucieka.
   * Klucz oferty → kategoria sprzed poprawki (porządek i filtr kategorii); zerowane przy nowym skanie.
   */
  const keepPlaceRef = useSessionRef<Map<string, ReportBucket>>(sk("keepPlace"), new Map());
  /** Odłożona przebudowa raportu (dławienie zależne od wielkości skanu). */
  const reportTimerRef = useSessionRef<number | null>(sk("reportTimer"), null);
  /** Zwolnienie wątku obróbki po bezczynności (FIX_WORKER_IDLE_MS). */
  const fixIdleTimerRef = useSessionRef<number | null>(sk("fixIdleTimer"), null);

  const busy = phase !== "idle";
  const chosenAccounts = React.useMemo(
    () => (chosen === null ? accounts.map((a) => a.id) : chosen.filter((id) => accounts.some((a) => a.id === id))),
    [chosen, accounts],
  );
  const labelOf = React.useCallback(
    (id: string) => accounts.find((a) => a.id === id)?.label ?? id,
    [accounts],
  );

  /**
   * Odświeżenie widoku — dławione, działa też po odmontowaniu zakładki. Pasek postępu co
   * RENDER_THROTTLE_MS, raport rzadziej (reportThrottleMs) — patrz komentarz przy stałych.
   */
  const scheduleRender = React.useCallback(() => {
    if (renderTimerRef.current === null) {
      renderTimerRef.current = window.setTimeout(() => {
        renderTimerRef.current = null;
        setProgress({ ...progRef.current });
      }, RENDER_THROTTLE_MS);
    }
    if (reportTimerRef.current === null) {
      reportTimerRef.current = window.setTimeout(() => {
        reportTimerRef.current = null;
        setVersion((v) => v + 1);
      }, reportThrottleMs(offersRef.current.size));
    }
  }, [offersRef, progRef, renderTimerRef, reportTimerRef, setProgress, setVersion]);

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
      // Awaria wątku NIE może udawać trwającej pracy: każde czekające zdjęcie dostaje błąd
      // („nie sprawdzono"), wątek idzie do kosza, następne zadania uruchomią nowy.
      const fail = (reason: string) => {
        console.error("[thumbnails] wątek analizy pikseli:", reason);
        if (workerRef.current === worker) workerRef.current = null;
        worker.terminate();
        const pending = Array.from(callbacksRef.current.entries());
        callbacksRef.current.clear();
        for (const [id, cb] of pending) {
          cb({ type: "result", id, ok: false, error: `Analiza pikseli przerwana (${reason}).` });
        }
        if (pending.length > 0) {
          toast.error(`Analiza pikseli przerwała się (${reason}). ${pending.length} zdjęć oznaczono jako nie sprawdzone.`);
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "błąd wątku");
      };
      worker.onmessageerror = () => fail("nieczytelna wiadomość z wątku");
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
        // 🔴 04.11: identyfikator zadania w wątku jest UNIKALNY dla każdego wysłania. Wcześniej był
        // nim klucz oferty — gdy lista Allegro oddała tę samą ofertę na dwóch stronach (offset
        // przesuwa się, gdy w trakcie skanu przybywa ofert), drugie zadanie nadpisywało oczekiwanie
        // pierwszego, wynik pierwszego nigdy nie przychodził i skan czekał bez końca
        // („Zdjęcia (piksele) 19792/19793”, galerie nie ruszały).
        const sent = jobs.map((job) => ({ job, uid: `${job.id}~${++pixelSeq}` }));
        for (const { job, uid } of sent) {
          callbacksRef.current.set(uid, (r) => {
            job.apply(r);
            progRef.current.pixelsDone++;
            scheduleRender();
            finish();
          });
        }
        signal.addEventListener("abort", () => {
          for (const { uid } of sent) callbacksRef.current.delete(uid);
          resolve();
        });
        progRef.current.pixelsTotal += jobs.length;
        scheduleRender();
        // Porcjami — jedna wiadomość z dziesiątkami tysięcy zadań wywracała wątek (thumbnail-worker.ts).
        for (let i = 0; i < sent.length; i += WORKER_POST_CHUNK) {
          getWorker().postMessage({
            type: "jobs",
            jobs: sent.slice(i, i + WORKER_POST_CHUNK).map(({ job, uid }) => ({ id: uid, url: job.url })),
          });
        }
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
    keepPlaceRef.current = new Map();
    objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    objectUrlsRef.current = [];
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
          /** Ta sama oferta na dwóch stronach listy (offset przesuwa się, gdy w trakcie skanu przybywa ofert). */
          let repeated = 0;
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
              if (map.has(key)) {
                repeated++;
                continue;
              }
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
                  o.thumb = w.ok ? { bg: w.bg, whiteShare: w.whiteShare, phash: w.phash } : { bg: null };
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
          if (repeated > 0) {
            addNote(
              `Konto ${labelOf(accountId)}: lista ofert zmieniała się w trakcie skanu — ${repeated} ${plOffers(repeated)} przyszło dwa razy (policzone raz), więc tyle samo mogło się nie pojawić. Nowe oferty sprawdzi kolejny skan.`,
            );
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
    keepPlaceRef,
    labelOf,
    loadGalleries,
    mode,
    objectUrlsRef,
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
    fixWorkerRef.current?.postMessage({ type: "cancel" });
    toast.message("Przerwano. Raport pokazuje to, co zdążyło się policzyć.");
  }, [abortRef, fixWorkerRef, workerRef]);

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
    // Klucze sortowania liczone RAZ na ofertę (03.12.2026): wcześniej każde porównanie szukało
    // kategorii w dwóch mapach i wołało localeCompare — przy 20 tys. ofert ~4/5 czasu przebudowy.
    // Kolejność ta sama: kategoria → konto (localeCompare, raz na etykietę) → ID (same cyfry,
    // więc porównanie znaków = localeCompare).
    const order = new Map(BUCKET_ORDER.map((b, i) => [b, i]));
    const labelRank = new Map(
      Array.from(new Set(rows.map((r) => r.o.accountLabel)))
        .sort((a, b) => a.localeCompare(b))
        .map((l, i) => [l, i]),
    );
    const keep = keepPlaceRef.current;
    const keyed = rows.map((r) => ({
      r,
      place: order.get(keep.get(r.o.key) ?? r.bucket) ?? 99,
      label: labelRank.get(r.o.accountLabel) ?? 0,
      id: r.o.offerId,
    }));
    keyed.sort((a, b) => a.place - b.place || a.label - b.label || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (let i = 0; i < keyed.length; i++) rows[i] = keyed[i].r;
    const toClassify = rows.filter((r) => needsClassification(r.o, deep));
    /** Białe miniatury do taniego sprawdzenia treści (sama miniatura, SCREEN_MODEL). */
    const toScreen = rows.filter((r) => needsScreen(r.o, deep)).map((r) => r.o);
    /**
     * Ile z nich doszło WYŁĄCZNIE przez „Tryb dokładny” (miniatura na białym
     * tle, piksele by ich nie skierowały) — pakiet P3c: użytkownik nie wiedział,
     * skąd tysiące ofert w szacunku.
     */
    const viaDeep = deep ? toClassify.filter((r) => !needsClassification(r.o, false)).length : 0;
    // Etap 2: oferty z werdyktem A/B/C, dla których nie ma jeszcze poprawki.
    const fixTargets: ScanOffer[] = [];
    const fixByPath: Record<FixPath, number> = { A: 0, B: 0, C: 0 };
    const failedFixes: ScanOffer[] = [];
    /** Do ręcznej weryfikacji po obróbce BEZ modelu — po włączeniu modelu warto ponowić. */
    const reviewWithoutModel: ScanOffer[] = [];
    const catalogToClassify: ScanOffer[] = [];
    for (const r of rows) {
      if (r.o.fix) {
        if (r.o.fix.status === "FAILED") failedFixes.push(r.o);
        if (r.o.fix.status === "REVIEW" && r.o.fix.processed && !r.o.fix.processed.tried.includes("model")) {
          reviewWithoutModel.push(r.o);
        }
        if (needsCatalogClassification(r.o)) catalogToClassify.push(r.o);
        continue;
      }
      const path = r.decision && !r.o.excluded && r.o.gallery && !r.o.gallery.usesCatalogImages ? fixPathFor(r.decision.state) : null;
      if (path) {
        fixTargets.push(r.o);
        fixByPath[path]++;
      }
    }
    return { rows, counts, toClassify, toScreen, viaDeep, fixTargets, fixByPath, failedFixes, reviewWithoutModel, catalogToClassify };
  }, [version, offersRef, keepPlaceRef, deep]);

  const filteredRows = React.useMemo(() => {
    if (filter === "ALL") return report.rows;
    if (filter === "PROBLEMS") return report.rows.filter((r) => PROBLEM_BUCKETS.includes(r.bucket));
    // Oferta przygotowana z karty nie znika z filtra kategorii, w której ją kliknięto.
    return report.rows.filter((r) => r.bucket === filter || keepPlaceRef.current.get(r.o.key) === filter);
  }, [report, filter, keepPlaceRef]);

  // ---- Etap 4: publikacja (kolejka akceptacji) ----------------------------
  const allOffers = React.useMemo(() => report.rows.map((r) => r.o), [report]);
  const pub = useThumbnailPublish(allOffers, busy);
  /** Czy trwa publikacja — obróbka nie zwalnia wtedy starych adresów podglądu (może je właśnie wgrywać). */
  const publishingRef = React.useRef(false);
  publishingRef.current = pub.publishing;
  /** Licznik zadań obróbki — ten sam identyfikator dwóch zadań gubił odpowiedź pierwszego (audyt 07.12, M13). */
  const fixJobSeqRef = React.useRef(0);
  const hasFixes = report.rows.some((r) => r.o.fix);
  /** Status publikacji oferty do eksportu (pakiet P3c). */
  const pubInfo = React.useCallback(
    (o: ScanOffer) => {
      const r = pub.results[o.key];
      return r ? { status: pubLabel(r), message: r.message } : undefined;
    },
    [pub.results],
  );

  const count = (b: ReportBucket) => report.counts.get(b) ?? 0;
  const total = report.rows.length;
  /** Zdjęcia do oceny: pierwsza tura (dolna granica) i wszystkie nieocenione (górna). */
  // Raz na przebudowę raportu, nie przy każdym renderze (zaznaczenie, filtr, dialog).
  const { toClassifyImages, toClassifyFirst } = React.useMemo(() => {
    const counts = report.toClassify.map((r) => classifyImageCounts(r.o));
    return { toClassifyImages: counts.map((c) => c.all), toClassifyFirst: counts.map((c) => c.first) };
  }, [report]);

  // ---- Ocena modelem ---------------------------------------------------------
  const runClassify = React.useCallback(
    async (limit: number) => {
      if (!paidEnabled) return; // przełącznik płatnych funkcji — druga zapora obok ukrytych przycisków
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
      let batches: ScanOffer[][] = [];
      /** Adresy wysyłane w bieżącej turze (etapowanie — nextClassifyUrls). */
      const stageUrls = new Map<ScanOffer, string[]>();

      let spent = 0;
      let failedOffers = 0;
      /** Oferty z nieudaną oceną w TYM przebiegu — bez automatycznej powtórki w kolejnej turze (M4). */
      const failedInRun = new Set<ScanOffer>();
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
                  ...(stageUrls.has(o) ? { only: stageUrls.get(o) } : {}),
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
              let imageFailed = false;
              server.forEach((s, i) => {
                const img = o.gallery?.images[i];
                if (!img || s.source === "skipped") return; // nie oceniano w tej turze — to nie awaria
                if (s.code === null) {
                  // M4 (audyt 07.12): awaria to nie ocena — zdjęcie zostaje „do oceny” z powodem,
                  // oferta nie jest „oceniona” i można ją ponowić bez nowego skanu.
                  img.code = undefined;
                  img.aiError = s.error ?? "model nie zwrócił oceny";
                  imageFailed = true;
                  return;
                }
                img.code = s.code;
                img.aiError = undefined;
              });
              if (imageFailed) {
                failedOffers++;
                failedInRun.add(o);
                continue;
              }
              // Ostatecznie ocenione dopiero, gdy kolejna tura nie jest potrzebna.
              if (nextClassifyUrls(o) === null) o.classified = true;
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
        // Tury: najpierw miniatura i zdjęcia z białym tłem, reszta galerii tylko tam, gdzie
        // to coś zmieni (nextClassifyUrls). Pułap tur chroni przed pętlą, gdy oferta zmieniła się w Allegro.
        let round = targets;
        for (let stage = 0; stage < CLASSIFY_STAGES && round.length > 0 && !signal.aborted; stage++) {
          stageUrls.clear();
          for (const o of round) {
            const urls = nextClassifyUrls(o);
            if (urls) stageUrls.set(o, urls);
          }
          round = round.filter((o) => stageUrls.has(o));
          if (stage > 0) {
            progRef.current.classifyTotal += round.length;
            scheduleRender();
          }
          // Kopie (to samo zdjęcie i tytuł) w kolejnych falach — trafią w cache zamiast płacić drugi raz.
          for (const wave of planClassifyWaves(round)) {
            if (signal.aborted) break;
            batches = batchesOf(wave);
            cursor = 0;
            await Promise.all(Array.from({ length: Math.min(CLASSIFY_PARALLEL, batches.length) }, runner));
          }
          round = round.filter((o) => !o.error && !o.excluded && !o.classified && !failedInRun.has(o));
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
    [abortRef, analyzePixels, model, paidEnabled, pixelJob, progRef, report, scheduleRender, setPhase, setProgress, setSpentUsd, setVersion],
  );

  /**
   * Tanie sprawdzenie treści BIAŁYCH miniatur (03.11, wariant A): sama miniatura,
   * model SCREEN_MODEL. Piksele widzą tylko brzeg — aranżacja, próbka albo napis na
   * bieli przechodziły jako „OK”. Zastrzeżenie → od razu pobieramy galerię (darmowe),
   * a oferta czeka na ocenę modelem-sędzią (osobny dialog kosztu).
   */
  const runScreen = React.useCallback(
    async (limit: number) => {
      if (!paidEnabled) return; // przełącznik płatnych funkcji
      const targets = report.toScreen.slice(0, limit);
      if (targets.length === 0) return;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const { signal } = ctrl;
      setPhase("classify");
      progRef.current.classifyDone = 0;
      progRef.current.classifyTotal = targets.length;
      scheduleRender();
      let spent = 0;
      let failed = 0;
      try {
        const thumbOf = (o: ScanOffer): ScanImage[] =>
          o.thumbUrl ? [{ url: o.thumbUrl, phash: o.gallery?.images[0]?.phash ?? o.thumb?.phash ?? null }] : [];
        for (const wave of planClassifyWaves(targets, thumbOf)) {
          if (signal.aborted) break;
          const batches: ScanOffer[][] = [];
          const byAccount = new Map<string, ScanOffer[]>();
          for (const o of wave) byAccount.set(o.accountId, [...(byAccount.get(o.accountId) ?? []), o]);
          byAccount.forEach((list) => {
            for (let i = 0; i < list.length; i += CLASSIFY_BATCH) batches.push(list.slice(i, i + CLASSIFY_BATCH));
          });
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
                    model: SCREEN_MODEL,
                    offers: batch.map((o) => {
                      const [t] = thumbOf(o);
                      return { offerId: o.offerId, source: "thumb", hashes: t?.phash ? { [t.url]: t.phash } : {} };
                    }),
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
                  if (!r || r.notAttempted) continue; // nie podjęto próby — zostaje do sprawdzenia
                  if (r.excluded) {
                    o.excluded = r.excluded;
                    continue;
                  }
                  const img = r.ok ? r.images?.[0] : undefined;
                  if (!img || img.code === null) failed++;
                  o.screen = {
                    code: img?.code ?? null,
                    error: img?.error ?? r.error,
                    erotica: r.erotica ?? null,
                  };
                  o.costUsd = (o.costUsd ?? 0) + (r.costUsd ?? 0);
                }
              } catch (err) {
                if ((err as Error)?.name === "AbortError") return;
                failed += batch.length;
                const message = err instanceof Error ? err.message : "Błąd sprawdzenia miniatury.";
                for (const o of batch) o.screen = { code: null, error: message };
              } finally {
                progRef.current.classifyDone += batch.length;
                scheduleRender();
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(SCREEN_PARALLEL, batches.length) }, runner));
        }
        // Zastrzeżenia (także z przerwanego wcześniej sprawdzania) → galeria, darmowa.
        // W trybie „Wybrane oferty” galeria już jest — wtedy nic nie pobieramy.
        const flagged = targets.filter((o) => screenFlagged(o));
        const galleryTargets = Array.from(offersRef.current.values()).filter((o) => needsGallery(o, deep));
        if (galleryTargets.length > 0 && !signal.aborted) {
          setPhase("galleries");
          await loadGalleries(galleryTargets, signal);
        }
        if (!signal.aborted) {
          const msg =
            flagged.length > 0
              ? `Sprawdzono miniatury. Koszt: ${fmtUsd(spent)}. Zastrzeżenia: ${flagged.length} ${plOffers(flagged.length)} — czekają na ocenę galerii modelem.`
              : `Sprawdzono miniatury. Koszt: ${fmtUsd(spent)}. Bez zastrzeżeń.`;
          if (failed > 0) toast.warning(`${msg} Nie udało się sprawdzić ${failed} — można ponowić.`);
          else toast.success(msg);
        }
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setPhase("idle");
        setProgress({ ...progRef.current });
        setVersion((v) => v + 1);
      }
    },
    [abortRef, deep, loadGalleries, offersRef, paidEnabled, progRef, report, scheduleRender, setPhase, setProgress, setSpentUsd, setVersion],
  );

  const requestScreen = () => {
    const n = report.toScreen.length;
    if (n === 0 || !paidEnabled) return;
    setCostMode("screen");
    setCostLimit(String(n));
    setCostOpen(true);
  };

  // Każda płatna ocena — także jednej oferty — przechodzi przez dialog kosztu (bez wyjątku „poniżej 5”).
  const requestClassify = () => {
    const n = report.toClassify.length;
    if (n === 0 || !paidEnabled) return;
    setCostMode("gallery");
    setCostLimit(String(n));
    setCostOpen(true);
  };
  const catalogImagesCount = report.catalogToClassify.map((o) => o.fix?.catalog?.images.length ?? 0);
  const costCount =
    costMode === "catalog"
      ? report.catalogToClassify.length
      : costMode === "screen"
        ? report.toScreen.length
        : report.toClassify.length;
  const costImages =
    costMode === "catalog"
      ? catalogImagesCount
      : costMode === "screen"
        ? report.toScreen.map(() => 1)
        : toClassifyImages;
  const limitNumber = Math.max(0, Math.min(costCount, Math.floor(Number(costLimit) || 0)));
  /**
   * Górna granica: wszystkie nieocenione zdjęcia + drugi narzut oferty (tura 2).
   * Dolna: sama tura 1 (miniatura + zdjęcia z białym tłem).
   */
  const estimateRange = (first: number[], all: number[]) => {
    const low = estimateClassifyCostUsd(first, model);
    const high =
      estimateClassifyCostUsd(all, model) +
      estimateClassifyCostUsd(all.filter((n, i) => n > first[i]).map(() => 0), model);
    return { low, high };
  };
  const limitedRange =
    costMode === "catalog"
      ? (() => {
          const v = estimateClassifyCostUsd(costImages.slice(0, limitNumber), model);
          return { low: v, high: v };
        })()
      : costMode === "screen"
        ? (() => {
            const v = estimateScreenCostUsd(limitNumber, SCREEN_MODEL);
            return { low: v, high: v };
          })()
        : estimateRange(toClassifyFirst.slice(0, limitNumber), toClassifyImages.slice(0, limitNumber));
  const screenFullUsd = estimateScreenCostUsd(report.toScreen.length, SCREEN_MODEL);
  const fullRange = estimateRange(toClassifyFirst, toClassifyImages);

  // ---- Etap 2: poprawki ------------------------------------------------------
  /** Wątek obróbki bez pracy przez FIX_WORKER_IDLE_MS → zamknięty (zwalnia pamięć modelu). */
  const releaseFixWorkerWhenIdle = React.useCallback(() => {
    if (fixIdleTimerRef.current !== null) window.clearTimeout(fixIdleTimerRef.current);
    fixIdleTimerRef.current = window.setTimeout(() => {
      fixIdleTimerRef.current = null;
      if (fixCallbacksRef.current.size > 0) return; // w międzyczasie przyszła praca
      fixWorkerRef.current?.terminate();
      fixWorkerRef.current = null;
    }, FIX_WORKER_IDLE_MS);
  }, [fixCallbacksRef, fixIdleTimerRef, fixWorkerRef]);

  const getFixWorker = React.useCallback((): Worker => {
    if (fixIdleTimerRef.current !== null) {
      window.clearTimeout(fixIdleTimerRef.current);
      fixIdleTimerRef.current = null;
    }
    if (!fixWorkerRef.current) {
      const worker = new Worker(new URL("../lib/thumbnail-fix-worker.ts", import.meta.url));
      worker.onmessage = (event: MessageEvent<FixWorkerOut>) => {
        const msg = event.data;
        if (msg.type === "processed") {
          const cb = fixCallbacksRef.current.get(msg.id);
          if (cb) {
            fixCallbacksRef.current.delete(msg.id);
            cb(msg);
          }
          if (fixCallbacksRef.current.size === 0) releaseFixWorkerWhenIdle();
        } else if (msg.type === "model-progress") {
          setModelProgress({ loaded: msg.loaded, total: msg.total });
          if (msg.loaded >= msg.total) setModelCached(true);
        } else if (msg.type === "model-status") {
          setModelCached(msg.cached);
          if (fixCallbacksRef.current.size === 0) releaseFixWorkerWhenIdle();
        }
      };
      // Awaria wątku (np. brak pamięci przy modelu) NIE może zostawić „w toku” na zawsze:
      // każde czekające zdjęcie dostaje błąd (do ponowienia), wątek idzie do kosza.
      const fail = (reason: string) => {
        console.error("[thumbnails] wątek obróbki:", reason);
        if (fixWorkerRef.current === worker) fixWorkerRef.current = null;
        worker.terminate();
        const pending = Array.from(fixCallbacksRef.current.entries());
        fixCallbacksRef.current.clear();
        for (const [id, cb] of pending) cb({ type: "processed", id, ok: false, error: `Obróbka przerwana (${reason}).` });
        if (pending.length > 0) {
          toast.error(`Obróbka zdjęć przerwała się (${reason}). ${pending.length} zdjęć do ponowienia.`);
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "błąd wątku");
      };
      worker.onmessageerror = () => fail("nieczytelna wiadomość z wątku");
      fixWorkerRef.current = worker;
    }
    return fixWorkerRef.current;
  }, [fixCallbacksRef, fixIdleTimerRef, fixWorkerRef, releaseFixWorkerWhenIdle, setModelCached, setModelProgress]);

  const processOnWorker = React.useCallback(
    (job: FixJob, signal: AbortSignal): Promise<ProcessedMsg> =>
      new Promise((resolve) => {
        const aborted: ProcessedMsg = { type: "processed", id: job.id, ok: false, error: "Przerwano." };
        if (signal.aborted) {
          resolve(aborted);
          return;
        }
        fixCallbacksRef.current.set(job.id, resolve);
        signal.addEventListener(
          "abort",
          () => {
            if (fixCallbacksRef.current.delete(job.id)) resolve(aborted);
          },
          { once: true },
        );
        getFixWorker().postMessage({ type: "process", job });
      }),
    [fixCallbacksRef, getFixWorker],
  );

  const toProcessedInput = React.useCallback(
    (r: ProcessedImage, sourceUrl: string): ProcessedInput => {
      const previewUrl = URL.createObjectURL(r.blob);
      const smallUrl = URL.createObjectURL(r.preview);
      objectUrlsRef.current.push(previewUrl, smallUrl);
      return {
        previewUrl,
        smallUrl,
        sourceUrl,
        width: r.width,
        height: r.height,
        bytes: r.bytes,
        engine: r.engine,
        tried: r.tried,
        qc: { passed: r.qc.passed, failures: r.qc.failures, warnings: r.qc.warnings },
        encodedFailures: r.encoded.failures,
        modelSkipped: r.modelSkipped,
        ms: r.ms,
        fromCache: r.fromCache,
      };
    },
    [objectUrlsRef],
  );

  /** Obróbka zdjęcia (B, albo C na zdjęciu karty) → poprawka oferty. */
  const processInto = React.useCallback(
    async (
      o: ScanOffer,
      path: FixPath,
      url: string,
      originalIndex: number | null,
      overlay: boolean,
      signal: AbortSignal,
      catalog?: ScanCatalog,
    ) => {
      const msg = await processOnWorker(
        {
          id: `${o.key}#${path}#${url}#${++fixJobSeqRef.current}`,
          url,
          engine: fixEngine,
          allowModel: allowModel || modelCached === true,
          candidateHasOverlay: overlay,
        },
        signal,
      );
      const old = o.fix?.processed;
      o.fix = msg.ok
        ? processedFix(o, path, originalIndex, toProcessedInput(msg.result, url), {
            maxImages: MAX_OFFER_IMAGES,
            candidateHasOverlay: overlay,
            catalog,
          })
        : failedFix(path, msg.error, catalog);
      // Audyt 07.12 (M13): poprzedni plik obróbki tej oferty jest już niepotrzebny — zwalniamy pamięć
      // (pełny plik ~26 MB po rozkodowaniu). W trakcie publikacji nie — mogłaby go właśnie wgrywać.
      if (old && o.fix?.processed?.previewUrl !== old.previewUrl && !publishingRef.current) {
        const gone = [old.previewUrl, old.smallUrl].filter((u): u is string => !!u);
        gone.forEach((u) => URL.revokeObjectURL(u));
        objectUrlsRef.current = objectUrlsRef.current.filter((u) => !gone.includes(u));
      }
    },
    [allowModel, fixEngine, modelCached, objectUrlsRef, processOnWorker, toProcessedInput],
  );

  /** Ścieżka C po ocenie (albo bez potrzeby oceny): gotowe / obróbka / wymaga zdjęcia. */
  const advanceCatalog = React.useCallback(
    async (o: ScanOffer, signal: AbortSignal) => {
      const step = catalogStep(o, MAX_OFFER_IMAGES);
      if (step.kind === "fix") o.fix = step.fix;
      else if (step.kind === "process" && o.fix?.catalog) {
        await processInto(o, "C", step.url, null, false, signal, o.fix.catalog);
      }
    },
    [processInto],
  );

  /** Karta produktu (odczyt, bez kosztów) + piksele jej zdjęć. */
  const loadCatalogs = React.useCallback(
    async (targets: ScanOffer[], signal: AbortSignal, done: () => void) => {
      const batches: ScanOffer[][] = [];
      const byAccount = new Map<string, ScanOffer[]>();
      for (const o of targets) byAccount.set(o.accountId, [...(byAccount.get(o.accountId) ?? []), o]);
      byAccount.forEach((list) => {
        for (let i = 0; i < list.length; i += CATALOG_BATCH) batches.push(list.slice(i, i + CATALOG_BATCH));
      });
      let cursor = 0;
      const runner = async () => {
        while (cursor < batches.length && !signal.aborted) {
          const batch = batches[cursor++];
          const followUps: Promise<void>[] = [];
          try {
            const res = await fetch("/api/thumbnails/catalog", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ accountId: batch[0].accountId, offerIds: batch.map((o) => o.offerId) }),
              signal,
            });
            if (!res.ok) throw new Error(await readError(res));
            const data = (await res.json()) as ThumbnailCatalogResponse;
            const byId = new Map(data.results.map((r) => [r.offerId, r]));
            for (const o of batch) {
              const r = byId.get(o.offerId);
              if (!r || !r.ok || !r.catalog) {
                if (r?.excluded) {
                  o.excluded = r.excluded;
                  o.fix = undefined;
                } else {
                  o.fix = failedFix("C", r?.error ?? "Brak odpowiedzi dla tej oferty.");
                }
                done();
                continue;
              }
              // Te same zdjęcia karty co przy poprzednim przygotowaniu → ocena (opłacona) i piksele zostają.
              const prev = o.fix?.catalog;
              const urls = r.catalog.images;
              const reuse =
                !!prev?.classified &&
                prev.images.length === urls.length &&
                prev.images.every((img, i) => img.url === urls[i]);
              const catalog: ScanCatalog = reuse && prev
                ? { ...r.catalog, images: prev.images, classified: true, costUsd: prev.costUsd }
                : { ...r.catalog, images: urls.map((url) => ({ url })) };
              o.fix = { ...(o.fix ?? failedFix("C", "")), status: "PENDING", reasons: [catalog.message], catalog };
              if (reuse) {
                followUps.push(advanceCatalog(o, signal).finally(done));
                continue;
              }
              const jobs = catalog.images.map((img, i) =>
                pixelJob(`${o.key}#c${i}`, img.url, (w) => {
                  img.bg = w.ok ? w.bg : null;
                  img.whiteShare = w.ok ? w.whiteShare : undefined;
                  img.phash = w.ok ? w.phash : null;
                }),
              );
              followUps.push(
                analyzePixels(jobs, signal)
                  .then(() => (signal.aborted ? undefined : advanceCatalog(o, signal)))
                  .finally(done),
              );
            }
          } catch (err) {
            if ((err as Error)?.name === "AbortError") return;
            for (const o of batch) {
              o.fix = failedFix("C", err instanceof Error ? err.message : "Błąd odczytu karty produktu.");
              done();
            }
          }
          await Promise.all(followUps);
          scheduleRender();
        }
      };
      await Promise.all(Array.from({ length: Math.min(CATALOG_PARALLEL, batches.length) }, runner));
    },
    [advanceCatalog, analyzePixels, pixelJob, scheduleRender],
  );

  /** Przygotowanie poprawek (A od razu, B w Workerze, C przez kartę produktu). Nic nie trafia do Allegro. */
  const runFixes = React.useCallback(
    async (targets: ScanOffer[]) => {
      const work = targets
        .map((o) => ({ o, plan: fixPathOf(o) }))
        .filter((t): t is { o: ScanOffer; plan: NonNullable<ReturnType<typeof fixPathOf>> } => t.plan !== null);
      if (work.length === 0) return;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const { signal } = ctrl;
      setPhase("fixing");
      progRef.current.fixDone = 0;
      progRef.current.fixTotal = work.length;
      scheduleRender();
      const done = () => {
        progRef.current.fixDone++;
        scheduleRender();
      };
      const tasks: Promise<void>[] = [];
      const catalogTargets: ScanOffer[] = [];
      try {
        for (const { o, plan } of work) {
          if (plan.path === "A") {
            o.fix = reorderFix(o, plan.decision);
            done();
          } else if (plan.path === "B") {
            const cand = plan.decision.candidateIndex;
            const url = cand !== null ? o.gallery?.images[cand]?.url : undefined;
            if (cand === null || !url) {
              o.fix = failedFix("B", "Brak zdjęcia-kandydata do obróbki.");
              done();
              continue;
            }
            o.fix = { ...failedFix("B", "Wymiana tła w toku…"), status: "PENDING", lowConfidence: false };
            tasks.push(processInto(o, "B", url, cand, plan.decision.candidateHasOverlay, signal).finally(done));
          } else {
            // Poprzednia karta zostaje w poprawce — loadCatalogs przeniesie jej ocenę, jeśli zdjęcia się nie zmieniły.
            o.fix = {
              ...failedFix("C", "Szukam karty produktu…", o.fix?.catalog),
              status: "PENDING",
              lowConfidence: false,
            };
            catalogTargets.push(o);
          }
        }
        scheduleRender();
        if (catalogTargets.length > 0) tasks.push(loadCatalogs(catalogTargets, signal, done));
        await Promise.all(tasks);
        if (signal.aborted) {
          for (const { o } of work) if (o.fix?.status === "PENDING" && !o.fix.catalog?.images.length) o.fix = undefined;
          return;
        }
        const offers = work.map((w) => w.o);
        const ready = offers.filter((o) => o.fix?.status === "READY").length;
        const waiting = offers.filter((o) => needsCatalogClassification(o)).length;
        toast.success(
          `Przygotowano ${ready} ${plOffers(ready)} do akceptacji.` +
            (waiting > 0 ? ` ${waiting} ${plOffers(waiting)} czeka na ocenę zdjęć karty produktu modelem.` : "") +
            " Nic nie zostało zmienione w Allegro.",
        );
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setPhase("idle");
        setProgress({ ...progRef.current });
        setVersion((v) => v + 1);
      }
    },
    [abortRef, loadCatalogs, processInto, progRef, scheduleRender, setPhase, setProgress, setVersion],
  );

  /** Ocena zdjęć kart produktu (ścieżka C) — PŁATNA, po dialogu kosztu. */
  const runCatalogClassify = React.useCallback(
    async (limit: number) => {
      if (!paidEnabled) return; // przełącznik płatnych funkcji
      const targets = report.catalogToClassify.slice(0, limit);
      if (targets.length === 0) return;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const { signal } = ctrl;
      setPhase("classify");
      progRef.current.classifyDone = 0;
      progRef.current.classifyTotal = targets.length;
      scheduleRender();
      let spent = 0;
      const followUps: Promise<void>[] = [];
      const waves = planClassifyWaves(targets, (o) => o.fix?.catalog?.images ?? []);
      try {
        for (const wave of waves) {
          if (signal.aborted) break;
          const batches: ScanOffer[][] = [];
          const byAccount = new Map<string, ScanOffer[]>();
          for (const o of wave) byAccount.set(o.accountId, [...(byAccount.get(o.accountId) ?? []), o]);
          byAccount.forEach((list) => {
            for (let i = 0; i < list.length; i += CLASSIFY_BATCH) batches.push(list.slice(i, i + CLASSIFY_BATCH));
          });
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
                      source: "catalog",
                      hashes: Object.fromEntries(
                        (o.fix?.catalog?.images ?? []).filter((i) => i.phash).map((i) => [i.url, i.phash as string]),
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
                  const c = o.fix?.catalog;
                  const r = byId.get(o.offerId);
                  if (!c || !r) continue;
                  if (r.excluded) {
                    o.excluded = r.excluded;
                    o.fix = undefined;
                    continue;
                  }
                  if (!r.ok) {
                    o.fix = failedFix("C", r.error ?? "Nie udało się ocenić zdjęć karty produktu.", c);
                    continue;
                  }
                  const codes = new Map((r.images ?? []).map((s) => [s.url, s]));
                  for (const img of c.images) {
                    const s = codes.get(img.url);
                    img.code = s ? s.code : null;
                    img.aiError = s?.error;
                  }
                  c.classified = true;
                  c.costUsd = (c.costUsd ?? 0) + (r.costUsd ?? 0);
                  followUps.push(advanceCatalog(o, signal).then(scheduleRender));
                }
              } catch (err) {
                if ((err as Error)?.name === "AbortError") return;
                for (const o of batch) {
                  o.fix = failedFix("C", err instanceof Error ? err.message : "Błąd oceny modelem.", o.fix?.catalog);
                }
              } finally {
                progRef.current.classifyDone += batch.length;
                scheduleRender();
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(CLASSIFY_PARALLEL, batches.length) }, runner));
        }
        setPhase("fixing");
        await Promise.all(followUps);
        if (!signal.aborted) toast.success(`Ocena zdjęć kart produktu zakończona. Koszt: ${fmtUsd(spent)}.`);
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setPhase("idle");
        setProgress({ ...progRef.current });
        setVersion((v) => v + 1);
      }
    },
    [abortRef, advanceCatalog, model, paidEnabled, progRef, report, scheduleRender, setPhase, setProgress, setSpentUsd, setVersion],
  );

  const requestCatalogClassify = () => {
    const n = report.catalogToClassify.length;
    if (n === 0 || !paidEnabled) return;
    setCostMode("catalog");
    setCostLimit(String(n));
    setCostOpen(true);
  };

  /** Przyciski zbiorcze (u góry panelu): gotowe poprawki idą razem na górę raportu, jak przed 02.12. */
  const prepareMany = (targets: ScanOffer[]) => {
    keepPlaceRef.current = new Map();
    void runFixes(targets);
  };

  const prepareOne = React.useCallback(
    (o: ScanOffer) => {
      // Pierwsza kategoria zostaje — „Przygotuj ponownie” też nie przesuwa karty.
      if (!keepPlaceRef.current.has(o.key)) keepPlaceRef.current.set(o.key, offerBucket(o).bucket);
      void runFixes([o]);
    },
    [keepPlaceRef, runFixes],
  );

  /**
   * Ręczne zatwierdzenie poprawki „do ręcznej weryfikacji” (09.12.2026): kontrola
   * jakości bywa zbyt ostra (np. srebrne opakowanie na szarym tle = „cień”), więc
   * człowiek, który obejrzał podgląd, może dopuścić ją do publikacji. Nic nie
   * zapisuje w Allegro — publikacja dalej przez dialog etapu 4.
   */
  const { toggle: togglePub, selected: pubSelectedSet } = pub;
  const approveOne = React.useCallback(
    (o: ScanOffer, approve: boolean) => {
      const next = approve ? approveFixManually(o.fix) : revokeManualApproval(o.fix);
      if (!next) return;
      // Karta zostaje w kategorii, w której ją kliknięto (można od razu cofnąć).
      if (!keepPlaceRef.current.has(o.key)) keepPlaceRef.current.set(o.key, offerBucket(o).bucket);
      o.fix = next;
      if (!approve && pubSelectedSet.has(o.key)) togglePub(o.key);
      setVersion((v) => v + 1);
    },
    [keepPlaceRef, pubSelectedSet, setVersion, togglePub],
  );

  // Czy model jest już w pamięci przeglądarki — sprawdzamy, gdy jest co poprawiać.
  const hasFixWork = report.fixTargets.length > 0 || report.rows.some((r) => r.o.fix);
  React.useEffect(() => {
    if (hasFixWork && modelCached === null) getFixWorker().postMessage({ type: "model-status" });
  }, [getFixWorker, hasFixWork, modelCached]);

  const modelReady = allowModel || modelCached === true;
  const modelDownloading = !!modelProgress && modelProgress.loaded < modelProgress.total;
  /** Do ponowienia: błędy, a po włączeniu modelu także „do weryfikacji" obrobione bez niego. */
  const retryable = React.useMemo(() => {
    const set = new Set(report.failedFixes);
    if (modelReady && fixEngine !== "fill") report.reviewWithoutModel.forEach((o) => set.add(o));
    return set;
  }, [fixEngine, modelReady, report]);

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
        title="Poprawa miniatur"
        description={
          <>
            Szuka ofert, których pierwsze zdjęcie łamie zasady Allegro (tło inne niż białe, sam efekt
            zamiast produktu, napisy), na wszystkich zalogowanych kontach, i przygotowuje propozycje
            poprawek z podglądem.{" "}
            <strong className="text-foreground">Nic nie jest zmieniane w Allegro</strong> — publikacja
            to kolejny etap.
          </>
        }
      />

      {/* ---------------- Zakres ---------------- */}
      <Card>
        <CardHeader>
          <PanelHeader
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
              variant={mode === "accounts" ? "selected" : "outline"}
              onClick={() => setMode("accounts")}
              disabled={busy}
              aria-pressed={mode === "accounts"}
            >
              Całe konta (aktywne oferty)
            </Button>
            <Button
              type="button"
              variant={mode === "ids" ? "selected" : "outline"}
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
                  Brak zalogowanych kont Allegro — dodaj konto: na dole nawigacji po lewej, „Zaloguj kolejne konto”.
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
              Tryb dokładny — kieruj do oceny modelem także oferty z miniaturą na białym tle.
              <span className="block text-xs text-muted-foreground">
                Sam skan jest darmowy także w tym trybie (pobiera wtedy galerie wszystkich ofert, więc trwa dłużej).
                Piksele widzą tylko tło — napis albo efekt na białym tle wykryje dopiero model, a późniejsza
                (płatna) ocena obejmie wtedy każdą ofertę, nie tylko te z niebiałą miniaturą.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-sm">
            <Checkbox
              checked={paidEnabled}
              onCheckedChange={(v) => setPaidEnabled(v === true)}
              disabled={busy}
              className="mt-0.5"
            />
            <span>
              Włącz płatne funkcje — ocena zdjęć modelem Anthropic.
              <span className="block text-xs text-muted-foreground">
                Domyślnie wyłączone: skan, zmiana kolejności i wymiana tła są darmowe, a bez tej zgody zakładka nie
                wyśle ani jednego zapytania do modelu. Po włączeniu każda ocena i tak pokaże koszt do potwierdzenia.
                Przełącznik wraca do „wyłączone” po przeładowaniu strony.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={() => {
                // Nowy skan = nowe oferty: stare zaznaczenie i wyniki publikacji
                // dotyczyłyby poprzedniego raportu (pakiet P3c).
                pub.reset();
                void runScan();
              }}
              disabled={
                busy ||
                // W trakcie publikacji skan podmieniłby oferty, na których ona pracuje.
                pub.publishing ||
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
            {pub.publishing && (
              <span className="text-xs text-muted-foreground">
                Trwa publikacja poprawek — nowy skan będzie dostępny po jej zakończeniu.
              </span>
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
            <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning-ink">
              {notes.map((n, i) => (
                <p key={i}>
                  <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" />
                  {n}
                </p>
              ))}
            </div>
          )}

          <p className="text-[12px] text-muted-foreground">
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
              title="Podsumowanie"
              description={`${total} ${plOffers(total)} w skanie.${spentUsd > 0 ? ` Koszt modelu w tej sesji: ${fmtUsd(spentUsd)}.` : ""}`}
              actions={
                <>
                  <Button variant="outline" size="sm" onClick={() => exportThumbnailsToCsv(report.rows.map((r) => r.o), pubInfo)}>
                    <Download className="mr-1.5 h-4 w-4" />
                    CSV
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void exportThumbnailsToXlsx(report.rows.map((r) => r.o), pubInfo)}>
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
              {/* Ta sama liczba co w banerze kosztu niżej (pakiet P3c). */}
              <Stat
                label="Do oceny modelem"
                value={report.toClassify.length}
                hint={
                  report.viaDeep > 0
                    ? `w tym ${report.viaDeep} z „Trybu dokładnego”`
                    : "piksele nie rozstrzygają"
                }
              />
              <Stat
                label="Nie sprawdzono"
                value={count("NIE_SPRAWDZONO") + count("BLAD") + count("W_TOKU")}
                hint="błąd odczytu albo skan przerwany"
              />
              <Stat label="Pominięte" value={count("POMINIETE") + count("KATALOG")} hint="NIVEA, zestawy i oferty na zdjęciach z karty produktu" />
            </StatGrid>

            {report.toScreen.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-champagne/35 bg-champagne/8 p-4">
                <ScanSearch className="h-4 w-4 text-champagne-ink" aria-hidden />
                <p className="min-w-0 flex-1 text-sm">
                  <strong>{report.toScreen.length}</strong> {plOffers(report.toScreen.length)} ma miniaturę na białym
                  tle, ale jej treści nikt nie sprawdził — piksele nie odróżnią packshotu od aranżacji, próbki czy
                  napisu na bieli. Tanie sprawdzenie samej miniatury: <strong>do {fmtUsd(screenFullUsd)}</strong>.
                  {!paidEnabled && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Płatne funkcje są wyłączone — włącz je w panelu skanu, żeby sprawdzić.
                    </span>
                  )}
                </p>
                <Button variant="outline" onClick={requestScreen} disabled={busy || !paidEnabled}>
                  <ScanSearch className="mr-1.5 h-4 w-4" />
                  Sprawdź treść miniatur…
                </Button>
              </div>
            )}

            {report.toClassify.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-champagne/35 bg-champagne/8 p-4">
                <Sparkles className="h-4 w-4 text-champagne-ink" aria-hidden />
                <p className="min-w-0 flex-1 text-sm">
                  <strong>{report.toClassify.length}</strong> {plOffers(report.toClassify.length)} (
                  {toClassifyImages.reduce((a, b) => a + b, 0)} zdjęć) czeka na ocenę modelem
                  {report.viaDeep > 0 && (
                    <>
                      {" "}
                      — w tym <strong>{report.viaDeep}</strong> z białą miniaturą, dołączonych przez „Tryb
                      dokładny” (bez niego: {report.toClassify.length - report.viaDeep})
                    </>
                  )}
                  . Szacunek:{" "}
                  <strong>
                    {fmtUsd(fullRange.low)}–{fmtUsd(fullRange.high)}
                  </strong>{" "}
                  — najpierw idą tylko miniatury i zdjęcia z białym tłem ({toClassifyFirst.reduce((a, b) => a + b, 0)}),
                  resztę galerii model ogląda tylko tam, gdzie to potrzebne. Zdjęcia już ocenione są darmowe.
                  {!paidEnabled && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Płatne funkcje są wyłączone — włącz je w panelu skanu, żeby ocenić.
                    </span>
                  )}
                </p>
                <Button onClick={requestClassify} disabled={busy || !paidEnabled}>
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

      {/* ---------------- Poprawki (etap 2) ---------------- */}
      {hasScan && hasFixWork && (
        <Card>
          <CardHeader>
            <PanelHeader
              title="Poprawki"
              description={
                <>
                  Propozycje z podglądem „obecna → nowa miniatura”.{" "}
                  Przygotowanie <strong className="text-foreground">niczego nie zmienia w Allegro</strong> — zapis
                  dopiero po zaznaczeniu poprawek i „Opublikuj” w raporcie niżej. Obrobione zdjęcia są tylko w tej
                  karcie przeglądarki: po odświeżeniu strony trzeba je przygotować ponownie.
                </>
              }
            />
          </CardHeader>
          <CardContent className="space-y-5">
            <StatGrid>
              <Stat label="A · zła kolejność" value={report.fixByPath.A} hint="do przygotowania — bez obróbki" />
              <Stat label="B · wymiana tła" value={report.fixByPath.B} hint="do przygotowania — obróbka w przeglądarce" />
              <Stat label="C · karta produktu" value={report.fixByPath.C} hint="do przygotowania — katalog Allegro" />
              <Stat label="Gotowe do akceptacji" value={count("FIX_READY")} tone="success" hint="etap 4: publikacja" />
              <Stat label="Do ręcznej weryfikacji" value={count("FIX_REVIEW")} tone="warning" hint="kontrola jakości nie przeszła" />
              <Stat label="Wymaga zdjęcia" value={count("FIX_NEEDS_PHOTO")} hint="nie ma z czego zrobić miniatury" />
              <Stat label="Wymaga decyzji" value={count("FIX_NEEDS_DECISION") + count("FIX_FAILED")} hint="kilka produktów pod EAN, pełna galeria, błąd" />
            </StatGrid>

            {/* Pakiet P3c: „wymaga zdjęcia” prowadzi do zakładki, która umie wgrać zdjęcie z dysku. */}
            {count("FIX_NEEDS_PHOTO") > 0 && (
              <p className="rounded-lg border border-hairline/60 bg-surface/50 p-3 text-xs text-muted-foreground">
                <strong className="text-foreground">Wymaga zdjęcia ({count("FIX_NEEDS_PHOTO")}):</strong> tu nie ma z
                czego zrobić miniatury. Nowe zdjęcie z dysku wgrasz w zakładce{" "}
                <strong className="text-foreground">09 · Zmiana zdjęć po EAN</strong> — w kroku 2 wklej numer oferty
                (z listy niżej albo z eksportu — kolumna „Poprawka — status”), potem „Zmień zdjęcia” i tryb „Nowe zdjęcie
                główne”. Zmiana obejmie od razu wszystkie oferty z tym EAN-em na wszystkich kontach.
              </p>
            )}

            <SubPanel title="Wymiana tła (ścieżka B)">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <Label htmlFor="thumb-engine">Silnik:</Label>
                  <div className="w-72">
                    <Select value={fixEngine} onValueChange={(v) => setFixEngine(v as EnginePreference)} disabled={busy}>
                      <SelectTrigger id="thumb-engine">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ENGINE_OPTIONS.map((e) => (
                          <SelectItem key={e.id} value={e.id}>
                            {e.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">{ENGINE_OPTIONS.find((e) => e.id === fixEngine)?.note}</p>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <Cpu className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    Model segmentacji {SEGMENTATION_MODEL.label} ({SEGMENTATION_MODEL.license}):{" "}
                    {modelCached === true ? (
                      <strong>w pamięci przeglądarki — gotowy</strong>
                    ) : allowModel ? (
                      <strong>włączony — pobierze się przy pierwszym użyciu</strong>
                    ) : (
                      <strong>wyłączony</strong>
                    )}
                    {modelDownloading && modelProgress && (
                      <span className="ml-1 font-mono text-xs">
                        (pobieranie {fmtMb(modelProgress.loaded)} z {fmtMb(modelProgress.total)})
                      </span>
                    )}
                  </span>
                  {!modelReady && fixEngine !== "fill" && (
                    <Button variant="outline" size="sm" onClick={() => setConsentOpen(true)} disabled={busy}>
                      Włącz model…
                    </Button>
                  )}
                </div>
                <p className="text-[12px] text-muted-foreground">
                  Zasady: produkt piksel w piksel jak w oryginale (skala 1:1), tło dokładnie białe, kwadrat, produkt 85%
                  boku. Bez modeli generatywnych i bez oznaczenia „AI” (P-3). Oryginał zostaje w galerii (P-4); przy
                  pełnej galerii nowa wersja zastępuje swój oryginał.
                </p>
              </div>
            </SubPanel>

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => prepareMany(report.fixTargets)} disabled={busy || report.fixTargets.length === 0}>
                {phase === "fixing" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Wand2 className="mr-1.5 h-4 w-4" />}
                Przygotuj poprawki ({report.fixTargets.length})
              </Button>
              {retryable.size > 0 && (
                <Button variant="outline" onClick={() => prepareMany(Array.from(retryable))} disabled={busy}>
                  {report.reviewWithoutModel.length > 0 && modelReady && fixEngine !== "fill"
                    ? `Ponów nieudane i „do weryfikacji” z modelem (${retryable.size})`
                    : `Ponów nieudane (${retryable.size})`}
                </Button>
              )}
              {busy && (
                <Button variant="destructive" onClick={stop}>
                  <X className="mr-1.5 h-4 w-4" />
                  Przerwij
                </Button>
              )}
            </div>

            {progress.fixTotal > 0 && (busy || progress.fixDone < progress.fixTotal) && (
              <div className="space-y-2 text-xs text-muted-foreground" aria-live="polite">
                <ProgressRow label="Poprawki" done={progress.fixDone} total={progress.fixTotal} pct={pct(progress.fixDone, progress.fixTotal)} />
              </div>
            )}

            {report.catalogToClassify.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-champagne/35 bg-champagne/8 p-4">
                <Sparkles className="h-4 w-4 text-champagne-ink" aria-hidden />
                <p className="min-w-0 flex-1 text-sm">
                  <strong>{report.catalogToClassify.length}</strong> {plOffers(report.catalogToClassify.length)} ma kartę
                  produktu ze zdjęciami ({catalogImagesCount.reduce((a, b) => a + b, 0)} zdjęć). Żeby wybrać packshot,
                  model musi je obejrzeć. Szacunek:{" "}
                  <strong>{fmtUsd(estimateClassifyCostUsd(catalogImagesCount, model))}</strong>.
                  {!paidEnabled && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Płatne funkcje są wyłączone — włącz je w panelu skanu, żeby ocenić.
                    </span>
                  )}
                </p>
                <Button onClick={requestCatalogClassify} disabled={busy || !paidEnabled}>
                  <Sparkles className="mr-1.5 h-4 w-4" />
                  Oceń zdjęcia kart produktu…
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
              title="Raport"
              description="Obecna miniatura → zdjęcie-kandydat na pierwsze miejsce. Przy ofertach z przygotowaną poprawką: podgląd nowej miniatury, proponowana kolejność i wynik kontroli jakości."
            />
          </CardHeader>
          <CardContent className="space-y-4">
            {hasFixes && pub.panel}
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
                <MountInSteps items={filteredRows.slice(0, visible)}>
                  {(r) => (
                  <OfferCard
                    key={r.o.key}
                    o={r.o}
                    bucket={r.bucket}
                    decision={r.decision}
                    stamp={cardStamp(r.o, r.decision)}
                    canPrepare={
                      (!r.o.fix || retryable.has(r.o)) &&
                      !!r.decision &&
                      !r.o.excluded &&
                      fixPathFor(r.decision.state) !== null
                    }
                    busy={busy}
                    onPrepare={prepareOne}
                    canApprove={canApproveManually(r.o.fix)}
                    canRevoke={
                      !!r.o.fix?.manualApproval &&
                      r.o.fix.status === "READY" &&
                      pub.results[r.o.key]?.status !== "ok" &&
                      pub.results[r.o.key]?.status !== "running"
                    }
                    onApprove={approveOne}
                    pubSelectable={
                      publishBlock(r.o) === null &&
                      pub.results[r.o.key]?.status !== "ok" &&
                      pub.results[r.o.key]?.status !== "running"
                    }
                    pubSelected={pub.selected.has(r.o.key)}
                    pubResult={pub.results[r.o.key]}
                    pubLocked={pub.publishing}
                    onTogglePub={pub.toggle}
                  />
                  )}
                </MountInSteps>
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

      {/* ---------------- Historia publikacji (wspólna z zakładką 09) ---------------- */}
      {hasScan && hasFixes && (
        <Card>
          <CardHeader>
            <PanelHeader
              title="Historia publikacji"
              description="Każda publikacja z wynikiem dla oferty i galerią przed → po. „Cofnij” przywraca galerię sprzed zmiany (z kopii) — dla jednej oferty albo całej operacji. Historia jest wspólna z zakładką 09 „Zmiana zdjęć po EAN”."
            />
          </CardHeader>
          <CardContent>
            <EanPhotoHistory key={pub.revision} />
          </CardContent>
        </Card>
      )}

      {/* ---------------- Dialog kosztu ---------------- */}
      <Dialog open={costOpen} onOpenChange={setCostOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {costMode === "catalog"
                ? "Ocena zdjęć kart produktu modelem — to kosztuje"
                : costMode === "screen"
                  ? "Sprawdzenie treści białych miniatur — to kosztuje"
                  : "Ocena galerii modelem — to kosztuje"}
            </DialogTitle>
            <DialogDescription>
              {costMode === "catalog"
                ? "Ścieżka C: model ogląda zdjęcia karty produktu Allegro, żeby wybrać packshot na miniaturę. Jedno wywołanie na ofertę, 512 px; zdjęcia już ocenione nie są wysyłane ponownie."
                : costMode === "screen"
                  ? "Model ogląda tylko miniaturę (512 px) ofert, które piksele uznały za białe — szuka aranżacji, próbek, napisów i zdjęć innego produktu. Oferty z zastrzeżeniem dostają od razu galerię (bez kosztów) i czekają na ocenę modelem-sędzią w osobnym kroku."
                  : "Zdjęcia w rozmiarze 512 px. Najpierw model ogląda miniaturę i zdjęcia z białym tłem; resztę galerii — tylko w ofertach, gdzie wśród nich nie ma dobrego zdjęcia na miniaturę. Zdjęcia już ocenione (także na innych kontach — rozpoznajemy je po treści) nie są wysyłane ponownie."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {costMode === "screen" ? (
              <p className="text-xs text-muted-foreground">
                Model: {VISION_MODELS.find((m) => m.id === SCREEN_MODEL)?.label ?? SCREEN_MODEL} — najtańszy. Jego fałszywy
                alarm kosztuje tylko ocenę galerii, a o poprawce decyduje model-sędzia.
              </p>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="thumb-model">Model-sędzia</Label>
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
            )}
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
                {[25, 100, 250].filter((n) => n < costCount).map((n) => (
                  <Button key={n} type="button" variant="outline" size="sm" onClick={() => setCostLimit(String(n))}>
                    {n}
                  </Button>
                ))}
                <Button type="button" variant="outline" size="sm" onClick={() => setCostLimit(String(costCount))}>
                  wszystkie ({costCount})
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Pozostałe oferty zostają w raporcie — ocenisz je później.
              </p>
            </div>
            <div className="rounded-lg border border-hairline/70 p-3 text-sm">
              {limitNumber} {plOffers(limitNumber)},{" "}
              {costImages.slice(0, limitNumber).reduce((a, b) => a + b, 0)} zdjęć — szacunek{" "}
              {limitedRange.low === limitedRange.high ? (
                <>
                  <strong>{fmtUsd(limitedRange.high)}</strong> (górna granica, bez trafień w cache).
                </>
              ) : (
                <>
                  <strong>
                    {fmtUsd(limitedRange.low)}–{fmtUsd(limitedRange.high)}
                  </strong>{" "}
                  (od: wystarczą zdjęcia z białym tłem; do: model ogląda całe galerie; bez trafień w cache).
                </>
              )}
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
                if (costMode === "catalog") void runCatalogClassify(limitNumber);
                else if (costMode === "screen") void runScreen(limitNumber);
                else void runClassify(limitNumber);
              }}
            >
              <Sparkles className="mr-1.5 h-4 w-4" />
              {costMode === "screen" ? "Sprawdź" : "Oceń"} {limitNumber} {plOffers(limitNumber)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Zgoda na pobranie modelu ---------------- */}
      <Dialog open={consentOpen} onOpenChange={setConsentOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Włączyć model segmentacji w przeglądarce?</DialogTitle>
            <DialogDescription>
              {SEGMENTATION_MODEL.label}, licencja {SEGMENTATION_MODEL.license}. Przy pierwszym użyciu przeglądarka
              pobierze jednorazowo ok. {MODEL_DOWNLOAD_MB} MB (model z Hugging Face + silnik onnxruntime), potem
              działa z pamięci przeglądarki.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>Koszt: 0 zł — obróbka na tym komputerze, zdjęcia nie trafiają do zewnętrznych usług.</li>
            <li>Model wyznacza wyłącznie maskę produktu — niczego nie dorysowuje (zakaz modeli generatywnych).</li>
            <li>Plik jest sprawdzany sumą SHA-256 przed użyciem.</li>
            <li>Z kartą graficzną (WebGPU) ok. 2–3 s na zdjęcie; bez niej ok. 12–15 s.</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConsentOpen(false)}>
              Anuluj
            </Button>
            <Button
              onClick={() => {
                setAllowModel(true);
                setConsentOpen(false);
                toast.message("Model włączony. Pobierze się przy pierwszej obróbce, która go potrzebuje.");
              }}
            >
              <Cpu className="mr-1.5 h-4 w-4" />
              Włącz model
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
        <div className="h-full bg-primary transition-[width,height,opacity,transform,color,background-color,border-color]" style={{ width: `${pct}%` }} />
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
    <Button type="button" size="sm" variant={active ? "selected" : "outline"} onClick={onClick} aria-pressed={active}>
      {children}
    </Button>
  );
}

/**
 * Odcisk wszystkiego, co pokazuje karta oferty (OfferCard). Dane skanu siedzą w mutowanych
 * obiektach, więc karta nie może porównać referencji — wcześniej dostawała numer wersji
 * całego raportu i KAŻDA widoczna karta (z galerią do 16 zdjęć) renderowała się przy każdej
 * przebudowie. Teraz tylko karta, której oferta się zmieniła (03.12.2026).
 */
function cardStamp(o: ScanOffer, d: OfferDecision | null): string {
  let s = `${o.title}\u0001${o.thumbUrl ?? ""}\u0001${o.excluded ?? ""}\u0001${o.error ?? ""}\u0001${o.gallery?.erotica ?? ""}`;
  if (d) {
    s += `\u0002${d.state}|${d.candidateIndex}|${d.lowConfidence ? 1 : 0}|${d.candidateHasOverlay ? 1 : 0}|${d.reasons.join("\u0003")}`;
  }
  for (const img of o.gallery?.images ?? []) s += `\u0002${img.url}|${img.bg}|${img.code}`;
  const f = o.fix;
  if (f) {
    s += `\u0004${f.status}|${f.manualApproval ? 1 : 0}|${f.path}|${f.lowConfidence ? 1 : 0}|${f.newImage ?? ""}|${f.reasons.join("\u0003")}|${f.order?.join("\u0003") ?? ""}`;
    if (f.processed) s += `|${f.processed.previewUrl}`;
    if (f.catalog) {
      s += `|${f.catalog.productId ?? ""}|${f.catalog.productName ?? ""}|${f.catalog.message}|${f.catalog.images.map((i) => i.url).join("\u0003")}`;
    }
  }
  return s;
}

function Thumb({ url, alt, size, highlight }: { url: string | null; alt: string; size: number; highlight?: boolean }) {
  const [failed, setFailed] = React.useState(false);
  const src = url ? (failed ? url : allegroThumbnailUrl(url) ?? url) : null;
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white ${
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
          decoding="async"
          width={size}
          height={size}
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-[11px] text-neutral-500">brak</span>
      )}
    </div>
  );
}

const OfferCard = React.memo(
  function OfferCard({
    o,
    bucket,
    decision,
    canPrepare,
    busy,
    onPrepare,
    canApprove,
    canRevoke,
    onApprove,
    pubSelectable,
    pubSelected,
    pubResult,
    pubLocked,
    onTogglePub,
  }: {
    o: ScanOffer;
    bucket: ReportBucket;
    decision: OfferDecision | null;
    stamp: string;
    canPrepare: boolean;
    busy: boolean;
    onPrepare: (o: ScanOffer) => void;
    /** Poprawkę „do ręcznej weryfikacji” wolno zatwierdzić mimo kontroli jakości. */
    canApprove: boolean;
    /** Zatwierdzenie ręczne wolno cofnąć (jeszcze nieopublikowana). */
    canRevoke: boolean;
    onApprove: (o: ScanOffer, approve: boolean) => void;
    /** Etap 4: poprawkę wolno opublikować (gotowa, nieopublikowana). */
    pubSelectable: boolean;
    pubSelected: boolean;
    pubResult?: PubResult;
    pubLocked: boolean;
    onTogglePub: (key: string) => void;
  }) {
    const images = o.gallery?.images ?? [];
    const cand = decision?.candidateIndex ?? null;
    const thumbUrl = images[0]?.url ?? o.thumbUrl;
    return (
      // content-visibility: karty poza ekranem bez układu i malowania (po wielu „Pokaż kolejne”).
      <article className="inset-surface rounded-lg p-4 [contain-intrinsic-size:auto_220px] [content-visibility:auto]">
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
              {pubSelectable && (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground">
                  <Checkbox
                    checked={pubSelected}
                    disabled={pubLocked}
                    onCheckedChange={() => onTogglePub(o.key)}
                    aria-label="Zaznacz do publikacji"
                  />
                  do publikacji
                </label>
              )}
              {pubResult && <Badge variant={PUB_BADGE[pubResult.status]}>{pubLabel(pubResult)}</Badge>}
              <Badge variant={BUCKET_BADGE[bucket]}>{BUCKET_LABEL[bucket]}</Badge>
              {o.fix && decision && <Badge variant="secondary">{STATE_LABEL[decision.state]}</Badge>}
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
            <p className="font-mono text-[12px] text-muted-foreground">{o.offerId}</p>
            {(o.excluded || o.error) && (
              <p className="text-xs text-muted-foreground">{o.excluded ?? o.error}</p>
            )}
            {pubResult?.message && pubResult.status !== "running" && (
              <p className={`text-xs ${pubResult.status === "ok" || pubResult.status === "dry-run" ? "text-muted-foreground" : "text-warning-ink"}`}>
                {pubResult.message}
                {pubResult.otherChanged && pubResult.otherChanged.length > 0 && ` Zmieniły się też inne pola oferty: ${pubResult.otherChanged.join(", ")} — sprawdź ofertę.`}
              </p>
            )}
            {decision && (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {decision.reasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            )}
            {canPrepare && (
              <Button variant="outline" size="sm" className="mr-2 mt-1" disabled={busy} onClick={() => onPrepare(o)}>
                <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                {o.fix ? "Przygotuj ponownie" : "Przygotuj poprawkę"}
              </Button>
            )}
            {canApprove && (
              <Button
                variant="outline"
                size="sm"
                className="mr-2 mt-1"
                disabled={busy || pubLocked}
                onClick={() => onApprove(o, true)}
                title="Obejrzyj propozycję w pełnym rozmiarze. Poprawka trafi do publikacji z oznaczeniem „zatwierdzone ręcznie”."
              >
                <BadgeCheck className="mr-1.5 h-3.5 w-3.5" />
                Zatwierdź mimo kontroli
              </Button>
            )}
            {canRevoke && (
              <Button variant="ghost" size="sm" className="mt-1" disabled={pubLocked} onClick={() => onApprove(o, false)}>
                <Undo2 className="mr-1.5 h-3.5 w-3.5" />
                Cofnij zatwierdzenie
              </Button>
            )}
          </div>
        </div>

        {o.fix && <FixSection fix={o.fix} currentThumb={thumbUrl} />}

        {images.length > 0 && (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="Galeria oferty">
            {images.map((img, i) => {
              const ai = img.code ? parseImageCode(img.code) : null;
              return (
                <figure key={`${img.url}-${i}`} className="w-[64px] shrink-0 space-y-1">
                  <Thumb url={img.url} alt={`Zdjęcie ${i + 1}`} size={64} highlight={i === cand} />
                  <figcaption className="text-[11px] leading-tight text-muted-foreground">
                    {i + 1}. {img.bg === undefined ? "…" : img.bg === null ? "nieczyt." : BG_SHORT[img.bg]}
                    {ai && <span className="block">{IMAGE_TYPE_LABEL[ai.type]}</span>}
                    {(img.code === null || (img.code === undefined && img.aiError)) && (
                      <span className="block text-warning-ink">bez oceny</span>
                    )}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        )}
      </article>
    );
  },
  (prev, next) =>
    prev.o === next.o &&
    prev.stamp === next.stamp &&
    prev.bucket === next.bucket &&
    prev.canPrepare === next.canPrepare &&
    prev.busy === next.busy &&
    prev.onPrepare === next.onPrepare &&
    prev.canApprove === next.canApprove &&
    prev.canRevoke === next.canRevoke &&
    prev.onApprove === next.onApprove &&
    prev.pubSelectable === next.pubSelectable &&
    prev.pubSelected === next.pubSelected &&
    prev.pubResult === next.pubResult &&
    prev.pubLocked === next.pubLocked &&
    prev.onTogglePub === next.onTogglePub,
);

