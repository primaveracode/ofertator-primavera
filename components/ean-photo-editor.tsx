"use client";

/**
 * Zakładka 09, krok 3 — „Zmiana zdjęć po EAN": widok zmiany (ETAP 3).
 *
 *  - oferty z wyniku wyszukiwania (po ofercie albo grupa linii) czytane NA ŻYWO
 *    (`POST /api/ean-photos/prepare`) — galeria, status, blokada karty produktu,
 *  - nowe zdjęcia z dysku (walidacja typu i wymiarów, podpowiedź „tło nie jest
 *    białe", na żądanie „Białe tło" w Workerze z zakładki 08),
 *  - 4 tryby zmiany (`lib/ean-photo-plan.ts`), podgląd „przed → po" per oferta,
 *    podsumowanie i bramka „jedno zdjęcie główne = jeden EAN".
 *
 * Pliki i wyniki obróbki żyją tylko w pamięci tej karty przeglądarki (jak w
 * zakładce 08). ETAP 4 — „Opublikuj" (po dialogu): pliki wgrywane osobno na
 * każde konto tuż przed zapisem jego ofert, zapis paczkami po 5 przez
 * `POST /api/ean-photos/apply` (serwer czyta ofertę jeszcze raz, robi kopię,
 * potwierdza zapis odczytem), status przy każdej ofercie, „Przerwij".
 * Brak odpowiedzi serwera = „niepotwierdzone", nigdy sukces ani błąd.
 */
import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Cpu,
  ExternalLink,
  ImagePlus,
  Images,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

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
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Stat, StatGrid, SubPanel } from "@/components/ui/section";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import { imageId } from "@/lib/ean-index";
import type { PreparedOffer } from "@/lib/ean-photo-prepare";
import {
  ELIGIBILITY_LABEL,
  PHOTO_MODES,
  PHOTO_MODE_LABEL,
  PHOTO_MODE_NOTE,
  checkUploadFile,
  UNRECOGNIZED_CONTENT,
  UPLOAD_MIN_LONGER_PX,
  defaultSelected,
  descriptionHeld,
  isSelectable,
  mainPhotoConflicts,
  newImagesRange,
  newMainSha,
  newTokenIndex,
  offerEligibility,
  planDescription,
  planGallery,
  summarizePlans,
  type DescriptionPlan,
  type Eligibility,
  type FileCheck,
  type GalleryPlan,
  type NewImage,
  type PhotoMode,
} from "@/lib/ean-photo-plan";
import {
  PUBLISH_STATUS_LABEL,
  TYPED_CONFIRM_FROM,
  fitSide,
  resolveDescriptionActions,
  resolveTarget,
  type PublishStatus,
} from "@/lib/ean-photo-publish";
import type { ProbableReason } from "@/lib/ean-search";
import { HEURISTICS_CONFIG, MAX_OFFER_IMAGES } from "@/lib/thumbnail-config";
import type { FixJob, FixWorkerOut, ProcessedImage } from "@/lib/thumbnail-fix-worker";
import { BACKGROUND_LABEL, analyzeBackground, type BackgroundClass } from "@/lib/thumbnail-heuristics";
import { allegroImageTypeFromBytes } from "@/lib/image-dimensions";
import { hammingDistance, perceptualHash } from "@/lib/image-phash";
import { ENGINE_LABEL } from "@/lib/thumbnail-process";
import { QC_LABEL } from "@/lib/thumbnail-qc";
import { ORT_WASM_BYTES, SEGMENTATION_MODEL } from "@/lib/thumbnail-segmentation";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { prepareUploadBlob } from "@/lib/upload-blob";

// ---- Cel edytora (ustawiany przez panel wyszukiwania) -------------------------------------------

export interface EditorOffer {
  accountId: string;
  accountLabel: string;
  offerId: string;
  /** `same` = ten sam poprawny EAN; `probable` = bez EAN-u, dopasowanie po karcie/sygnaturze. */
  match: "same" | "probable";
  reason?: ProbableReason;
  ean: string | null;
  title: string;
}

export interface EditorTarget {
  /** Unikalny dla każdego otwarcia (nowe otwarcie = nowy odczyt i nowe zaznaczenie). */
  id: string;
  title: string;
  ean: string | null;
  offers: EditorOffer[];
}

export const EDITOR_TARGET_KEY = "ean.editor.target";
export const EDITOR_ANCHOR_ID = "ean-photo-editor";

const PREPARE_CHUNK = 60;
const ROWS_PAGE = 40;
/** Po tylu ms bez pracy wątek białego tła jest zamykany (zwalnia model) — tak samo jak w 08. */
const WORKER_IDLE_MS = 60_000;
const MODEL_DOWNLOAD_MB = Math.round((SEGMENTATION_MODEL.bytes + ORT_WASM_BYTES) / 1_000_000);

// ---- Nowe zdjęcia --------------------------------------------------------------------------------

interface WhiteResult {
  state: "working" | "ok" | "failed";
  url?: string;
  blob?: Blob;
  sha256?: string;
  width?: number;
  height?: number;
  engine?: string;
  warnings?: string[];
  error?: string;
  /** Wynik byłby lepszy z modelem segmentacji, a ten nie jest włączony. */
  modelWanted?: boolean;
  ms?: number;
}

interface NewFile {
  id: string;
  name: string;
  type: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  url: string;
  check: FileCheck;
  bg: BackgroundClass | null;
  /** Użyć wersji z białym tłem (gdy obróbka się udała). */
  useWhite: boolean;
  white: WhiteResult | null;
}

/** Plik, który pójdzie do ofert: wersja z białym tłem albo oryginał. */
function effective(f: NewFile): { url: string; sha256: string; width: number; height: number; white: boolean } {
  if (f.useWhite && f.white?.state === "ok" && f.white.url && f.white.sha256) {
    return { url: f.white.url, sha256: f.white.sha256, width: f.white.width ?? f.width, height: f.white.height ?? f.height, white: true };
  }
  return { url: f.url, sha256: f.sha256, width: f.width, height: f.height, white: false };
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Klasa tła na małym podglądzie (128 px — tak skalibrowano wykrywacz z zakładki 08). */
function backgroundOf(bitmap: ImageBitmap): BackgroundClass | null {
  try {
    const scale = 128 / Math.max(bitmap.width, bitmap.height);
    const w = Math.max(1, Math.round(bitmap.width * Math.min(1, scale)));
    const h = Math.max(1, Math.round(bitmap.height * Math.min(1, scale)));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h);
    return analyzeBackground({ data: d.data, width: w, height: h }, HEURISTICS_CONFIG).bgClass;
  } catch {
    return null;
  }
}

/**
 * pHash zdjęcia spod adresu (`blob:` albo allegroimg — serwer zdjęć Allegro ma CORS *).
 * `null` przy błędzie — ostrzeżenie o duplikacie jest pomocą, nie bramką.
 */
