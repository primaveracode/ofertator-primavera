"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Info,
  Loader2,
  PowerOff,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  X,
  XCircle,
  Lightbulb,
  ShieldAlert,
  HelpCircle,
  Sparkles,
  Zap,
  ChevronDown,
  ChevronRight,
  Repeat,
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import { collectAllOfferIds } from "@/lib/collect-offer-ids";
import { runWithConcurrency } from "@/lib/concurrency";
import { exportTableCsv, exportTableXlsx, type TableCell } from "@/lib/export-table";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import {
  collectExclusions,
  planEndBatches,
  suggestInGroup,
  suggestOffersToEnd,
  withdrawnSelection,
  withoutExcluded,
  type GroupSuggestion,
} from "@/lib/dedup-suggest";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PanelHeader, SectionHeader } from "@/components/ui/section";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { MountInSteps, usePaged } from "@/components/ui/show-more";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  appendIds,
  extractIdsFromFile,
  extractIdsFromPastedText,
  plOffers,
  uniqueNonEmptyLines,
} from "@/lib/parse-offer-ids";
import {
  buildDedupReport,
  DEFAULT_DEDUP_CONFIG,
  DUPLICATE_SORT_ORDERS,
  normalizeEan,
  pairId,
  sortDuplicateGroups,
  type DedupConfig,
  type DuplicateSortOrder,
} from "@/lib/dedup-detect";
import {
  exportDuplicatesToCsv,
  exportDuplicatesToXlsx,
} from "@/lib/export-duplicates";
import {
  chunkVerifyRequests,
  DEDUP_AI_LIMITS,
  DEDUP_AI_VERIFY_SYSTEM_PROMPT,
  estimateDedupAiCost,
  pairFingerprintSource,
  type DedupAiGroupResult,
  type DedupAiResponse,
  type DedupAiVerifyGroupResult,
  type DedupAiVerifyOutcome,
  type DedupAiVerifyResponse,
} from "@/lib/dedup-ai";
import type { DedupCandidatesResponse } from "@/lib/dedup-candidates";
import { DEDUP_AI_MODELS, DEFAULT_DEDUP_AI_MODEL_ID } from "@/config/models";
import { formatUsd } from "@/lib/title-cost";
import type {
  DedupAuditEntry,
  DedupEndResponse,
  DedupRestoreItemResult,
  DedupRestoreResponse,
  DedupEndItemResult,
  DedupSkipCode,
  OfferCloseState,
  DedupOfferInput,
  DedupOffersResponse,
  DuplicateGroup,
  DuplicateOffer,
  DuplicatePairNote,
  ListOffersResponse,
  OfferListItem,
  PublicationErrorItem,
  PublicationResult,
} from "@/types";

/** Ile ID leci w jednym żądaniu — musi zgadzać się z limitem trasy API. */
const FETCH_BATCH = 200;
/**
 * Ile porcji skanu pobieramy naraz (serwer w porcji czyta oferty równolegle).
 * 29.10: 3 → 1 — przy 3 porcjach skan dostawał 429 „per application" od Allegro.
 */
const FETCH_PARALLEL = 1;
/** Najczęstsze odświeżenie raportu w trakcie skanu: 0,5 s, +1 s na każde 4000 ofert, do 5 s (03.12.2026). */
const scanPublishMs = (offers: number) => Math.min(5000, 500 + Math.round(offers / 4));
/** Kod oferty odrzuconej limitem zapytań (= `RATE_LIMITED_CODE` w `lib/dedup-fetch.ts`). */
const RATE_LIMITED = "rate_limited";
/** Allegro po przekroczeniu limitu blokuje aplikację na minutę — tyle czekamy przed ponowieniem. */
const RATE_LIMIT_WAIT_MS = 60_000;
/** Ile rund ponowienia ofert odrzuconych limitem. */
const RATE_LIMIT_ROUNDS = 3;
/**
 * Limit ofert na jedno kliknięcie = jedno żądanie (serwer wymusza to samo,
 * `DEDUP_MAX_PER_RUN`). D-29 (29.10): bez paczek — jedno polecenie END i jeden raport.
 */
const MAX_PER_RUN = 200;
/**
 * Przerwy automatycznego dosprawdzania ofert bez potwierdzenia po zamknięciu
 * (SAM ODCZYT, ~2 min łącznie) — D-29: „dopilnuj, żeby FAKTYCZNIE się wyłączały".
 */
const FOLLOW_UP_DELAYS_MS = [10_000, 20_000, 30_000, 60_000];
/** Od tylu ofert okno potwierdzenia wymaga wpisania ich liczby. */
const TYPE_CONFIRM_FROM = 25;

/**
 * Ile grup renderujemy naraz. Wszystkie grupy w DOM to przy 5000 ofert 96 tys.
 * węzłów i 1042 karty z `backdrop-filter` — przeliczanie stylów 8,7 s w trakcie
 * skanu (docs/PERFORMANCE_AUDIT.md, W3). Liczniki, sortowanie i zaznaczenie
 * dotyczą WSZYSTKICH grup; stronicowane jest wyłącznie wyświetlanie.
 */
const GROUPS_PAGE = 50;
const PICKER_PAGE = 100;

/**
 * Jak POKAZUJEMY każdy stan operacji.
 *
 * 🔴 Tylko `CLOSE_CONFIRMED` wolno przedstawić jako zamknięcie. Pozostałe stany
 * mają własne etykiety i własne kolory — wcześniej „polecenie w toku" i
 * „zakończono" dzieliły jeden licznik, więc UI meldował wygaszenie ofert,
 * które nadal były wystawione.
 */
const STATE_VIEW: Record<
  OfferCloseState,
  { label: string; tone: "success" | "warning" | "danger" | "muted"; Icon: typeof CheckCircle2 }
> = {
  DETECTED: { label: "do zakończenia", tone: "muted", Icon: Info },
  CLOSE_CONFIRMED: { label: "zakończone — potwierdzone", tone: "success", Icon: CheckCircle2 },
  CLOSE_REQUESTED: { label: "wysłane, bez potwierdzenia", tone: "warning", Icon: AlertTriangle },
  VERIFICATION_PENDING: { label: "do ponownego sprawdzenia", tone: "warning", Icon: HelpCircle },
  INCONSISTENT: { label: "ROZBIEŻNOŚĆ", tone: "danger", Icon: ShieldAlert },
  CLOSE_FAILED: { label: "błąd", tone: "danger", Icon: XCircle },
  SKIPPED_BLOCKED: { label: "pominięte — zablokowane", tone: "warning", Icon: ShieldCheck },
  SKIPPED_UNCERTAIN: { label: "pominięte — niepewne", tone: "warning", Icon: HelpCircle },
};

/** Liczba z odstępem tysięcznym — „44 234" czyta się szybciej niż „44234". */
function fmtCount(n: number | undefined): string {
  return n == null ? "—" : COUNT_FORMAT.format(n);
}
/** Jeden wspólny format: `toLocaleString` budował go od nowa przy każdej liczbie na karcie (ten sam wynik). */
const COUNT_FORMAT = new Intl.NumberFormat("pl-PL");
const NO_END_RESULTS: DedupEndItemResult[] = [];

/**
 * Które oferty w grupie mają NAJWIĘCEJ sprzedanych sztuk.
 *
 * Pokazywane tylko tam, gdzie NIE MA podpowiedzi D-28 (`lib/dedup-suggest.ts`,
 * np. grupa do weryfikacji) — bez wskazania, która oferta jest ROZKRĘCONA,
 * człowiek mógłby zamknąć tę ze sprzedażą zamiast martwego bliźniaka.
 *
 * Zwracamy pustą listę, gdy KTÓRAKOLWIEK oferta w grupie nie ma tej danej —
 * „najwięcej" policzone z niepełnych danych wskazałoby złą ofertę, a to gorsze
 * niż brak wskazania.
 */
function bestSellersInGroup(offers: DuplicateOffer[]): Set<string> {
  if (offers.length < 2) return new Set();
  if (offers.some((o) => o.sold30d == null)) return new Set();
  const max = Math.max(...offers.map((o) => o.sold30d ?? 0));
  if (max <= 0) return new Set();
  return new Set(offers.filter((o) => (o.sold30d ?? 0) === max).map((o) => o.offerId));
}

/**
 * Rodzaje powodów pominięcia przy zamykaniu (D-33, 23.11.2026) — podsumowanie nad wynikiem,
 * znacznik przy ofercie i kolumna eksportu. `other` = wynik bez kodu (starszy serwer).
 */
type SkipKind = DedupSkipCode | "other";
const SKIP_VIEW: Record<SkipKind, { label: string; short: string; hint: string }> = {
  unsure: {
    label: "niepewne — nie wiadomo, czy to ten sam produkt co oferta, która zostaje",
    short: "niepewne",
    hint: "Oceń te grupy przez AI albo świadomie zaznacz zgodę na zamknięcie niepewnych.",
  },
  different_product: {
    label: "inny produkt niż oferty, które zostają",
    short: "inny produkt",
    hint: "To nie są duble — zostaw je.",
  },
  allowlist: { label: "na liście wyjątków", short: "lista wyjątków", hint: "Usuń z listy wyjątków, jeśli mają być zamykane." },
  not_active: { label: "już nieaktywne", short: "nieaktywna", hint: "Nie ma czego zamykać." },
  stale: {
    label: "raport nieaktualny — zmienił się EAN, karta produktu albo sygnatura",
    short: "raport nieaktualny",
    hint: "Przeskanuj ponownie.",
  },
  no_active_survivor: {
    label: "żadna oferta, która miała zostać, nie jest już aktywna",
    short: "nie zostaje aktywna oferta",
    hint: "Przeskanuj ponownie.",
  },
  survivor_unread: { label: "nie udało się odczytać ofert, które zostają", short: "brak odczytu", hint: "Ponów za chwilę." },
  set_needs_consent: {
    label: "zestaw bez oferty tego samego produktu, która zostaje",
    short: "zestaw — wymaga zgody",
    hint: "Zamknięcie wymaga osobnej zgody „zamknij też zestawy” w oknie zamykania.",
  },
  no_group: { label: "oferty nie ma w grupie z raportu", short: "brak grupy", hint: "Przeskanuj ponownie." },
  format: { label: "aukcja — nie kończymy jej automatycznie", short: "aukcja", hint: "Zakończ ją ręcznie w Allegro." },
  no_status: { label: "Allegro nie podało statusu oferty", short: "brak statusu", hint: "Ponów za chwilę." },
  other: { label: "inne powody", short: "pominięta", hint: "Szczegóły przy każdej ofercie niżej." },
};
const skipKindOf = (code: string | undefined): SkipKind =>
  code && code in SKIP_VIEW ? (code as SkipKind) : "other";
const isSkippedState = (s: OfferCloseState) => s === "SKIPPED_BLOCKED" || s === "SKIPPED_UNCERTAIN";

/** Pominięte oferty wyniku pogrupowane po rodzaju powodu, najliczniejsze najpierw. */
function summarizeSkips(results: DedupEndItemResult[]): Array<{ kind: SkipKind; count: number }> {
  const counts = new Map<SkipKind, number>();
  for (const r of results) {
    if (!isSkippedState(r.status)) continue;
    const k = skipKindOf(r.skipCode);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return Array.from(counts, ([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
}

/** Znacznik przy ofercie w karcie grupy (D-33): pominięta przy zamykaniu albo z listy wyjątków. */
type OfferMark = { kind: "allowlist" | "skipped"; text: string; title: string };

/** Lista wyjątków jako zbiory do podpowiedzi — EAN-y jako klucze GTIN-14, jak na serwerze. */
function toAllowSets(list: { offerIds?: string[]; eans?: string[] } | null | undefined) {
  return {
    offerIds: new Set((list?.offerIds ?? []).map(String)),
    eanKeys: new Set(
      (list?.eans ?? []).map((e) => normalizeEan(String(e)).key).filter((k): k is string => !!k),
    ),
  };
}

const TONE_CLASS: Record<"success" | "warning" | "danger" | "muted", string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
  muted: "text-muted-foreground",
};

/** Stany, które da się domknąć SAMYM ODCZYTEM (bez ponownego zapisu). */
/** Biernik: „1 ofertę”, „2 oferty”, „5 ofert” (po „zakończyć”, „przywrócono”). */
const plOffersAcc = (n: number) => (n === 1 ? "ofertę" : plOffers(n));

/** Etykiety wyników przywracania w dzienniku decyzji. */
const RESTORE_LABEL: Record<string, string> = {
  RESTORE_DRY_RUN: "przywrócenie (próbnie)",
  RESTORED: "przywrócona — potwierdzone",
  RESTORE_PENDING: "przywrócenie niepotwierdzone",
  RESTORE_FAILED: "przywrócenie nieudane",
};

const RECHECKABLE: OfferCloseState[] = [
  "CLOSE_REQUESTED",
  "VERIFICATION_PENDING",
  "INCONSISTENT",
];

/**
 * Stany, przy których „Zakończ ponownie" ma sens — oferta nadal nie jest
 * potwierdzona jako zakończona. Serwer i tak czyta stan przed wysłaniem END,
 * więc oferta zakończona w międzyczasie zostanie pominięta, nie zamknięta drugi raz.
 */
const RETRYABLE: OfferCloseState[] = [...RECHECKABLE, "CLOSE_FAILED"];

/** Czeka `ms` albo do przerwania — bez wyjątku. */
function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Przelicza liczniki odpowiedzi po ponownym sprawdzeniu stanu ofert.
 *
 * Liczniki MUSZĄ być przeliczone, a nie skorygowane „o jeden": raport na ekranie
 * jest jedynym miejscem, z którego użytkownik czyta, ile ofert faktycznie
 * zamknięto, a rozjechany licznik to znowu ta sama klasa błędu.
 */
function recountStates(
  results: DedupEndItemResult[],
): Omit<DedupEndResponse, "results" | "dryRun" | "message"> {
  const count = (state: OfferCloseState) =>
    results.filter((r) => r.status === state).length;
  return {
    requested: results.length,
    detected: count("DETECTED"),
    confirmed: count("CLOSE_CONFIRMED"),
    closeRequested: count("CLOSE_REQUESTED"),
    verificationPending: count("VERIFICATION_PENDING"),
    inconsistent: count("INCONSISTENT"),
    failed: count("CLOSE_FAILED"),
    skippedBlocked: count("SKIPPED_BLOCKED"),
    skippedUncertain: count("SKIPPED_UNCERTAIN"),
  };
}

/** Polska odmiana „grupa": 1 grupa / 2 grupy / 5 grup. */
function plGroups(n: number): string {
  if (n === 1) return "grupa";
  const d = n % 10;
  const h = n % 100;
  if (d >= 2 && d <= 4 && !(h >= 12 && h <= 14)) return "grupy";
  return "grup";
}

function fmtPrice(o: DuplicateOffer): string {
  if (o.price == null) return "—";
  return `${o.price.toFixed(2)} ${o.currency ?? "PLN"}`;
}

function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : DATE_FORMAT.format(d);
}
const DATE_FORMAT = new Intl.DateTimeFormat("pl-PL");

function statusBadge(status?: string) {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return <Badge variant="success">Aktywna</Badge>;
  if (s === "ENDED") return <Badge variant="secondary">Zakończona</Badge>;
  if (s === "INACTIVE") return <Badge variant="warning">Szkic</Badge>;
  if (s === "ACTIVATING") return <Badge>Aktywuje się</Badge>;
  return <Badge variant="secondary">{status || "—"}</Badge>;
}

/** Etykieta statusu grupy (D-32). */
const GROUP_STATUS_VIEW: Record<
  DuplicateGroup["status"],
  { label: string; variant: "secondary" | "warning" | "outline" }
> = {
  DUPLIKAT: { label: "PEWNE DUBLE", variant: "secondary" },
  DO_WERYFIKACJI: { label: "DO SPRAWDZENIA", variant: "warning" },
  ROZNE: { label: "RÓŻNE PRODUKTY", variant: "outline" },
};

/**
 * Rozstrzygnięcie AI zapamiętane w sesji (D-32) — z odciskiem danych pary. Zmiana tytułu,
 * EAN-u albo karty produktu którejś z ofert unieważnia je (raport wraca do reguł).
 */
interface StoredAiVerdict {
  relation: "SAME" | "DIFFERENT";
  reason: string;
  fp: string;
}

/** Etykiety wyniku weryfikacji AI grupy (03.12). */
const VERIFY_OUTCOME_LABEL: Record<DedupAiVerifyOutcome, string> = {
  DUBEL: "potwierdzony dubel",
  ROZNE: "różne produkty — fałszywy alarm",
  ZAMKNIETE: "przestała być dublem (oferty zamknięte w Allegro)",
  NIEPEWNE: "AI nie jest pewne — zdecyduj ręcznie",
  NIEOCENIONE: "nieocenione",
};

/** Oferta wymieniona w podsumowaniu weryfikacji. */
interface VerifyListedOffer {
  offerId: string;
  name: string;
  status?: string;
}

/** Podsumowanie ostatniej weryfikacji AI (stan sesji konta). */
interface VerifySummary {
  at: string;
  model: string;
  groups: number;
  checkedOffers: number;
  outcomes: Record<DedupAiVerifyOutcome, number>;
  /** Zamknięte w Allegro — zniknęły z dubli. */
  closed: VerifyListedOffer[];
  /** Allegro ich nie zna (404) — zniknęły z dubli. */
  missing: VerifyListedOffer[];
  /** Zamknięte wcześniej, a znów aktywne — wróciły na listę. */
  returned: VerifyListedOffer[];
  /** Zamknięte wcześniej i nadal zamknięte. */
  stillClosed: number;
  unread: number;
  tooBig: number;
  aiCalls: number;
  fromCache: number;
  costUsd: number;
  /** Weryfikacja przerwana przed końcem — dlaczego. */
  stopped?: string;
}

/** Czy w grupie są pary niepewne — tylko je może rozstrzygnąć ocena AI. */
function hasUnsurePairs(g: DuplicateGroup): boolean {
  return g.offers.some((o) => o.role === "unsure") || g.pairs.some((p) => p.relation === "UNSURE");
}

/** Dzieli grupy na żądania mieszczące się w limitach `/api/dedup/ai` (grupy, oferty). */
function chunkAiGroups(groups: DuplicateGroup[]): DuplicateGroup[][] {
  const out: DuplicateGroup[][] = [];
  let cur: DuplicateGroup[] = [];
  let offerCount = 0;
  for (const g of groups) {
    const n = g.offers.length;
    if (cur.length > 0 && (cur.length >= DEDUP_AI_LIMITS.maxGroups || offerCount + n > DEDUP_AI_LIMITS.maxOffersTotal)) {
      out.push(cur);
      cur = [];
      offerCount = 0;
    }
    cur.push(g);
    offerCount += n;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** Sumuje wyłączenie wznawiania z dwóch przebiegów (zamknięcie + „Zakończ ponownie”). */
function sumRepublish(
  a?: DedupEndResponse["republishOff"],
  b?: DedupEndResponse["republishOff"],
): DedupEndResponse["republishOff"] {
  if (!a) return b;
  if (!b) return a;
  return { done: a.done + b.done, failed: a.failed + b.failed, notTried: a.notTried + b.notTried };
}

export function OfferDuplicates() {
  const { allegro, anthropic } = useSettings();
  const activeId = allegro?.activeId ?? null;

  /*
   * Wyniki, ustawienia i trwające operacje żyją w stanie SESJI (lib/session-state.ts),
   * osobno dla każdego konta: przełączenie zakładki odmontowuje komponent, a skan
   * dużego konta trwa minuty. Skan rozpoczęty przed wyjściem kończy się w tle,
   * a po powrocie widać postęp albo gotowy raport. Okna dialogowe są lokalne.
   */
  const sk = (name: string) => `dedup:${activeId ?? "brak-konta"}:${name}`;
  const [text, setText] = useSessionState(sk("text"), "");
  const [scanning, setScanning] = useSessionState(sk("scanning"), false);
  const [progress, setProgress] = useSessionState(sk("progress"), () => ({ done: 0, total: 0 }));
  const [offers, setOffers] = useSessionState<DedupOfferInput[]>(sk("offers"), () => []);
  const [fetchErrors, setFetchErrors] = useSessionState<PublicationErrorItem[]>(sk("fetchErrors"), () => []);
  /** Przerwa po limicie zapytań Allegro przed ponowieniem (null = nie trwa). */
  const [rateLimitWait, setRateLimitWait] = useSessionState<{ round: number; count: number } | null>(
    sk("rateLimitWait"),
    null,
  );
  const [selected, setSelected] = useSessionState<Set<string>>(sk("selected"), () => new Set());
  const abortRef = useSessionRef<AbortController | null>(sk("abort"), null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Ustawienia wykrywania — zmiana przelicza raport BEZ ponownego pobierania
  // danych z Allegro (logika jest czysta i działa w przeglądarce).
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [threshold, setThreshold] = useSessionState(
    sk("threshold"),
    DEFAULT_DEDUP_CONFIG.titleSimilarityThreshold,
  );
  const [priceRatio, setPriceRatio] = useSessionState(
    sk("priceRatio"),
    DEFAULT_DEDUP_CONFIG.priceOutlierRatio,
  );
  const [scanDescription, setScanDescription] = useSessionState(sk("scanDescription"), true);
  const [extraSetWords, setExtraSetWords] = useSessionState(sk("extraSetWords"), "");
  /** Skąd wzięto oferty do skanu — raport mówi wprost, czy objął całe konto. */
  const [scanSource, setScanSource] = useSessionState<{ kind: "ids" | "account" | "candidates"; note?: string } | null>(
    sk("scanSource"),
    null,
  );

  // Ocena AI przypadków niepewnych (D-32) — rozstrzygnięcia par w sesji, z odciskiem danych.
  const [aiVerdicts, setAiVerdicts] = useSessionState<Record<string, StoredAiVerdict>>(sk("aiVerdicts"), () => ({}));
  /** Podział grup na produkty według AI — do pokazania przy grupie (klucz grupy). */
  const [aiGroups, setAiGroups] = useSessionState<Record<string, DedupAiGroupResult>>(sk("aiGroups"), () => ({}));
  const [aiRunning, setAiRunning] = useSessionState(sk("aiRunning"), false);
  const [aiProgress, setAiProgress] = useSessionState(sk("aiProgress"), () => ({ done: 0, total: 0 }));
  const [aiSpentUsd, setAiSpentUsd] = useSessionState(sk("aiSpentUsd"), 0);
  const [aiModel, setAiModel] = useSessionState(sk("aiModel"), DEFAULT_DEDUP_AI_MODEL_ID);
  const [aiOpen, setAiOpen] = React.useState(false);

  // Weryfikacja AI wszystkich dubli (03.12) — świeży odczyt stanu z Allegro + ocena AI grup.
  const [verifyOpen, setVerifyOpen] = React.useState(false);
  const [verifyRunning, setVerifyRunning] = useSessionState(sk("verifyRunning"), false);
  const [verifyProgress, setVerifyProgress] = useSessionState(sk("verifyProgress"), () => ({
    done: 0,
    total: 0,
    waiting: false,
  }));
  const [verifySummary, setVerifySummary] = useSessionState<VerifySummary | null>(sk("verifySummary"), null);
  /** Oferty, które weryfikacja zastała zamknięte — przy następnej sprawdzamy, czy nie wróciły. */
  const [verifyClosedIds, setVerifyClosedIds] = useSessionState<string[]>(sk("verifyClosedIds"), () => []);
  const verifyAbortRef = useSessionRef<AbortController | null>(sk("verifyAbort"), null);

  // Wygaszanie
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** Zgoda na zamknięcie ofert NIEPEWNYCH (serwer bez niej je pomija — D-32). */
  const [allowUnsure, setAllowUnsure] = React.useState(false);
  const [allowWholeGroup, setAllowWholeGroup] = React.useState(false);
  /** W6: osobna zgoda „zamknij też zestawy” (zestaw bez oferty tego samego produktu, która zostaje). */
  const [allowSetEnd, setAllowSetEnd] = React.useState(false);
  /** Wpisana liczba ofert — potwierdzenie przebiegu od `TYPE_CONFIRM_FROM` ofert. */
  const [typedCount, setTypedCount] = React.useState("");
  /** Ile ofert idzie w trwającym zamknięciu (jedno żądanie, D-29). */
  const [endProgress, setEndProgress] = useSessionState(sk("endProgress"), () => ({ done: 0, total: 0 }));
  /** Automatyczne dosprawdzanie po zamknięciu — która próba z ilu (null = nie trwa). */
  const [followUp, setFollowUp] = useSessionState<{ attempt: number; total: number } | null>(
    sk("followUp"),
    null,
  );
  const followUpAbortRef = useSessionRef<AbortController | null>(sk("followUpAbort"), null);
  /** Po zakończeniu skanu zaznacz podpowiedzi (D-28) — raz na skan. */
  const [autoSelectPending, setAutoSelectPending] = useSessionState(sk("autoSelectPending"), false);
  // Wynik zamykania MUSI przetrwać wyjście z zakładki — to on mówi, które oferty
  // Allegro potwierdziło jako zakończone, a które czekają na weryfikację.
  const [applying, setApplying] = useSessionState(sk("applying"), false);
  const [applyResult, setApplyResult] = useSessionState<DedupEndResponse | null>(sk("applyResult"), null);
  // Do DOM porcja wyników zamykania; podsumowanie i eksport liczone z całości.
  const pagedEndResults = usePaged(applyResult?.results ?? NO_END_RESULTS, 100);
  /**
   * Oferty, które serwer POMINĄŁ przy ostatnim zamykaniu (D-33): odznaczone, ze znacznikiem przy
   * ofercie i poza podpowiedzią do następnego skanu. Wcześniej zostawały zaznaczone, a każde
   * kolejne „Zakończ” kończyło się tą samą odmową (Prymulka, 23.11: 91 z 123).
   */
  const [endSkips, setEndSkips] = useSessionState<Record<string, { code?: DedupSkipCode; message?: string }>>(
    sk("endSkips"),
    () => ({}),
  );
  /** Miejsce wyniku na stronie — „Pokaż powody” w komunikacie po zamknięciu przewija do niego. */
  const resultRef = React.useRef<HTMLDivElement>(null);
  const [restoring, setRestoring] = useSessionState(sk("restoring"), false);
  const [restorePreview, setRestorePreview] = useSessionState<DedupRestoreItemResult[] | null>(
    sk("restorePreview"),
    null,
  );
  /** Oferty przywrócone (potwierdzone odczytem) — blokada ponownego ACTIVATE. */
  const [restoredIds, setRestoredIds] = useSessionState<string[]>(sk("restoredIds"), () => []);
  /** D16: lista wyjątków, jaką ta karta odczytała przy otwarciu okna — serwer nakłada na nią zmiany. */
  const allowlistBaseRef = React.useRef<{ offerIds: string[]; eans: string[] } | null>(null);
  /** D15: wpisana liczba ofert w oknie przywracania (od `TYPE_CONFIRM_FROM`). */
  const [restoreTyped, setRestoreTyped] = React.useState("");
  const [rechecking, setRechecking] = useSessionState(sk("rechecking"), false);
  /**
   * Ostrzeżenie o zbyt dużym udziale zaznaczenia w koncie. Trzymane osobno od
   * błędów, bo NIE jest odmową — to prośba o świadome potwierdzenie.
   */
  const [largeShareWarning, setLargeShareWarning] = useSessionState<string | null>(
    sk("largeShareWarning"),
    null,
  );

  // Lista wyjątków i dziennik
  const [allowlistOpen, setAllowlistOpen] = React.useState(false);
  const [allowlistOfferIds, setAllowlistOfferIds] = React.useState("");
  const [allowlistEans, setAllowlistEans] = React.useState("");
  const [allowlistSaving, setAllowlistSaving] = React.useState(false);
  /** Stan odczytu listy wyjątków — zapis dozwolony wyłącznie po udanym odczycie. */
  const [allowlistState, setAllowlistState] = React.useState<"loading" | "ready" | "failed">("loading");
  /**
   * Lista wyjątków dla podpowiedzi (D-33) — oferty z listy nie są podpowiadane do zamknięcia
   * (serwer i tak by je pominął). `null` = nieodczytana: podpowiedź jej nie uwzględnia, serwer nadal pilnuje.
   */
  const [allowSets, setAllowSets] = React.useState<ReturnType<typeof toAllowSets> | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/dedup/allowlist")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setAllowSets(toAllowSets(data));
      })
      .catch(() => {
        // Best-effort: bez listy podpowiedź jej nie uwzględnia; serwer i tak pomija oferty z listy.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [auditOpen, setAuditOpen] = React.useState(false);
  const [audit, setAudit] = React.useState<DedupAuditEntry[]>([]);

  // Modal „Wybierz z listy"
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerLoading, setPickerLoading] = React.useState(false);
  const [pickerOffers, setPickerOffers] = React.useState<OfferListItem[]>([]);
  const [pickerTotal, setPickerTotal] = React.useState(0);
  const [pickerOffset, setPickerOffset] = React.useState(0);
  const [phrase, setPhrase] = React.useState("");
  const [picked, setPicked] = React.useState<Set<string>>(new Set());

  const lines = React.useMemo(() => uniqueNonEmptyLines(text), [text]);
  const validIds = React.useMemo(
    () => lines.filter((l) => /^\d+$/.test(l)),
    [lines],
  );

  const config: DedupConfig = React.useMemo(() => {
    const extra = extraSetWords
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      titleSimilarityThreshold: threshold,
      priceOutlierRatio: priceRatio,
      set: {
        ...DEFAULT_DEDUP_CONFIG.set,
        setWords: [...DEFAULT_DEDUP_CONFIG.set.setWords, ...extra],
        scanDescription,
      },
    };
  }, [threshold, priceRatio, scanDescription, extraSetWords]);

  const offerById = React.useMemo(() => new Map(offers.map((o) => [o.id, o])), [offers]);
  /** Rozstrzygnięcia AI, których dane par się nie zmieniły — nakładane na raport reguł. */
  const pairOverrides = React.useMemo(() => {
    const map = new Map<string, "SAME" | "DIFFERENT">();
    for (const [key, v] of Object.entries(aiVerdicts)) {
      const [a, b] = key.split("|");
      const oa = offerById.get(a);
      const ob = offerById.get(b);
      if (oa && ob && pairFingerprintSource(oa, ob) === v.fp) map.set(key, v.relation);
    }
    return map;
  }, [aiVerdicts, offerById]);

  const report = React.useMemo(
    () => buildDedupReport(offers, config, { pairOverrides }),
    [offers, config, pairOverrides],
  );

  // Sortowanie jest oddzielone od wykrywania: zmiana kolejności nie przelicza
  // raportu, więc przestawianie listy jest natychmiastowe nawet przy setkach grup.
  const [sortOrder, setSortOrder] = useSessionState<DuplicateSortOrder>(sk("sortOrder"), "cleanFirst");
  const [visibleGroups, setVisibleGroups] = useSessionState(sk("visibleGroups"), GROUPS_PAGE);
  const sortedGroups = React.useMemo(
    () => sortDuplicateGroups(report.groups, sortOrder),
    [report.groups, sortOrder],
  );

  const { cleanCount, verifyCount, distinctCount } = React.useMemo(() => {
    let clean = 0;
    let verify = 0;
    for (const g of report.groups) {
      if (g.status === "DUPLIKAT") clean += 1;
      else if (g.status === "DO_WERYFIKACJI") verify += 1;
    }
    return { cleanCount: clean, verifyCount: verify, distinctCount: report.groups.length - clean - verify };
  }, [report.groups]);

  /** Grupy z parami niepewnymi — do oceny AI (za duże grupy tylko ręcznie). */
  const aiCandidates = React.useMemo(() => {
    const fit: DuplicateGroup[] = [];
    let tooBig = 0;
    for (const g of report.groups) {
      if (!hasUnsurePairs(g)) continue;
      if (g.offers.length > DEDUP_AI_LIMITS.maxOffersPerGroup) tooBig += 1;
      else fit.push(g);
    }
    return { fit, tooBig };
  }, [report.groups]);
  const aiEstimate = React.useMemo(
    () => estimateDedupAiCost(aiModel, aiCandidates.fit.map((g) => g.offers.length)),
    [aiModel, aiCandidates],
  );

  /**
   * Weryfikacja AI (03.12): WSZYSTKIE grupy „Pewne duble” i „Do weryfikacji” + oferty zamknięte
   * wcześniej w tej sesji (czy nie wróciły). Koszt to górna granica — grupy, w których zostanie
   * jedna aktywna oferta, i grupy z pamięci nic nie kosztują.
   */
  const verifyPlan = React.useMemo(() => {
    const groups = report.groups.filter((g) => g.status === "DUPLIKAT" || g.status === "DO_WERYFIKACJI");
    const inReport = new Set(offers.map((o) => o.id));
    const recheck = new Set<string>(verifyClosedIds);
    for (const r of applyResult && !applyResult.dryRun ? applyResult.results : []) {
      if (r.status === "CLOSE_CONFIRMED") recheck.add(r.offerId);
    }
    const recheckIds = Array.from(recheck).filter((id) => !inReport.has(id));
    const { chunks, tooBig } = chunkVerifyRequests(
      groups.map((g) => ({ key: g.key, offerIds: g.offers.map((o) => o.offerId) })),
      recheckIds,
    );
    const aiSizes = groups
      .map((g) => g.offers.length)
      .filter((n) => n <= DEDUP_AI_LIMITS.maxOffersPerGroup);
    return {
      groups,
      recheckIds,
      chunks,
      tooBig: tooBig.length,
      // Audyt 07.12 (D18): grupy, które serwer pominie dla AI — ostrzeżenie przed startem, nie po fakcie.
      tooBigForAi: groups.filter((g) => g.offers.length > DEDUP_AI_LIMITS.maxOffersPerGroup && g.offers.length <= 200).length,
      offerCount: groups.reduce((s, g) => s + g.offers.length, 0),
      estimate: estimateDedupAiCost(aiModel, aiSizes, DEDUP_AI_VERIFY_SYSTEM_PROMPT),
    };
  }, [report.groups, offers, verifyClosedIds, applyResult, aiModel]);

  /**
   * Podpowiedź „którą ofertę zamknąć” (D-28, D-32): w każdym klastrze pewnych dubli zostaje
   * oferta z najlepszymi wynikami (D-30: sprzedane → obserwujący → promowanie → wizyty →
   * starsza → niższy numer), resztę klastra zaznaczamy. Oferty niepewne i inne produkty nigdy
   * nie są podpowiadane; brak potrzebnych danych = nic nie zaznaczamy (`lib/dedup-suggest.ts`).
   */
  const allSuggestions = React.useMemo(() => suggestOffersToEnd(report.groups), [report.groups]);
  /** D-33: oferty z listy wyjątków i pominięte przez serwer przy ostatnim zamykaniu — bez podpowiedzi. */
  const exclusions = React.useMemo(
    () =>
      collectExclusions(report.groups, {
        allowOfferIds: allowSets?.offerIds,
        allowEanKeys: allowSets?.eanKeys,
        skippedIds: Object.keys(endSkips),
        eanKeyOf: (e) => normalizeEan(e).key,
      }),
    [report.groups, allowSets, endSkips],
  );
  const suggestions = React.useMemo(() => withoutExcluded(allSuggestions, exclusions), [allSuggestions, exclusions]);
  /** Znacznik przy ofercie w karcie grupy — dlaczego podpowiedź jej nie zaznacza. */
  const offerMarks = React.useMemo(() => {
    const marks = new Map<string, OfferMark>();
    for (const [id, why] of exclusions) {
      if (why === "allowlist") {
        marks.set(id, {
          kind: "allowlist",
          text: "lista wyjątków",
          title: "Oferta albo jej EAN jest na liście wyjątków — ofertator jej nie zaznacza, a serwer jej nie zamknie.",
        });
        continue;
      }
      const skip = endSkips[id];
      const kind = skipKindOf(skip?.code);
      marks.set(id, {
        kind: "skipped",
        text: `pominięta przy zamykaniu — ${SKIP_VIEW[kind].short}`,
        title: `${skip?.message ?? SKIP_VIEW[kind].label} Do następnego skanu ofertator jej nie podpowiada.`,
      });
    }
    return marks;
  }, [exclusions, endSkips]);

  /** Powód pominięcia z ostatniego zamykania (D-33) do eksportu grup — audyt 07.12, D18. */
  const skipReasonOf = React.useCallback(
    (id: string) => {
      const s = endSkips[id];
      return s ? s.message ?? SKIP_VIEW[skipKindOf(s.code)].label : undefined;
    },
    [endSkips],
  );

  const selectSuggestions = React.useCallback(
    (announce: boolean) => {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of suggestions.endIds) next.add(id);
        return next;
      });
      if (!announce) return;
      const without = suggestions.unsuggestedCertainGroups;
      // D-33: ile podpowiedzi wstrzymała lista wyjątków albo pominięcie przy ostatnim zamykaniu.
      const held = allSuggestions.endIds.filter((id) => exclusions.has(id)).length;
      const heldNote =
        held > 0
          ? ` ${held} ${plOffersAcc(held)} nie zaznaczam — lista wyjątków albo pominięte przy ostatnim zamykaniu (znacznik przy ofercie).`
          : "";
      if (suggestions.endIds.length > 0) {
        toast.info(
          `Zaznaczono ${suggestions.endIds.length} ${plOffersAcc(suggestions.endIds.length)} ze słabszymi wynikami ` +
            `w ${suggestions.suggestedGroups} ${suggestions.suggestedGroups === 1 ? "grupie" : "grupach"}.` +
            (without > 0 ? ` W ${without} ${without === 1 ? "grupie" : "grupach"} wybierz ręcznie.` : "") +
            heldNote,
          { duration: 8000 },
        );
      } else if (held > 0) {
        toast.info(`Nic do zaznaczenia.${heldNote}`, { duration: 8000 });
      } else if (cleanCount + verifyCount > 0) {
        toast.info("Brak jednoznacznych podpowiedzi — w grupach wybierz oferty ręcznie.");
      }
    },
    [allSuggestions, cleanCount, exclusions, verifyCount, setSelected, suggestions],
  );

  // Koniec skanu (także w tle, po powrocie do zakładki) → zaznacz podpowiedzi raz.
  React.useEffect(() => {
    if (scanning || !autoSelectPending) return;
    setAutoSelectPending(false);
    selectSuggestions(true);
  }, [scanning, autoSelectPending, setAutoSelectPending, selectSuggestions]);

  /*
   * D-33: podpowiedź WYCOFANA po zmianie raportu (ocena AI „inny produkt”, inny zwycięzca w produkcie,
   * zmiana ustawień, lista wyjątków) zdejmuje też zaznaczenie — inaczej zostawało i szło do zamknięcia
   * bez przesłanki. Ręczne zaznaczenia (nigdy niepodpowiedziane) zostają.
   */
  const suggestedRef = React.useRef<{ account: string | null | undefined; ids: string[] } | null>(null);
  React.useEffect(() => {
    const prev = suggestedRef.current;
    suggestedRef.current = { account: activeId, ids: suggestions.endIds };
    if (!prev || prev.account !== activeId || prev.ids === suggestions.endIds) return;
    const drop = withdrawnSelection(selected, prev.ids, suggestions.endIds);
    if (drop.length === 0) return;
    setSelected((cur) => {
      const next = new Set(cur);
      for (const id of drop) next.delete(id);
      return next;
    });
    toast.info(
      `Odznaczono ${drop.length} ${plOffersAcc(drop.length)} — podpowiedź ich już nie obejmuje ` +
        "(np. po ocenie AI, zmianie ustawień wykrywania albo listy wyjątków).",
      { duration: 8000 },
    );
  }, [activeId, selected, setSelected, suggestions]);

  const selectedOffers = React.useMemo(() => {
    const map = new Map<string, DuplicateOffer>();
    for (const g of report.groups) {
      for (const o of g.offers) if (selected.has(o.offerId)) map.set(o.offerId, o);
    }
    return Array.from(map.values());
  }, [report, selected]);

  /** Zaznaczone oferty niepewne — serwer zamknie je tylko za zgodą `allowUnsure` (D-32). */
  const selectedUnsure = selectedOffers.filter((o) => o.role === "unsure");
  /**
   * Grupy, w których zaznaczono WSZYSTKIE oferty — po ich zakończeniu produkt
   * znika ze sprzedaży. To nie duplikat, tylko koniec oferty produktu.
   */
  const wholeGroups = React.useMemo(
    () =>
      report.groups.filter(
        (g) => g.offers.length > 0 && g.offers.every((o) => selected.has(o.offerId)),
      ),
    [report, selected],
  );
  /**
   * Produkty zaznaczone W CAŁOŚCI, choć w grupie zostają inne oferty (D-32): klaster pewnych
   * dubli albo oferta „inny produkt”. Zostają tylko INNE produkty, więc ten zniknie ze sprzedaży —
   * serwer zamknie je wyłącznie ze świadomą zgodą (ta sama co dla całej grupy).
   */
  const wholeProducts = React.useMemo(() => {
    const out: Array<{ key: string; label: string; offerIds: string[] }> = [];
    for (const g of report.groups) {
      if (g.offers.every((o) => selected.has(o.offerId))) continue; // cała grupa — liczona wyżej
      for (const c of g.clusters) {
        if (c.offerIds.every((id) => selected.has(id))) {
          out.push({ key: `${g.key}#${c.id}`, label: `${g.keyLabel}: produkt ${c.id}`, offerIds: [...c.offerIds] });
        }
      }
      for (const o of g.offers) {
        if (o.role === "distinct" && selected.has(o.offerId)) {
          out.push({ key: `${g.key}#${o.offerId}`, label: `${g.keyLabel}: oferta ${o.offerId}`, offerIds: [o.offerId] });
        }
      }
    }
    return out;
  }, [report, selected]);
  const overLimit = selectedOffers.length > MAX_PER_RUN;
  /**
   * Audyt 07.12 (D6): skan, zamykanie, ocena AI i weryfikacja zmieniają ten sam raport i zaznaczenie —
   * nigdy dwie naraz (END z niepełnego raportu, zaznaczenie zmienione pod otwartym dialogiem, dwa płatne przebiegi).
   */
  const busy = scanning || applying || aiRunning || verifyRunning;
  /** Oferty pokazane w ostrzeżeniu „cała grupa / cały produkt” — tylko ich dotyczy zgoda (audyt 07.12, D1). */
  const wholeConsentIds = React.useMemo(
    () => [...wholeGroups.flatMap((g) => g.offers.map((o) => o.offerId)), ...wholeProducts.flatMap((w) => w.offerIds)],
    [wholeGroups, wholeProducts],
  );
  /** W6: zaznaczone ZESTAWY objęte ostrzeżeniem „cała grupa / cały produkt” — zamknięcie wymaga osobnej zgody. */
  const wholeSetIds = React.useMemo(() => {
    const inWhole = new Set(wholeConsentIds);
    return selectedOffers.filter((o) => o.kind === "ZESTAW" && inWhole.has(o.offerId)).map((o) => o.offerId);
  }, [selectedOffers, wholeConsentIds]);
  /** Otwarcie i zamknięcie dialogu zamykania: każda zgoda wygasa — nie przechodzi na kolejne zaznaczenie. */
  const resetEndConsents = () => {
    setAllowUnsure(false);
    setAllowWholeGroup(false);
    setAllowSetEnd(false);
    setTypedCount("");
    setLargeShareWarning(null);
  };
  const typedOk =
    selectedOffers.length < TYPE_CONFIRM_FROM || typedCount.trim() === String(selectedOffers.length);

  /** Ile ofert z ostatniej operacji czeka na rozstrzygnięcie stanu. */
  const recheckable = React.useMemo(
    () => (applyResult?.results ?? []).filter((r) => RECHECKABLE.includes(r.status)).length,
    [applyResult],
  );

  // --- Pobieranie ID ---------------------------------------------------------

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const ids = await extractIdsFromFile(file);
      if (ids.length === 0) {
        toast.warning("Nie znaleziono ID ofert w pliku.");
        return;
      }
      setText((prev) => appendIds(prev, ids));
      toast.success(`Dodano ${ids.length} ${plOffers(ids.length)} z pliku.`);
    } catch {
      toast.error("Nie udało się odczytać pliku.");
    }
  };

  /** Wklejanie kolumny z Excela — wspólna logika z pozostałymi zakładkami. */
  const handlePasteIds = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const raw = e.clipboardData.getData("text/plain");
    if (!raw) return;
    const { ids, skipped, scientific } = extractIdsFromPastedText(raw);
    if (ids.length === 0 && scientific === 0) return;

    e.preventDefault();
    if (ids.length > 0) {
      setText((prev) => appendIds(prev, ids));
      toast.success(
        `Wklejono ${ids.length} ${plOffers(ids.length)}` +
          (skipped > 0 ? ` (pominięto ${skipped} pól bez ID).` : "."),
      );
    }
    if (scientific > 0) {
      toast.warning(
        `${scientific} ${scientific === 1 ? "numer przyszedł" : "numerów przyszło"} w skróconym zapisie Excela (np. 1,23457E+10) — takiego ID nie da się odtworzyć. W Excelu ustaw kolumnie format TEKSTOWY i skopiuj ponownie.`,
      );
    }
  };

  /** Ile stron listy ofert wolno pobrać (1000 ofert na stronę). */
  const MAX_LIST_PAGES = 100;

  /**
   * Pobiera ID wszystkich aktywnych ofert konta.
   *
   * 🔴 Błąd w połowie paginacji NIE kasuje już zebranych ID. Wcześniej wyjątek
   * z ósmej strony wyrzucał komplet z siedmiu poprzednich i użytkownik dostawał
   * zero wyników — czyli fałszywie ujemny wynik skanu, podany jako zwykły błąd.
   * Teraz zwracamy to, co udało się pobrać, i mówimy WPROST, że lista jest
   * niepełna — skan częściowy jest użyteczny, ale nie wolno go podać jako pełny.
   */
  const loadAllActiveIds = async (
    signal: AbortSignal,
  ): Promise<{ ids: string[]; complete: boolean; note?: string }> => {
    if (!activeId) return { ids: [], complete: true };
    /*
     * Stronicowanie po `offset` na żywym koncie potrafi oddać tę samą ofertę na dwóch stronach
     * (audyt 04.11) — a wtedy inna oferta nie przychodzi wcale i jej dubel nie trafia do skanu.
     * `collectAllOfferIds` porównuje liczbę różnych ID z `totalCount` i dobiera brakujące
     * kolejnymi przejściami listy (03.12.2026).
     */
    const r = await collectAllOfferIds(
      async (offset, limit) => {
        const params = new URLSearchParams({
          accountId: activeId,
          limit: String(limit),
          offset: String(offset),
          status: "ACTIVE",
        });
        const res = await fetch(`/api/allegro/offers?${params.toString()}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Błąd pobierania ofert.");
        return data as ListOffersResponse;
      },
      { pageSize: 1000, maxPages: MAX_LIST_PAGES, maxPasses: 3 },
    );
    return { ids: r.ids, complete: r.complete, note: r.note };
  };

  // --- Skanowanie -----------------------------------------------------------

  /**
   * Pobiera dane ofert porcjami. EAN wymaga jednego żądania NA OFERTĘ (lista
   * ofert Allegro go nie zawiera), więc dzielimy pracę na porcje i pokazujemy
   * postęp — inaczej skan całego konta rozbiłby się o limit czasu trasy.
   */
  /** Jedna porcja `/api/dedup/offers`. Rzuca przy odmowie trasy (nie przy błędach pojedynczych ofert). */
  const postOffers = async (batch: string[], signal: AbortSignal): Promise<DedupOffersResponse> => {
    const res = await fetch("/api/dedup/offers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ accountId: activeId, offerIds: batch, includeDescription: scanDescription }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || "Błąd pobierania danych ofert.");
    return data as DedupOffersResponse;
  };

  /**
   * Oferty odrzucone limitem zapytań Allegro pobiera ponownie po przerwie (Allegro
   * blokuje aplikację na minutę), do `RATE_LIMIT_ROUNDS` rund. `onResult` dostaje
   * wynik każdej porcji razem z jej ID. Przerwanie skanu kończy czekanie.
   */
  const retryRateLimited = async (
    errors: PublicationErrorItem[],
    signal: AbortSignal,
    onResult: (r: DedupOffersResponse, chunk: string[]) => void,
  ) => {
    let limited = errors.filter((e) => e.code === RATE_LIMITED).map((e) => e.offerId);
    try {
      for (let round = 1; round <= RATE_LIMIT_ROUNDS && limited.length > 0; round++) {
        setRateLimitWait({ round, count: limited.length });
        await sleepUnlessAborted(RATE_LIMIT_WAIT_MS, signal);
        setRateLimitWait(null);
        if (signal.aborted) return;
        const next: string[] = [];
        for (let i = 0; i < limited.length; i += FETCH_BATCH) {
          const chunk = limited.slice(i, i + FETCH_BATCH);
          const r = await postOffers(chunk, signal);
          onResult(r, chunk);
          next.push(...r.errors.filter((e) => e.code === RATE_LIMITED).map((e) => e.offerId));
        }
        limited = next;
      }
    } finally {
      setRateLimitWait(null);
    }
  };

  const runScan = async (ids: string[]) => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (ids.length === 0) {
      toast.error("Brak prawidłowych ID ofert (każde ID to same cyfry, jedno w linii).");
      return;
    }
    if (scanning || applying || aiRunning || verifyRunning) {
      toast.warning("Poczekaj, aż skończy się zamykanie, ocena AI albo weryfikacja.");
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setScanning(true);
    setOffers([]);
    setFetchErrors([]);
    setSelected(new Set());
    setAutoSelectPending(true);
    setVisibleGroups(GROUPS_PAGE);
    setApplyResult(null);
    setEndSkips({});
    // Audyt 07.12 (D18): nowy skan = nowy raport — przywrócone z poprzedniego zamykania i jego
    // dosprawdzanie w tle nie dotyczą już tego, co widać.
    setRestoredIds([]);
    followUpAbortRef.current?.abort();
    setAllowWholeGroup(false);
    setAiGroups({});
    setVerifySummary(null);
    setVerifyClosedIds([]);
    setProgress({ done: 0, total: ids.length });

    const collected: DedupOfferInput[] = [];
    const errors: PublicationErrorItem[] = [];
    let statsWarn: string | undefined;
    /** Skan przerwany albo z błędem — grupy mogą być niepełne, więc bez automatycznego zaznaczenia (D-28; audyt 07.12, D9). */
    let partial = false;
    /*
     * FETCH_PARALLEL porcji naraz (wcześniej jedna po drugiej). Wyniki składamy
     * w KOLEJNOŚCI porcji, żeby raport był identyczny jak przy skanie
     * sekwencyjnym (kolejność wejścia rozstrzyga remisy w sortowaniu grup).
     */
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += FETCH_BATCH) batches.push(ids.slice(i, i + FETCH_BATCH));
    const perBatch: DedupOfferInput[][] = batches.map(() => []);
    const perBatchErrors: PublicationErrorItem[][] = batches.map(() => []);
    let fetched = 0;
    let firstError: Error | null = null;
    /*
     * Każde `setOffers` = pełna przebudowa raportu i listy grup w głównym wątku. 03.12.2026
     * (laptop 16 GB „jak turbina”): w trakcie skanu najwyżej raz na SCAN_PUBLISH_MS (rośnie
     * z liczbą ofert), na końcu zawsze od razu (`publishNow`) — wynik ten sam.
     */
    let lastPublish = 0;
    let publishTimer: number | null = null;
    const publish = () => {
      const wait = scanPublishMs(collected.length) - (Date.now() - lastPublish);
      if (wait <= 0) publishNow();
      else if (publishTimer === null) publishTimer = window.setTimeout(publishNow, wait);
    };
    const publishNow = () => {
      if (publishTimer !== null) window.clearTimeout(publishTimer);
      publishTimer = null;
      lastPublish = Date.now();
      collected.length = 0;
      errors.length = 0;
      for (const part of perBatch) collected.push(...part);
      for (const part of perBatchErrors) errors.push(...part);
      setOffers([...collected]);
      setFetchErrors([...errors]);
      setProgress({ done: fetched, total: ids.length });
    };
    try {
      await runWithConcurrency(batches, FETCH_PARALLEL, async (batch, index) => {
        if (firstError || controller.signal.aborted) return;
        try {
          await fetchBatch(batch, index);
        } catch (err) {
          firstError = firstError ?? (err instanceof Error ? err : new Error(String(err)));
        }
      });
      publishNow();
      if (firstError) throw firstError;
      if (errors.some((e) => e.code === RATE_LIMITED)) {
        toast.warning(
          "Allegro chwilowo ograniczyło liczbę zapytań. Pobiorę brakujące oferty ponownie za minutę — nie zamykaj karty.",
          { duration: 10000 },
        );
        // Wynik ponowienia trafia do porcji, z której oferta pochodzi (kolejność raportu bez zmian).
        const batchOf = new Map<string, number>();
        batches.forEach((b, i) => b.forEach((id) => batchOf.set(id, i)));
        await retryRateLimited([...errors], controller.signal, (r, chunk) => {
          const chunkSet = new Set(chunk);
          for (let i = 0; i < perBatchErrors.length; i++) {
            perBatchErrors[i] = perBatchErrors[i].filter((e) => !chunkSet.has(e.offerId));
          }
          for (const o of r.offers) perBatch[batchOf.get(o.id) ?? perBatch.length - 1].push(o);
          for (const e of r.errors) perBatchErrors[batchOf.get(e.offerId) ?? perBatchErrors.length - 1].push(e);
          if (r.statsWarning) statsWarn = r.statsWarning;
          publish();
        });
        publishNow();
      }
      if (controller.signal.aborted) {
        partial = true;
        toast.info("Przerwano. Pokazuję to, co udało się pobrać.");
        return;
      }
      // Oferty, których Allegro nie oddało przez limit zapytań — luka w grupach, nie brak oferty.
      if (errors.some((e) => e.code === RATE_LIMITED)) partial = true;
      toast.success(
        `Sprawdzono ${collected.length} ${plOffers(collected.length)}.` +
          (errors.length > 0 ? ` Nie udało się pobrać ${errors.length}.` : ""),
      );
      if (statsWarn) toast.warning(statsWarn);
      // D-30: promowanie rozstrzyga, która oferta zostaje — dociągamy je raz na konto
      // i tylko, gdy są grupy duplikatów. Best-effort: przy błędzie nieznane oferty
      // zostają bez danych, a podpowiedź zatrzyma się na tym kryterium, gdy do niego dojdzie.
      if (
        !controller.signal.aborted &&
        buildDedupReport(collected, config, { pairOverrides }).groups.some((g) => g.clusters.length > 0)
      ) {
        const promo = await fetchPromotions(controller.signal);
        if (!promo) {
          toast.warning("Nie udało się sprawdzić promowania. Grupy, w których rozstrzyga promowanie, zostaną bez podpowiedzi.");
        } else {
          const ids = new Set(promo.promoted);
          for (const o of collected) o.promoted = ids.has(o.id) ? true : promo.complete ? false : null;
          setOffers([...collected]);
          if (!promo.complete) {
            toast.warning(`Nie udało się sprawdzić promowania wszystkich ofert${promo.error ? `: ${promo.error}` : ""}. Grupy, w których rozstrzyga promowanie, zostaną bez podpowiedzi.`);
          }
        }
      }
    } catch (err) {
      partial = true;
      if ((err as Error)?.name === "AbortError") {
        toast.info("Przerwano. Pokazuję to, co udało się pobrać.");
      } else {
        toast.error(err instanceof Error ? err.message : "Błąd skanowania.");
      }
    } finally {
      // Odłożona porcja (przerwanie, błąd) — raport pokazuje wszystko, co pobrano.
      if (publishTimer !== null) publishNow();
      if (partial) {
        setAutoSelectPending(false);
        toast.warning(
          "Skan niepełny — podpowiedzi nie zostały zaznaczone automatycznie (w grupach może brakować ofert). " +
            "Dokończ skan albo zaznacz ręcznie.",
          { duration: 10000 },
        );
      }
      setScanning(false);
      abortRef.current = null;
    }

    async function fetchBatch(batch: string[], index: number) {
      {
        const r = await postOffers(batch, controller.signal);
        perBatch[index] = [...r.offers];
        perBatchErrors[index] = r.errors;
        fetched += batch.length;
        // 🔴 Brak danych handlowych MUSI być powiedziany wprost. Puste „—"
        // przy sprzedaży wygląda identycznie jak „ta oferta nic nie sprzedała",
        // a to dokładnie odwrotna informacja niż „nie wiem, ile sprzedała".
        if (r.statsWarning) statsWarn = r.statsWarning;
        publish();
      }
    }
  };

  /** Oferty konta z aktywnym promowaniem (`/api/dedup/promo`); `null` = nie udało się zapytać. */
  const fetchPromotions = async (
    signal: AbortSignal,
  ): Promise<{ promoted: string[]; complete: boolean; error?: string } | null> => {
    try {
      const res = await fetch("/api/dedup/promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ accountId: activeId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) return null;
      return data as { promoted: string[]; complete: boolean; error?: string };
    } catch {
      return null;
    }
  };

  const handleScanWholeAccount = async () => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (scanning) return;
    const controller = new AbortController();
    abortRef.current = controller;
    // Blokada OD POCZĄTKU: pobieranie listy trwa, a bez niej drugi klik
    // uruchamiał drugi, równoległy skan.
    setScanning(true);
    try {
      toast.info("Pobieram listę aktywnych ofert z konta…");
      const { ids, complete, note } = await loadAllActiveIds(controller.signal);
      if (ids.length === 0) {
        toast.warning(note || "Konto nie ma aktywnych ofert.");
        setScanning(false);
        return;
      }
      // Niepełna lista to fałszywie ujemny wynik skanu — duplikat, którego nie
      // pobrano, po prostu się nie pokaże. Użytkownik musi o tym wiedzieć.
      if (!complete && note) toast.warning(note);
      setScanSource({ kind: "account", note: !complete ? note : undefined });
      setText(ids.join("\n"));
      await runScan(ids);
    } catch (err) {
      setScanning(false);
      if ((err as Error)?.name !== "AbortError") {
        toast.error(
          err instanceof Error ? err.message : "Nie udało się pobrać ofert z konta.",
        );
      }
    }
  };

  /**
   * Szybki skan (D-32): z indeksu ofert 09 bierzemy tylko oferty, które dzielą z inną aktywną
   * ofertą EAN, kartę produktu albo sygnaturę, i czytamy je z Allegro jak zwykły skan. Indeks bywa
   * nieświeży — raport mówi wprost, że to nie całe konto, a pełny skan zostaje drugą opcją.
   */
  const handleScanCandidates = async () => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (scanning) return;
    setScanning(true);
    let started = false;
    try {
      const res = await fetch("/api/dedup/candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: activeId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        toast.error(data?.error || "Nie udało się odczytać indeksu ofert.");
        return;
      }
      const r = data as DedupCandidatesResponse;
      const when = r.lastStepAt ? new Date(r.lastStepAt).toLocaleString("pl-PL") : "nieznany";
      if (r.liveOffers === 0) {
        toast.warning(
          "Indeks ofert tego konta jest pusty albo jeszcze się buduje (zakładka 09). Użyj „Skanuj całe konto”.",
          { duration: 10000 },
        );
        return;
      }
      if (!r.built) {
        toast.warning(
          "Indeks ofert tego konta nie jest jeszcze zbudowany w całości — lista kandydatów może być niepełna. Najdokładniejszy jest pełny skan konta.",
          { duration: 10000 },
        );
      }
      if (r.offerIds.length === 0) {
        toast.info(
          `W indeksie (${r.liveOffers} aktywnych ofert, stan z ${when}) żadne dwie oferty nie dzielą EAN-u, karty produktu ani sygnatury. ` +
            "Oferty wystawione po ostatniej synchronizacji indeksu obejmie tylko pełny skan konta.",
          { duration: 10000 },
        );
        return;
      }
      toast.info(
        `Z indeksu: ${r.offerIds.length} ${plOffers(r.offerIds.length)} do sprawdzenia (z ${r.liveOffers} aktywnych). Czytam je z Allegro…`,
      );
      setScanSource({
        kind: "candidates",
        note:
          `Kandydaci z indeksu ofert: ${r.offerIds.length} z ${r.liveOffers} aktywnych ofert (indeks z ${when}` +
          `${r.built ? "" : ", NIEPEŁNY"}). Oferty spoza indeksu obejmie tylko pełny skan konta.`,
      });
      setText(r.offerIds.join("\n"));
      started = true;
      await runScan(r.offerIds);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się odczytać indeksu ofert.");
    } finally {
      if (!started) setScanning(false);
    }
  };

  const stopScan = () => abortRef.current?.abort();

  /**
   * „Pobierz ponownie nieudane": ponownie czyta oferty z listy błędów i dokłada je
   * do raportu (bez kasowania reszty skanu). Odrzucone limitem — jak w skanie, po przerwie.
   * Nie zaznacza podpowiedzi sam — mogłoby to cofnąć ręczne odznaczenia.
   */
  const retryFailedFetches = async () => {
    if (!allegro?.connected || !activeId || scanning) return;
    const ids = Array.from(new Set(fetchErrors.map((e) => e.offerId))).filter((id) => /^\d+$/.test(id));
    if (ids.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setScanning(true);
    setProgress({ done: 0, total: ids.length });
    const merge = (r: DedupOffersResponse, chunk: string[]) => {
      const chunkSet = new Set(chunk);
      const got = new Set(r.offers.map((o) => o.id));
      setOffers((prev) => [...prev.filter((o) => !got.has(o.id)), ...r.offers]);
      setFetchErrors((prev) => [...prev.filter((e) => !chunkSet.has(e.offerId)), ...r.errors]);
    };
    const firstPassErrors: PublicationErrorItem[] = [];
    let recovered = 0;
    try {
      for (let i = 0; i < ids.length; i += FETCH_BATCH) {
        if (controller.signal.aborted) break;
        const chunk = ids.slice(i, i + FETCH_BATCH);
        const r = await postOffers(chunk, controller.signal);
        merge(r, chunk);
        recovered += r.offers.length;
        firstPassErrors.push(...r.errors);
        setProgress({ done: Math.min(i + FETCH_BATCH, ids.length), total: ids.length });
      }
      if (firstPassErrors.some((e) => e.code === RATE_LIMITED)) {
        toast.warning("Allegro chwilowo ograniczyło liczbę zapytań — ponowię za minutę.");
        await retryRateLimited(firstPassErrors, controller.signal, (r, chunk) => {
          merge(r, chunk);
          recovered += r.offers.length;
        });
      }
      if (recovered > 0) {
        toast.success(
          `Pobrano ${recovered} ${plOffersAcc(recovered)}. Podpowiedzi dla nowych grup: „Zaznacz podpowiedzi”.`,
        );
      } else if (!controller.signal.aborted) {
        toast.warning("Nadal nie udało się pobrać tych ofert — szczegóły na liście błędów.");
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        toast.error(err instanceof Error ? err.message : "Błąd pobierania ofert.");
      }
    } finally {
      setScanning(false);
      abortRef.current = null;
    }
  };

  // --- Ocena AI przypadków niepewnych (D-32) ----------------------------------

  /**
   * Wysyła grupy z parami niepewnymi do `/api/dedup/ai` (porcjami w limitach trasy). Serwer
   * sam czyta oferty z Allegro, pyta model i ZAPISUJE rozstrzygnięcia z odciskiem danych —
   * z nich korzysta potem zamykanie. Tu nakładamy je na raport (`pairOverrides`).
   * Koszt pokazany i zatwierdzony wcześniej w oknie (zasada domu: bramka kosztu).
   */
  const runAi = async () => {
    setAiOpen(false);
    if (!activeId || aiRunning || scanning || applying || verifyRunning || aiCandidates.fit.length === 0) return;
    const chunks = chunkAiGroups(aiCandidates.fit);
    setAiRunning(true);
    setAiProgress({ done: 0, total: aiCandidates.fit.length });
    let spent = 0;
    let decided = 0;
    let fromCache = 0;
    const skipped: string[] = [];
    const warnings: string[] = [];
    try {
      for (const chunk of chunks) {
        let res: Response;
        let data: unknown;
        try {
          res = await fetch("/api/dedup/ai", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              accountId: activeId,
              model: aiModel,
              groups: chunk.map((g) => ({ key: g.key, offerIds: g.offers.map((o) => o.offerId) })),
            }),
          });
          data = await res.json().catch(() => null);
        } catch {
          toast.error("Brak odpowiedzi serwera przy ocenie AI — oceniono tylko część grup. Spróbuj ponownie.");
          break;
        }
        if (!res.ok || !data) {
          const err = data as { error?: string; code?: string; retryAfter?: number } | null;
          const wait = err?.retryAfter ? ` Spróbuj za ok. ${Math.ceil(err.retryAfter)} s.` : "";
          toast.error(`${err?.error || "Ocena AI nie powiodła się."}${wait}`, { duration: 12000 });
          break;
        }
        const r = data as DedupAiResponse;
        spent += r.costUsd;
        warnings.push(...r.warnings);
        const verdictUpdates: Record<string, StoredAiVerdict> = {};
        const groupUpdates: Record<string, DedupAiGroupResult> = {};
        for (const g of r.groups) {
          groupUpdates[g.key] = g;
          if (g.skipped) skipped.push(`${g.key}: ${g.skipped}`);
          else decided += 1;
          if (g.fromCache) fromCache += 1;
          for (const v of g.verdicts) {
            const oa = offerById.get(v.a);
            const ob = offerById.get(v.b);
            if (!oa || !ob) continue;
            verdictUpdates[pairId(v.a, v.b)] = { relation: v.relation, reason: v.reason, fp: pairFingerprintSource(oa, ob) };
          }
        }
        setAiVerdicts((prev) => ({ ...prev, ...verdictUpdates }));
        setAiGroups((prev) => ({ ...prev, ...groupUpdates }));
        setAiProgress((prev) => ({ done: Math.min(prev.total, prev.done + chunk.length), total: prev.total }));
      }
    } finally {
      setAiRunning(false);
      setAiSpentUsd((prev) => prev + spent);
    }
    if (decided + skipped.length === 0) return;
    toast.success(
      `Ocena AI: ${decided} ${plGroups(decided)} ocenionych` +
        (fromCache > 0 ? ` (${fromCache} z pamięci, bez kosztu)` : "") +
        `. Koszt: ${formatUsd(spent)}.` +
        (skipped.length > 0 ? ` Pominięto ${skipped.length} — powód przy grupie.` : "") +
        " Nowe pewne duble zaznaczysz przyciskiem „Zaznacz podpowiedzi”.",
      { duration: 10000 },
    );
    if (warnings.length > 0) toast.warning(Array.from(new Set(warnings)).join(" "), { duration: 12000 });
  };

  // --- Weryfikacja AI wszystkich dubli (03.12) ---------------------------------

  /**
   * Porcjami po `/api/dedup/ai-verify`. Serwer czyta KAŻDĄ ofertę na nowo z Allegro (to odczyt
   * rozstrzyga „zamknięta / nie istnieje”, nie model), a aktywne oferty grup ocenia AI. Tu:
   *  - świeże dane podmieniają oferty w raporcie; zamknięte i nieistniejące znikają z raportu
   *    (jak po `dropConfirmed` — brak aktywności potwierdził ODCZYT) i z zaznaczenia;
   *  - oferty zamknięte wcześniej, które znów są aktywne, wracają na listę;
   *  - rozstrzygnięcia par AI nakładamy na raport (`pairOverrides`), podział grupy — przy karcie.
   * Koszt pokazany i zatwierdzony wcześniej w oknie (bramka kosztu). Allegro w niczym nie zmieniamy.
   */
  const runVerify = async () => {
    setVerifyOpen(false);
    if (!activeId || verifyRunning || scanning || applying || aiRunning) return;
    const plan = verifyPlan;
    if (plan.chunks.length === 0) return;
    const ctrl = new AbortController();
    verifyAbortRef.current = ctrl;
    const groupsTotal = plan.chunks.reduce((s, c) => s + c.groups.length, 0);
    setVerifyRunning(true);
    setVerifyProgress({ done: 0, total: groupsTotal, waiting: false });

    const before = new Map(offers.map((o) => [o.id, o]));
    const nameOf = (id: string, fresh?: DedupOfferInput) => fresh?.name ?? before.get(id)?.name ?? "";
    const summary: VerifySummary = {
      at: new Date().toISOString(),
      model: aiModel,
      groups: 0,
      checkedOffers: 0,
      outcomes: { DUBEL: 0, ROZNE: 0, ZAMKNIETE: 0, NIEPEWNE: 0, NIEOCENIONE: 0 },
      closed: [],
      missing: [],
      returned: [],
      stillClosed: 0,
      unread: 0,
      tooBig: plan.tooBig,
      aiCalls: 0,
      fromCache: 0,
      costUsd: 0,
    };
    const closedSeen = new Set<string>();
    const warnings: string[] = [];

    try {
      for (const chunk of plan.chunks) {
        if (ctrl.signal.aborted) {
          summary.stopped = "Przerwano na żądanie — reszta grup nie została sprawdzona.";
          break;
        }
        let r: DedupAiVerifyResponse | null = null;
        for (let attempt = 0; attempt <= RATE_LIMIT_ROUNDS && !ctrl.signal.aborted; attempt++) {
          let res: Response;
          let data: unknown;
          try {
            res = await fetch("/api/dedup/ai-verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: ctrl.signal,
              body: JSON.stringify({ accountId: activeId, model: aiModel, groups: chunk.groups, recheckIds: chunk.recheckIds }),
            });
            data = await res.json().catch(() => null);
          } catch {
            if (!ctrl.signal.aborted) summary.stopped = "Brak odpowiedzi serwera — sprawdzono tylko część grup. Uruchom ponownie.";
            break;
          }
          if (!res.ok || !data) {
            const err = data as { error?: string; retryAfter?: number } | null;
            const wait = err?.retryAfter ? ` Spróbuj za ok. ${Math.ceil(err.retryAfter)} s.` : "";
            summary.stopped = `${err?.error || "Weryfikacja AI nie powiodła się."}${wait}`;
            break;
          }
          const resp = data as DedupAiVerifyResponse;
          if (resp.rateLimited && attempt < RATE_LIMIT_ROUNDS) {
            // Allegro blokuje aplikację na minutę — czekamy i powtarzamy tę samą porcję.
            setVerifyProgress((p) => ({ ...p, waiting: true }));
            await sleepUnlessAborted(RATE_LIMIT_WAIT_MS, ctrl.signal);
            setVerifyProgress((p) => ({ ...p, waiting: false }));
            continue;
          }
          r = resp;
          break;
        }
        if (!r) {
          if (ctrl.signal.aborted && !summary.stopped) summary.stopped = "Przerwano na żądanie — reszta grup nie została sprawdzona.";
          break;
        }

        // --- wynik porcji -> raport -------------------------------------------------
        summary.costUsd += r.costUsd;
        summary.aiCalls += r.aiCalls;
        summary.checkedOffers += r.offers.length;
        warnings.push(...r.warnings);
        const fresh = new Map(r.offers.map((o) => [o.id, o]));
        const drop = new Set<string>();
        const listed = new Set<string>();
        for (const g of r.groups) {
          summary.groups += 1;
          summary.outcomes[g.outcome] += 1;
          if (g.fromCache) summary.fromCache += 1;
          for (const s of g.states) {
            if (listed.has(s.offerId)) continue;
            if (s.state === "zamknieta") {
              listed.add(s.offerId);
              drop.add(s.offerId);
              closedSeen.add(s.offerId);
              summary.closed.push({ offerId: s.offerId, name: nameOf(s.offerId, fresh.get(s.offerId)), status: s.status });
            } else if (s.state === "brak") {
              listed.add(s.offerId);
              drop.add(s.offerId);
              closedSeen.add(s.offerId);
              summary.missing.push({ offerId: s.offerId, name: nameOf(s.offerId) });
            } else if (s.state === "nieodczytana") {
              listed.add(s.offerId);
              summary.unread += 1;
            }
          }
        }
        const back: DedupOfferInput[] = [];
        for (const s of r.rechecked) {
          const o = fresh.get(s.offerId);
          if (s.state === "aktywna" && o) {
            back.push(o);
            summary.returned.push({ offerId: s.offerId, name: o.name, status: s.status });
          } else if (s.state === "zamknieta" || s.state === "brak") {
            summary.stillClosed += 1;
            closedSeen.add(s.offerId);
          }
        }
        const verdictUpdates: Record<string, StoredAiVerdict> = {};
        const groupUpdates: Record<string, DedupAiGroupResult> = {};
        for (const g of r.groups) {
          groupUpdates[g.key] = g;
          for (const v of g.verdicts) {
            const oa = fresh.get(v.a) ?? before.get(v.a);
            const ob = fresh.get(v.b) ?? before.get(v.b);
            if (!oa || !ob) continue;
            verdictUpdates[pairId(v.a, v.b)] = { relation: v.relation, reason: v.reason, fp: pairFingerprintSource(oa, ob) };
          }
        }
        setOffers((prev) => {
          const seen = new Set<string>();
          const next: DedupOfferInput[] = [];
          for (const o of prev) {
            seen.add(o.id);
            if (drop.has(o.id)) continue;
            const f = fresh.get(o.id);
            next.push(f && !drop.has(f.id) ? f : o);
          }
          for (const o of back) if (!seen.has(o.id)) next.push(o);
          return next;
        });
        if (drop.size > 0) {
          setSelected((prev) => {
            if (![...prev].some((id) => drop.has(id))) return prev;
            return new Set([...prev].filter((id) => !drop.has(id)));
          });
        }
        setAiVerdicts((prev) => ({ ...prev, ...verdictUpdates }));
        setAiGroups((prev) => ({ ...prev, ...groupUpdates }));
        setVerifyProgress((p) => ({ ...p, done: Math.min(p.total, p.done + chunk.groups.length) }));
      }
    } finally {
      const returnedIds = new Set(summary.returned.map((x) => x.offerId));
      setVerifyClosedIds((prev) => {
        const next = new Set(prev.filter((id) => !returnedIds.has(id)));
        for (const id of closedSeen) next.add(id);
        return Array.from(next);
      });
      setAiSpentUsd((prev) => prev + summary.costUsd);
      setVerifySummary(summary);
      setVerifyRunning(false);
      setVerifyProgress((p) => ({ ...p, waiting: false }));
      verifyAbortRef.current = null;
    }

    const gone = summary.closed.length + summary.missing.length;
    const text =
      `Weryfikacja AI: ${summary.groups} ${plGroups(summary.groups)} sprawdzonych. ` +
      `Zamknięte w Allegro: ${gone}` +
      (summary.returned.length > 0 ? `, wróciło aktywnych: ${summary.returned.length}` : "") +
      `. AI: potwierdzone duble ${summary.outcomes.DUBEL}, fałszywe alarmy ${summary.outcomes.ROZNE}, ` +
      `niepewne ${summary.outcomes.NIEPEWNE}. Koszt: ${formatUsd(summary.costUsd)}.`;
    if (summary.stopped) toast.warning(`${text} ${summary.stopped}`, { duration: 15000 });
    else toast.success(text, { duration: 12000 });
    if (warnings.length > 0) toast.warning(Array.from(new Set(warnings)).join(" "), { duration: 12000 });
  };

  const stopVerify = () => verifyAbortRef.current?.abort();

  // --- Zaznaczanie ----------------------------------------------------------

  // Stabilna referencja — warunek pominięcia renderu kart (`GroupCard`, React.memo).
  const toggleOffer = React.useCallback(
    (offerId: string) =>
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(offerId)) n.delete(offerId);
        else n.add(offerId);
        return n;
      }),
    // `setSelected` jest stały dla danego konta (zmienia się tylko przy jego zmianie).
    [setSelected],
  );

  const clearSelection = () => setSelected(new Set());

  // --- Wygaszanie -----------------------------------------------------------

  /** Oferty, których stan czeka na rozstrzygnięcie — wejście dla odczytu `/api/dedup/verify`. */
  const pendingItems = (results: DedupEndItemResult[]) =>
    results
      .filter((r) => RECHECKABLE.includes(r.status))
      .map((r) => ({ offerId: r.offerId, state: r.status, name: r.name }));

  /**
   * Z raportu znika WYŁĄCZNIE oferta, której brak aktywności potwierdził ODCZYT
   * z Allegro (`CLOSE_CONFIRMED`). Każdy inny stan zostaje na liście: zniknięcie
   * oferty z ekranu jest dla użytkownika komunikatem „załatwione".
   */
  const dropConfirmed = (results: DedupEndItemResult[]): number => {
    const ids = new Set(results.filter((x) => x.status === "CLOSE_CONFIRMED").map((x) => x.offerId));
    if (ids.size === 0) return 0;
    setOffers((prev) => prev.filter((o) => !ids.has(o.id)));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    setEndSkips((prev) => {
      if (!Array.from(ids).some((id) => id in prev)) return prev;
      const next = { ...prev };
      for (const id of ids) delete next[id];
      return next;
    });
    return ids.size;
  };

  /**
   * D-33: oferty POMINIĘTE przez serwer (`SKIPPED_*`) schodzą z zaznaczenia, dostają znacznik
   * z powodem i do następnego skanu nie są podpowiadane. Zostają w raporcie — nic się z nimi nie stało.
   */
  const markSkipped = (results: DedupEndItemResult[]): number => {
    const skipped = results.filter((x) => isSkippedState(x.status));
    if (skipped.length === 0) return 0;
    setEndSkips((prev) => {
      const next = { ...prev };
      for (const x of skipped) next[x.offerId] = { code: x.skipCode, message: x.message };
      return next;
    });
    setSelected((prev) => {
      const next = new Set(prev);
      for (const x of skipped) next.delete(x.offerId);
      return next;
    });
    return skipped.length;
  };

  /**
   * Zamyka oferty JEDNYM żądaniem — jedno polecenie END w Allegro i jeden raport
   * (D-29, 29.10, prośba użytkownika „wyłącz paczkowanie”; wcześniej paczki po 20).
   * `retryIds` = „Zakończ ponownie” dla ofert z ostatniego wyniku, które nadal nie
   * są zakończone — ich nowy wynik zastępuje stary wiersz w tym samym raporcie.
   * Oferty bez potwierdzenia po zapisie dosprawdza `followUpUnresolved`.
   */
  const callEnd = async (dryRun: boolean, acknowledgeLargeShare = false, retryIds?: string[]) => {
    const ids = retryIds ?? selectedOffers.map((o) => o.offerId);
    if (!activeId || ids.length === 0 || ids.length > MAX_PER_RUN) return;
    if (applying || scanning || aiRunning || verifyRunning) {
      toast.warning("Poczekaj, aż skończy się skan, ocena AI albo weryfikacja — raport jeszcze się zmienia.");
      return;
    }
    // Tryb próbny NIE przyjmuje zgód (audyt 07.12, D5): pokazuje, co serwer zrobi bez nich; zgody
    // daje się wyłącznie w oknie zamykania, dla ofert, które to okno pokazało.
    const sendUnsure = !dryRun && allowUnsure;
    const sendWhole = !dryRun && !retryIds && allowWholeGroup;
    const wholeIds = sendWhole ? wholeConsentIds.filter((id) => ids.includes(id)) : [];
    // W6: zestawy tylko z osobną zgodą i tylko te, które okno pokazało (jak zgoda na całą grupę).
    const setIds = sendWhole && allowSetEnd ? wholeSetIds.filter((id) => ids.includes(id)) : [];
    setApplying(true);
    if (!retryIds) setApplyResult(null);
    setLargeShareWarning(null);
    /**
     * Odmowa „do świadomego potwierdzenia" (duży udział) zostawia dialog
     * OTWARTY — ostrzeżenie z „kończ mimo to" rysuje się tylko w nim. Wcześniej
     * `finally` zamykało dialog i klik „Zakończ" po cichu nic nie robił.
     */
    let keepDialogOpen = false;
    setEndProgress({ done: 0, total: ids.length });

    // Do serwera idzie też PRZESŁANKA: do której grupy raport przypisał każdą
    // ofertę. Serwer odczyta EAN z Allegro i porówna — niezgodność znaczy, że
    // raport na ekranie jest nieaktualny, a wtedy oferty NIE kończymy.
    const groupOf = new Map<string, DuplicateGroup>();
    for (const g of report.groups) for (const o of g.offers) groupOf.set(o.offerId, g);
    const expectedEans: Record<string, string> = {};
    // Skład grup z zaznaczeniem — serwer odmówi zakończenia CAŁEJ grupy bez zgody.
    const groupMembers: Record<string, string[]> = {};
    for (const id of ids) {
      const g = groupOf.get(id);
      if (!g) continue;
      expectedEans[id] = g.key;
      groupMembers[g.key] = g.offers.map((o) => o.offerId);
    }

    /** Wynik ponowienia dopisujemy do poprzedniego raportu, zamiast go zastępować. */
    const publish = (r: DedupEndResponse): void => {
      if (!retryIds) {
        setApplyResult(r);
        return;
      }
      setApplyResult((prev) => {
        if (!prev) return r;
        const byId = new Map(r.results.map((x) => [x.offerId, x]));
        const results = prev.results.map((x) => byId.get(x.offerId) ?? x);
        for (const x of r.results) {
          if (!prev.results.some((p) => p.offerId === x.offerId)) results.push(x);
        }
        return {
          ...prev,
          ...recountStates(results),
          results,
          dryRun: false,
          message: `Po ponownym zakończeniu: ${r.message ?? ""}`,
          republishOff: sumRepublish(prev.republishOff, r.republishOff),
        };
      });
    };

    try {
      let res: Response | null = null;
      let data: unknown = null;
      try {
        res = await fetch("/api/dedup/end", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accountId: activeId,
            offerIds: ids,
            dryRun,
            // Tryb próbny bez zgód — pokazuje stan domyślny: niepewne i całe produkty są pomijane (D-32).
            allowUnsure: sendUnsure,
            expectedEans,
            scannedOfferCount: offers.length,
            runOfferCount: ids.length,
            acknowledgeLargeShare,
            groupMembers,
            acknowledgeWholeGroup: sendWhole,
            acknowledgedWholeIds: wholeIds,
            acknowledgedSetIds: setIds,
            extraSetWords: config.set.setWords.slice(DEFAULT_DEDUP_CONFIG.set.setWords.length),
            // Serwer porównuje pary na tych samych ustawieniach, przy których powstał raport.
            titleSimilarityThreshold: config.titleSimilarityThreshold,
            scanDescription: config.set.scanDescription,
          }),
        });
        data = await res.json().catch(() => null);
      } catch {
        // Brak odpowiedzi — niżej traktowane jak „stan nieznany".
      }

      if (!res || !res.ok || !data) {
        const err = data as { code?: string; error?: string } | null;
        // Próg udziału w koncie nie jest odmową na stałe, tylko wymogiem
        // świadomego potwierdzenia — odmowa bez drogi dalej zablokowałaby
        // uprawnioną pracę na małym koncie.
        if (err?.code === "large_share" && !retryIds) {
          setLargeShareWarning(String(err.error));
          toast.warning("Zamykanie wstrzymane — przeczytaj ostrzeżenie w oknie i potwierdź świadomie.");
          keepDialogOpen = true;
          return;
        }
        if (err?.code === "whole_group" && !retryIds) {
          toast.warning(String(err.error), { duration: 12000 });
          keepDialogOpen = true;
          return;
        }
        // Na tym koncie trwa inne kończenie ofert (inna karta / osoba) — serwer NIC nie wysłał.
        // Komunikat jest długi i mówi, co zrobić, więc zostaje na ekranie dłużej (audyt 10.11, H7).
        if (err?.code === "end_in_progress") {
          toast.warning(String(err.error), { duration: 15000 });
          return;
        }
        // Odpowiedź 4xx z komunikatem = serwer odmówił, zanim cokolwiek wysłał.
        if (dryRun || (res && res.status < 500 && err?.error)) {
          toast.error(err?.error || "Nie udało się wykonać operacji.");
          return;
        }
        // 🔴 5xx albo brak odpowiedzi przy realnym zapisie = stan NIEZNANY
        // (zasada domu nr 3). Nie zgadujemy — oferty trafiają do raportu jako
        // „nieodczytane", a o ich stanie rozstrzyga odczyt z Allegro.
        const unknown: DedupEndItemResult[] = ids.map((id) => ({
          offerId: id,
          name: groupOf.get(id)?.offers.find((o) => o.offerId === id)?.name,
          status: "VERIFICATION_PENDING",
          message:
            "Serwer nie odpowiedział poprawnie — NIE WIADOMO, czy oferta została zakończona. " +
            "Stan ustalam odczytem z Allegro.",
        }));
        publish({
          ...recountStates(unknown),
          results: unknown,
          dryRun: false,
          message: "Brak poprawnej odpowiedzi serwera — stan ofert ustalam odczytem z Allegro.",
        });
        toast.warning("Brak odpowiedzi serwera — sprawdzam stan ofert w Allegro automatycznie.");
        void followUpUnresolved(unknown);
        return;
      }

      const r = data as DedupEndResponse;
      publish(r);
      // O tym, czy cokolwiek poleciało, rozstrzyga ODPOWIEDŹ SERWERA, nie nasz
      // własny parametr żądania. Serwer i tak wymusza tryb próbny przy
      // `dryRun !== false`, więc to on wie, co się stało.
      if (dryRun || r.dryRun) {
        toast.info(r.message || "Tryb próbny zakończony — nic nie wysłano.");
        return;
      }

      dropConfirmed(r.results);
      const skippedNow = markSkipped(r.results);
      const unresolved = r.closeRequested + r.verificationPending + r.inconsistent;
      if (r.inconsistent > 0) {
        toast.error(
          `ROZBIEŻNOŚĆ: dla ${r.inconsistent} ${plOffers(r.inconsistent)} Allegro zgłosiło ` +
            "zakończenie, a odczyt kontrolny pokazuje je jako AKTYWNE. Sprawdzam dalej automatycznie.",
        );
      } else if (r.confirmed > 0 && unresolved === 0 && r.failed === 0) {
        toast.success(`Zakończono i potwierdzono ${r.confirmed} ${plOffers(r.confirmed)}.`);
      } else if (unresolved > 0) {
        toast.info(
          `Potwierdzono ${r.confirmed} ${plOffers(r.confirmed)}. ${unresolved} czeka na potwierdzenie — ` +
            "sprawdzam stan automatycznie przez ok. 2 min.",
          { duration: 8000 },
        );
      } else if (skippedNow === 0 || r.failed > 0) {
        toast.warning(r.message || "Nic nie zostało potwierdzone jako zakończone.");
      }
      if (skippedNow > 0) {
        toast.warning(
          `Pominięto ${skippedNow} ${plOffersAcc(skippedNow)} — serwer ich nie zamknął. ` +
            "Odznaczono je; powody w sekcji „Wynik”.",
          {
            duration: 15000,
            action: {
              label: "Pokaż powody",
              onClick: () => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
            },
          },
        );
      }
      if (unresolved > 0) void followUpUnresolved(r.results);
    } finally {
      setApplying(false);
      setEndProgress({ done: 0, total: 0 });
      if (!keepDialogOpen) setConfirmOpen(false);
      // Zgoda na zamknięcie całej grupy dotyczy JEDNEGO przebiegu — nie przechodzi
      // na kolejny (audyt 30.10: flaga zostawała zaznaczona do końca sesji).
      if (!dryRun && !keepDialogOpen) setAllowWholeGroup(false);
    }
  };

  /**
   * Jeden odczyt stanu ofert — SAM ODCZYT, bez polecenia END (D-23) — scalony
   * z raportem na ekranie. Zwraca świeże wyniki albo komunikat błędu.
   */
  const recheckItems = async (
    items: ReturnType<typeof pendingItems>,
  ): Promise<{ results: DedupEndItemResult[]; message?: string } | { error: string }> => {
    if (items.length === 0 || !activeId) return { error: "Brak ofert do sprawdzenia." };
    try {
      const res = await fetch("/api/dedup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: activeId, items }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        return { error: data?.error || "Nie udało się sprawdzić stanu ofert." };
      }
      const fresh = data as DedupEndResponse;
      const byId = new Map(fresh.results.map((r) => [r.offerId, r]));
      setApplyResult((prev) => {
        if (!prev) return prev;
        const merged: DedupEndItemResult[] = prev.results.map((r) => {
          const updated = byId.get(r.offerId);
          return updated ? { ...r, status: updated.status, message: updated.message } : r;
        });
        // 🔴 `message` MUSI zostać przeliczony razem z licznikami. Zostawienie
        // zdania z poprzedniego przebiegu („ROZBIEŻNOŚCI 1") nad odświeżonym
        // raportem to ta sama klasa błędu, którą naprawia cały ten moduł:
        // podsumowanie opisywałoby stan sprzed sprawdzenia.
        const counts = recountStates(merged);
        return {
          ...prev,
          ...counts,
          results: merged,
          message: fresh.message ? `Po ponownym sprawdzeniu: ${fresh.message}` : prev.message,
        };
      });
      dropConfirmed(fresh.results);
      return { results: fresh.results, message: fresh.message };
    } catch {
      return { error: "Błąd połączenia. Spróbuj ponownie." };
    }
  };

  /**
   * Ponowne sprawdzenie stanu ofert niepotwierdzonych — SAM ODCZYT.
   *
   * 🔴 Nie wysyła polecenia END. Domknięcie statusu nie może wymagać drugiego
   * ZAPISU: powtórka to powtórzone ryzyko, a użytkownik potrzebuje odpowiedzi
   * na pytanie „co się właściwie stało", nie kolejnej próby.
   */
  const recheckUnresolved = async () => {
    const items = pendingItems(applyResult?.results ?? []);
    if (items.length === 0 || !activeId) return;
    setRechecking(true);
    try {
      const out = await recheckItems(items);
      if ("error" in out) {
        toast.error(out.error);
        return;
      }
      const confirmed = out.results.filter((r) => r.status === "CLOSE_CONFIRMED").length;
      if (confirmed > 0) {
        toast.success(`Potwierdzono zakończenie ${confirmed} ${plOffers(confirmed)}.`);
      } else {
        toast.warning(out.message || "Nadal bez rozstrzygnięcia.");
      }
    } finally {
      setRechecking(false);
    }
  };

  /**
   * „Dopilnuj, żeby oferty FAKTYCZNIE się wyłączały" (D-29): po zapisie oferty bez
   * potwierdzenia sprawdzamy SAMYM ODCZYTEM jeszcze kilka razy (~2 min łącznie).
   * Niczego nie wysyłamy ponownie — END powtarza wyłącznie przycisk „Zakończ ponownie".
   */
  const followUpUnresolved = async (results: DedupEndItemResult[]) => {
    followUpAbortRef.current?.abort();
    const controller = new AbortController();
    followUpAbortRef.current = controller;
    let pending = pendingItems(results);
    let confirmedLater = 0;
    try {
      for (let i = 0; i < FOLLOW_UP_DELAYS_MS.length && pending.length > 0; i++) {
        setFollowUp({ attempt: i + 1, total: FOLLOW_UP_DELAYS_MS.length });
        await sleepUnlessAborted(FOLLOW_UP_DELAYS_MS[i], controller.signal);
        if (controller.signal.aborted) return;
        const out = await recheckItems(pending);
        if ("error" in out) continue; // chwilowy błąd — spróbujemy przy następnej przerwie
        confirmedLater += out.results.filter((r) => r.status === "CLOSE_CONFIRMED").length;
        pending = pendingItems(out.results);
      }
    } finally {
      if (followUpAbortRef.current === controller) {
        followUpAbortRef.current = null;
        setFollowUp(null);
      }
    }
    if (controller.signal.aborted) return;
    if (pending.length === 0) {
      toast.success(
        `Sprawdzono: wszystkie oferty są zakończone${confirmedLater > 0 ? ` (${confirmedLater} potwierdzono po dosprawdzeniu)` : ""}.`,
      );
    } else {
      toast.warning(
        `${pending.length} ${plOffers(pending.length)} nadal bez potwierdzenia zakończenia po ok. 2 min. ` +
          "Użyj „Zakończ ponownie” w wyniku poniżej.",
        { duration: 12000 },
      );
    }
  };

  const stopFollowUp = () => followUpAbortRef.current?.abort();

  /** Oferty z ostatniego wyniku, które wolno zamknąć ponownie (nadal niezakończone). */
  const retryIds = React.useMemo(
    () =>
      applyResult && !applyResult.dryRun
        ? applyResult.results.filter((r) => RETRYABLE.includes(r.status)).map((r) => r.offerId)
        : [],
    [applyResult],
  );

  /**
   * „Zakończ ponownie” to realny END — jak każdy zapis masowy idzie przez dialog,
   * a od `TYPE_CONFIRM_FROM` ofert przez wpisanie liczby (zasada domu 4; audyt 10.11, M10).
   */
  const [retryConfirmOpen, setRetryConfirmOpen] = React.useState(false);
  const [retryTyped, setRetryTyped] = React.useState("");
  const retryCount = Math.min(retryIds.length, MAX_PER_RUN);
  const retryTypedOk = retryCount < TYPE_CONFIRM_FROM || retryTyped.trim() === String(retryCount);
  const askRetryEnd = () => {
    if (retryIds.length === 0) return;
    setRetryTyped("");
    setRetryConfirmOpen(true);
  };
  const retryEnd = () => {
    if (retryIds.length === 0 || !retryTypedOk) return;
    setRetryConfirmOpen(false);
    followUpAbortRef.current?.abort();
    void callEnd(false, false, retryIds.slice(0, MAX_PER_RUN));
  };

  /**
   * Powyżej limitu jednego kliknięcia: zostaw zaznaczone pierwsze `MAX_PER_RUN`
   * ofert w kolejności raportu, bez rozcinania grup. Świadomy klik — nigdy po cichu.
   */
  const keepFirstAllowed = () => {
    const first =
      planEndBatches(
        selectedOffers.map((o) => o.offerId),
        report.groups,
        MAX_PER_RUN,
      )[0] ?? [];
    setSelected(new Set(first));
    toast.info(
      `Zostawiono zaznaczone ${first.length} ${plOffersAcc(first.length)} (kolejność raportu, bez rozcinania grup). ` +
        "Po zamknięciu podpowiedzi dla reszty przywróci „Zaznacz podpowiedzi”.",
      { duration: 8000 },
    );
  };

  /**
   * Oferty zakończone w ostatniej operacji, których jeszcze nie przywrócono.
   * Przywrócone (potwierdzone odczytem) wypadają z tej listy — przycisk nie
   * wyśle ACTIVATE drugi raz.
   */
  const restorableIds = (applyResult?.results ?? [])
    .filter((r) => r.status === "CLOSE_CONFIRMED" && !restoredIds.includes(r.offerId))
    .map((r) => r.offerId);

  /** Krok 1: podgląd (tryb próbny serwera — sam odczyt) i dialog. */
  const requestRestoreEnded = async () => {
    if (restorableIds.length === 0 || !activeId) return;
    setRestoreTyped("");
    setRestoring(true);
    try {
      const res = await fetch("/api/dedup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: activeId, offerIds: restorableIds, dryRun: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        toast.error(data?.error || "Nie udało się sprawdzić ofert do przywrócenia.");
        return;
      }
      setRestorePreview((data as DedupRestoreResponse).results);
    } catch {
      toast.error("Błąd połączenia. Spróbuj ponownie.");
    } finally {
      setRestoring(false);
    }
  };

  /** Ile ofert przywróci krok 2 i czy wpisano ich liczbę (od `TYPE_CONFIRM_FROM`, audyt 07.12, D15). */
  const restoreCount = (restorePreview ?? []).filter((r) => r.status === "RESTORE_DRY_RUN").length;
  const restoreTypedOk = restoreCount < TYPE_CONFIRM_FROM || restoreTyped.trim() === String(restoreCount);

  /** Krok 2: zapis (ACTIVATE) po potwierdzeniu, z odczytem i wpisem w dzienniku. */
  const restoreEnded = async () => {
    if (!restoreTypedOk) return;
    const ids = (restorePreview ?? [])
      .filter((r) => r.status === "RESTORE_DRY_RUN")
      .map((r) => r.offerId);
    setRestorePreview(null);
    if (ids.length === 0 || !activeId) return;
    setRestoring(true);
    try {
      const res = await fetch("/api/dedup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `dryRun: false` świadomie, po potwierdzeniu w oknie.
        body: JSON.stringify({ accountId: activeId, offerIds: ids, dryRun: false }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        // Audyt 07.12 (D15): 5xx (także z komunikatem w JSON-ie) = polecenie mogło już wyjść — stan nieznany.
        toast.error(
          res.status >= 500 || !data
            ? `Serwer zgłosił błąd (HTTP ${res.status}${data?.error ? `: ${data.error}` : ""}) — NIE WIADOMO, czy oferty przywrócono. Sprawdź je w Allegro.`
            : data.error || `HTTP ${res.status}`,
        );
        return;
      }
      const r = data as DedupRestoreResponse;
      const restored = r.results.filter((x) => x.status === "RESTORED");
      if (restored.length > 0) {
        setRestoredIds((prev) => Array.from(new Set([...prev, ...restored.map((x) => x.offerId)])));
        // Przywrócone oferty wracają do raportu duplikatów (świeże dane z odczytu).
        const back = restored.map((x) => x.offer).filter((o): o is DedupOfferInput => !!o);
        if (back.length > 0) {
          const backIds = new Set(back.map((o) => o.id));
          setOffers((prev) => [...prev.filter((o) => !backIds.has(o.id)), ...back]);
        }
      }
      const pending = r.results.filter((x) => x.status === "RESTORE_PENDING").length;
      const failed = r.results.filter((x) => x.status === "RESTORE_FAILED").length;
      if (pending + failed === 0) {
        toast.success(`Przywrócono ${restored.length} ${plOffersAcc(restored.length)} — potwierdzone odczytem.`);
      } else {
        toast.warning(
          `Przywrócono i potwierdzono: ${restored.length}. Bez potwierdzenia: ${pending}, błędy: ${failed}. Sprawdź oferty w Allegro.`,
        );
      }
    } catch {
      toast.error("Brak odpowiedzi serwera — NIE WIADOMO, czy oferty przywrócono. Sprawdź je w Allegro.");
    } finally {
      setRestoring(false);
    }
  };

  /** Eksport wyniku zamykania (CSV/XLSX). */
  const exportCloseResult = async (kind: "csv" | "xlsx") => {
    if (!applyResult) return;
    const headers = ["ID oferty", "Nazwa", "Stan", "Powód pominięcia", "Status przed operacją", "Zestaw", "Komunikat"];
    const rows: TableCell[][] = applyResult.results.map((r) => [
      r.offerId,
      r.name ?? "",
      STATE_VIEW[r.status]?.label ?? r.status,
      isSkippedState(r.status) ? SKIP_VIEW[skipKindOf(r.skipCode)].label : "",
      r.statusBefore ?? "",
      r.kind === "ZESTAW" ? "tak" : "",
      r.message ?? "",
    ]);
    try {
      if (kind === "csv") exportTableCsv(headers, rows, "duplikaty-wynik.csv");
      else await exportTableXlsx(headers, rows, "duplikaty-wynik.xlsx", "Wynik zamykania");
    } catch {
      toast.error("Nie udało się wyeksportować wyniku.");
    }
  };

  // --- Lista wyjątków i dziennik -------------------------------------------

  const openAllowlist = async () => {
    setAllowlistOpen(true);
    // Zapis NADPISUJE całą listę, więc bez udanego odczytu „Zapisz” jest zablokowane —
    // inaczej nieudany odczyt + zapis czyściłby listę ochronną (audyt 10.11, M19).
    setAllowlistState("loading");
    try {
      const res = await fetch("/api/dedup/allowlist");
      const data = await res.json();
      if (res.ok) {
        allowlistBaseRef.current = { offerIds: data?.offerIds ?? [], eans: data?.eans ?? [] };
        setAllowlistOfferIds((data?.offerIds ?? []).join("\n"));
        setAllowlistEans((data?.eans ?? []).join("\n"));
        setAllowlistState("ready");
        setAllowSets(toAllowSets(data));
      } else {
        setAllowlistState("failed");
        toast.error(data?.error || "Nie udało się odczytać listy wyjątków.");
      }
    } catch {
      setAllowlistState("failed");
      toast.error("Nie udało się odczytać listy wyjątków.");
    }
  };

  const saveAllowlist = async () => {
    setAllowlistSaving(true);
    try {
      const res = await fetch("/api/dedup/allowlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          offerIds: uniqueNonEmptyLines(allowlistOfferIds),
          eans: uniqueNonEmptyLines(allowlistEans),
          // Audyt 07.12 (D16): serwer nakłada zmiany względem tej listy na listę aktualną.
          base: allowlistBaseRef.current ?? { offerIds: [], eans: [] },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || "Nie udało się zapisać listy wyjątków.");
        return;
      }
      const mine = uniqueNonEmptyLines(allowlistOfferIds).length + uniqueNonEmptyLines(allowlistEans).length;
      const saved = (data?.offerIds?.length ?? 0) + (data?.eans?.length ?? 0);
      toast.success(
        saved === mine
          ? "Lista wyjątków zapisana."
          : "Lista wyjątków zapisana — połączona ze zmianami zapisanymi w międzyczasie w innej karcie.",
      );
      setAllowSets(toAllowSets(data));
      setAllowlistOpen(false);
    } catch {
      toast.error("Błąd połączenia. Spróbuj ponownie.");
    } finally {
      setAllowlistSaving(false);
    }
  };

  const openAudit = async () => {
    setAuditOpen(true);
    try {
      const params = activeId ? `?accountId=${encodeURIComponent(activeId)}` : "";
      const res = await fetch(`/api/dedup/audit${params}`);
      const data = await res.json();
      if (res.ok) setAudit(data?.entries ?? []);
    } catch {
      toast.error("Nie udało się odczytać dziennika.");
    }
  };

  // --- Modal „Wybierz z listy" ---------------------------------------------

  const loadPicker = React.useCallback(
    async (newOffset: number) => {
      if (!activeId) return;
      setPickerLoading(true);
      try {
        const params = new URLSearchParams({
          accountId: activeId,
          limit: String(PICKER_PAGE),
          offset: String(newOffset),
          status: "ACTIVE",
        });
        if (phrase.trim()) params.set("phrase", phrase.trim());
        const res = await fetch(`/api/allegro/offers?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się pobrać ofert.");
          return;
        }
        const r = data as ListOffersResponse;
        setPickerOffers(r.offers);
        setPickerTotal(r.totalCount);
        setPickerOffset(newOffset);
      } catch {
        toast.error("Błąd pobierania ofert.");
      } finally {
        setPickerLoading(false);
      }
    },
    [activeId, phrase],
  );

  const openPicker = () => {
    setPicked(new Set());
    setPickerOpen(true);
    void loadPicker(0);
  };

  // --- Allegro niepodłączone -----------------------------------------------
  if (!allegro?.configured) {
    return (
      <Card className="border-dashed border-hairline/70 bg-surface/50">
        <CardContent className="flex items-start gap-3.5 py-5 text-sm">
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-champagne/30 bg-champagne/10"
          >
            <AlertCircle className="h-4 w-4 text-champagne-ink" />
          </span>
          <p className="text-muted-foreground">
            Wykrywanie duplikatów wymaga połączenia z Allegro. Skonfiguruj
            integrację i zaloguj konto (szczegóły w README / „Ustawienia").
          </p>
        </CardContent>
      </Card>
    );
  }

  const hasScanned = offers.length > 0 || fetchErrors.length > 0;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Duplikaty ofert"
        description={
          <>
            Porównuje oferty o tym samym kodzie (EAN, karta produktu albo sygnatura) parami i
            rozdziela je na pewne duble, oferty niepewne i inne produkty (zestaw, inna pojemność,
            odcień). W każdym produkcie zostaje oferta z najlepszymi wynikami; nic nie jest kończone
            bez Twojego potwierdzenia. Przed zakończeniem dubla ofertator wyłącza mu wznawianie Allegro.
          </>
        }
      />

      {/* ---------------- Wejście ---------------- */}
      <Card id="dedup-scan">
        <CardHeader>
          <PanelHeader title="Skan konta" />
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="rounded-lg border border-dashed border-hairline/70 bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
            <Info className="mr-1.5 inline h-3.5 w-3.5" />
            EAN-u nie ma na liście ofert Allegro, więc trzeba pobrać{" "}
            <strong className="text-foreground">każdą ofertę osobno</strong>.{" "}
            <strong className="text-foreground">Kandydaci z indeksu</strong> to szybki skan: tylko
            oferty, które w indeksie ofert (09) dzielą kod z inną ofertą.{" "}
            <strong className="text-foreground">Całe konto</strong> jest najdokładniejsze, ale przy
            ~2000 ofert trwa kilka minut — możesz je przerwać, a wynik policzy się z tego, co już
            pobrano. Skan <strong className="text-foreground">nie kosztuje nic</strong>; model AI
            działa tylko na Twoje żądanie, po pokazaniu kosztu.
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={openPicker} disabled={scanning}>
              <Search className="mr-1.5 h-4 w-4" />
              Wybierz z listy
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={scanning}
            >
              <Upload className="mr-1.5 h-4 w-4" />
              Importuj z pliku
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setText("");
                setOffers([]);
                setFetchErrors([]);
                setSelected(new Set());
                setApplyResult(null);
                setEndSkips({});
                setScanSource(null);
                setAiGroups({});
                setVerifySummary(null);
                setVerifyClosedIds([]);
              }}
              disabled={scanning || verifyRunning}
            >
              Wyczyść
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.xls,.txt"
              className="hidden"
              onChange={handleFile}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="dup-ids">ID ofert do sprawdzenia (jedno na linię):</Label>
          </div>
          <Textarea
            id="dup-ids"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePasteIds}
            placeholder="Wklej kolumnę z Excela albo wpisz ID, każde w nowej linii — albo użyj przycisku »Skanuj całe konto«."
            className="min-h-[160px] font-mono text-sm"
            disabled={scanning}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              <Lightbulb
                aria-hidden
                className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-champagne-ink"
              />
              Wklej wprost kolumnę z Excela (Ctrl+V). Pliki: .csv, .xlsx, .xls, .txt
            </span>
            <span className="font-medium">
              {validIds.length} {plOffers(validIds.length)}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              disabled={busy || validIds.length === 0}
              onClick={() => {
                setScanSource({ kind: "ids" });
                void runScan(validIds);
              }}
            >
              {scanning ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Copy className="mr-1.5 h-4 w-4" />
              )}
              Szukaj duplikatów w podanych ID
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void handleScanCandidates()}
              title="Szybko: tylko oferty, które w indeksie ofert (09) dzielą EAN, kartę produktu albo sygnaturę z inną aktywną ofertą."
            >
              <Zap className="mr-1.5 h-4 w-4" />
              Kandydaci z indeksu (szybko)
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void handleScanWholeAccount()}
            >
              <Search className="mr-1.5 h-4 w-4" />
              Skanuj całe konto (aktywne oferty)
            </Button>
            {scanning && (
              <Button variant="destructive" onClick={stopScan}>
                <X className="mr-1.5 h-4 w-4" />
                Przerwij
              </Button>
            )}
            <Button variant="ghost" onClick={() => setSettingsOpen((v) => !v)}>
              <SlidersHorizontal className="mr-1.5 h-4 w-4" />
              Ustawienia wykrywania
            </Button>
          </div>

          {scanning && (
            <div className="space-y-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-[width,height,opacity,transform,color,background-color,border-color]"
                  style={{
                    width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <p className="text-center text-xs text-muted-foreground">
                Pobrano {progress.done} z {progress.total} {plOffers(progress.total)}…
              </p>
              {rateLimitWait && (
                <p className="flex items-center justify-center gap-1.5 text-center text-xs text-warning">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Allegro chwilowo ograniczyło liczbę zapytań — ponawiam {rateLimitWait.count}{" "}
                  {plOffersAcc(rateLimitWait.count)} za ok. minutę (runda {rateLimitWait.round} z{" "}
                  {RATE_LIMIT_ROUNDS}).
                </p>
              )}
            </div>
          )}

          {settingsOpen && (
            <div className="space-y-4 inset-surface rounded-lg p-4">
              <p className="text-xs text-muted-foreground">
                Zmiana ustawień przelicza raport od razu — bez ponownego
                pobierania danych z Allegro.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="dup-threshold">
                    Próg podobieństwa tytułów: {Math.round(threshold * 100)}%
                  </Label>
                  <Input
                    id="dup-threshold"
                    type="range"
                    min={50}
                    max={100}
                    step={1}
                    value={Math.round(threshold * 100)}
                    onChange={(e) => setThreshold(Number(e.target.value) / 100)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Przy tym samym EAN-ie różny tytuł nie przeszkadza — rozstrzygają cechy
                    produktu (pojemność, odcień, zestaw). Próg działa przy ofertach bez
                    wspólnego EAN-u, połączonych kartą produktu albo sygnaturą: poniżej progu
                    para jest niepewna.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="dup-price">
                    Cena odstająca: powyżej {priceRatio.toFixed(1)}× najtańszej w grupie
                  </Label>
                  <Input
                    id="dup-price"
                    type="range"
                    min={11}
                    max={40}
                    step={1}
                    value={Math.round(priceRatio * 10)}
                    onChange={(e) => setPriceRatio(Number(e.target.value) / 10)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Tylko informacja: wyższa cena pojawia się jako sygnał przy ofercie,
                    ale sama nie rozdziela ofert.
                  </p>
                </div>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={scanDescription}
                  onCheckedChange={(v) => setScanDescription(v === true)}
                  className="mt-0.5"
                />
                <span>
                  Szukaj sygnałów zestawu także w <strong>opisach</strong> ofert
                  <span className="block text-xs text-muted-foreground">
                    Słowo zestawu tylko w opisie jednej z ofert czyni parę niepewną (nie
                    rozdziela jej na pewno). Zmiana wymaga ponownego skanowania (opis
                    pobieramy razem z ofertą).
                  </span>
                </span>
              </label>
              <div className="space-y-1.5">
                <Label htmlFor="dup-words">
                  Dodatkowe słowa oznaczające zestaw (po przecinku lub w nowych liniach)
                </Label>
                <Textarea
                  id="dup-words"
                  value={extraSetWords}
                  onChange={(e) => setExtraSetWords(e.target.value)}
                  placeholder="kufer, walizka, torba prezentowa"
                  className="min-h-[60px] text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  Gwiazdka na końcu = rdzeń, np. <code>kufer*</code> złapie też
                  „kufrze". Bez gwiazdki dopasowanie musi być dokładne.
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => void openAllowlist()}>
              <ShieldCheck className="mr-1.5 h-4 w-4" />
              Lista wyjątków
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void openAudit()}>
              <Info className="mr-1.5 h-4 w-4" />
              Dziennik decyzji
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ---------------- Podsumowanie ---------------- */}
      {hasScanned && !scanning && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Podsumowanie</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {scanSource?.note && (
              <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {scanSource.note}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Sprawdzone oferty" value={report.totalOffers} />
              <Stat label="Z poprawnym EAN" value={report.withValidEan} />
              <Stat label="Pewne duble (grupy)" value={cleanCount} accent={cleanCount > 0} />
              <Stat label="Do sprawdzenia" value={verifyCount} />
              <Stat label="Różne produkty" value={distinctCount} />
              <Stat label="Nadmiarowe oferty" value={report.surplus} accent={report.surplus > 0} />
            </div>
            <p className="text-xs text-muted-foreground">
              Każda para ofert w grupie jest porównywana osobno.{" "}
              <strong className="text-foreground">Pewne duble</strong> to oferty tego samego
              produktu (literą oznaczony produkt A, B…) — w każdym zostaje jedna, reszta to{" "}
              <strong className="text-foreground">nadmiarowe oferty</strong>.{" "}
              <strong className="text-foreground">Do sprawdzenia</strong>: część ofert może być
              tym samym produktem albo innym (np. kolor tylko w jednym tytule) — rozstrzygnij
              ręcznie albo oceną AI. <strong className="text-foreground">Różne produkty</strong>:
              ten sam kod, ale np. zestaw obok pojedynczego produktu albo inna pojemność — nic do
              zamknięcia.
            </p>

            {(report.withoutEan > 0 || report.withInvalidEan > 0) && (
              <p className="text-xs text-muted-foreground">
                Bez poprawnego EAN-u: <strong>{report.withoutEan}</strong> bez kodu,{" "}
                <strong>{report.withInvalidEan}</strong> z niepoprawnym (zła długość lub cyfra
                kontrolna).
                {report.linkedWithoutEan > 0 ? (
                  <>
                    {" "}
                    Z nich <strong>{report.linkedWithoutEan}</strong> połączono w grupy kartą
                    produktu Allegro albo sygnaturą.
                  </>
                ) : null}{" "}
                Pozostałe nie mają z czym się porównać.
              </p>
            )}

            {report.notActive > 0 && (
              <p className="text-xs text-muted-foreground">
                Pominięte oferty nieaktywne (zakończone lub szkice):{" "}
                <strong>{report.notActive}</strong> — wygaszona oferta nie jest
                duplikatem do wygaszenia, więc nie tworzy ani nie powiększa
                grupy.
              </p>
            )}

            <div className="flex flex-wrap gap-1.5 text-xs">
              <span className="text-muted-foreground">Źródło EAN-u:</span>
              {Object.entries(report.eanSources)
                .filter(([, n]) => n > 0)
                .map(([src, n]) => (
                  <Badge key={src} variant="outline">
                    {src}: {n}
                  </Badge>
                ))}
            </div>

            {fetchErrors.length > 0 && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs">
                <p className="mb-1 font-medium text-destructive">
                  Nie udało się pobrać {fetchErrors.length}{" "}
                  {plOffers(fetchErrors.length)}:
                </p>
                <ul className="max-h-32 space-y-0.5 overflow-y-auto font-mono">
                  {fetchErrors.slice(0, 30).map((e, i) => (
                    <li key={`${e.offerId}-${i}`}>
                      {e.offerId}: {e.message}
                    </li>
                  ))}
                </ul>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => void retryFailedFetches()}
                  disabled={busy}
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Pobierz ponownie nieudane ({fetchErrors.length})
                </Button>
              </div>
            )}

            {report.groups.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => exportDuplicatesToCsv(report.groups, skipReasonOf)}
                >
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void exportDuplicatesToXlsx(report.groups, skipReasonOf)}
                >
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                  Eksport XLSX
                </Button>
              </div>
            )}

            {report.groups.length === 0 && report.totalOffers > 0 && (
              <p className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 className="h-4 w-4" />
                Nie znaleziono ofert dzielących EAN, kartę produktu ani sygnaturę — brak duplikatów.
              </p>
            )}
            {report.groups.length > 0 && cleanCount + verifyCount === 0 && (
              <p className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 className="h-4 w-4" />
                Oferty o wspólnym kodzie to różne produkty — brak duplikatów do zamknięcia.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Wynik weryfikacji AI (03.12) ---------------- */}
      {verifySummary && (
        <Card>
          <CardContent className="space-y-2 pt-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <p className="flex items-center gap-1.5 font-medium">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                Weryfikacja AI · {new Date(verifySummary.at).toLocaleString("pl-PL")} ·{" "}
                {DEDUP_AI_MODELS.find((m) => m.id === verifySummary.model)?.label.split(" (")[0] ?? verifySummary.model}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={() => setVerifySummary(null)}
                aria-label="Zamknij podsumowanie weryfikacji"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <p>
              Sprawdzono <strong>{verifySummary.groups}</strong> {plGroups(verifySummary.groups)} — stan{" "}
              {fmtCount(verifySummary.checkedOffers)} ofert odczytany na nowo z Allegro.
            </p>
            <ul className="space-y-0.5 text-xs">
              <li>Potwierdzone duble: {verifySummary.outcomes.DUBEL}</li>
              <li>Różne produkty (fałszywy alarm, AI rozdzieliło): {verifySummary.outcomes.ROZNE}</li>
              <li>Przestały być dublem (oferty zamknięte w Allegro): {verifySummary.outcomes.ZAMKNIETE}</li>
              <li>AI niepewne — zdecyduj ręcznie: {verifySummary.outcomes.NIEPEWNE}</li>
              {verifySummary.outcomes.NIEOCENIONE > 0 && (
                <li className="text-warning">Nieocenione (powód przy grupie): {verifySummary.outcomes.NIEOCENIONE}</li>
              )}
              {verifySummary.tooBig > 0 && (
                <li className="text-warning">
                  Za duże do sprawdzenia jednym żądaniem: {verifySummary.tooBig} {plGroups(verifySummary.tooBig)} — sprawdź ręcznie.
                </li>
              )}
              {verifySummary.unread > 0 && (
                <li className="text-warning">Nie udało się odczytać: {verifySummary.unread} ofert — uruchom weryfikację ponownie.</li>
              )}
              {verifySummary.stillClosed > 0 && (
                <li>Zamknięte wcześniej i nadal zamknięte: {verifySummary.stillClosed}</li>
              )}
            </ul>
            <VerifyOfferList
              title="Zamknięte w Allegro — zniknęły z dubli"
              items={verifySummary.closed}
            />
            <VerifyOfferList title="Nie istnieją w Allegro — zniknęły z dubli" items={verifySummary.missing} />
            <VerifyOfferList
              title="Wróciły — zamknięte wcześniej, a znów aktywne (z powrotem na liście)"
              items={verifySummary.returned}
              warn
            />
            <p className="text-xs text-muted-foreground">
              Koszt: {formatUsd(verifySummary.costUsd)} ({verifySummary.aiCalls}{" "}
              {verifySummary.aiCalls === 1 ? "wywołanie" : "wywołań"} modelu
              {verifySummary.fromCache > 0 ? `, ${verifySummary.fromCache} ${plGroups(verifySummary.fromCache)} z pamięci bez kosztu` : ""}
              ). Czy oferta jest zamknięta, rozstrzyga odczyt z Allegro; AI ocenia tylko, czy aktywne oferty to ten sam
              produkt. Nic nie zostało zamknięte ani zmienione w Allegro.
            </p>
            {verifySummary.stopped && <p className="text-xs font-medium text-warning">{verifySummary.stopped}</p>}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Pasek sortowania ---------------- */}
      {report.groups.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 inset-surface rounded-lg px-3 py-2">
          <p className="text-sm">
            <strong>{report.groups.length}</strong> {plGroups(report.groups.length)}{" "}
            <span className="text-muted-foreground">
              · pewne duble: {cleanCount} · do sprawdzenia: {verifyCount} · różne produkty: {distinctCount}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => selectSuggestions(true)}
              disabled={scanning || applying || suggestions.endIds.length === 0}
              title="W każdym produkcie (pewne duble) zostaje oferta z najlepszymi wynikami (sprzedane → obserwujący → promowanie → wizyty → starsza → niższy numer); pozostałe zostaną zaznaczone. Oferty niepewne i inne produkty nigdy nie są zaznaczane."
            >
              Zaznacz podpowiedzi ({suggestions.endIds.length})
            </Button>
            {(aiCandidates.fit.length > 0 || aiRunning) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAiOpen(true)}
                disabled={busy}
                title="Model AI oceni oferty niepewne (np. różne kolory w tytułach) — po pokazaniu kosztu i Twojej zgodzie."
              >
                {aiRunning ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="mr-1.5 h-4 w-4" />
                )}
                {aiRunning
                  ? `Ocena AI… ${aiProgress.done}/${aiProgress.total}`
                  : `Oceń niepewne przez AI (${aiCandidates.fit.length})`}
              </Button>
            )}
            {(verifyPlan.groups.length > 0 || verifyRunning) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setVerifyOpen(true)}
                disabled={scanning || applying || aiRunning || verifyRunning}
                title="Ofertator odczyta na nowo z Allegro stan każdej oferty z pewnych dubli i grup do sprawdzenia (zamknięte znikną z listy), a AI oceni, czy aktywne oferty to naprawdę ten sam produkt — po pokazaniu kosztu i Twojej zgodzie."
              >
                {verifyRunning ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <ShieldCheck className="mr-1.5 h-4 w-4" />
                )}
                {verifyRunning
                  ? verifyProgress.waiting
                    ? "Weryfikacja AI — przerwa (limit Allegro)…"
                    : `Weryfikacja AI… ${verifyProgress.done}/${verifyProgress.total}`
                  : `Zweryfikuj duble przez AI (${verifyPlan.groups.length})`}
              </Button>
            )}
            {verifyRunning && (
              <Button variant="ghost" size="sm" onClick={stopVerify}>
                <X className="mr-1.5 h-4 w-4" />
                Przerwij weryfikację
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="dup-sort" className="whitespace-nowrap text-xs text-muted-foreground">
              Sortuj
            </Label>
            <Select
              value={sortOrder}
              onValueChange={(v) => {
                setSortOrder(v as DuplicateSortOrder);
                // Nowa kolejność = czytanie od góry; inaczej widać by było losowy wycinek.
                setVisibleGroups(GROUPS_PAGE);
              }}
            >
              <SelectTrigger id="dup-sort" className="w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DUPLICATE_SORT_ORDERS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* ---------------- Grupy (stronicowane) ---------------- */}
      <MountInSteps items={sortedGroups.slice(0, visibleGroups)}>
        {(group) => (
          <GroupCard
            key={group.key}
            group={group}
            selected={selected}
            onToggle={toggleOffer}
            ai={aiGroups[group.key]}
            marks={offerMarks}
          />
        )}
      </MountInSteps>
      {sortedGroups.length > visibleGroups && (
        <div className="flex flex-wrap items-center justify-center gap-3 py-2 text-sm">
          <span className="text-muted-foreground">
            Pokazano {visibleGroups} z {sortedGroups.length} grup.
          </span>
          <Button
            variant="outline"
            onClick={() => setVisibleGroups((n) => n + GROUPS_PAGE)}
          >
            Pokaż kolejne {Math.min(GROUPS_PAGE, sortedGroups.length - visibleGroups)}
          </Button>
        </div>
      )}

      {/* ---------------- Pasek akcji ---------------- */}
      {selectedOffers.length > 0 && (
        <Card className="sticky bottom-4 shadow-panel">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="space-y-1 text-sm">
              <p className="font-medium">
                Zaznaczono {selectedOffers.length} {plOffers(selectedOffers.length)}{" "}
                do zakończenia
              </p>
              {selectedUnsure.length > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-warning">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Wśród nich {selectedUnsure.length} {plOffers(selectedUnsure.length)} niepewnych —
                  wymagają osobnej zgody.
                </p>
              )}
              {wholeProducts.length > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-destructive">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {wholeProducts.length === 1
                    ? "Jeden produkt zaznaczony w całości"
                    : `${wholeProducts.length} produktów zaznaczonych w całości`}{" "}
                  — zniknie ze sprzedaży.
                </p>
              )}
              {overLimit && (
                <p className="flex items-start gap-1.5 text-xs text-destructive">
                  <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                  <span>
                    Jednym kliknięciem zamkniesz najwyżej {MAX_PER_RUN} ofert — odznacz{" "}
                    {selectedOffers.length - MAX_PER_RUN} albo{" "}
                    <button
                      type="button"
                      className="font-medium underline underline-offset-2"
                      onClick={keepFirstAllowed}
                      disabled={applying}
                    >
                      zostaw zaznaczone pierwsze {MAX_PER_RUN}
                    </button>
                  </span>
                </p>
              )}
              {applying && endProgress.total > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Zamykam {endProgress.total} {plOffersAcc(endProgress.total)} — to może potrwać do ok. 2 min…
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" onClick={clearSelection} disabled={applying}>
                Odznacz wszystko
              </Button>
              <Button
                variant="outline"
                onClick={() => void callEnd(true)}
                disabled={busy || overLimit}
              >
                {applying ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Info className="mr-1.5 h-4 w-4" />
                )}
                Tryb próbny
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  // Żadna zgoda (niepewne, cała grupa / produkt, duży udział) NIE przechodzi na kolejny
                  // przebieg ani z anulowanego dialogu (audyt 07.12, D1).
                  resetEndConsents();
                  setConfirmOpen(true);
                }}
                disabled={busy || overLimit}
              >
                <PowerOff className="mr-1.5 h-4 w-4" />
                Zakończ zaznaczone
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ---------------- Wynik operacji ---------------- */}
      {applyResult && (
        <div ref={resultRef} className="scroll-mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {applyResult.dryRun ? "Tryb próbny — co by się stało" : "Wynik"}
              </CardTitle>
              <CardDescription>{applyResult.message}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {!applyResult.dryRun &&
                applyResult.republishOff &&
                applyResult.republishOff.done + applyResult.republishOff.failed + applyResult.republishOff.notTried > 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-hairline/70 bg-muted/40 p-3 text-xs">
                    <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <p
                      className={
                        applyResult.republishOff.failed + applyResult.republishOff.notTried > 0 ? "text-warning-ink" : undefined
                      }
                    >
                      Automatyczne wznawianie Allegro wyłączone przed zakończeniem: {applyResult.republishOff.done}
                      {applyResult.republishOff.failed + applyResult.republishOff.notTried > 0
                        ? ` (nie udało się: ${applyResult.republishOff.failed + applyResult.republishOff.notTried} — te oferty Allegro może wznowić; wyłącz im wznawianie w Allegro)`
                        : ""}
                      .
                    </p>
                  </div>
                )}
              {/* D-33: pominięte pogrupowane po powodzie — przy kilkudziesięciu wierszach lista niżej
                  nie mówi, CO zrobić; podsumowanie tak. */}
              {(() => {
                const skips = summarizeSkips(applyResult.results);
                const total = skips.reduce((n, x) => n + x.count, 0);
                if (total === 0) return null;
                return (
                  <div className="space-y-1.5 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs">
                    <p className="flex items-start gap-1.5 font-medium">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                      <span>
                        Pominięte: {total} {plOffers(total)} — serwer ich nie zamknął
                        {applyResult.dryRun
                          ? " (tryb próbny, bez zgód: tak stanie się przy zatwierdzeniu, chyba że w oknie zamykania zaznaczysz zgodę na niepewne albo na cały produkt)."
                          : ". Odznaczono je i do następnego skanu nie są podpowiadane."}
                      </span>
                    </p>
                    <ul className="space-y-0.5 pl-5">
                      {skips.map(({ kind, count }) => (
                        <li key={kind}>
                          <strong className="num">{count}</strong> — {SKIP_VIEW[kind].label}.{" "}
                          <span className="text-muted-foreground">{SKIP_VIEW[kind].hint}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
              {pagedEndResults.visible.map((r) => {
                const view = STATE_VIEW[r.status];
                const Icon = view.Icon;
                return (
                  <div
                    key={r.offerId}
                    className="flex items-start gap-2 rounded-lg border p-2.5"
                  >
                    <Icon
                      className={`mt-0.5 h-4 w-4 shrink-0 ${TONE_CLASS[view.tone]}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-mono text-xs">{r.offerId}</p>
                        <Badge
                          variant={
                            view.tone === "success"
                              ? "success"
                              : view.tone === "danger"
                                ? "destructive"
                                : view.tone === "warning"
                                  ? "warning"
                                  : "secondary"
                          }
                        >
                          {view.label}
                        </Badge>
                        {r.statusBefore && (
                          <span className="text-[11px] text-muted-foreground">
                            przed operacją: {r.statusBefore}
                          </span>
                        )}
                      </div>
                      {r.name && <p className="truncate text-sm">{r.name}</p>}
                      <p className="text-xs text-muted-foreground">{r.message}</p>
                    </div>
                  </div>
                );
              })}
              {pagedEndResults.footer}

              {/* Oferty bez rozstrzygnięcia domykamy SAMYM ODCZYTEM — bez
                  ponownego wysyłania polecenia END. */}
              {!applyResult.dryRun && (recheckable > 0 || retryIds.length > 0) && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3">
                  {followUp ? (
                    <p className="flex flex-1 items-center gap-1.5 text-xs">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      <span>
                        <strong>{recheckable}</strong> {plOffers(recheckable)} bez potwierdzenia —
                        sprawdzam stan w Allegro automatycznie (próba {followUp.attempt} z{" "}
                        {followUp.total}, łącznie ok. 2 min).
                      </span>
                    </p>
                  ) : (
                    <p className="flex-1 text-xs">
                      <strong>{retryIds.length}</strong> {plOffers(retryIds.length)} nadal bez
                      potwierdzenia zakończenia. Polecenia Allegro bywają asynchroniczne —
                      sprawdź stan, a jeśli oferta dalej jest aktywna, zakończ ją ponownie.
                    </p>
                  )}
                  {followUp ? (
                    <Button variant="outline" size="sm" onClick={stopFollowUp}>
                      Przestań sprawdzać
                    </Button>
                  ) : (
                    <>
                      {recheckable > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void recheckUnresolved()}
                          disabled={rechecking || applying}
                        >
                          {rechecking ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          ) : (
                            <Search className="mr-1.5 h-4 w-4" />
                          )}
                          Sprawdź stan ({recheckable})
                        </Button>
                      )}
                      {retryIds.length > 0 && (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={askRetryEnd}
                          disabled={rechecking || applying}
                        >
                          {applying ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          ) : (
                            <PowerOff className="mr-1.5 h-4 w-4" />
                          )}
                          Zakończ ponownie ({retryIds.length})
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => void exportCloseResult("csv")}>
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                  Wynik CSV
                </Button>
                <Button variant="outline" size="sm" onClick={() => void exportCloseResult("xlsx")}>
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                  Wynik XLSX
                </Button>
              </div>

              {!applyResult.dryRun && restorableIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-hairline/70 p-3">
                  <p className="flex-1 text-xs text-muted-foreground">
                    Zakończenie jest <strong>odwracalne</strong> — zamknięte przez pomyłkę oferty z tego
                    wyniku możesz przywrócić (wznawianie Allegro zostaje wyłączone).
                  </p>
                  <Button
                    variant="success"
                    size="sm"
                    onClick={() => void requestRestoreEnded()}
                    disabled={restoring}
                  >
                    {restoring ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-1.5 h-4 w-4" />
                    )}
                    Przywróć zakończone ({restorableIds.length})
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ---------------- Ocena AI — bramka kosztu ---------------- */}
      <Dialog open={aiOpen} onOpenChange={setAiOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Ocenić oferty niepewne przez AI?</DialogTitle>
            <DialogDescription>
              Model dostanie tytuły, kody, parametry i początek opisu ofert z{" "}
              <strong>
                {aiCandidates.fit.length} {plGroups(aiCandidates.fit.length)}
              </strong>{" "}
              i podzieli je na produkty. Bierzemy tylko odpowiedzi z wysoką pewnością; twardych
              różnic (inna pojemność, zestaw obok pojedynczego produktu) AI nie zmieni. Nic nie jest
              zamykane — zmieni się tylko raport.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="dup-ai-model">Model</Label>
              <Select value={aiModel} onValueChange={setAiModel}>
                <SelectTrigger id="dup-ai-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEDUP_AI_MODELS.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="inset-surface rounded-lg p-3 text-xs">
              <p>
                Szacowany koszt: <strong className="text-sm">{formatUsd(aiEstimate.totalUsd)}</strong>{" "}
                ({aiEstimate.calls} {aiEstimate.calls === 1 ? "wywołanie" : "wywołań"} modelu). Grupy
                ocenione wcześniej przy tych samych danych wracają z pamięci, bez kosztu.
              </p>
              {aiSpentUsd > 0 && (
                <p className="mt-1 text-muted-foreground">Wydano w tej sesji: {formatUsd(aiSpentUsd)}.</p>
              )}
              {aiCandidates.tooBig > 0 && (
                <p className="mt-1 text-warning">
                  {aiCandidates.tooBig} {plGroups(aiCandidates.tooBig)} ma ponad{" "}
                  {DEDUP_AI_LIMITS.maxOffersPerGroup} ofert — te sprawdź ręcznie.
                </p>
              )}
            </div>
            {anthropic && !anthropic.configured && (
              <p className="text-xs font-medium text-destructive">
                Brak klucza API Anthropic — dodaj go w Ustawieniach, żeby użyć oceny AI.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAiOpen(false)}>
              Anuluj
            </Button>
            <Button
              onClick={() => void runAi()}
              disabled={aiRunning || aiCandidates.fit.length === 0 || (anthropic != null && !anthropic.configured)}
            >
              <Sparkles className="mr-1.5 h-4 w-4" />
              Oceń za ok. {formatUsd(aiEstimate.totalUsd)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Weryfikacja AI — bramka kosztu (03.12) ---------------- */}
      <Dialog open={verifyOpen} onOpenChange={setVerifyOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Zweryfikować wszystkie duble przez AI?</DialogTitle>
            <DialogDescription>
              Sprawdzimy{" "}
              <strong>
                {verifyPlan.groups.length} {plGroups(verifyPlan.groups.length)}
              </strong>{" "}
              (pewne duble: {cleanCount}, do sprawdzenia: {verifyCount}; {fmtCount(verifyPlan.offerCount)} ofert).
              Najpierw ofertator odczyta na nowo z Allegro stan każdej oferty — zamknięte i nieistniejące znikną z
              listy. Potem AI oceni, czy pozostałe aktywne oferty to naprawdę ten sam produkt; bierzemy tylko odpowiedzi
              z wysoką pewnością. Nic nie jest zamykane — zmieni się tylko raport.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="dup-verify-model">Model</Label>
              <Select value={aiModel} onValueChange={setAiModel}>
                <SelectTrigger id="dup-verify-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEDUP_AI_MODELS.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="inset-surface rounded-lg p-3 text-xs">
              <p>
                Szacowany koszt: najwyżej ok.{" "}
                <strong className="text-sm">{formatUsd(verifyPlan.estimate.totalUsd)}</strong> (
                {verifyPlan.estimate.calls} {verifyPlan.estimate.calls === 1 ? "wywołanie" : "wywołań"} modelu).
                Grupy, w których zostanie jedna aktywna oferta, i grupy sprawdzone wcześniej tym samym modelem przy
                tych samych danych nic nie kosztują.
              </p>
              {verifyPlan.recheckIds.length > 0 && (
                <p className="mt-1">
                  Sprawdzimy też {fmtCount(verifyPlan.recheckIds.length)} ofert zamkniętych wcześniej w tej sesji — czy
                  nie wróciły (sam odczyt, bez kosztu AI).
                </p>
              )}
              {aiSpentUsd > 0 && (
                <p className="mt-1 text-muted-foreground">Wydano w tej sesji: {formatUsd(aiSpentUsd)}.</p>
              )}
              {verifyPlan.tooBig > 0 && (
                <p className="mt-1 text-warning">
                  {verifyPlan.tooBig} {plGroups(verifyPlan.tooBig)} ma ponad 200 ofert — te sprawdź ręcznie.
                </p>
              )}
              {verifyPlan.tooBigForAi > 0 && (
                <p className="mt-1 text-warning">
                  {verifyPlan.tooBigForAi} {plGroups(verifyPlan.tooBigForAi)} ma ponad {DEDUP_AI_LIMITS.maxOffersPerGroup}{" "}
                  ofert — AI ich nie oceni (stan ofert i tak zostanie odczytany); te sprawdź ręcznie.
                </p>
              )}
              <p className="mt-1 text-muted-foreground">
                Weryfikacja idzie porcjami ({verifyPlan.chunks.length}{" "}
                {verifyPlan.chunks.length === 1 ? "żądanie" : "żądań"}); przy dużym koncie potrwa kilka minut i można ją
                przerwać.
              </p>
            </div>
            {anthropic && !anthropic.configured && (
              <p className="text-xs font-medium text-destructive">
                Brak klucza API Anthropic — bez niego ofertator odświeży tylko stan ofert, bez oceny AI.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVerifyOpen(false)}>
              Anuluj
            </Button>
            <Button
              onClick={() => void runVerify()}
              disabled={verifyRunning || scanning || applying || aiRunning || verifyPlan.chunks.length === 0}
            >
              <ShieldCheck className="mr-1.5 h-4 w-4" />
              Zweryfikuj za najwyżej ok. {formatUsd(verifyPlan.estimate.totalUsd)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Dialog przywracania zakończonych ---------------- */}
      <Dialog open={restorePreview !== null} onOpenChange={(o) => !o && setRestorePreview(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Przywrócić zakończone oferty?</DialogTitle>
            <DialogDescription>
              Oferty zostaną przywrócone (ACTIVATE). Po zapisie Ofertator odczyta
              ich stan — „przywrócona” tylko po potwierdzeniu, że są aktywne.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
            {(restorePreview ?? []).map((r) => (
              <div key={r.offerId} className="flex gap-2">
                <span className="shrink-0 font-mono">{r.offerId}</span>
                <span className="text-muted-foreground">{r.message}</span>
              </div>
            ))}
          </div>
          {restoreCount >= TYPE_CONFIRM_FROM && (
            <div className="space-y-1.5">
              <Label htmlFor="dup-restore-typed">Wpisz liczbę ofert do przywrócenia ({restoreCount}), żeby potwierdzić</Label>
              <Input
                id="dup-restore-typed"
                inputMode="numeric"
                value={restoreTyped}
                onChange={(e) => setRestoreTyped(e.target.value)}
                className="w-32"
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestorePreview(null)}>
              Anuluj
            </Button>
            <Button
              variant="success"
              disabled={restoreCount === 0 || !restoreTypedOk}
              onClick={() => void restoreEnded()}
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Przywróć ({(restorePreview ?? []).filter((r) => r.status === "RESTORE_DRY_RUN").length})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Dialog potwierdzenia ---------------- */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          // Esc / klik obok = jak „Anuluj”: zgody wygasają (audyt 07.12, D1).
          if (!open) resetEndConsents();
          setConfirmOpen(open);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Zakończyć {selectedOffers.length} {plOffersAcc(selectedOffers.length)}?
            </DialogTitle>
            <DialogDescription>
              Oferty zostaną <strong>zakończone (END)</strong> na koncie Allegro; tuż przed tym
              ofertator wyłączy im automatyczne wznawianie Allegro. Serwer zamknie ofertę tylko wtedy,
              gdy zostaje aktywna oferta tego samego produktu (albo za Twoją zgodą niżej).
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-56 space-y-1.5 overflow-y-auto text-sm">
            {selectedOffers.map((o) => (
              <div key={o.offerId} className="rounded border p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">{o.offerId}</span>
                  <RoleBadge offer={o} />
                  {o.kind === "ZESTAW" && (
                    <Badge variant="warning">ZESTAW</Badge>
                  )}
                </div>
                <p className="truncate text-xs">{o.name}</p>
                <p className="text-xs text-muted-foreground">
                  {o.ean ? `EAN ${o.ean}` : "bez EAN-u"} · {fmtPrice(o)}
                </p>
              </div>
            ))}
          </div>

          {selectedUnsure.length > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
              <Checkbox
                checked={allowUnsure}
                onCheckedChange={(v) => setAllowUnsure(v === true)}
                className="mt-0.5"
              />
              <span>
                {selectedUnsure.length} {plOffers(selectedUnsure.length)} to{" "}
                <strong>oferty niepewne</strong> — reguły nie wiedzą, czy to ten sam produkt co
                oferta, która zostaje. Sprawdziłem je i potwierdzam, że to duble.
                <span className="mt-1 block text-xs text-muted-foreground">
                  Bez tej zgody serwer pominie te oferty (nic im nie wyśle), a zamknie resztę. Inną
                  drogą jest ocena AI — rozstrzygnięcie „ten sam produkt” wystarczy serwerowi.
                </span>
              </span>
            </label>
          )}

          {wholeProducts.length > 0 && wholeGroups.length === 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
              <Checkbox
                checked={allowWholeGroup}
                onCheckedChange={(v) => setAllowWholeGroup(v === true)}
                className="mt-0.5"
              />
              <span>
                Zaznaczono <strong>wszystkie</strong> oferty{" "}
                {wholeProducts.length === 1 ? "produktu" : `${wholeProducts.length} produktów`}:{" "}
                {wholeProducts
                  .slice(0, 3)
                  .map((w) => w.label)
                  .join("; ")}
                {wholeProducts.length > 3 ? "…" : ""}. Rozumiem, kończę wszystkie ich oferty.
                <span className="mt-1 block text-xs text-muted-foreground">
                  W grupie zostają tylko INNE produkty, więc ten zniknie ze sprzedaży — to nie jest
                  usunięcie duplikatu. Bez tej zgody serwer pominie te oferty.
                </span>
              </span>
            </label>
          )}

          {wholeGroups.length > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
              <Checkbox
                checked={allowWholeGroup}
                onCheckedChange={(v) => setAllowWholeGroup(v === true)}
                className="mt-0.5"
              />
              <span>
                Zaznaczono <strong>wszystkie</strong> oferty{" "}
                {wholeGroups.length === 1 ? "grupy" : `${wholeGroups.length} grup`}{" "}
                <span className="font-mono">
                  {wholeGroups
                    .slice(0, 3)
                    .map((g) => g.keyLabel)
                    .join(", ")}
                  {wholeGroups.length > 3 ? "…" : ""}
                </span>
                {wholeProducts.length > 0
                  ? ` oraz wszystkie oferty ${wholeProducts.length === 1 ? "1 produktu" : `${wholeProducts.length} produktów`} w innych grupach`
                  : ""}
                . Rozumiem, kończę je wszystkie.
                <span className="mt-1 block text-xs text-muted-foreground">
                  Po zakończeniu produkt zniknie ze sprzedaży — to nie jest
                  usunięcie duplikatu. Bez tej zgody serwer wstrzyma przebieg.
                </span>
              </span>
            </label>
          )}

          {/* W6 (audyt funkcji 10.12, decyzja A 18.12.2026): zestaw kończony w całości — osobna zgoda. */}
          {wholeSetIds.length > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
              <Checkbox
                checked={allowSetEnd}
                onCheckedChange={(v) => setAllowSetEnd(v === true)}
                className="mt-0.5"
              />
              <span>
                Wśród ofert kończonych w całości {wholeSetIds.length === 1 ? "jest" : "są"}{" "}
                <strong>
                  {wholeSetIds.length} {wholeSetIds.length === 1 ? "zestaw" : wholeSetIds.length < 5 ? "zestawy" : "zestawów"}
                </strong>{" "}
                (<span className="font-mono">{wholeSetIds.slice(0, 3).join(", ")}{wholeSetIds.length > 3 ? "…" : ""}</span>). Zamknij też zestawy.
                <span className="mt-1 block text-xs text-muted-foreground">
                  Po nich nie zostaje żadna oferta tego samego zestawu. Bez tej zgody serwer pominie zestawy, a
                  resztę zamknie. Zgoda na oferty niepewne jej nie zastępuje.
                </span>
              </span>
            </label>
          )}

          {/* Próg udziału w koncie — bariera przed AWARIĄ ALGORYTMU wykrywania,
              nie przed człowiekiem. Dlatego nie blokuje, tylko wymusza drugie,
              świadome kliknięcie. */}
          {largeShareWarning && (
            <div className="space-y-2 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
              <p className="font-medium">Przebieg wstrzymany</p>
              <p className="text-xs">{largeShareWarning}</p>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => void callEnd(false, true)}
                disabled={busy || !typedOk}
              >
                Sprawdziłem zaznaczenie — kończ mimo to
              </Button>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Wszystkie oferty pójdą jednym poleceniem. Zakończenie każdej potwierdzam odczytem
            z Allegro (do ok. 2 min), a oferty bez potwierdzenia sprawdzam automatycznie jeszcze
            przez ok. 2 min.
          </p>
          {selectedOffers.length >= TYPE_CONFIRM_FROM && (
            <div className="space-y-1.5">
              <Label htmlFor="dup-typed" className="text-xs">
                Wpisz liczbę ofert do zakończenia (<strong>{selectedOffers.length}</strong>), żeby potwierdzić:
              </Label>
              <Input
                id="dup-typed"
                inputMode="numeric"
                value={typedCount}
                onChange={(e) => setTypedCount(e.target.value)}
                className="w-32 font-mono"
                autoComplete="off"
              />
            </div>
          )}
          {applying && endProgress.total > 0 && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Zamykam {endProgress.total} {plOffersAcc(endProgress.total)} — to może potrwać do ok. 2 min…
            </p>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                resetEndConsents();
                setConfirmOpen(false);
              }}
              disabled={applying}
            >
              Anuluj
            </Button>
            <Button
              variant="destructive"
              onClick={() => void callEnd(false)}
              disabled={busy || !typedOk || (wholeGroups.length > 0 && !allowWholeGroup)}
            >
              {applying ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <PowerOff className="mr-1.5 h-4 w-4" />
              )}
              Tak, zakończ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Ponowne zakończenie — potwierdzenie ---------------- */}
      <Dialog open={retryConfirmOpen} onOpenChange={setRetryConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Zakończyć ponownie?</DialogTitle>
            <DialogDescription>
              Wyślę do Allegro polecenie zakończenia dla{" "}
              <strong>
                {retryCount} {plOffersAcc(retryCount)}
              </strong>
              , których zakończenia nie udało się potwierdzić. To realna zmiana na koncie — zakończenie
              każdej oferty potwierdzę odczytem.
              {retryIds.length > MAX_PER_RUN ? ` Pozostałe ${retryIds.length - MAX_PER_RUN} w kolejnym kroku.` : ""}
            </DialogDescription>
          </DialogHeader>
          {retryCount >= TYPE_CONFIRM_FROM && (
            <div className="space-y-1.5">
              <Label htmlFor="dup-retry-typed" className="text-xs">
                Wpisz liczbę ofert do zakończenia (<strong>{retryCount}</strong>), żeby potwierdzić:
              </Label>
              <Input
                id="dup-retry-typed"
                inputMode="numeric"
                value={retryTyped}
                onChange={(e) => setRetryTyped(e.target.value)}
                className="w-32 font-mono"
                autoComplete="off"
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRetryConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button variant="destructive" onClick={retryEnd} disabled={busy || !retryTypedOk}>
              <PowerOff className="mr-1.5 h-4 w-4" />
              Tak, zakończ ponownie
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Lista wyjątków ---------------- */}
      <Dialog open={allowlistOpen} onOpenChange={setAllowlistOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Lista wyjątków</DialogTitle>
            <DialogDescription>
              Oferty i EAN-y, których <strong>nigdy</strong> nie wolno zakończyć.
              Sprawdzane po stronie serwera — nawet gdy zostaną zaznaczone w UI.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="al-offers">ID ofert (jedno na linię)</Label>
              <Textarea
                id="al-offers"
                value={allowlistOfferIds}
                onChange={(e) => setAllowlistOfferIds(e.target.value)}
                className="min-h-[100px] font-mono text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="al-eans">EAN-y (jeden na linię)</Label>
              <Textarea
                id="al-eans"
                value={allowlistEans}
                onChange={(e) => setAllowlistEans(e.target.value)}
                className="min-h-[100px] font-mono text-sm"
              />
            </div>
            {allowlistState === "failed" && (
              <p className="text-xs font-medium text-destructive">
                Nie udało się odczytać zapisanej listy — zapis jest zablokowany, żeby nie nadpisać jej
                pustą. Zamknij okno i otwórz je ponownie.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAllowlistOpen(false)}>
              Anuluj
            </Button>
            <Button
              onClick={() => void saveAllowlist()}
              disabled={allowlistSaving || allowlistState !== "ready"}
            >
              {allowlistSaving && (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              )}
              Zapisz
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Dziennik decyzji ---------------- */}
      <Dialog open={auditOpen} onOpenChange={setAuditOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Dziennik decyzji</DialogTitle>
            <DialogDescription>
              Każda decyzja o duplikacie — co, kiedy, dlaczego i z jakim wynikiem.
              Najnowsze na górze.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-2 overflow-y-auto text-sm">
            {audit.length === 0 && (
              <p className="text-muted-foreground">Dziennik jest pusty.</p>
            )}
            {audit.map((e, i) => (
              <div key={`${e.offerId}-${e.timestamp}-${i}`} className="rounded border p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">{e.offerId}</span>
                  <Badge
                    variant={
                      e.decision === "END"
                        ? "destructive"
                        : e.decision === "SKIPPED"
                          ? "warning"
                          : "secondary"
                    }
                  >
                    {e.decision}
                  </Badge>
                  {/* WYNIK próby — najważniejsze pole dziennika, a wcześniej
                      w ogóle nie było pokazywane. Bez niego dziennik mówił, co
                      ZLECONO, i milczał o tym, co się faktycznie stało. */}
                  <Badge
                    variant={
                      e.result === "CLOSE_CONFIRMED"
                        ? "success"
                        : e.result === "INCONSISTENT" || e.result === "CLOSE_FAILED"
                          ? "destructive"
                          : "warning"
                    }
                  >
                    {(e.result in STATE_VIEW ? STATE_VIEW[e.result as OfferCloseState].label : RESTORE_LABEL[e.result]) ?? e.result}
                  </Badge>
                  {e.legacy && (
                    <Badge variant="outline" title="Wpis sprzed wprowadzenia odczytu kontrolnego — stan oferty nie był wtedy sprawdzany.">
                      sprzed weryfikacji
                    </Badge>
                  )}
                  {e.kind === "ZESTAW" && <Badge variant="warning">ZESTAW</Badge>}
                  <span className="text-xs text-muted-foreground">
                    {new Date(e.timestamp).toLocaleString("pl-PL")}
                  </span>
                  {e.ean && (
                    <span className="font-mono text-xs text-muted-foreground">
                      EAN {e.ean}
                    </span>
                  )}
                  {e.hasSnapshot && <Badge variant="outline">kopia zapisana</Badge>}
                </div>
                {e.name && <p className="truncate text-xs">{e.name}</p>}
                <p className="text-xs text-muted-foreground">{e.reason}</p>
                {e.message && (
                  <p className="text-xs text-destructive">{e.message}</p>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* ---------------- Modal „Wybierz z listy" ---------------- */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Wybierz oferty</DialogTitle>
            <DialogDescription>
              Aktywne oferty konta. Zaznaczone ID trafią do pola powyżej.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="Filtruj po nazwie…"
              onKeyDown={(e) => {
                if (e.key === "Enter") void loadPicker(0);
              }}
            />
            <Button variant="outline" onClick={() => void loadPicker(0)} aria-label="Szukaj ofert">
              <Search className="h-4 w-4" />
            </Button>
          </div>
          <div className="max-h-[50vh] space-y-1 overflow-y-auto">
            {pickerLoading && (
              <p className="py-4 text-center text-sm text-muted-foreground">
                <Loader2 className="mr-1.5 inline h-4 w-4 animate-spin" />
                Wczytuję…
              </p>
            )}
            {!pickerLoading &&
              pickerOffers.map((o) => (
                <label
                  key={o.id}
                  className="flex cursor-pointer items-center gap-2 rounded border p-2 text-sm hover:bg-accent/50"
                >
                  <Checkbox
                    checked={picked.has(o.id)}
                    onCheckedChange={() =>
                      setPicked((s) => {
                        const n = new Set(s);
                        if (n.has(o.id)) n.delete(o.id);
                        else n.add(o.id);
                        return n;
                      })
                    }
                  />
                  <span className="font-mono text-xs">{o.id}</span>
                  <span className="min-w-0 flex-1 truncate">{o.name}</span>
                  {statusBadge(o.status)}
                </label>
              ))}
          </div>
          <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                variant="outline"
                size="sm"
                disabled={pickerOffset === 0 || pickerLoading}
                onClick={() => void loadPicker(Math.max(0, pickerOffset - PICKER_PAGE))}
              >
                Poprzednie
              </Button>
              <span>
                {pickerOffset + 1}–{pickerOffset + pickerOffers.length} z {pickerTotal}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  pickerOffset + pickerOffers.length >= pickerTotal || pickerLoading
                }
                onClick={() => void loadPicker(pickerOffset + PICKER_PAGE)}
              >
                Następne
              </Button>
            </div>
            <Button
              onClick={() => {
                const list = Array.from(picked);
                setText((prev) => appendIds(prev, list));
                setPickerOpen(false);
                toast.success(`Dodano ${list.length} ${plOffers(list.length)}.`);
              }}
              disabled={picked.size === 0}
            >
              Dodaj zaznaczone ({picked.size})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Rozwijana lista ofert w podsumowaniu weryfikacji AI (pusta = nic nie pokazujemy). */
function VerifyOfferList({ title, items, warn }: { title: string; items: VerifyListedOffer[]; warn?: boolean }) {
  if (items.length === 0) return null;
  return (
    <details className="text-xs">
      <summary className={`cursor-pointer font-medium ${warn ? "text-warning" : ""}`}>
        {title}: {items.length}
      </summary>
      <ul className="mt-1 max-h-56 space-y-0.5 overflow-y-auto pl-4">
        {items.map((o) => (
          <li key={o.offerId} className="flex gap-2">
            <a
              className="shrink-0 font-mono underline-offset-4 hover:underline"
              href={`https://allegro.pl/oferta/${o.offerId}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {o.offerId}
            </a>
            <span className="min-w-0 truncate">{o.name || "—"}</span>
            {o.status && <span className="shrink-0 text-muted-foreground">{o.status}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent?: boolean;
}) {
  return (
    <div className="inset-surface rounded-lg px-4 py-3">
      <p className="overline text-muted-foreground">{label}</p>
      <p
        className={
          accent
            ? "ordinal mt-2 text-[1.7rem] font-semibold leading-none text-champagne-ink"
            : "ordinal mt-2 text-[1.7rem] font-semibold leading-none text-foreground"
        }
      >
        {value}
      </p>
    </div>
  );
}

/** Odznaka roli oferty po porównaniu par (D-32). */
function RoleBadge({ offer }: { offer: DuplicateOffer }) {
  if (offer.role === "duplicate") {
    return (
      <Badge
        variant="secondary"
        title="Pewny dubel: ten sam produkt co pozostałe oferty oznaczone tą samą literą."
      >
        produkt {offer.cluster ?? "?"}
      </Badge>
    );
  }
  if (offer.role === "unsure") {
    return (
      <Badge variant="warning" title={offer.roleReason}>
        niepewna
      </Badge>
    );
  }
  return (
    <Badge variant="outline" title={offer.roleReason}>
      inny produkt
    </Badge>
  );
}

const PAIR_LABEL: Record<DuplicatePairNote["relation"], string> = {
  SAME: "ten sam produkt",
  UNSURE: "niepewne",
  DIFFERENT: "inny produkt",
};

/** „para” / „pary” / „par”. */
function plPairs(n: number): string {
  if (n === 1) return "para";
  const d = n % 10;
  const h = n % 100;
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? "pary" : "par";
}

/** „produkt” / „produkty” / „produktów”. */
function plProducts(n: number): string {
  if (n === 1) return "produkt";
  const d = n % 10;
  const h = n % 100;
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? "produkty" : "produktów";
}

/**
 * Karta renderuje się ponownie TYLKO wtedy, gdy zmieniła się jej grupa, ocena AI albo
 * zaznaczenie KTÓREJŚ Z JEJ ofert. Wcześniej kliknięcie jednego checkboxa
 * renderowało wszystkie widoczne karty — przy 500 kartach 207 ms
 * (docs/PERFORMANCE_AUDIT.md, W5). Wymaga stabilnego `onToggle`.
 */
function sameGroupCardProps(
  prev: React.ComponentProps<typeof GroupCardInner>,
  next: React.ComponentProps<typeof GroupCardInner>,
): boolean {
  if (prev.group !== next.group || prev.onToggle !== next.onToggle || prev.ai !== next.ai || prev.marks !== next.marks) {
    return false;
  }
  if (prev.selected === next.selected) return true;
  return prev.group.offers.every(
    (o) => prev.selected.has(o.offerId) === next.selected.has(o.offerId),
  );
}

/**
 * Jedna grupa ofert o wspólnym kodzie (D-32): oferty z rolą (produkt A/B…, niepewna,
 * inny produkt), podpowiedź na produkt, pary z powodami, wynik oceny AI. Grupy „różne
 * produkty” są domyślnie zwinięte — nie ma w nich nic do zamknięcia.
 */
function GroupCardInner({
  group,
  selected,
  onToggle,
  ai,
  marks,
}: {
  group: DuplicateGroup;
  selected: Set<string>;
  onToggle: (offerId: string) => void;
  ai?: DedupAiGroupResult;
  /** D-33: dlaczego podpowiedź nie zaznacza oferty (pominięta przy zamykaniu, lista wyjątków). */
  marks?: ReadonlyMap<string, OfferMark>;
}) {
  const distinctOnly = group.status === "ROZNE";
  // Ręczne rozwinięcie/zwinięcie dotyczy statusu, przy którym je kliknięto — gdy grupa zmieni
  // status (np. po ocenie AI stała się „różne produkty”), wraca domyślny widok tego statusu.
  const [toggled, setToggled] = React.useState<{ status: DuplicateGroup["status"]; open: boolean } | null>(null);
  const open = toggled && toggled.status === group.status ? toggled.open : !distinctOnly;
  const [showPairs, setShowPairs] = React.useState(false);
  const verify = group.status === "DO_WERYFIKACJI";
  const view = GROUP_STATUS_VIEW[group.status];
  const wholeGroupSelected =
    group.offers.length > 0 && group.offers.every((o) => selected.has(o.offerId));
  const wholeClusters = wholeGroupSelected
    ? []
    : group.clusters.filter((c) => c.offerIds.every((id) => selected.has(id)));
  const selectedDistinct = wholeGroupSelected
    ? []
    : group.offers.filter((o) => o.role === "distinct" && selected.has(o.offerId));
  // Liczone RAZ na grupę, nie per oferta — porównanie ma sens tylko wewnątrz grupy.
  const bestSellers = React.useMemo(() => bestSellersInGroup(group.offers), [group.offers]);
  // Podpowiedź D-28/D-32 — ta sama funkcja, z której korzysta zaznaczanie po skanie.
  const suggestion: GroupSuggestion = React.useMemo(() => suggestInGroup(group), [group]);
  const endReason = React.useMemo(
    () => new Map(suggestion.kind === "suggest" ? suggestion.end.map((e) => [e.offerId, e.reason]) : []),
    [suggestion],
  );
  const keepIds = suggestion.kind === "suggest" ? suggestion.keepIds : [];
  return (
    // content-visibility: karty poza ekranem bez układu i malowania (jak w 08).
    <Card
      className={cn(
        "[contain-intrinsic-size:auto_420px] [content-visibility:auto]",
        verify ? "border-warning/50" : distinctOnly ? "border-dashed" : undefined,
      )}
    >
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="break-all font-mono text-base">{group.keyLabel}</CardTitle>
          <Badge variant={view.variant}>{view.label}</Badge>
          <Badge variant="outline">
            {group.offers.length} {plOffers(group.offers.length)}
          </Badge>
          {group.hasSet && <Badge variant="warning">zestaw w grupie</Badge>}
          {(group.clusters.some((c) => c.viaAi) || group.pairs.some((p) => p.source === "ai")) && (
            <Badge variant="outline" title="Część rozstrzygnięć w tej grupie pochodzi z oceny AI.">
              <Sparkles className="mr-1 h-3 w-3" />
              ocena AI
            </Badge>
          )}
          {distinctOnly && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() => setToggled({ status: group.status, open: !open })}
              aria-expanded={open}
            >
              {open ? <ChevronDown className="mr-1 h-4 w-4" /> : <ChevronRight className="mr-1 h-4 w-4" />}
              {open ? "Zwiń" : "Pokaż oferty"}
            </Button>
          )}
        </div>
        <div className="space-y-1">
          {group.reasons.map((r, i) => (
            <CardDescription key={i} className="text-xs">
              {r}
            </CardDescription>
          ))}
          {!distinctOnly && suggestion.kind === "none" && group.clusters.length > 0 && (
            <CardDescription className="text-xs">Bez podpowiedzi: {suggestion.why}.</CardDescription>
          )}
          {suggestion.kind === "suggest" &&
            (suggestion.skipped ?? []).map((why, i) => (
              <CardDescription key={`skip-${i}`} className="text-xs">
                Bez podpowiedzi: {why}.
              </CardDescription>
            ))}
        </div>
      </CardHeader>
      {open && (
        <CardContent className="space-y-2">
          {group.offers.map((o) => {
            const isSet = o.kind === "ZESTAW";
            const isBestSeller = bestSellers.has(o.offerId);
            const mark = marks?.get(o.offerId);
            return (
              <div
                key={o.offerId}
                className="flex items-start gap-3 rounded-lg border p-3"
              >
                <Checkbox
                  checked={selected.has(o.offerId)}
                  onCheckedChange={() => onToggle(o.offerId)}
                  className="mt-1"
                  aria-label={`Zaznacz ofertę ${o.offerId}`}
                />
                {o.thumbnail && (
                  // Miniatura z wariantu `s80` serwera Allegro zamiast oryginału
                  // (przy 5000 ofert: 1,48 GB → kilkanaście MB, docs/PERFORMANCE_AUDIT.md W4).
                  // Leniwe ładowanie: pobierają się tylko karty bliskie ekranu.
                  // Gdyby wariant nie zadziałał, jednorazowo wracamy do oryginału.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={allegroThumbnailUrl(o.thumbnail) ?? o.thumbnail}
                    alt=""
                    width={64}
                    height={64}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => {
                      const img = e.currentTarget;
                      if (o.thumbnail && img.dataset.fallback !== "1") {
                        img.dataset.fallback = "1";
                        img.src = o.thumbnail;
                      }
                    }}
                    className="h-16 w-16 shrink-0 rounded object-cover"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={`https://allegro.pl/oferta/${o.offerId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-xs text-primary underline-offset-4 hover:underline"
                    >
                      {o.offerId}
                    </a>
                    {statusBadge(o.status)}
                    <RoleBadge offer={o} />
                    {isSet && <Badge variant="warning">ZESTAW</Badge>}
                    <Badge variant="outline">
                      tytuł {Math.round(o.titleSimilarity * 100)}%
                    </Badge>
                  </div>
                  <p className="text-sm leading-snug">{o.name}</p>
                  {o.role !== "duplicate" && o.roleReason && (
                    <p className={o.role === "unsure" ? "text-xs text-warning" : "text-xs text-muted-foreground"}>
                      {o.roleReason}
                    </p>
                  )}

                  {/* 🔴 DANE HANDLOWE — w formie i kolejności jak w panelu Allegro
                      (wizyty · sprzedane · obserwujący). To jedyna informacja,
                      po którą użytkownik sięga, żeby NIE zamknąć oferty
                      rozkręconej zamiast jej martwego bliźniaka, więc stoi
                      osobno i większym drukiem niż reszta metryk. */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-surface-2/60 px-2.5 py-1.5 text-xs">
                    <span className="num">
                      <span className="text-muted-foreground">wizyty: </span>
                      <strong className="font-semibold">{fmtCount(o.visitsCount)}</strong>
                    </span>
                    {/* ⚠️ Pole `stock.sold` z Allegro. Dokumentacja („Jak zarządzać
                        ofertami") opisuje je jako sprzedaż z OSTATNICH 30 DNI, ale
                        panel sprzedawcy pokazuje tę samą liczbę pod etykietą
                        „sprzedane", bez zastrzeżenia. Etykieta jest więc taka jak
                        w Allegro, a zastrzeżenie siedzi w podpowiedzi — zamiast
                        zgadywać, które źródło ma rację. */}
                    <span
                      className="num"
                      title="Pole stock.sold z API Allegro. Dokumentacja opisuje je jako sprzedaż z ostatnich 30 dni — porównaj raz z panelem Allegro, żeby mieć pewność, co liczy."
                    >
                      <span className="text-muted-foreground">sprzedane: </span>
                      <strong className="font-semibold">{fmtCount(o.sold30d)}</strong>
                    </span>
                    <span className="num">
                      <span className="text-muted-foreground">obserwujący: </span>
                      <strong className="font-semibold">{fmtCount(o.watchersCount)}</strong>
                    </span>
                    {keepIds.includes(o.offerId) && (
                      <Badge
                        variant="success"
                        title="Najlepsze wyniki w swoim produkcie (sprzedane → obserwujący → promowanie → wizyty → starsza → niższy numer) — ofertator jej nie zaznacza."
                      >
                        zostaje — najlepsze wyniki
                      </Badge>
                    )}
                    {endReason.has(o.offerId) && !mark && (
                      <Badge
                        variant="warning"
                        title="Podpowiedź ofertatora: słabsze wyniki niż oferta tego samego produktu, która zostaje. Możesz ją odznaczyć."
                      >
                        do zamknięcia — {endReason.get(o.offerId)}
                      </Badge>
                    )}
                    {mark && (
                      <Badge variant={mark.kind === "skipped" ? "warning" : "secondary"} title={mark.title}>
                        {mark.text}
                      </Badge>
                    )}
                    {suggestion.kind !== "suggest" && isBestSeller && (
                      <Badge
                        variant="success"
                        title="Ta oferta ma w grupie najwięcej sprzedanych sztuk. To informacja do Twojej decyzji."
                      >
                        najwięcej sprzedanych w grupie
                      </Badge>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
                    <span>{fmtPrice(o)}</span>
                    <span>stan: {o.stockAvailable ?? "—"}</span>
                    <span>od: {fmtDate(o.startedAt)}</span>
                    <span>utworzona: {fmtDate(o.createdAt)}</span>
                    <span>promowanie: {o.promoted === undefined ? "—" : o.promoted ? "tak" : "nie"}</span>
                    {o.ean && group.basis !== "ean" && <span>EAN: {o.ean}</span>}
                    {o.externalId && <span>sygn.: {o.externalId}</span>}
                  </div>
                  {o.setSignals.length > 0 && (
                    <ul className="space-y-0.5 text-xs text-warning">
                      {o.setSignals.map((sig, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          {sig.label}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            );
          })}

          {ai && (ai.skipped || ai.products.length > 0) && (
            <div className="space-y-1 rounded-md border border-hairline/70 bg-muted/40 p-2.5 text-xs">
              <p className="flex items-center gap-1.5 font-medium">
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                {"outcome" in ai
                  ? `Weryfikacja AI${ai.fromCache ? " (z pamięci)" : ""}: ${VERIFY_OUTCOME_LABEL[(ai as DedupAiVerifyGroupResult).outcome]}` +
                    (ai.skipped ? ` — ${ai.skipped}` : ` (${ai.products.length} ${plProducts(ai.products.length)})`)
                  : ai.skipped
                    ? `Ocena AI pominęła tę grupę: ${ai.skipped}`
                    : `Ocena AI${ai.fromCache ? " (z pamięci)" : ""}: ${ai.products.length} ${plProducts(ai.products.length)}`}
              </p>
              {!ai.skipped && (
                <>
                  <ul className="space-y-0.5">
                    {ai.products.map((prod, i) => (
                      <li key={i}>
                        <span className="font-mono">{prod.offerIds.join(", ")}</span> — pewność {prod.confidence}
                        {prod.reason ? `: ${prod.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                  <p className="text-muted-foreground">
                    Raport bierze tylko odpowiedzi z wysoką pewnością; twardych różnic z reguł AI nie zmienia.
                  </p>
                </>
              )}
            </div>
          )}

          {group.pairs.length > 0 && (
            <div className="text-xs">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:underline"
                onClick={() => setShowPairs((v) => !v)}
                aria-expanded={showPairs}
              >
                {showPairs ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Dlaczego? {group.pairs.length} {plPairs(group.pairs.length)} ofert, które nie są pewnym dublem
              </button>
              {showPairs && (
                <ul className="mt-1.5 space-y-1">
                  {group.pairs.map((pr) => (
                    <li key={`${pr.a}|${pr.b}`} className="rounded border border-hairline/60 px-2 py-1">
                      <span className="font-mono">
                        {pr.a} ↔ {pr.b}
                      </span>
                      : <strong>{PAIR_LABEL[pr.relation]}</strong>
                      {pr.source === "ai" ? " (ocena AI)" : ""}
                      {pr.reasons.length > 0 ? ` — ${pr.reasons.join("; ")}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {wholeGroupSelected && (
            <p className="flex items-start gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 p-2 text-xs">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              Zaznaczono wszystkie oferty tej grupy — po zakończeniu produkt zniknie
              ze sprzedaży. Zostaw co najmniej jedną, jeśli to tylko duplikaty.
            </p>
          )}
          {wholeClusters.map((c) => (
            <p
              key={c.id}
              className="flex items-start gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 p-2 text-xs"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              Zaznaczono wszystkie oferty produktu {c.id} — w grupie zostają tylko inne produkty, więc
              ten zniknie ze sprzedaży. Zostaw jedną, jeśli to tylko duble.
            </p>
          ))}
          {selectedDistinct.map((o) => (
            <p
              key={o.offerId}
              className="flex items-start gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 p-2 text-xs"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              Oferta {o.offerId} to inny produkt niż pozostałe — nie jest dublem; jej zakończenie zdejmie
              ten produkt ze sprzedaży.
            </p>
          ))}
          <Separator />
          <p className="text-xs text-muted-foreground">
            {distinctOnly
              ? "To różne produkty pod wspólnym kodem — ofertator niczego tu nie zaznacza."
              : suggestion.kind === "suggest"
                ? suggestion.end.some((e) => selected.has(e.offerId))
                  ? "Ofertator zaznaczył słabsze oferty w każdym produkcie — każdą możesz odznaczyć. Ofert niepewnych i innych produktów nie zaznacza."
                  : "Ofertator podpowiada zamknięcie słabszych ofert (znaczniki przy ofertach), ale nic tu nie jest zaznaczone — zaznacz je ręcznie albo przyciskiem „Zaznacz podpowiedzi”."
                : "Tu ofertator niczego nie zaznaczył — zdecyduj sam albo użyj oceny AI."}
          </p>
        </CardContent>
      )}
    </Card>
  );
}

const GroupCard = React.memo(GroupCardInner, sameGroupCardProps);