async function phashOf(url: string): Promise<string | null> {
  try {
    const blob = await (await fetch(url)).blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const size = fitSide(bitmap.width, bitmap.height, 256);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (!g) return null;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, size.width, size.height);
      g.drawImage(bitmap, 0, 0, size.width, size.height);
      return perceptualHash(g.getImageData(0, 0, size.width, size.height));
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/** Ile bitów różnicy pHash (z 64) uznajemy za „to samo zdjęcie”. */
const SAME_PHOTO_BITS = 6;
/** Ile różnych zdjęć galerii porównujemy najwyżej (miniatury s80, po kilka kB). */
const DUPE_SCAN_MAX = 300;

interface DupeInfo {
  offers: number;
  example: string;
}

async function readNewFile(file: File): Promise<NewFile> {
  const buf = await file.arrayBuffer();
  const sha256 = await sha256Hex(buf);
  // Typ z BAJTÓW, nie z rozszerzenia (M11 audytu 06/08): .jpg, który jest PNG-iem, przejdzie jako PNG,
  // a plik, który nie jest JPEG/PNG/WEBP, zostanie odrzucony od razu, nie dopiero przy zapisie.
  const sniffedType = allegroImageTypeFromBytes(new Uint8Array(buf));
  let width = 0;
  let height = 0;
  let bg: BackgroundClass | null = null;
  try {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    bg = backgroundOf(bitmap);
    bitmap.close();
  } catch {
    // wymiary 0 → walidacja zgłosi błąd
  }
  return {
    id: `${sha256.slice(0, 12)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: file.name,
    type: sniffedType ?? file.type,
    width,
    height,
    bytes: file.size,
    sha256,
    url: URL.createObjectURL(file),
    check: checkUploadFile(sniffedType ?? UNRECOGNIZED_CONTENT, width, height),
    bg,
    useWhite: false,
    white: null,
  };
}

function fmtKb(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`;
}

function plOffersN(n: number): string {
  const last = n % 10;
  const last2 = n % 100;
  if (n === 1) return "1 oferta";
  if (last >= 2 && last <= 4 && (last2 < 12 || last2 > 14)) return `${n} oferty`;
  return `${n} ofert`;
}

/** „1 usuwane zdjęcie zostanie / 2 usuwane zdjęcia zostaną / 5 usuwanych zdjęć zostanie” */
function plHeldPhotos(n: number): string {
  const last = n % 10;
  const last2 = n % 100;
  if (n === 1) return "1 usuwane zdjęcie zostanie";
  if (last >= 2 && last <= 4 && (last2 < 12 || last2 > 14)) return `${n} usuwane zdjęcia zostaną`;
  return `${n} usuwanych zdjęć zostanie`;
}

function plOffersAcc(n: number): string {
  // biernik: „zmienisz 1 ofertę / 2 oferty / 5 ofert"
  return n === 1 ? "1 ofertę" : plOffersN(n);
}

/** miejscownik: „w 1 ofercie / 2 ofertach / 5 ofertach" */
function plOffersLoc(n: number): string {
  return n === 1 ? "1 ofercie" : `${n} ofertach`;
}

function plAccountsLoc(n: number): string {
  return n === 1 ? "1 koncie" : `${n} kontach`;
}

const ELIGIBILITY_BADGE: Record<Eligibility, "success" | "warning" | "destructive" | "secondary"> = {
  editable: "success",
  uncertain: "warning",
  blocked: "destructive",
  ended: "secondary",
  "catalog-only": "secondary",
  gone: "secondary",
  error: "destructive",
};

// ---- Publikacja (etap 4) ----------------------------------------------------------------------------

interface RunItem {
  status: PublishStatus | "running";
  message: string;
  description?: string;
  otherChanged?: string[];
}

interface RunState {
  opId: string;
  running: boolean;
  total: number;
  done: number;
  items: Record<string, RunItem>;
}

const RUN_BADGE: Record<RunItem["status"], "success" | "warning" | "destructive" | "secondary" | "foil"> = {
  running: "foil",
  ok: "success",
  pending: "warning",
  stale: "warning",
  error: "destructive",
  skipped: "secondary",
  "dry-run": "secondary",
};

/** Ile ofert w jednym żądaniu zapisu (serwer przyjmuje do 10; mniejsze paczki = żywszy postęp). */
const APPLY_CHUNK = 5;

const DESCRIPTION_LABEL: Record<string, string> = {
  ok: "zdjęcia w opisie zmienione razem z galerią (potwierdzone).",
  pending: "zmiana zdjęć w opisie niepotwierdzona — sprawdź opis.",
  error: "opisu nie zmieniono.",
};

/** Bajty pliku do wysłania: wersja z białym tłem albo oryginał; za duży → zmniejszenie (`lib/upload-blob.ts`). */
async function uploadBlob(f: NewFile): Promise<Blob> {
  const blob: Blob =
    f.useWhite && f.white?.state === "ok" && f.white.blob ? f.white.blob : await (await fetch(f.url)).blob();
  return prepareUploadBlob(blob, f.name);
}

// ---- Kafel zdjęcia ---------------------------------------------------------------------------------

function Tile({
  src,
  size,
  ring,
  label,
  onClick,
  title,
  badge,
  mark,
  pressed,
}: {
  src: string | null;
  size: number;
  ring?: "new" | "moved" | "target" | null;
  label?: string;
  onClick?: () => void;
  title?: string;
  /** Pieczątka w prawym dolnym rogu (np. „K” = zdjęcie z karty produktu). */
  badge?: string;
  /** Znacznik w prawym górnym rogu — numer wybranego zdjęcia (tryb „wybrane zdjęcia”). */
  mark?: string;
  /** Stan przełącznika dla czytników ekranu (kafel do wybierania). */
  pressed?: boolean;
}) {
  const [failed, setFailed] = React.useState(false);
  const ringCls =
    ring === "new"
      ? "ring-2 ring-champagne"
      : ring === "target"
        ? "ring-2 ring-destructive"
        : ring === "moved"
          ? "ring-1 ring-warning"
          : "ring-1 ring-hairline/70";
  const body = (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-white ${ringCls}`}
      style={{ width: size, height: size }}
    >
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(true)} />
      ) : (
        <span className="text-[11px] text-neutral-500">brak</span>
      )}
      {label && (
        <span className="absolute left-0 top-0 rounded-br bg-black/60 px-1 text-[11px] leading-[14px] text-white">{label}</span>
      )}
      {mark && (
        <span className="absolute right-0 top-0 rounded-bl bg-destructive px-1 text-[11px] font-semibold leading-[14px] text-white">{mark}</span>
      )}
      {badge && (
        <span className="absolute bottom-0 right-0 rounded-tl bg-amber-500/90 px-1 text-[11px] font-semibold leading-[14px] text-black">{badge}</span>
      )}
    </span>
  );
  if (!onClick) return <span title={title}>{body}</span>;
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne"
    >
      {body}
    </button>
  );
}

const thumb = (url: string) => allegroThumbnailUrl(url) ?? url;

// ---- Wiersz oferty -----------------------------------------------------------------------------------

interface RowData {
  key: string;
  offer: EditorOffer;
  live: PreparedOffer | null;
  eligibility: Eligibility | null;
  plan: GalleryPlan | null;
  /** Zmiana zdjęć w OPISIE (null — opis bez zmian). */
  desc: DescriptionPlan | null;
  /** Zdjęcia, które plan usuwa, a Allegro zostawi w galerii, bo są w niezmienianym opisie. */
  held: string[];
  /** Wybrane kliknięciem zdjęcia tej oferty (`imageId`, kolejność klikania; tryb „wybrane zdjęcia”). */
  picks: readonly string[];
  /** Wynik publikacji w tej sesji (etap 4). */
  run: RunItem | null;
}

const NO_PICKS: readonly string[] = [];

const OfferRow = React.memo(function OfferRow({
  row,
  selected,
  onToggle,
  newUrls,
  pickMode,
  onPick,
  onCopyPicks,
  onClearPicks,
}: {
  row: RowData;
  selected: boolean;
  onToggle: (key: string) => void;
  newUrls: string[];
  /** Tryb „wybrane zdjęcia” — pokazujemy numery wybranych i akcje wyboru. */
  pickMode: boolean;
  onPick: (key: string, id: string) => void;
  onCopyPicks: (key: string) => void;
  onClearPicks: (key: string) => void;
}) {
  const { offer, live, eligibility, plan, desc, held, run } = row;
  const picks = pickMode ? row.picks : NO_PICKS;
  const selectable = eligibility !== null && isSelectable(eligibility);
  const changed = new Set(plan?.ok ? plan.changedPositions : []);
  const heldIds = new Set(held.map((u) => imageId(u) ?? u));
  const descImages = live?.descImages ?? [];
  const pickNo = (id: string | null) => (id ? picks.indexOf(id) + 1 : 0);
  const galleryIds = new Set((live?.images ?? []).map((u) => imageId(u)).filter((x): x is string => !!x));
  // Zdjęcia karty produktu (po identyfikatorze pliku) — pieczątka „K” w podglądzie.
  const cardIds = new Set(
    (live?.catalogImages ?? []).map((u) => imageId(u)).filter((x): x is string => !!x),
  );
  const cardInGallery = (live?.images ?? []).filter((u) => {
    const id = imageId(u);
    return !!id && cardIds.has(id);
  }).length;
  return (
    // `content-visibility: auto` — przeglądarka nie maluje ani nie układa wierszy poza ekranem. Przy setkach
    // ofert (tysiące kafli) to ona, a nie React, decydowała o „przycięciu” po kliknięciu (pomiar 03.12).
    <div className="inset-surface rounded-lg px-3 py-3 [contain-intrinsic-size:auto_180px] [content-visibility:auto]">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="pt-0.5">
          {selectable ? (
            <Checkbox checked={selected} onCheckedChange={() => onToggle(row.key)} aria-label={`Zaznacz ofertę ${offer.offerId}`} />
          ) : (
            <span className="inline-block h-[18px] w-[18px]" aria-hidden />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1 text-[13px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-foreground">{offer.accountLabel}</span>
            <a
              href={`https://allegro.pl/oferta/${offer.offerId}`}
              target="_blank"
              rel="noreferrer"
              className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
            >
              {offer.offerId} <ExternalLink className="h-3 w-3" />
            </a>
            {eligibility ? (
              <Badge variant={ELIGIBILITY_BADGE[eligibility]}>{ELIGIBILITY_LABEL[eligibility]}</Badge>
            ) : (
              <Badge variant="secondary">
                <Loader2 className="mr-1 h-3 w-3 animate-spin" /> odczyt
              </Badge>
            )}
            {offer.match === "probable" && (
              <Badge variant="warning">
                {offer.reason === "signature" ? "prawdopodobny — ta sama sygnatura" : "prawdopodobny — ta sama karta"}
              </Badge>
            )}
            {run && <Badge variant={RUN_BADGE[run.status]}>{run.status === "running" ? "zapisywanie…" : PUBLISH_STATUS_LABEL[run.status]}</Badge>}
            {live?.readState === "ok" && live.ean && offer.ean && live.ean !== offer.ean && (
              <Badge variant="destructive">EAN w Allegro: {live.ean}</Badge>
            )}
          </div>
          <div className="line-clamp-1 text-foreground/85">{live?.title || offer.title}</div>
          {run && run.status !== "running" && run.message && (
            <div className={`text-[12px] ${run.status === "ok" ? "text-success-ink" : run.status === "error" ? "text-destructive-ink" : "text-warning-ink"}`}>
              {run.message}
              {run.description && ` Opis: ${run.description}`}
              {run.otherChanged && run.otherChanged.length > 0 && ` Uwaga: w trakcie zmieniły się też inne pola oferty (${run.otherChanged.join(", ")}) — sprawdź ofertę.`}
            </div>
          )}
          {live?.readState !== "ok" && live?.message && <div className="text-[12px] text-destructive-ink">{live.message}</div>}
          {eligibility === "blocked" && live?.trustNote && <div className="text-[12px] text-destructive-ink">{live.trustNote}</div>}
          {eligibility === "uncertain" && live?.trustNote && (
            <div className="text-[12px] text-warning-ink">{live.trustNote} Po zapisie odczyt pokaże, czy zmiana weszła.</div>
          )}
          {live?.readState === "ok" && live.catImgs > 0 && (
            <div className="text-[12px] text-muted-foreground">
              + {live.catImgs} zdj. z karty produktu (liczą się do limitu {MAX_OFFER_IMAGES}, nie da się ich zmienić z oferty)
            </div>
          )}
        </div>
      </div>

      {live?.readState === "ok" && live.images.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 pl-[30px]">
          <div className="flex flex-wrap gap-1.5" aria-label="Galeria przed zmianą">
            {live.images.map((u, i) => {
              const id = imageId(u);
              const no = pickNo(id);
              const removed = !!plan?.ok && plan.removed.includes(u) && !heldIds.has(id ?? u);
              const fromCard = !!id && cardIds.has(id);
              return (
                <span key={`${u}#${i}`} className={removed ? "opacity-45" : undefined}>
                  <Tile
                    src={thumb(u)}
                    size={44}
                    label={String(i + 1)}
                    ring={no > 0 ? "target" : null}
                    mark={no > 0 ? `W${no}` : undefined}
                    pressed={selectable && id ? no > 0 : undefined}
                    badge={fromCard ? "K" : undefined}
                    title={
                      (no > 0
                        ? `Wybrane ${no} — kliknij, żeby odznaczyć`
                        : removed
                          ? "To zdjęcie zniknie z galerii"
                          : `Zdjęcie ${i + 1} — kliknij, żeby wybrać do podmiany albo usunięcia`) +
                      (fromCard ? " · Z KARTY PRODUKTU — Allegro potrafi zostawić je w galerii po zmianie." : "")
                    }
                    onClick={selectable && id ? () => onPick(row.key, id) : undefined}
                  />
                </span>
              );
            })}
          </div>
          {plan && selectable && (
            <>
              <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              {plan.ok ? (
                <div className="flex flex-wrap gap-1.5" aria-label="Galeria po zmianie">
                  {plan.after.map((e, i) => {
                    const n = newTokenIndex(e);
                    const slot = plan.slots[i];
                    // Klucz po pliku (i jego kolejnym wystąpieniu), nie po pozycji — przesunięte zdjęcie
                    // nie tworzy nowego <img> i nie pobiera się od nowa.
                    const occ = plan.after.slice(0, i).filter((x) => x === e).length;
                    return (
                      <Tile
                        key={`${e}#${occ}`}
                        src={n !== null ? newUrls[n] ?? null : thumb(e)}
                        size={44}
                        label={String(i + 1)}
                        ring={n !== null ? "new" : changed.has(i + 1) && slot?.kind === "moved" ? "moved" : null}
                        title={n !== null ? `Nowe zdjęcie ${n + 1}` : slot?.kind === "moved" ? `Przesunięte z pozycji ${slot.from}` : undefined}
                      />
                    );
                  })}
                  {held.map((u, i) => (
                    <Tile
                      key={`held${u}#${i}`}
                      src={thumb(u)}
                      size={44}
                      label={String(plan.after.length + i + 1)}
                      ring="moved"
                      badge="O"
                      title="Zostanie w galerii: to zdjęcie jest w OPISIE oferty, a Allegro trzyma w galerii każde zdjęcie z opisu. Włącz „Zmień też zdjęcia w opisie”, żeby zniknęło."
                    />
                  ))}
                </div>
              ) : (
                <span className="text-[12px] text-destructive-ink">{plan.issues.map((x) => x.message).join(" ")}</span>
              )}
            </>
          )}
          {live.catalogImages && live.catalogImages.length > 0 && (
            <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>Z karty produktu:</span>
              {live.catalogImages.map((u, i) => (
                <Tile
                  key={`k${u}#${i}`}
                  src={thumb(u)}
                  size={32}
                  badge="K"
                  title="Zdjęcie z karty produktu — z poziomu oferty nie da się go zmienić ani usunąć; Allegro potrafi zostawić je na końcu galerii po zmianie."
                />
              ))}
              {cardInGallery > 0 && (
                <span className="text-warning-ink">
                  {cardInGallery === 1 ? "1 zdjęcie galerii jest" : `${cardInGallery} zdjęć galerii jest`} z karty produktu (pieczątka „K”).
                </span>
              )}
            </div>
          )}
          {descImages.length > 0 && (
            <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground" aria-label="Zdjęcia w opisie">
              <span>W opisie:</span>
              {descImages.map((u, i) => {
                const goes = !!desc && desc.actions.length > 0 && desc.after[i] !== u;
                const id = imageId(u);
                const no = pickNo(id);
                // Allegro trzyma w galerii każde zdjęcie z opisu, więc wybór idzie po tym samym pliku w galerii.
                const canPick = selectable && !!id && galleryIds.has(id);
                return (
                  <span key={`d${u}#${i}`} className={goes ? "opacity-45" : undefined}>
                    <Tile
                      src={thumb(u)}
                      size={32}
                      badge="O"
                      ring={no > 0 ? "target" : null}
                      mark={no > 0 ? `W${no}` : undefined}
                      pressed={canPick ? no > 0 : undefined}
                      title={
                        (goes
                          ? desc?.after[i] === null
                            ? "Zniknie z opisu (nie ma dla niego nowego zdjęcia)"
                            : "Zostanie podmienione w opisie"
                          : "Zdjęcie z opisu oferty — Allegro trzyma je też w galerii") +
                        (canPick ? (no > 0 ? ` · wybrane ${no} — kliknij, żeby odznaczyć` : " · kliknij, żeby wybrać") : "")
                      }
                      onClick={canPick ? () => onPick(row.key, id) : undefined}
                    />
                  </span>
                );
              })}
              {desc && desc.actions.length > 0 && plan?.ok && selectable && (
                <>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  {desc.after.map((e, i) => {
                    if (e === null) return null;
                    const n = newTokenIndex(e);
                    return (
                      <Tile
                        key={`da${e}#${i}`}
                        src={n !== null ? newUrls[n] ?? null : thumb(e)}
                        size={32}
                        ring={n !== null ? "new" : null}
                        title={n !== null ? `Nowe zdjęcie ${n + 1}` : "Bez zmian"}
                      />
                    );
                  })}
                  <span>
                    opis: podmienione {desc.replaced}
                    {desc.removed > 0 ? `, usunięte ${desc.removed}` : ""}
                  </span>
                </>
              )}
              {held.length > 0 && selectable && (
                <span className="text-warning-ink">
                  {plHeldPhotos(held.length)} w galerii (pieczątka „O”), bo{" "}
                  {held.length === 1 ? "jest" : "są"} w opisie.
                </span>
              )}
              {live.descUnsupported && (
                <span className="text-warning-ink">Opisu nie da się bezpiecznie zmienić: {live.descUnsupported}</span>
              )}
            </div>
          )}
          {pickMode && selectable && (
            <div className="flex w-full flex-wrap items-center gap-2 text-[12px]">
              {picks.length === 0 ? (
                <span className="text-muted-foreground">
                  Kliknij zdjęcia tej oferty (w galerii albo w opisie), które chcesz podmienić albo usunąć.
                </span>
              ) : (
                <>
                  <span className="text-foreground">
                    Wybrane: {picks.length}
                    {newUrls.length > 0
                      ? ` → nowe: ${Math.min(picks.length, newUrls.length)}${newUrls.length > picks.length ? ` + ${newUrls.length - picks.length} dodatkowe za W${picks.length}` : ""}${picks.length > newUrls.length ? `, usunięte: ${picks.length - newUrls.length}` : ""}`
                      : " — znikną (brak nowych zdjęć)"}
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={() => onCopyPicks(row.key)}>
                    Ten sam wybór w zaznaczonych ofertach
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => onClearPicks(row.key)}>
                    <X /> Wyczyść wybór
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// ---- Edytor ------------------------------------------------------------------------------------------

export function EanPhotoEditor() {
  const [target, setTarget] = useSessionState<EditorTarget | null>(EDITOR_TARGET_KEY, null);
  const [preparedFor, setPreparedFor] = useSessionState<string | null>("ean.editor.preparedFor", null);
  const [prepared, setPrepared] = useSessionState<Record<string, PreparedOffer>>("ean.editor.prepared", {});
  const [progress, setProgress] = useSessionState<{ done: number; total: number } | null>("ean.editor.progress", null);
  const [prepError, setPrepError] = useSessionState<string | null>("ean.editor.error", null);
  const [selected, setSelected] = useSessionState<string[]>("ean.editor.selected", []);
  const [files, setFiles] = useSessionState<NewFile[]>("ean.editor.files", []);
  const [mode, setMode] = useSessionState<PhotoMode>("ean.editor.mode", "replace-main");
  const [position, setPosition] = useSessionState("ean.editor.position", "1");
  // Tryb „wybrane zdjęcia”: wybór OSOBNO w każdej ofercie (klucz `konto:oferta` → `imageId` w kolejności klikania).
  // Każde konto ma własne kopie plików, więc ten sam „przód” ma w różnych ofertach różne identyfikatory.
  const [picked, setPicked] = useSessionState<Record<string, string[]>>("ean.editor.picked", {});
  const [conflictAck, setConflictAck] = useSessionState("ean.editor.conflictAck", false);
  const [shown, setShown] = useSessionState("ean.editor.shown", ROWS_PAGE);
  const [allowModel, setAllowModel] = useSessionState("ean.editor.allowModel", false);
  const [modelCached, setModelCached] = useSessionState<boolean | null>("ean.editor.modelCached", null);
  const [modelProgress, setModelProgress] = useSessionState<{ loaded: number; total: number } | null>("ean.editor.modelProgress", null);
  const [consentFor, setConsentFor] = React.useState<string | null>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const abortRef = useSessionRef<AbortController | null>("ean.editor.abort", null);
  const workerRef = useSessionRef<Worker | null>("ean.editor.worker", null);
  /** Zadania wysłane do wątku i jeszcze bez odpowiedzi — dopóki jakieś jest, wątku nie zamykamy. */
  const whiteJobsRef = useSessionRef<Set<string>>("ean.editor.whiteJobs", new Set());
  const workerIdleTimerRef = useSessionRef<number | null>("ean.editor.workerIdleTimer", null);
  // ---- publikacja (etap 4) ----
  const [run, setRun] = useSessionState<RunState | null>("ean.editor.run", null);
  const [publishOpen, setPublishOpen] = React.useState(false);
  const [bokNote, setBokNote] = useSessionState("ean.editor.note", "");
  // Domyślnie WŁĄCZONE (decyzja użytkownika 09.11): Allegro trzyma w galerii każde zdjęcie z opisu,
  // więc bez zmiany opisu usuwane zdjęcie wraca na koniec galerii. Nowy klucz — stary trzymał „wyłączone”.
  const [withDescription, setWithDescription] = useSessionState("ean.editor.descSync", true);
  const [typed, setTyped] = React.useState("");
  const publishAbortRef = useSessionRef<AbortController | null>("ean.editor.publishAbort", null);
  const [, setHistoryVersion] = useSessionState("ean.history.version", 0);
  const fileInput = React.useRef<HTMLInputElement>(null);

  // ---- odczyt na żywo --------------------------------------------------------------------------
  const runPrepare = React.useCallback(
    async (t: EditorTarget, keepSelection: boolean) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setPrepError(null);
      setPreparedFor(t.id);
      if (!keepSelection) {
        setPrepared({});
        setSelected([]);
        setPicked({});
        setConflictAck(false);
        setShown(ROWS_PAGE);
        // Wyniki publikacji dotyczą poprzedniego celu — nowy cel zaczyna od czystej karty
        // (trwająca publikacja i tak pisze tylko do swojej operacji, patrz `opId`).
        setRun((prev) => (prev?.running ? prev : null));
      }
      const refs = t.offers.map((o) => ({ accountId: o.accountId, offerId: o.offerId }));
      setProgress({ done: 0, total: refs.length });
      const fresh: Record<string, PreparedOffer> = {};
      try {
        for (let i = 0; i < refs.length; i += PREPARE_CHUNK) {
          const res = await fetch("/api/ean-photos/prepare", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refs: refs.slice(i, i + PREPARE_CHUNK) }),
            signal: ac.signal,
          });
          const body = await res.json();
          if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
          for (const o of body.offers as PreparedOffer[]) fresh[`${o.accountId}:${o.offerId}`] = o;
          setPrepared((prev) => ({ ...(keepSelection ? prev : {}), ...fresh }));
          setProgress({ done: Math.min(refs.length, i + PREPARE_CHUNK), total: refs.length });
        }
        if (!keepSelection) {
          const sel: string[] = [];
          for (const o of t.offers) {
            const key = `${o.accountId}:${o.offerId}`;
            const live = fresh[key];
            if (!live) continue;
            const el = offerEligibility({ readState: live.readState, status: live.status, imageCount: live.images.length, trust: live.trust });
            if (defaultSelected(o.match, el)) sel.push(key);
          }
          setSelected(sel);
        } else {
          // Po odświeżeniu odznaczamy tylko oferty, których już nie da się zmienić.
          setSelected((prev) =>
            prev.filter((key) => {
              const live = fresh[key];
              if (!live) return true;
              return isSelectable(offerEligibility({ readState: live.readState, status: live.status, imageCount: live.images.length, trust: live.trust }));
            }),
          );
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        setPrepError(err instanceof Error ? err.message : String(err));
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null;
          setProgress(null);
        }
      }
    },
    [abortRef, setConflictAck, setPicked, setPrepError, setPrepared, setPreparedFor, setProgress, setRun, setSelected, setShown],
  );

  React.useEffect(() => {
    if (target && preparedFor !== target.id) void runPrepare(target, false);
  }, [target, preparedFor, runPrepare]);

  // ---- pliki -----------------------------------------------------------------------------------
  const addFiles = async (list: FileList | File[]) => {
    const arr = Array.from(list);
    if (arr.length === 0) return;
    const read = await Promise.all(arr.map((f) => readNewFile(f)));
    const known = new Set(files.map((f) => f.sha256));
    const fresh: NewFile[] = [];
    for (const f of read) {
      if (known.has(f.sha256)) {
        URL.revokeObjectURL(f.url);
        toast.message(`„${f.name}” jest już na liście — pominięto.`);
        continue;
      }
      known.add(f.sha256);
      fresh.push(f);
    }
    if (fresh.length) setFiles((prev) => [...prev, ...fresh]);
  };

  const removeFile = (id: string) => {
    setFiles((prev) => {
      const f = prev.find((x) => x.id === id);
      if (f) {
        URL.revokeObjectURL(f.url);
        if (f.white?.url) URL.revokeObjectURL(f.white.url);
      }
      return prev.filter((x) => x.id !== id);
    });
  };

  const moveFile = (id: string, dir: -1 | 1) => {
    setFiles((prev) => {
      const i = prev.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = prev.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  const patchFile = React.useCallback(
    (id: string, patch: Partial<NewFile>) => setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f))),
    [setFiles],
  );

  // ---- białe tło (Worker z zakładki 08) ----------------------------------------------------------------
  /**
   * Wątek bez pracy przez WORKER_IDLE_MS → zamknięty (jak w 08). Model to 1–2 GB pamięci karty i karty
   * graficznej; bez tego zostawał do przeładowania strony, także po wyjściu z narzędzia (pomiar 17.12.2026).
   * Plik modelu zostaje w pamięci podręcznej przeglądarki — następna obróbka nie pobiera go ponownie.
   */
  const releaseWorkerWhenIdle = React.useCallback(() => {
    if (workerIdleTimerRef.current !== null) window.clearTimeout(workerIdleTimerRef.current);
    workerIdleTimerRef.current = window.setTimeout(() => {
      workerIdleTimerRef.current = null;
      if (whiteJobsRef.current.size > 0) return; // w międzyczasie przyszła praca
      workerRef.current?.terminate();
      workerRef.current = null;
    }, WORKER_IDLE_MS);
  }, [whiteJobsRef, workerIdleTimerRef, workerRef]);

  const getWorker = React.useCallback((): Worker => {
    if (workerIdleTimerRef.current !== null) {
      window.clearTimeout(workerIdleTimerRef.current);
      workerIdleTimerRef.current = null;
    }
    if (!workerRef.current) {
      const worker = new Worker(new URL("../lib/thumbnail-fix-worker.ts", import.meta.url));
      worker.onmessage = async (event: MessageEvent<FixWorkerOut>) => {
        const msg = event.data;
        if (msg.type === "processed") whiteJobsRef.current.delete(msg.id);
        if (msg.type !== "model-progress" && whiteJobsRef.current.size === 0) releaseWorkerWhenIdle();
        if (msg.type === "model-progress") {
          setModelProgress({ loaded: msg.loaded, total: msg.total });
          if (msg.loaded >= msg.total) setModelCached(true);
          return;
        }
        if (msg.type === "model-status") {
          setModelCached(msg.cached);
          return;
        }
        if (msg.type !== "processed") return;
        const fileId = msg.id.split("#")[0];
        const trimDot = (t: string) => t.trim().replace(/\.+$/, "");
        if (!msg.ok) {
          patchFile(fileId, {
            useWhite: false,
            white: { state: "failed", error: trimDot(msg.error), modelWanted: /model/i.test(msg.error) },
          });
          return;
        }
        const r: ProcessedImage = msg.result;
        const failures = [...r.qc.failures, ...r.encoded.failures];
        if (!r.qc.passed || r.encoded.failures.length > 0) {
          patchFile(fileId, {
            useWhite: false,
            white: {
              state: "failed",
              url: URL.createObjectURL(r.blob),
              engine: ENGINE_LABEL[r.engine],
              error:
                (failures.length ? failures.map((f) => QC_LABEL[f.code as keyof typeof QC_LABEL] ?? f.message).join(", ") : "kontrola jakości nie przeszła") +
                (r.modelSkipped ? ` — ${trimDot(r.modelSkipped)}` : ""),
              modelWanted: !!r.modelSkipped,
              ms: r.ms,
            },
          });
          return;
        }
        const sha = await sha256Hex(await r.blob.arrayBuffer());
        patchFile(fileId, {
          useWhite: true,
          white: {
            state: "ok",
            url: URL.createObjectURL(r.blob),
            blob: r.blob,
            sha256: sha,
            width: r.width,
            height: r.height,
            engine: ENGINE_LABEL[r.engine],
            warnings: r.qc.warnings.map((w) => QC_LABEL[w.code as keyof typeof QC_LABEL] ?? w.message),
            ms: r.ms,
          },
        });
      };
      // Awaria wątku (np. brak pamięci przy modelu) NIE może zostawić „w toku” na zawsze:
      // każde czekające zdjęcie dostaje błąd (do ponowienia), wątek idzie do kosza.
      const fail = (reason: string) => {
        console.error("[ean-photos] wątek obróbki:", reason);
        worker.terminate();
        if (workerRef.current !== worker) return;
        workerRef.current = null;
        const pending = Array.from(whiteJobsRef.current);
        whiteJobsRef.current.clear();
        for (const id of pending) {
          patchFile(id.split("#")[0], {
            useWhite: false,
            white: { state: "failed", error: `Obróbka przerwana (${reason})`, modelWanted: false },
          });
        }
        if (pending.length > 0) toast.error(`Białe tło: obróbka przerwała się (${reason}). Spróbuj ponownie.`);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "błąd wątku");
      };
      worker.onmessageerror = () => fail("nieczytelna wiadomość z wątku");
      workerRef.current = worker;
      worker.postMessage({ type: "model-status" });
    }
    return workerRef.current;
  }, [patchFile, releaseWorkerWhenIdle, setModelCached, setModelProgress, whiteJobsRef, workerIdleTimerRef, workerRef]);

  const startWhite = (f: NewFile, withModel: boolean) => {
    if (f.white?.url) URL.revokeObjectURL(f.white.url);
    patchFile(f.id, { white: { state: "working" } });
    const job: FixJob = {
      id: `${f.id}#${Date.now()}`,
      url: f.url,
      engine: "auto",
      allowModel: withModel || allowModel || modelCached === true,
      candidateHasOverlay: false,
    };
    const worker = getWorker();
    whiteJobsRef.current.add(job.id);
    worker.postMessage({ type: "process", job });
  };

  /** Tło niejednolite wymaga modelu — pytamy o zgodę (jednorazowe pobranie). */
  const requestWhite = (f: NewFile) => {
    const needsModel = f.bg === "mixed" || f.white?.modelWanted === true;
    if (needsModel && !allowModel && modelCached !== true) {
      setConsentFor(f.id);
      return;
    }
    startWhite(f, false);
  };

  // ---- nowe zdjęcie = zdjęcie, które już jest w galerii? (12.10: Allegro dołożyło wtedy kopię) ----------
  const phashRef = useSessionRef<Map<string, string | null>>("ean.editor.phash", new Map());
  const [dupes, setDupes] = React.useState<Record<string, DupeInfo>>({});
  const fileSig = files.map((f) => `${f.id}:${f.useWhite ? 1 : 0}`).join("|");
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cache = phashRef.current;
      const galleryIds = new Map<string, string>(); // imageId → adres
      for (const live of Object.values(prepared)) {
        for (const u of live.readState === "ok" ? live.images : []) {
          const id = imageId(u);
          if (id && !galleryIds.has(id) && galleryIds.size < DUPE_SCAN_MAX) galleryIds.set(id, u);
        }
      }
      if (files.length === 0 || galleryIds.size === 0) {
        if (!cancelled) setDupes({});
        return;
      }
      for (const [id, u] of galleryIds) {
        if (cancelled) return;
        if (!cache.has(`g:${id}`)) cache.set(`g:${id}`, await phashOf(allegroThumbnailUrl(u) ?? u));
      }
      const out: Record<string, DupeInfo> = {};
      for (const f of files) {
        const key = `f:${f.sha256}`;
        if (!cache.has(key)) cache.set(key, await phashOf(f.url));
        const h = cache.get(key);
        if (!h) continue;
        const same = new Set<string>();
        for (const [id] of galleryIds) {
          const g = cache.get(`g:${id}`);
          if (g && hammingDistance(g, h) <= SAME_PHOTO_BITS) same.add(id);
        }
        if (same.size === 0) continue;
        const hits = Object.values(prepared).filter(
          (live) => live.readState === "ok" && live.images.some((u) => same.has(imageId(u) ?? "")),
        );
        if (hits.length > 0) {
          const ex = hits[0];
          const pos = ex.images.findIndex((u) => same.has(imageId(u) ?? "")) + 1;
          out[f.id] = { offers: hits.length, example: `${ex.accountLabel}, oferta ${ex.offerId}, pozycja ${pos}` };
        }
      }
      if (!cancelled) setDupes(out);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileSig, prepared, phashRef]);

  // ---- plan --------------------------------------------------------------------------------------------
  const newImages: NewImage[] = React.useMemo(() => files.map((f) => ({ sha256: effective(f).sha256 })), [files]);
  const newUrls = React.useMemo(() => files.map((f) => effective(f).url), [files]);
  const filesOk = files.every((f) => f.check.ok) && !files.some((f) => f.white?.state === "working");
  const pickMode = mode === "replace-picked";
  // Plan liczymy, gdy pliki są gotowe; „wybrane zdjęcia” bez nowych plików = samo usunięcie wybranych.
  const filesReady = filesOk && (files.length > 0 || pickMode);
  const posNum = Number(position);
  const change = React.useMemo(
    () => ({
      mode,
      position: mode === "replace-at" || mode === "insert-at" ? posNum : null,
    }),
    [mode, posNum],
  );

  // Pamięć wierszy: wiersz liczy się od nowa tylko, gdy zmieniło się coś, od czego zależy. Kliknięcie
  // zdjęcia w jednej ofercie przelicza i przerysowuje tylko ją (`OfferRow` jest `React.memo`), nie setki
  // kafli we wszystkich ofertach — przy dużych grupach to różnica między płynnym a „zawieszonym” widokiem.
  const rowCache = React.useRef(new Map<string, { deps: readonly unknown[]; row: RowData }>());
  const rows: RowData[] = React.useMemo(() => {
    if (!target) return [];
    const cache = rowCache.current;
    const out = target.offers.map((offer) => {
      const key = `${offer.accountId}:${offer.offerId}`;
      const live = prepared[key] ?? null;
      const picks = picked[key] ?? NO_PICKS;
      const deps = [offer, live, pickMode ? picks : null, change, newImages, filesReady, withDescription] as const;
      const hit = cache.get(key);
      if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.row;
      const eligibility = live
        ? offerEligibility({ readState: live.readState, status: live.status, imageCount: live.images.length, trust: live.trust })
        : null;
      // W trybie „wybrane zdjęcia” oferta bez wyboru nie ma planu (zostaje bez zmian) — to nie jest jej problem.
      const plan =
        live && eligibility && isSelectable(eligibility) && filesReady && (!pickMode || picks.length > 0)
          ? planGallery(live.images, { ...change, picked: pickMode ? picks : null }, newImages, {
              maxImages: MAX_OFFER_IMAGES,
              catalogImages: live.catImgs,
            })
          : null;
      // Opis: zdjęcia, które znikają z galerii, a są w opisie, zmieniamy razem z galerią (inaczej
      // Allegro je zostawi). Wyłączone albo opis nie do edycji → podgląd pokazuje, co zostanie.
      const descImages = live?.descImages ?? [];
      const desc = plan?.ok && withDescription && !live?.descUnsupported ? planDescription(plan, descImages) : null;
      const held = plan?.ok ? descriptionHeld(plan, descImages, desc?.actions ?? []) : [];
      const row: RowData = {
        key,
        offer,
        live,
        eligibility,
        plan,
        desc: desc && desc.actions.length > 0 ? desc : null,
        held,
        picks,
        run: null,
      };
      cache.set(key, { deps, row });
      return row;
    });
    if (cache.size > out.length * 2 + 50) {
      const keep = new Set(out.map((r) => r.key));
      for (const k of cache.keys()) if (!keep.has(k)) cache.delete(k);
    }
    return out;
  }, [target, prepared, picked, pickMode, change, newImages, filesReady, withDescription]);
  // Ta sama zasada dla wyników publikacji: nowy obiekt tylko dla oferty, której wynik się zmienił.
  const viewCache = React.useRef(new Map<string, { row: RowData; item: RunItem | null; view: RowData }>());
  const viewRows: RowData[] = React.useMemo(() => {
    if (!run) return rows;
    const cache = viewCache.current;
    return rows.map((r) => {
      const item = run.items[r.key] ?? null;
      const hit = cache.get(r.key);
      if (hit && hit.row === r && hit.item === item) return hit.view;
      const view = { ...r, run: item };
      cache.set(r.key, { row: r, item, view });
      return view;
    });
  }, [rows, run]);

  const selectedSet = React.useMemo(() => new Set(selected), [selected]);
  const summary = React.useMemo(
    () =>
      summarizePlans(
        rows.map((r) => ({ accountId: r.offer.accountId, selected: selectedSet.has(r.key), plan: r.plan, description: r.desc, held: r.held })),
      ),
    [rows, selectedSet],
  );
  const conflicts = React.useMemo(
    () =>
      mainPhotoConflicts(
        rows
          .filter((r) => selectedSet.has(r.key) && r.plan?.ok)
          .map((r) => ({
            key: r.key,
            ean: (r.live?.readState === "ok" ? r.live.ean : null) ?? r.offer.ean,
            mainSha: r.plan ? newMainSha(r.plan, newImages) : null,
          })),
      ),
    [rows, selectedSet, newImages],
  );
  const conflictSig = conflicts.map((c) => `${c.sha}:${c.keys.join(",")}`).join("|");
  React.useEffect(() => {
    setConflictAck(false);
  }, [conflictSig, setConflictAck]);

  const counts = React.useMemo(() => {
    const c: Record<Eligibility, number> = { editable: 0, uncertain: 0, blocked: 0, ended: 0, "catalog-only": 0, gone: 0, error: 0 };
    for (const r of rows) if (r.eligibility) c[r.eligibility]++;
    return c;
  }, [rows]);

  const toggle = React.useCallback(
    (key: string) => setSelected((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key])),
    [setSelected],
  );
  /** Kliknięcie zdjęcia (galeria albo opis): przełącza wybór w TEJ ofercie i włącza tryb „wybrane zdjęcia”. */
  const onPick = React.useCallback(
    (key: string, id: string) => {
      setMode("replace-picked");
      let added = false;
      setPicked((prev) => {
        const cur = prev[key] ?? [];
        added = !cur.includes(id);
        const next = added ? [...cur, id] : cur.filter((x) => x !== id);
        const out = { ...prev };
        if (next.length > 0) out[key] = next;
        else delete out[key];
        return out;
      });
      // Klik w zdjęcie oferty to jednoznaczny wybór tej oferty (zasada D-28) — zaznaczamy ją.
      if (added) setSelected((prev) => (prev.includes(key) ? prev : [...prev, key]));
    },
    [setMode, setPicked, setSelected],
  );
  const onClearPicks = React.useCallback(
    (key: string) =>
      setPicked((prev) => {
        if (!(key in prev)) return prev;
        const out = { ...prev };
        delete out[key];
        return out;
      }),
    [setPicked],
  );
  // Do „Ten sam wybór w zaznaczonych ofertach” — aktualne dane bez przebudowy funkcji (stabilny `onCopyPicks`).
  const copyCtx = React.useRef({ prepared, selected, picked });
  React.useEffect(() => {
    copyCtx.current = { prepared, selected, picked };
  }, [prepared, selected, picked]);
  const onCopyPicks = React.useCallback(
    (fromKey: string) => {
      const { prepared: prep, selected: sel, picked: pk } = copyCtx.current;
      const src = pk[fromKey] ?? [];
      const srcLive = prep[fromKey];
      if (src.length === 0 || !srcLive || srcLive.readState !== "ok") return;
      const positions = src.map((id) => srcLive.images.findIndex((u) => imageId(u) === id));
      const next: Record<string, string[]> = { ...pk };
      let done = 0;
      const missed: string[] = [];
      for (const key of sel) {
        if (key === fromKey) continue;
        const live = prep[key];
        if (!live || live.readState !== "ok") continue;
        const el = offerEligibility({ readState: live.readState, status: live.status, imageCount: live.images.length, trust: live.trust });
        if (!isSelectable(el)) continue;
        const ids = live.images.map((u) => imageId(u));
        const out: string[] = [];
        let ok = true;
        src.forEach((id, k) => {
          // Najpierw ten sam plik (to samo konto), inaczej ta sama pozycja w galerii.
          let hit: string | null = ids.includes(id) ? id : null;
          if (!hit) {
            const p = positions[k];
            hit = p >= 0 && p < ids.length ? ids[p] : null;
          }
          if (!hit || out.includes(hit)) ok = false;
          else out.push(hit);
        });
        // Częściowy wybór sparowałby nowe zdjęcia z innymi starymi — taką ofertę zostawiamy bez zmian.
        if (!ok) {
          missed.push(`${live.accountLabel} ${live.offerId}`);
          continue;
        }
        next[key] = out;
        done++;
      }
      setPicked(next);
      if (done === 0 && missed.length === 0) {
        toast.message("Zaznacz checkboxem oferty, do których skopiować wybór.");
        return;
      }
      const msg = `Ten sam wybór w ${plOffersLoc(done)}.${missed.length ? ` Pominięto ${plOffersAcc(missed.length)} — nie da się dopasować wszystkich wybranych zdjęć (np. krótsza galeria): ${missed.slice(0, 3).join(", ")}${missed.length > 3 ? "…" : ""}.` : ""}`;
      if (missed.length) toast.warning(msg);
      else toast.success(msg);
    },
    [setPicked],
  );

  const range = newImagesRange(mode);
  const fileProblem =
    files.length === 0
      ? pickMode
        ? null
        : "Dodaj nowe zdjęcie."
      : range.max !== null && files.length > range.max
        ? `Tryb „${PHOTO_MODE_LABEL[mode]}” przyjmuje jedno zdjęcie — wgrano ${files.length}.`
        : !files.every((f) => f.check.ok)
          ? "Usuń pliki z błędami."
          : files.some((f) => f.white?.state === "working")
            ? "Trwa obróbka tła…"
            : null;

  // Pierwsze nowe zdjęcie trafi na miniaturę — wtedy podpowiedź o tle jest najważniejsza.
  const pickedMainIdx = React.useMemo(() => {
    if (!pickMode) return -1;
    for (const r of rows) {
      const n = r.plan?.ok && selectedSet.has(r.key) ? newTokenIndex(r.plan.after[0]) : null;
      if (n !== null) return n;
    }
    return -1;
  }, [pickMode, rows, selectedSet]);
  const mainFileIdx = pickMode
    ? pickedMainIdx
    : mode === "replace-main" || mode === "replace-all" || (mode === "insert-at" && posNum === 1)
      ? 0
      : -1;

  if (!target) {
    return (
      <p className="text-[13px] text-muted-foreground">
        Wyszukaj ofertę albo linię w kroku 2 i kliknij „Zmień zdjęcia” — tu pojawią się oferty z tym EAN-em, ich aktualne
        galerie (odczytane na żywo z Allegro) i podgląd zmiany. Ten krok niczego nie zapisuje w Allegro.
      </p>
    );
  }

  const selectableRows = rows.filter((r) => r.eligibility && isSelectable(r.eligibility));
  const selectedNoPicks = pickMode ? selectableRows.filter((r) => selectedSet.has(r.key) && r.picks.length === 0).length : 0;
  const loading = progress !== null;

  // ---- publikacja (etap 4) -------------------------------------------------------------------------
  const toPublish = viewRows.filter((r) => selectedSet.has(r.key) && r.plan?.ok);
  const publishBlocker = run?.running
    ? "Publikacja trwa."
    : loading
      ? "Trwa odczyt ofert z Allegro."
      : fileProblem
        ? fileProblem
        : toPublish.length === 0
          ? "Zaznacz oferty do zmiany."
          : conflicts.length > 0 && !conflictAck
            ? "Potwierdź ostrzeżenie o zdjęciu głównym dla różnych EAN-ów."
            : null;
  const publishAccounts = [...new Set(toPublish.map((r) => r.offer.accountId))].map((id) => ({
    label: toPublish.find((r) => r.offer.accountId === id)?.offer.accountLabel ?? id,
    n: toPublish.filter((r) => r.offer.accountId === id).length,
  }));
  const needsTyped = toPublish.length >= TYPED_CONFIRM_FROM;

  /** Wgranie jednego pliku na konto; ponowienie przy braku odpowiedzi / 429 / 5xx (sierota wygaśnie sama). */
  const uploadOne = async (accountId: string, blob: Blob): Promise<string> => {
    let last = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`/api/ean-photos/upload?accountId=${encodeURIComponent(accountId)}&dryRun=false`, {
          method: "POST",
          headers: { "Content-Type": blob.type || "image/jpeg" },
          body: blob,
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && typeof body?.url === "string") return body.url;
        last = body?.error ?? `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) break;
      } catch (err) {
        last = err instanceof Error ? err.message : String(err);
      }
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
    throw new Error(last || "nieznany błąd");
  };

  const publish = async () => {
    const list = toPublish.slice();
    const t = target;
    const opId = `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const modeNow = mode;
    const meta = { id: opId, note: bokNote.trim(), ean: t.ean, title: t.title, mode: PHOTO_MODE_LABEL[modeNow], files: files.map((f) => f.name) };
    const ac = new AbortController();
    publishAbortRef.current = ac;
    const final: Record<string, RunItem> = {};
    setRun({ opId, running: true, total: list.length, done: 0, items: Object.fromEntries(list.map((r) => [r.key, { status: "running", message: "" }])) });
    const update = (patch: Record<string, RunItem>) => {
      Object.assign(final, patch);
      setRun((prev) =>
        prev && prev.opId === opId
          ? { ...prev, items: { ...prev.items, ...patch }, done: prev.done + Object.keys(patch).length }
          : prev,
      );
    };
    const markAll = (rs: RowData[], item: RunItem) => update(Object.fromEntries(rs.map((r) => [r.key, item])));

    let blobs: Blob[] = [];
    try {
      blobs = await Promise.all(files.map((f) => uploadBlob(f)));
    } catch (err) {
      markAll(list, { status: "error", message: `Nie udało się przygotować pliku: ${err instanceof Error ? err.message : String(err)}` });
      list.length = 0;
    }

    const byAccount = new Map<string, RowData[]>();
    for (const r of list) byAccount.set(r.offer.accountId, [...(byAccount.get(r.offer.accountId) ?? []), r]);

    for (const [accountId, accRows] of byAccount) {
      const label = accRows[0].offer.accountLabel;
      if (ac.signal.aborted) {
        markAll(accRows, { status: "skipped", message: "Przerwano — nie podjęto próby." });
        continue;
      }
      // Wgrywamy na TO konto tuż przed zapisem jego ofert (Allegro kasuje niewykorzystany plik).
      const used = new Set<number>();
      for (const r of accRows) for (const e of r.plan?.after ?? []) {
        const n = newTokenIndex(e);
        if (n !== null) used.add(n);
      }
      const urls: string[] = [];
      let uploadError: string | null = null;
      for (const i of [...used].sort((a, b) => a - b)) {
        try {
          urls[i] = await uploadOne(accountId, blobs[i]);
        } catch (err) {
          uploadError = `Nie udało się wgrać zdjęcia N${i + 1} na konto ${label}: ${err instanceof Error ? err.message : String(err)}`;
          break;
        }
      }
      if (uploadError) {
        markAll(accRows, { status: "error", message: `${uploadError} — oferty tego konta bez zmian.` });
        continue;
      }

      for (let i = 0; i < accRows.length; i += APPLY_CHUNK) {
        const chunk = accRows.slice(i, i + APPLY_CHUNK);
        if (ac.signal.aborted) {
          markAll(chunk, { status: "skipped", message: "Przerwano — nie podjęto próby." });
          continue;
        }
        const ready: RowData[] = [];
        const payload = [];
        for (const r of chunk) {
          const plan = r.plan as GalleryPlan;
          const resolved = resolveTarget(plan.after, urls);
          // Opis zmienia się RAZEM z galerią (jednym zapisem na serwerze) — inaczej Allegro zostawi stare zdjęcie.
          const descResolved = resolveDescriptionActions(r.desc?.actions ?? [], urls);
          if (!resolved.ok || !descResolved.ok) {
            update({ [r.key]: { status: "error", message: "Brak adresu nowego zdjęcia na tym koncie — nic nie zapisano." } });
            continue;
          }
          ready.push(r);
          payload.push({
            accountId,
            offerId: r.offer.offerId,
            expected: plan.before,
            target: resolved.images,
            description: descResolved.actions,
          });
        }
        if (payload.length === 0) continue;
        try {
          // Bez sygnału przerwania: zapis, który już wyszedł, musi wrócić z wynikiem.
          const res = await fetch("/api/ean-photos/apply", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ op: meta, dryRun: false, items: payload }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body) {
            // 4xx = serwer odmówił CAŁEGO żądania przed zapisem; 5xx/brak treści = nie wiadomo.
            const unknown = res.status >= 500 || !body;
            markAll(ready, {
              status: unknown ? "pending" : "error",
              message: unknown
                ? `Serwer nie odpowiedział poprawnie (HTTP ${res.status}) — nie wiadomo, czy zapis przeszedł. Odśwież z Allegro i sprawdź galerię.`
                : body?.error ?? `HTTP ${res.status}`,
            });
            continue;
          }
          const patch: Record<string, RunItem> = {};
          for (const x of body.results as Array<{
            accountId: string;
            offerId: string;
            status: PublishStatus;
            message: string;
            description?: { status: string };
            otherChanged?: string[];
          }>) {
            patch[`${x.accountId}:${x.offerId}`] = {
              status: x.status,
              message: x.message,
              description: x.description ? DESCRIPTION_LABEL[x.description.status] : undefined,
              otherChanged: x.otherChanged,
            };
          }
          update(patch);
          if (body.historyError) toast.warning(body.historyError);
        } catch {
          markAll(ready, {
            status: "pending",
            message: "Brak odpowiedzi serwera — nie wiadomo, czy zapis przeszedł. Odśwież z Allegro i sprawdź galerię.",
          });
        }
      }
    }

    setRun((prev) => (prev && prev.opId === opId ? { ...prev, running: false } : prev));
    publishAbortRef.current = null;
    const vals = Object.values(final);
    const n = (s: RunItem["status"]) => vals.filter((v) => v.status === s).length;
    const okKeys = Object.entries(final).filter(([, v]) => v.status === "ok").map(([k]) => k);
    // Zmienione oferty odznaczamy — drugi przebieg nie może po cichu powtórzyć zmiany.
    setSelected((prev) => prev.filter((k) => !okKeys.includes(k)));
    // Ich wybór zdjęć też — tych zdjęć już w galerii nie ma.
    if (okKeys.length > 0) {
      setPicked((prev) => {
        const out = { ...prev };
        for (const k of okKeys) delete out[k];
        return out;
      });
    }
    setHistoryVersion((v) => v + 1);
    const msg = `Zmieniono ${n("ok")} z ${vals.length}.${n("pending") ? ` NIEPOTWIERDZONE: ${n("pending")}.` : ""}${n("stale") ? ` Galeria zmieniła się od podglądu: ${n("stale")}.` : ""}${n("error") ? ` Błędy: ${n("error")}.` : ""}${n("skipped") ? ` Nie podjęto próby: ${n("skipped")}.` : ""}`;
    if (n("ok") === vals.length) toast.success(msg);
    else toast.warning(msg);
    void runPrepare(t, true);
  };

  return (
    <div className="space-y-5">
      {/* ---------------- nagłówek ---------------- */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-[14px] font-medium text-foreground">{target.title}</p>
          <p className="text-[13px] text-muted-foreground">
            {plOffersN(target.offers.length)} · kont: {new Set(target.offers.map((o) => o.accountId)).size}
            {target.offers.some((o) => o.match === "probable") &&
              ` · w tym ${target.offers.filter((o) => o.match === "probable").length} „prawdopodobnych” (niezaznaczone)`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void runPrepare(target, true)} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} Odśwież z Allegro
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={run?.running}
            onClick={() => {
              abortRef.current?.abort();
              setTarget(null);
              setPreparedFor(null);
            }}
          >
            <X /> Zamknij
          </Button>
        </div>
      </div>

      {loading && progress && (
        <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Odczyt ofert na żywo z Allegro: {progress.done} / {progress.total}
        </p>
      )}
      {prepError && (
        <p className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-[13px] text-destructive-ink" role="alert">
          Odczyt nie powiódł się: {prepError}
        </p>
      )}

      {/* ---------------- nowe zdjęcia ---------------- */}
      <SubPanel title="Nowe zdjęcia" icon={ImagePlus} hint="tylko w pamięci tej karty">
        <div className="space-y-3 p-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void addFiles(e.dataTransfer.files);
            }}
            className={`flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center text-[13px] transition-colors ${
              dragOver ? "border-champagne bg-champagne/10" : "border-hairline"
            }`}
          >
            <ImagePlus className="h-6 w-6 text-muted-foreground" aria-hidden />
            <span className="text-muted-foreground">Przeciągnij tu zdjęcia (JPEG, PNG, WEBP; min. {UPLOAD_MIN_LONGER_PX} px na dłuższym boku)</span>
            <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
              Wybierz pliki…
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {files.length > 0 && (
            <ol className="space-y-2">
              {files.map((f, i) => {
                const eff = effective(f);
                const notWhite = f.bg !== null && f.bg !== "white";
                return (
                  <li key={f.id} className="flex flex-wrap items-start gap-3 rounded-lg border border-hairline/60 p-2.5">
                    <div className="flex items-center gap-2">
                      <Tile src={f.url} size={64} label={`N${i + 1}`} title="Oryginał" />
                      {f.white && (
                        <>
                          <ArrowRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                          {f.white.state === "working" ? (
                            <span className="flex h-16 w-16 items-center justify-center rounded-md ring-1 ring-hairline/70">
                              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                            </span>
                          ) : (
                            <Tile src={f.white.url ?? null} size={64} ring={f.white.state === "ok" ? "new" : "target"} title="Wersja z białym tłem" />
                          )}
                        </>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1 text-[13px]">
                      <div className="truncate font-medium text-foreground">{f.name}</div>
                      <div className="text-muted-foreground">
                        {f.width}×{f.height} px · {fmtKb(f.bytes)}
                        {f.bg && ` · tło: ${BACKGROUND_LABEL[f.bg]}`}
                        {eff.white && " · użyta wersja z białym tłem"}
                      </div>
                      {f.check.errors.map((e) => (
                        <div key={e} className="text-destructive-ink">
                          {e}
                        </div>
                      ))}
                      {f.check.notes.map((n) => (
                        <div key={n} className="text-muted-foreground">
                          {n}
                        </div>
                      ))}
                      {dupes[f.id] && (
                        <div className="text-warning-ink">
                          To zdjęcie już jest w galerii {dupes[f.id].offers === 1 ? "1 oferty" : `${dupes[f.id].offers} ofert`} (np. {dupes[f.id].example}).
                          Wgranie go jeszcze raz nie zmieni tego, co widzą klienci — jeśli to ma być nowe zdjęcie produktu,
                          użyj pliku od dostawcy / z magazynu.
                        </div>
                      )}
                      {f.check.ok && notWhite && !eff.white && f.white?.state !== "working" && (
                        <div className={i === mainFileIdx ? "text-warning-ink" : "text-muted-foreground"}>
                          {i === mainFileIdx
                            ? "To zdjęcie będzie miniaturą, a jego tło nie jest czysto białe (Allegro wymaga RGB 255 na miniaturze). Użyj „Białe tło”."
                            : "Tło nie jest czysto białe — na miniaturze Allegro wymaga bieli; w dalszej galerii to dozwolone."}
                        </div>
                      )}
                      {f.white?.state === "failed" && (
                        <div className="text-destructive-ink">
                          Białe tło nie wyszło{f.white.engine ? ` (${f.white.engine})` : ""}: {f.white.error}. Zostaje oryginał.
                        </div>
                      )}
                      {f.white?.state === "ok" && (
                        <div className="text-success-ink">
                          Białe tło: kontrola jakości przeszła ({f.white.engine}
                          {f.white.ms ? `, ${(f.white.ms / 1000).toFixed(1)} s` : ""}).
                          {f.white.warnings && f.white.warnings.length > 0 && (
                            <span className="text-warning-ink"> Uwagi: {f.white.warnings.join(", ")}.</span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {f.check.ok && f.white?.state === "ok" && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
                          <Checkbox checked={f.useWhite} onCheckedChange={(v) => patchFile(f.id, { useWhite: v === true })} />
                          użyj białego tła
                        </label>
                      )}
                      {f.check.ok && (!f.white || f.white.state === "failed") && (
                        <Button type="button" size="sm" variant={notWhite ? "default" : "outline"} onClick={() => requestWhite(f)}>
                          <Sparkles /> {f.white?.modelWanted && !allowModel && modelCached !== true ? "Białe tło z modelem…" : "Białe tło"}
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="ghost" onClick={() => moveFile(f.id, -1)} disabled={i === 0} aria-label="Przesuń wyżej">
                        <ArrowUp />
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => moveFile(f.id, 1)} disabled={i === files.length - 1} aria-label="Przesuń niżej">
                        <ArrowDown />
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => removeFile(f.id)} aria-label="Usuń zdjęcie z listy">
                        <Trash2 />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {modelProgress && modelProgress.loaded < modelProgress.total && (
            <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Cpu className="h-3.5 w-3.5" /> Pobieranie modelu: {Math.round(modelProgress.loaded / 1_000_000)} z{" "}
              {Math.round(modelProgress.total / 1_000_000)} MB
            </p>
          )}
          <p className="text-[12px] text-muted-foreground">
            „Białe tło” liczy się na tym komputerze (koszt 0 zł): produkt piksel w piksel jak w oryginale, tło dokładnie białe,
            kwadrat. Bez modeli generatywnych. Sceny i cienie wymagają modelu segmentacji (jednorazowo ok. {MODEL_DOWNLOAD_MB} MB).
          </p>
        </div>
      </SubPanel>

      {/* ---------------- tryb ---------------- */}
      <SubPanel title="Co zrobić z galerią" icon={Images}>
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tryb zmiany">
            {PHOTO_MODES.map((m) => (
              <Button key={m} type="button" size="sm" role="radio" aria-checked={mode === m} variant={mode === m ? "selected" : "outline"} onClick={() => setMode(m)}>
                {PHOTO_MODE_LABEL[m]}
              </Button>
            ))}
          </div>
          <p className="text-[13px] text-muted-foreground">{PHOTO_MODE_NOTE[mode]}</p>
          {mode !== "insert-at" && (
            <label className="flex cursor-pointer items-start gap-2 text-[13px]">
              <Checkbox checked={withDescription} onCheckedChange={(v) => setWithDescription(v === true)} className="mt-0.5" />
              <span>
                Zmień też zdjęcia w <strong>opisie</strong> (zalecane). Allegro trzyma w galerii każde zdjęcie użyte w opisie —
                bez tej zmiany usuwane zdjęcie wraca na koniec galerii.{" "}
                {pickMode
                  ? "Wybrane zdjęcie, które jest w opisie, dostaje w opisie swoje nowe zdjęcie (W1 → N1, W2 → N2…), a gdy nowego dla niego nie ma — znika z opisu."
                  : "Zdjęcie z opisu dostaje nowe zdjęcie z tej samej pozycji galerii, a gdy nowych zdjęć jest mniej — znika z opisu."}{" "}
                Tekst opisu zostaje nietknięty; galeria i opis zapisują się razem.
              </span>
            </label>
          )}
          {pickMode && (
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="text-muted-foreground">
                {Object.keys(picked).length === 0
                  ? "Nic jeszcze nie wybrano — kliknij zdjęcia w galerii albo w opisie oferty niżej (znacznik W1, W2… pokazuje kolejność)."
                  : `Wybrane zdjęcia w ${plOffersLoc(Object.keys(picked).length)}. Nowych zdjęć: ${files.length}${files.length === 0 ? " — wybrane zdjęcia zostaną tylko usunięte." : "."}`}
              </span>
              {Object.keys(picked).length > 0 && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setPicked({})}>
                  <X /> Wyczyść wybór we wszystkich ofertach
                </Button>
              )}
            </div>
          )}
          {(mode === "replace-at" || mode === "insert-at") && (
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <Label htmlFor="ean-pos">Pozycja</Label>
              <Input
                id="ean-pos"
                type="number"
                min={1}
                max={MAX_OFFER_IMAGES}
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                className="w-20"
              />
              {mode === "replace-at" && (
                <span className="text-[12px] text-muted-foreground">
                  albo kliknij zdjęcia w ofercie niżej — przełączy na „Wybierz zdjęcia kliknięciem”
                </span>
              )}
              {mode === "insert-at" && (
                <span className="text-[12px] text-muted-foreground">
                  oferty z krótszą galerią (bez takiej pozycji) zostaną pominięte z komunikatem
                </span>
              )}
            </div>
          )}
        </div>
      </SubPanel>

      {/* ---------------- podsumowanie ---------------- */}
      <StatGrid>
        <Stat label="Do zmiany" value={summary.offers} tone="foil" hint={`zaznaczone, na ${plAccountsLoc(summary.accounts)}`} />
        <Stat label="Miniatura się zmieni" value={summary.mainChanged} />
        <Stat label="Zdjęć zniknie" value={summary.removedImages} tone={summary.removedImages > 0 ? "warning" : "default"} />
        <Stat
          label="Pominięte"
          value={counts.blocked + counts.ended + counts["catalog-only"] + counts.gone + counts.error + summary.withIssues}
          tone="warning"
          hint={[
            counts.blocked ? `zablokowane przez kartę: ${counts.blocked}` : null,
            counts.ended ? `zakończone: ${counts.ended}` : null,
            counts["catalog-only"] ? `tylko karta: ${counts["catalog-only"]}` : null,
            counts.gone + counts.error ? `błąd/brak: ${counts.gone + counts.error}` : null,
            summary.withIssues ? `problem w planie: ${summary.withIssues}` : null,
          ]
            .filter(Boolean)
            .join(" · ") || "brak"}
        />
      </StatGrid>

      {fileProblem && <p className="text-[13px] text-muted-foreground">{fileProblem} Podgląd „po” pojawi się, gdy zdjęcia będą gotowe.</p>}
      {summary.heldImages > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-[13px] text-warning-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {plHeldPhotos(summary.heldImages)} w galeriach
          (pieczątka „O”), bo {summary.heldImages === 1 ? "jest" : "są"} w opisie ofert, a opisu nie zmieniamy. Allegro trzyma w
          galerii każde zdjęcie z opisu.
        </p>
      )}
      {counts.uncertain > 0 && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-[13px] text-warning-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {plOffersN(counts.uncertain)}: nie udało się sprawdzić, czy karta produktu blokuje zdjęcia. Zostają zaznaczone — odczyt po
          zapisie pokaże, czy zmiana weszła.
        </p>
      )}

      {conflicts.length > 0 && (
        <div className="space-y-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2.5 text-[13px] text-destructive-ink" role="alert">
          <p className="flex items-start gap-2 font-medium">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            To samo nowe zdjęcie główne trafiłoby do ofert z RÓŻNYMI EAN-ami (
            {conflicts.flatMap((c) => c.eans).map((e) => e ?? "bez EAN-u").join(", ")}) — różne warianty dostałyby jedną miniaturę.
          </p>
          <label className="flex cursor-pointer items-center gap-2 text-foreground">
            <Checkbox checked={conflictAck} onCheckedChange={(v) => setConflictAck(v === true)} />
            Rozumiem — to ten sam produkt, zdjęcie główne jest właściwe dla wszystkich zaznaczonych ofert
          </label>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setSelected(selectableRows.filter((r) => r.offer.match === "same").map((r) => r.key))}
          disabled={loading}
        >
          Zaznacz wszystkie z tym EAN-em
        </Button>
        <Button size="sm" variant="outline" onClick={() => setSelected([])}>
          Odznacz wszystkie
        </Button>
        <span className="text-[12px] text-muted-foreground">
          zaznaczono {selected.length} z {selectableRows.length} możliwych do zmiany
        </span>
        {pickMode && selectedNoPicks > 0 && (
          <span className="text-[12px] text-warning-ink">
            Zaznaczone bez wybranych zdjęć: {selectedNoPicks} — zostaną bez zmian (wybierz w nich zdjęcia albo użyj „Ten sam
            wybór w zaznaczonych ofertach”).
          </span>
        )}
      </div>

      {/* ---------------- oferty ---------------- */}
      <div className="space-y-2">
        {viewRows.slice(0, shown).map((r) => (
          <OfferRow
            key={r.key}
            row={r}
            selected={selectedSet.has(r.key)}
            onToggle={toggle}
            newUrls={newUrls}
            pickMode={pickMode}
            onPick={onPick}
            onCopyPicks={onCopyPicks}
            onClearPicks={onClearPicks}
          />
        ))}
        {rows.length > shown && (
          <Button variant="outline" onClick={() => setShown(shown + ROWS_PAGE)}>
            Pokaż kolejne {Math.min(ROWS_PAGE, rows.length - shown)} (z {rows.length - shown})
          </Button>
        )}
      </div>

      {/* ---------------- publikacja (etap 4) ---------------- */}
      <div className="space-y-3 border-t border-hairline/50 pt-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={publishBlocker !== null}
            title={publishBlocker ?? undefined}
            onClick={() => {
              setTyped("");
              setPublishOpen(true);
            }}
          >
            <Send /> Opublikuj {toPublish.length > 0 ? `(${toPublish.length})` : ""}
          </Button>
          {run?.running && (
            <Button variant="outline" onClick={() => publishAbortRef.current?.abort()}>
              <X /> Przerwij
            </Button>
          )}
          <span className="text-[13px] text-muted-foreground">
            {publishBlocker && !run?.running
              ? publishBlocker
              : `Zmienisz ${plOffersAcc(toPublish.length)} na ${plAccountsLoc(publishAccounts.length)}. Przed zmianą każda oferta jest czytana jeszcze raz, a jej galeria (i opis, gdy się zmienia) zapisywana w kopii („Cofnij” w historii niżej).`}
          </span>
        </div>
        {run && (
          <div className="space-y-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div
                className="h-full bg-champagne transition-[width,height,opacity,transform,color,background-color,border-color]"
                style={{ width: `${run.total ? Math.round((run.done / run.total) * 100) : 0}%` }}
              />
            </div>
            <p className="text-[13px] text-muted-foreground">
              {run.running ? "Publikacja: " : "Ostatnia publikacja: "}
              {run.done} / {run.total} · zmieniono {Object.values(run.items).filter((v) => v.status === "ok").length}
              {(() => {
                const p = Object.values(run.items).filter((v) => v.status === "pending").length;
                const bad = Object.values(run.items).filter((v) => v.status === "error" || v.status === "stale").length;
                return `${p ? ` · niepotwierdzone ${p}` : ""}${bad ? ` · błędy i zmienione galerie ${bad}` : ""}`;
              })()}
            </p>
          </div>
        )}
      </div>

      {/* ---------------- potwierdzenie publikacji ---------------- */}
      <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Opublikować zmianę zdjęć w {plOffersLoc(toPublish.length)}?</DialogTitle>
            <DialogDescription>
              To jest zapis na żywych ofertach Allegro. Nowe zdjęcia zostaną wgrane osobno na każde konto, a w każdej
              ofercie przed zmianą zapisze się kopia galerii (i opisu, gdy się zmienia) — z historii niżej da się to cofnąć.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-[13px]">
            <ul className="space-y-1">
              <li>
                Tryb: <strong>{PHOTO_MODE_LABEL[mode]}</strong> · nowych zdjęć: {files.length}
              </li>
              <li>
                Oferty: {publishAccounts.map((a) => `${a.label} (${a.n})`).join(", ")}
              </li>
              <li>
                Miniatura zmieni się w {summary.mainChanged} · zdjęć zniknie z galerii: {summary.removedImages}
              </li>
              <li>
                {summary.descriptions > 0
                  ? `Opis zmieni się w ${plOffersLoc(summary.descriptions)} (zdjęcia w opisie razem z galerią; tekst bez zmian).`
                  : "Opis ofert zostaje bez zmian."}
              </li>
              {summary.heldImages > 0 && (
                <li className="text-warning-ink">
                  Zostanie w galeriach, bo jest w opisie: {summary.heldImages} zdj.
                </li>
              )}
              {conflicts.length > 0 && <li className="text-destructive-ink">Potwierdzono: to samo zdjęcie główne dla różnych EAN-ów.</li>}
            </ul>
            <div className="space-y-1.5">
              <Label htmlFor="ean-bok-note">Notatka do historii (np. zgłoszenie BOK) — opcjonalnie</Label>
              <Textarea
                id="ean-bok-note"
                value={bokNote}
                onChange={(e) => setBokNote(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="np. BOK #1234 — nowe opakowanie od dostawcy"
              />
            </div>
            {needsTyped && (
              <div className="space-y-1.5">
                <Label htmlFor="ean-typed">Wpisz liczbę ofert ({toPublish.length}), żeby potwierdzić</Label>
                <Input id="ean-typed" value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="numeric" className="w-28" autoComplete="off" />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPublishOpen(false)}>
              Anuluj
            </Button>
            <Button
              disabled={publishBlocker !== null || (needsTyped && typed.trim() !== String(toPublish.length))}
              onClick={() => {
                setPublishOpen(false);
                void publish();
              }}
            >
              <Send /> Opublikuj {plOffersAcc(toPublish.length)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- zgoda na model ---------------- */}
      <Dialog open={consentFor !== null} onOpenChange={(open) => !open && setConsentFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Włączyć model segmentacji w przeglądarce?</DialogTitle>
            <DialogDescription>
              Tło tego zdjęcia jest niejednolite (scena, cień, gradient) — białe tło wymaga modelu {SEGMENTATION_MODEL.label}
              (licencja {SEGMENTATION_MODEL.license}). Przy pierwszym użyciu przeglądarka pobierze jednorazowo ok.{" "}
              {MODEL_DOWNLOAD_MB} MB, potem działa z pamięci przeglądarki.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>Koszt: 0 zł — obróbka na tym komputerze, zdjęcia nie trafiają do zewnętrznych usług.</li>
            <li>Model wyznacza wyłącznie maskę produktu — niczego nie dorysowuje.</li>
            <li>Plik jest sprawdzany sumą SHA-256 przed użyciem.</li>
          </ul>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                const f = files.find((x) => x.id === consentFor);
                setConsentFor(null);
                if (f) startWhite(f, false); // spróbuj bez modelu — kontrola jakości powie, czy wyszło
              }}
            >
              Spróbuj bez modelu
            </Button>
            <Button
              onClick={() => {
                const f = files.find((x) => x.id === consentFor);
                setAllowModel(true);
                setConsentFor(null);
                if (f) startWhite(f, true);
              }}
            >
              <Cpu /> Włącz model i obrób
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
