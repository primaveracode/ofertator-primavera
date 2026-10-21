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
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import { runWithConcurrency } from "@/lib/concurrency";
import { exportTableCsv, exportTableXlsx, type TableCell } from "@/lib/export-table";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { planEndBatches, suggestInGroup, suggestOffersToEnd, type GroupSuggestion } from "@/lib/dedup-suggest";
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
  sortDuplicateGroups,
  type DedupConfig,
  type DuplicateSortOrder,
} from "@/lib/dedup-detect";
import {
  exportDuplicatesToCsv,
  exportDuplicatesToXlsx,
} from "@/lib/export-duplicates";
import type {
  DedupAuditEntry,
  DedupEndResponse,
  DedupRestoreItemResult,
  DedupRestoreResponse,
  DedupEndItemResult,
  OfferCloseState,
  DedupOfferInput,
  DedupOffersResponse,
  DuplicateGroup,
  DuplicateOffer,
  ListOffersResponse,
  OfferListItem,
  PublicationErrorItem,
  PublicationResult,
} from "@/types";

/** Ile ID leci w jednym żądaniu — musi zgadzać się z limitem trasy API. */
const FETCH_BATCH = 200;
/** Ile porcji skanu pobieramy naraz (serwer w porcji czyta oferty równolegle). */
const FETCH_PARALLEL = 3;
/** Limit bezpieczeństwa wygaszeń na jedno ŻĄDANIE (serwer wymusza to samo) — wielkość paczki. */
const MAX_PER_RUN = 20;
/**
 * Pułap jednego kliknięcia (D-28, 21.10): zaznaczenie idzie paczkami po
 * `MAX_PER_RUN`, a powyżej tej liczby trzeba je podzielić — jak w 07.
 */
const MAX_PER_CLICK = 500;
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
  return n == null ? "—" : n.toLocaleString("pl-PL");
}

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
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pl-PL");
}

function statusBadge(status?: string) {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return <Badge variant="success">Aktywna</Badge>;
  if (s === "ENDED") return <Badge variant="secondary">Zakończona</Badge>;
  if (s === "INACTIVE") return <Badge variant="warning">Szkic</Badge>;
  if (s === "ACTIVATING") return <Badge>Aktywuje się</Badge>;
  return <Badge variant="secondary">{status || "—"}</Badge>;
}

export function OfferDuplicates() {
  const { allegro, selectAccount } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);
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

  // Wygaszanie
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [allowSetRemoval, setAllowSetRemoval] = React.useState(false);
  const [allowWholeGroup, setAllowWholeGroup] = React.useState(false);
  /** Wpisana liczba ofert — potwierdzenie przebiegu od `TYPE_CONFIRM_FROM` ofert. */
  const [typedCount, setTypedCount] = React.useState("");
  /** Postęp zamykania paczkami (D-28). */
  const [endProgress, setEndProgress] = useSessionState(sk("endProgress"), () => ({ done: 0, total: 0 }));
  const endAbortRef = useSessionRef<AbortController | null>(sk("endAbort"), null);
  /** Po zakończeniu skanu zaznacz podpowiedzi (D-28) — raz na skan. */
  const [autoSelectPending, setAutoSelectPending] = useSessionState(sk("autoSelectPending"), false);
  // Wynik zamykania MUSI przetrwać wyjście z zakładki — to on mówi, które oferty
  // Allegro potwierdziło jako zakończone, a które czekają na weryfikację.
  const [applying, setApplying] = useSessionState(sk("applying"), false);
  const [applyResult, setApplyResult] = useSessionState<DedupEndResponse | null>(sk("applyResult"), null);
  const [restoring, setRestoring] = useSessionState(sk("restoring"), false);
  const [restorePreview, setRestorePreview] = useSessionState<DedupRestoreItemResult[] | null>(
    sk("restorePreview"),
    null,
  );
  /** Oferty przywrócone (potwierdzone odczytem) — blokada ponownego ACTIVATE. */
  const [restoredIds, setRestoredIds] = useSessionState<string[]>(sk("restoredIds"), () => []);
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

  const report = React.useMemo(
    () => buildDedupReport(offers, config),
    [offers, config],
  );

  // Sortowanie jest oddzielone od wykrywania: zmiana kolejności nie przelicza
  // raportu, więc przestawianie listy jest natychmiastowe nawet przy setkach grup.
  const [sortOrder, setSortOrder] = useSessionState<DuplicateSortOrder>(sk("sortOrder"), "cleanFirst");
  const [visibleGroups, setVisibleGroups] = useSessionState(sk("visibleGroups"), GROUPS_PAGE);
  const sortedGroups = React.useMemo(
    () => sortDuplicateGroups(report.groups, sortOrder),
    [report.groups, sortOrder],
  );

  const cleanCount = React.useMemo(
    () => report.groups.filter((g) => g.status === "DUPLIKAT").length,
    [report.groups],
  );
  const verifyCount = report.groups.length - cleanCount;

  /**
   * Podpowiedź „którą ofertę zamknąć” (D-28, prośba użytkownika 21.10): w czystej
   * grupie zostaje oferta z najlepszymi wynikami (sprzedane → wizyty →
   * obserwujący), resztę zaznaczamy. Remis, brak danych albo grupa do
   * weryfikacji = nic nie zaznaczamy (`lib/dedup-suggest.ts`).
   */
  const suggestions = React.useMemo(() => suggestOffersToEnd(report.groups), [report.groups]);

  const selectSuggestions = React.useCallback(
    (announce: boolean) => {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of suggestions.endIds) next.add(id);
        return next;
      });
      if (!announce) return;
      const without = report.groups.length - suggestions.suggestedGroups;
      if (suggestions.endIds.length > 0) {
        toast.info(
          `Zaznaczono ${suggestions.endIds.length} ${plOffersAcc(suggestions.endIds.length)} ze słabszymi wynikami ` +
            `w ${suggestions.suggestedGroups} ${suggestions.suggestedGroups === 1 ? "grupie" : "grupach"}.` +
            (without > 0 ? ` W ${without} ${without === 1 ? "grupie" : "grupach"} wybierz ręcznie.` : ""),
          { duration: 8000 },
        );
      } else if (report.groups.length > 0) {
        toast.info("Brak jednoznacznych podpowiedzi — w każdej grupie wybierz ofertę ręcznie.");
      }
    },
    [report.groups.length, setSelected, suggestions],
  );

  // Koniec skanu (także w tle, po powrocie do zakładki) → zaznacz podpowiedzi raz.
  React.useEffect(() => {
    if (scanning || !autoSelectPending) return;
    setAutoSelectPending(false);
    selectSuggestions(true);
  }, [scanning, autoSelectPending, setAutoSelectPending, selectSuggestions]);

  const selectedOffers = React.useMemo(() => {
    const map = new Map<string, DuplicateOffer>();
    for (const g of report.groups) {
      for (const o of g.offers) if (selected.has(o.offerId)) map.set(o.offerId, o);
    }
    return Array.from(map.values());
  }, [report, selected]);

  const selectedSets = selectedOffers.filter((o) => o.kind === "ZESTAW");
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
  const overLimit = selectedOffers.length > MAX_PER_CLICK;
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
    const ids: string[] = [];
    let off = 0;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const params = new URLSearchParams({
        accountId: activeId,
        limit: "1000",
        offset: String(off),
        status: "ACTIVE",
      });
      let r: ListOffersResponse;
      try {
        const res = await fetch(`/api/allegro/offers?${params.toString()}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Błąd pobierania ofert.");
        r = data as ListOffersResponse;
      } catch (err) {
        if ((err as Error)?.name === "AbortError") throw err;
        return {
          ids,
          complete: false,
          note: `Lista ofert urwała się na stronie ${page + 1}: ${
            err instanceof Error ? err.message : "błąd pobierania"
          }. Skan obejmie ${ids.length} ofert — to NIE jest całe konto.`,
        };
      }
      ids.push(...r.offers.map((o) => o.id).filter(Boolean));
      off += r.offers.length;
      if (r.offers.length === 0 || off >= r.totalCount) {
        return { ids, complete: true };
      }
    }
    return {
      ids,
      complete: false,
      note: `Konto ma więcej niż ${MAX_LIST_PAGES * 1000} aktywnych ofert — skan obejmie pierwsze ${ids.length}.`,
    };
  };

  // --- Skanowanie -----------------------------------------------------------

  /**
   * Pobiera dane ofert porcjami. EAN wymaga jednego żądania NA OFERTĘ (lista
   * ofert Allegro go nie zawiera), więc dzielimy pracę na porcje i pokazujemy
   * postęp — inaczej skan całego konta rozbiłby się o limit czasu trasy.
   */
  const runScan = async (ids: string[]) => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (ids.length === 0) {
      toast.error("Brak prawidłowych ID ofert (każde ID to same cyfry, jedno w linii).");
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
    setProgress({ done: 0, total: ids.length });

    const collected: DedupOfferInput[] = [];
    const errors: PublicationErrorItem[] = [];
    let statsWarn: string | undefined;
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
    const publish = () => {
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
      if (firstError) throw firstError;
      toast.success(
        `Sprawdzono ${collected.length} ${plOffers(collected.length)}.` +
          (errors.length > 0 ? ` Nie udało się pobrać ${errors.length}.` : ""),
      );
      if (statsWarn) toast.warning(statsWarn);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") {
        toast.info("Przerwano. Pokazuję to, co udało się pobrać.");
      } else {
        toast.error(err instanceof Error ? err.message : "Błąd skanowania.");
      }
    } finally {
      setScanning(false);
      abortRef.current = null;
    }

    async function fetchBatch(batch: string[], index: number) {
      {
        const res = await fetch("/api/dedup/offers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            accountId: activeId,
            offerIds: batch,
            includeDescription: scanDescription,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Błąd pobierania danych ofert.");
        const r = data as DedupOffersResponse;
        perBatch[index] = r.offers;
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

  const stopScan = () => abortRef.current?.abort();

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

  /**
   * Zamyka zaznaczone oferty PACZKAMI po `MAX_PER_RUN` (limit serwera na jedno
   * żądanie) pod jednym potwierdzeniem (D-28). Paczki nie rozcinają grup
   * (`planEndBatches`), a serwer dostaje liczbę ofert całego przebiegu, więc
   * próg udziału w koncie i blokada „cała grupa” działają jak dla jednego żądania.
   * Błąd albo „Przerwij” zatrzymuje kolejne paczki — niewysłane oferty zostają
   * zaznaczone.
   */
  const callEnd = async (dryRun: boolean, acknowledgeLargeShare = false) => {
    if (!activeId || selectedOffers.length === 0) return;
    setApplying(true);
    setApplyResult(null);
    setLargeShareWarning(null);
    /**
     * Odmowa „do świadomego potwierdzenia" (duży udział) zostawia dialog
     * OTWARTY — ostrzeżenie z „kończ mimo to" rysuje się tylko w nim. Wcześniej
     * `finally` zamykało dialog i klik „Zakończ" po cichu nic nie robił.
     */
    let keepDialogOpen = false;
    const controller = new AbortController();
    endAbortRef.current = controller;

    // Do serwera idzie też PRZESŁANKA: do której grupy raport przypisał każdą
    // ofertę. Serwer odczyta EAN z Allegro i porówna — niezgodność znaczy, że
    // raport na ekranie jest nieaktualny, a wtedy oferty NIE kończymy.
    const groupOf = new Map<string, DuplicateGroup>();
    for (const g of report.groups) for (const o of g.offers) groupOf.set(o.offerId, g);
    const allIds = selectedOffers.map((o) => o.offerId);
    const batches = planEndBatches(allIds, report.groups, MAX_PER_RUN);

    const merged: DedupEndResponse = {
      results: [],
      dryRun,
      requested: 0,
      detected: 0,
      confirmed: 0,
      closeRequested: 0,
      verificationPending: 0,
      inconsistent: 0,
      failed: 0,
      skippedBlocked: 0,
      skippedUncertain: 0,
    };
    let sent = 0;
    let stopReason: string | null = null;
    let lastMessage: string | undefined;
    setEndProgress({ done: 0, total: allIds.length });

    try {
      for (const batch of batches) {
        if (controller.signal.aborted) {
          stopReason = "Przerwano";
          break;
        }
        const expectedEans: Record<string, string> = {};
        // Skład grup z zaznaczeniem — serwer odmówi zakończenia CAŁEJ grupy bez zgody.
        const groupMembers: Record<string, string[]> = {};
        for (const id of batch) {
          const g = groupOf.get(id);
          if (!g) continue;
          expectedEans[id] = g.key;
          groupMembers[g.key] = g.offers.map((o) => o.offerId);
        }
        const res = await fetch("/api/dedup/end", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            accountId: activeId,
            offerIds: batch,
            dryRun,
            // Tryb próbny NIE podnosi tej flagi na siłę. Ma pokazać dokładnie to,
            // co się stanie przy zatwierdzeniu — a domyślnie zestawy są pomijane.
            allowSetRemoval,
            expectedEans,
            scannedOfferCount: offers.length,
            runOfferCount: allIds.length,
            acknowledgeLargeShare,
            groupMembers,
            acknowledgeWholeGroup: allowWholeGroup,
            extraSetWords: config.set.setWords.slice(DEFAULT_DEDUP_CONFIG.set.setWords.length),
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) {
          // Próg udziału w koncie nie jest odmową na stałe, tylko wymogiem
          // świadomego potwierdzenia — odmowa bez drogi dalej zablokowałaby
          // uprawnioną pracę na małym koncie. Liczony od CAŁEGO przebiegu, więc
          // zapala się już przy pierwszej paczce, zanim cokolwiek poleci.
          if (data?.code === "large_share") {
            setLargeShareWarning(String(data.error));
            toast.warning("Przebieg wstrzymany — przeczytaj ostrzeżenie w oknie i potwierdź świadomie.");
            keepDialogOpen = true;
            stopReason = sent > 0 ? "Wstrzymano (próg udziału w koncie)" : null;
            break;
          }
          if (data?.code === "whole_group") {
            toast.warning(String(data.error), { duration: 12000 });
            keepDialogOpen = true;
            stopReason = sent > 0 ? "Wstrzymano (cała grupa)" : null;
            break;
          }
          stopReason =
            data?.error ||
            (dryRun
              ? "Nie udało się wykonać operacji."
              : "Serwer nie odpowiedział poprawnie — NIE WIADOMO, czy oferty tej paczki zakończono. Użyj „Sprawdź stan” albo zeskanuj ponownie.");
          break;
        }
        const r = data as DedupEndResponse;
        merged.results.push(...r.results);
        merged.dryRun = merged.dryRun || r.dryRun;
        for (const k of [
          "requested",
          "detected",
          "confirmed",
          "closeRequested",
          "verificationPending",
          "inconsistent",
          "failed",
          "skippedBlocked",
          "skippedUncertain",
        ] as const) {
          merged[k] += r[k];
        }
        lastMessage = r.message;
        sent += batch.length;
        setEndProgress({ done: sent, total: allIds.length });
      }
    } catch (err) {
      stopReason =
        (err as Error)?.name === "AbortError"
          ? "Przerwano"
          : "Błąd połączenia — NIE WIADOMO, czy ostatnią paczkę zakończono. Użyj „Sprawdź stan” albo zeskanuj ponownie.";
    } finally {
      endAbortRef.current = null;
    }

    try {
      if (sent === 0) {
        if (stopReason) toast.error(stopReason);
        return;
      }
      const notSent = allIds.length - sent;
      merged.message =
        (batches.length === 1 && !stopReason
          ? lastMessage
          : merged.dryRun
            ? `Tryb próbny (${batches.length} ${batches.length === 1 ? "paczka" : "paczki"} po ${MAX_PER_RUN}) — nic nie wysłano.`
            : `Wysłano ${sent} ${plOffersAcc(sent)} w paczkach po ${MAX_PER_RUN}.`) +
        (stopReason ? ` ${stopReason} — ${notSent} ${plOffersAcc(notSent)} nie wysłano (zostają zaznaczone).` : "");
      setApplyResult(merged);
      const r = merged;
      // O tym, czy cokolwiek poleciało, rozstrzyga ODPOWIEDŹ SERWERA, nie nasz
      // własny parametr żądania. Serwer i tak wymusza tryb próbny przy
      // `dryRun !== false`, więc to on wie, co się stało — a raport ma opisywać
      // rzeczywistość, nie nasz zamiar.
      if (dryRun || r.dryRun) {
        if (stopReason) toast.warning(r.message);
        else toast.info(r.message || "Tryb próbny zakończony — nic nie wysłano.");
        return;
      }

      // 🔴 Z raportu znika WYŁĄCZNIE oferta, której brak aktywności potwierdził
      // ODCZYT z Allegro (`CLOSE_CONFIRMED`). Każdy inny stan zostaje na liście:
      // zniknięcie oferty z ekranu jest dla użytkownika komunikatem „załatwione",
      // a właśnie to dawało wrażenie, że duplikaty się nie usuwają.
      if (r.confirmed > 0) {
        const confirmedIds = new Set(
          r.results.filter((x) => x.status === "CLOSE_CONFIRMED").map((x) => x.offerId),
        );
        setOffers((prev) => prev.filter((o) => !confirmedIds.has(o.id)));
        setSelected((prev) => {
          const next = new Set(prev);
          for (const id of confirmedIds) next.delete(id);
          return next;
        });
      }

      const unresolved = r.closeRequested + r.verificationPending + r.inconsistent;
      if (r.inconsistent > 0) {
        toast.error(
          `ROZBIEŻNOŚĆ: dla ${r.inconsistent} ${plOffers(r.inconsistent)} Allegro zgłosiło ` +
            "zakończenie, a odczyt kontrolny pokazuje je jako AKTYWNE. Szczegóły w raporcie.",
        );
      } else if (r.confirmed > 0 && unresolved === 0 && r.failed === 0 && !stopReason) {
        toast.success(`Zakończono i potwierdzono ${r.confirmed} ${plOffers(r.confirmed)}.`);
      } else if (r.confirmed > 0) {
        toast.warning(
          `Potwierdzono ${r.confirmed} ${plOffers(r.confirmed)}, ale ${unresolved + r.failed + notSent} ` +
            "wymaga sprawdzenia albo nie wysłano — szczegóły w raporcie poniżej.",
        );
      } else {
        toast.warning(r.message || "Nic nie zostało potwierdzone jako zakończone.");
      }
    } finally {
      setApplying(false);
      if (!keepDialogOpen) setConfirmOpen(false);
    }
  };

  const stopEnd = () => endAbortRef.current?.abort();

  /**
   * Ponowne sprawdzenie stanu ofert niepotwierdzonych — SAM ODCZYT.
   *
   * 🔴 Nie wysyła polecenia END. Domknięcie statusu nie może wymagać drugiego
   * ZAPISU: powtórka to powtórzone ryzyko, a użytkownik potrzebuje odpowiedzi
   * na pytanie „co się właściwie stało", nie kolejnej próby.
   */
  const recheckUnresolved = async () => {
    const items = (applyResult?.results ?? [])
      .filter((r) => RECHECKABLE.includes(r.status))
      .map((r) => ({ offerId: r.offerId, state: r.status, name: r.name }));
    if (items.length === 0 || !activeId) return;
    setRechecking(true);
    try {
      const res = await fetch("/api/dedup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: activeId, items }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || "Nie udało się sprawdzić stanu ofert.");
        return;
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
          message: fresh.message
            ? `Po ponownym sprawdzeniu: ${fresh.message}`
            : prev.message,
        };
      });
      const confirmedIds = new Set(
        fresh.results.filter((r) => r.status === "CLOSE_CONFIRMED").map((r) => r.offerId),
      );
      if (confirmedIds.size > 0) {
        setOffers((prev) => prev.filter((o) => !confirmedIds.has(o.id)));
        toast.success(
          `Potwierdzono zakończenie ${confirmedIds.size} ${plOffers(confirmedIds.size)}.`,
        );
      } else {
        toast.warning(fresh.message || "Nadal bez rozstrzygnięcia.");
      }
    } catch {
      toast.error("Błąd połączenia. Spróbuj ponownie.");
    } finally {
      setRechecking(false);
    }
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

  /** Krok 2: zapis (ACTIVATE) po potwierdzeniu, z odczytem i wpisem w dzienniku. */
  const restoreEnded = async () => {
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
        toast.error(
          data?.error ||
            "Serwer nie odpowiedział poprawnie — NIE WIADOMO, czy oferty przywrócono. Sprawdź je w Allegro.",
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
    const headers = ["ID oferty", "Nazwa", "Stan", "Status przed operacją", "Zestaw", "Komunikat"];
    const rows: TableCell[][] = applyResult.results.map((r) => [
      r.offerId,
      r.name ?? "",
      STATE_VIEW[r.status]?.label ?? r.status,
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
    try {
      const res = await fetch("/api/dedup/allowlist");
      const data = await res.json();
      if (res.ok) {
        setAllowlistOfferIds((data?.offerIds ?? []).join("\n"));
        setAllowlistEans((data?.eans ?? []).join("\n"));
      }
    } catch {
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
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || "Nie udało się zapisać listy wyjątków.");
        return;
      }
      toast.success("Lista wyjątków zapisana.");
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
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-champagne/30 bg-champagne/10"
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
        ordinal="06"
        overline="Kontrola EAN"
        title="Duplikaty ofert"
        description={
          <>
              Znajduje oferty o tym samym numerze EAN, żeby dało się je porównać
              i ręcznie zakończyć te zbędne. Nic nie jest zaznaczane ani
              wygaszane automatycznie.
          </>
        }
        actions={
          /* Selektor konta — ten sam mechanizm co w szynie nawigacyjnej. */
          <div className="w-56 shrink-0">
            <Select
              value={activeId ?? undefined}
              onValueChange={(id) => void selectAccount(id)}
            >
              <SelectTrigger>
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
        }
      />

      {/* ---------------- Wejście ---------------- */}
      <Card>
        <CardHeader>
          <PanelHeader step="1" title="Skan konta" />
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="rounded-lg border border-dashed border-hairline/70 bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
            <Info className="mr-1.5 inline h-3.5 w-3.5" />
            EAN-u nie ma na liście ofert Allegro, więc trzeba pobrać{" "}
            <strong className="text-foreground">każdą ofertę osobno</strong>. Skan
            całego konta z ~2000 ofertami to kilka minut — możesz go przerwać, a
            wynik policzy się z tego, co już pobrano.{" "}
            <strong className="text-foreground">Nie kosztuje nic</strong> (API
            Allegro jest darmowe, model AI nie jest tu używany).
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" onClick={openPicker} disabled={scanning}>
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
              }}
              disabled={scanning}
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
              disabled={scanning || validIds.length === 0}
              onClick={() => void runScan(validIds)}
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
              disabled={scanning}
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
                  className="h-full bg-primary transition-all"
                  style={{
                    width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <p className="text-center text-xs text-muted-foreground">
                Pobrano {progress.done} z {progress.total} {plOffers(progress.total)}…
              </p>
            </div>
          )}

          {settingsOpen && (
            <div className="space-y-4 inset-surface rounded-[12px] p-4">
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
                    Poniżej progu grupa dostaje „do weryfikacji" — ten sam EAN przy
                    różnych tytułach może oznaczać różne produkty.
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
                    Wyraźnie wyższa cena bywa oznaką zestawu lub większego opakowania.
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
                    Wyłapuje komplety, których nie widać w tytule. Zmiana wymaga
                    ponownego skanowania (opis pobieramy razem z ofertą).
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
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Stat label="Sprawdzone oferty" value={report.totalOffers} />
              <Stat label="Z poprawnym EAN" value={report.withValidEan} />
              <Stat
                label="Czyste duplikaty"
                value={cleanCount}
                accent={cleanCount > 0}
              />
              <Stat label="Do weryfikacji" value={verifyCount} />
              <Stat label="Ofert w grupach" value={report.duplicateOffers} />
            </div>
            <p className="text-xs text-muted-foreground">
              <strong className="text-foreground">Czyste duplikaty</strong> to grupy
              bez żadnych zastrzeżeń: zgodne tytuły, żadnej oferty-zestawu, żadnej
              odstającej ceny. Domyślnie są na górze listy.
            </p>

            {(report.withoutEan > 0 || report.withInvalidEan > 0) && (
              <p className="text-xs text-muted-foreground">
                Pominięto: <strong>{report.withoutEan}</strong> bez EAN-u,{" "}
                <strong>{report.withInvalidEan}</strong> z niepoprawnym EAN-em
                (zła długość lub cyfra kontrolna). Oferty bez poprawnego kodu
                nigdy nie są grupowane.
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
              </div>
            )}

            {report.groups.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => exportDuplicatesToCsv(report.groups)}
                >
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void exportDuplicatesToXlsx(report.groups)}
                >
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                  Eksport XLSX
                </Button>
              </div>
            )}

            {report.groups.length === 0 && report.withValidEan > 0 && (
              <p className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 className="h-4 w-4" />
                Nie znaleziono ofert dzielących EAN — brak duplikatów.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Pasek sortowania ---------------- */}
      {report.groups.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 inset-surface rounded-[12px] px-3 py-2">
          <p className="text-sm">
            <strong>{report.groups.length}</strong> {plGroups(report.groups.length)}{" "}
            <span className="text-muted-foreground">
              · czyste: {cleanCount} · do weryfikacji: {verifyCount}
            </span>
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => selectSuggestions(true)}
            disabled={scanning || applying || suggestions.endIds.length === 0}
            title="W czystych grupach zostaje oferta z najlepszymi wynikami (sprzedane → wizyty → obserwujący); pozostałe zostaną zaznaczone. Remis albo brak danych — nic nie zaznaczam."
          >
            Zaznacz podpowiedzi ({suggestions.endIds.length})
          </Button>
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
      {sortedGroups.slice(0, visibleGroups).map((group) => (
        <GroupCard
          key={group.key}
          group={group}
          selected={selected}
          onToggle={toggleOffer}
        />
      ))}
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
        <Card className="sticky bottom-4 border-primary/40 shadow-lift">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="space-y-1 text-sm">
              <p className="font-medium">
                Zaznaczono {selectedOffers.length} {plOffers(selectedOffers.length)}{" "}
                do zakończenia
              </p>
              {selectedSets.length > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-warning">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Wśród nich {selectedSets.length}{" "}
                  {selectedSets.length === 1 ? "oferta-zestaw" : "ofert-zestawów"} —
                  wymaga osobnego potwierdzenia.
                </p>
              )}
              {overLimit && (
                <p className="flex items-center gap-1.5 text-xs text-destructive">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Jednym kliknięciem zamkniesz najwyżej {MAX_PER_CLICK} ofert — odznacz{" "}
                  {selectedOffers.length - MAX_PER_CLICK}.
                </p>
              )}
              {!overLimit && selectedOffers.length > MAX_PER_RUN && !applying && (
                <p className="text-xs text-muted-foreground">
                  Pójdą paczkami po {MAX_PER_RUN} pod jednym potwierdzeniem.
                </p>
              )}
              {applying && endProgress.total > 0 && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Wysłano {endProgress.done} z {endProgress.total}…
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {applying && endProgress.total > MAX_PER_RUN && (
                <Button variant="outline" onClick={stopEnd}>
                  Przerwij
                </Button>
              )}
              <Button variant="ghost" onClick={clearSelection} disabled={applying}>
                Odznacz wszystko
              </Button>
              <Button
                variant="outline"
                onClick={() => void callEnd(true)}
                disabled={applying || overLimit}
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
                  setAllowSetRemoval(false);
                  setTypedCount("");
                  // Zgoda na duży udział NIE przechodzi na kolejny przebieg —
                  // wygasa razem z zamknięciem dialogu.
                  setLargeShareWarning(null);
                  setConfirmOpen(true);
                }}
                disabled={applying || overLimit}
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
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {applyResult.dryRun ? "Tryb próbny — co by się stało" : "Wynik"}
            </CardTitle>
            <CardDescription>{applyResult.message}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {applyResult.results.map((r) => {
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

            {/* Oferty bez rozstrzygnięcia domykamy SAMYM ODCZYTEM — bez
                ponownego wysyłania polecenia END. */}
            {!applyResult.dryRun && recheckable > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3">
                <p className="flex-1 text-xs">
                  <strong>{recheckable}</strong>{" "}
                  {plOffers(recheckable)} bez potwierdzenia zakończenia. Polecenia
                  Allegro bywają asynchroniczne — sprawdź stan ponownie, zanim
                  cokolwiek powtórzysz.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void recheckUnresolved()}
                  disabled={rechecking}
                >
                  {rechecking ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="mr-1.5 h-4 w-4" />
                  )}
                  Sprawdź stan ponownie ({recheckable})
                </Button>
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
                  Zakończenie jest <strong>odwracalne</strong>. Jeśli coś poszło
                  nie tak, przywróć oferty jednym kliknięciem.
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
      )}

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
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestorePreview(null)}>
              Anuluj
            </Button>
            <Button
              variant="success"
              disabled={!(restorePreview ?? []).some((r) => r.status === "RESTORE_DRY_RUN")}
              onClick={() => void restoreEnded()}
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Przywróć ({(restorePreview ?? []).filter((r) => r.status === "RESTORE_DRY_RUN").length})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------------- Dialog potwierdzenia ---------------- */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Zakończyć {selectedOffers.length} {plOffersAcc(selectedOffers.length)}?
            </DialogTitle>
            <DialogDescription>
              Oferty zostaną <strong>zakończone (END)</strong> na koncie Allegro.
              Operacja jest odwracalna — ofertę można przywrócić. Allegro nie
              pozwala trwale usunąć wystawionej oferty przez API.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-56 space-y-1.5 overflow-y-auto text-sm">
            {selectedOffers.map((o) => (
              <div key={o.offerId} className="rounded border p-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs">{o.offerId}</span>
                  {o.kind === "ZESTAW" && (
                    <Badge variant="warning">ZESTAW</Badge>
                  )}
                </div>
                <p className="truncate text-xs">{o.name}</p>
                <p className="text-xs text-muted-foreground">
                  EAN {o.ean} · {fmtPrice(o)}
                </p>
              </div>
            ))}
          </div>

          {selectedSets.length > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
              <Checkbox
                checked={allowSetRemoval}
                onCheckedChange={(v) => setAllowSetRemoval(v === true)}
                className="mt-0.5"
              />
              <span>
                Wśród zaznaczonych {selectedSets.length === 1 ? "jest" : "są"}{" "}
                {selectedSets.length}{" "}
                {selectedSets.length === 1 ? "oferta" : "oferty"} rozpoznana jako{" "}
                <strong>zestaw/komplet</strong>. Potwierdzam świadomie, że mimo to
                ma zostać zakończona.
                <span className="mt-1 block text-xs text-muted-foreground">
                  Bez tego potwierdzenia serwer pominie te oferty — zestaw dzieli
                  EAN z pojedynczym produktem, więc łatwo skasować go przez pomyłkę.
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
                {wholeGroups.length === 1 ? "EAN-u" : `${wholeGroups.length} EAN-ów`}{" "}
                <span className="font-mono">
                  {wholeGroups
                    .slice(0, 3)
                    .map((g) => g.ean)
                    .join(", ")}
                  {wholeGroups.length > 3 ? "…" : ""}
                </span>
                . Rozumiem, kończę wszystkie oferty tych EAN-ów.
                <span className="mt-1 block text-xs text-muted-foreground">
                  Po zakończeniu produkt zniknie ze sprzedaży — to nie jest
                  usunięcie duplikatu. Bez tej zgody serwer wstrzyma przebieg.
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
                disabled={applying || !typedOk}
              >
                Sprawdziłem zaznaczenie — kończ mimo to
              </Button>
            </div>
          )}

          {selectedOffers.length > MAX_PER_RUN && (
            <p className="text-xs text-muted-foreground">
              Oferty pójdą paczkami po {MAX_PER_RUN}; zakończenie każdej oferty jest potwierdzane odczytem
              z Allegro. „Przerwij” zatrzymuje kolejne paczki.
            </p>
          )}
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
              Wysłano {endProgress.done} z {endProgress.total}…
            </p>
          )}

          <DialogFooter>
            {applying && endProgress.total > MAX_PER_RUN ? (
              <Button variant="outline" onClick={stopEnd}>
                Przerwij
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                Anuluj
              </Button>
            )}
            <Button
              variant="destructive"
              onClick={() => void callEnd(false)}
              disabled={
                applying ||
                !typedOk ||
                (selectedSets.length > 0 && !allowSetRemoval) ||
                (wholeGroups.length > 0 && !allowWholeGroup)
              }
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
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAllowlistOpen(false)}>
              Anuluj
            </Button>
            <Button onClick={() => void saveAllowlist()} disabled={allowlistSaving}>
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
            <Button variant="outline" onClick={() => void loadPicker(0)}>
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
    <div className="inset-surface rounded-[12px] px-4 py-3">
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

/**
 * Karta renderuje się ponownie TYLKO wtedy, gdy zmieniła się jej grupa albo
 * zaznaczenie KTÓREJŚ Z JEJ ofert. Wcześniej kliknięcie jednego checkboxa
 * renderowało wszystkie widoczne karty — przy 500 kartach 207 ms
 * (docs/PERFORMANCE_AUDIT.md, W5). Wymaga stabilnego `onToggle`.
 */
function sameGroupCardProps(
  prev: React.ComponentProps<typeof GroupCardInner>,
  next: React.ComponentProps<typeof GroupCardInner>,
): boolean {
  if (prev.group !== next.group || prev.onToggle !== next.onToggle) return false;
  if (prev.selected === next.selected) return true;
  return prev.group.offers.every(
    (o) => prev.selected.has(o.offerId) === next.selected.has(o.offerId),
  );
}

/** Jedna grupa ofert o tym samym EAN. */
function GroupCardInner({
  group,
  selected,
  onToggle,
}: {
  group: DuplicateGroup;
  selected: Set<string>;
  onToggle: (offerId: string) => void;
}) {
  const verify = group.status === "DO_WERYFIKACJI";
  const wholeGroupSelected =
    group.offers.length > 0 && group.offers.every((o) => selected.has(o.offerId));
  // Liczone RAZ na grupę, nie per oferta — porównanie ma sens tylko wewnątrz grupy.
  const bestSellers = React.useMemo(() => bestSellersInGroup(group.offers), [group.offers]);
  // Podpowiedź D-28 — ta sama funkcja, z której korzysta zaznaczanie po skanie.
  const suggestion: GroupSuggestion = React.useMemo(() => suggestInGroup(group), [group]);
  const endReason = React.useMemo(
    () => new Map(suggestion.kind === "suggest" ? suggestion.end.map((e) => [e.offerId, e.reason]) : []),
    [suggestion],
  );
  return (
    <Card className={verify ? "border-warning/50" : undefined}>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="font-mono text-base">EAN {group.ean}</CardTitle>
          {verify ? (
            <Badge variant="warning">DO WERYFIKACJI</Badge>
          ) : (
            <Badge variant="secondary">DUPLIKAT</Badge>
          )}
          <Badge variant="outline">
            {group.offers.length} {plOffers(group.offers.length)}
          </Badge>
          {group.hasSet && <Badge variant="destructive">zestaw w grupie</Badge>}
        </div>
        <div className="space-y-1">
          {group.reasons.map((r, i) => (
            <CardDescription key={i} className="text-xs">
              {r}
            </CardDescription>
          ))}
          {suggestion.kind === "none" && group.offers.length > 1 && (
            <CardDescription className="text-xs">Bez podpowiedzi: {suggestion.why}.</CardDescription>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {group.offers.map((o) => {
          const isSet = o.kind === "ZESTAW";
          const isBestSeller = bestSellers.has(o.offerId);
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
                  {isSet ? (
                    <Badge variant="warning">ZESTAW</Badge>
                  ) : (
                    <Badge variant="outline">pojedynczy produkt</Badge>
                  )}
                  <Badge variant="outline">
                    tytuł {Math.round(o.titleSimilarity * 100)}%
                  </Badge>
                </div>
                <p className="text-sm leading-snug">{o.name}</p>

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
                  {suggestion.kind === "suggest" && suggestion.keepId === o.offerId && (
                    <Badge
                      variant="success"
                      title="Najlepsze wyniki w grupie (sprzedane → wizyty → obserwujący) — ofertator jej nie zaznacza."
                    >
                      zostaje — najlepsze wyniki
                    </Badge>
                  )}
                  {endReason.has(o.offerId) && (
                    <Badge
                      variant="warning"
                      title="Podpowiedź ofertatora: słabsze wyniki niż oferta, która zostaje. Możesz ją odznaczyć."
                    >
                      do zamknięcia — {endReason.get(o.offerId)}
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
                  {o.externalId && <span>sygn.: {o.externalId}</span>}
                </div>
                {o.setSignals.length > 0 && (
                  <ul className="space-y-0.5 text-xs text-warning">
                    {o.setSignals.map((s, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        {s.label}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          );
        })}
        {wholeGroupSelected && (
          <p className="flex items-start gap-1.5 rounded-md border border-destructive/50 bg-destructive/10 p-2 text-xs">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
            Zaznaczono wszystkie oferty tego EAN-u — po zakończeniu produkt zniknie
            ze sprzedaży. Zostaw co najmniej jedną, jeśli to tylko duplikaty.
          </p>
        )}
        <Separator />
        <p className="text-xs text-muted-foreground">
          {suggestion.kind === "suggest"
            ? "Ofertator zaznaczył oferty ze słabszymi wynikami — każdą możesz odznaczyć przed zakończeniem."
            : "Tu ofertator niczego nie zaznaczył — zdecyduj, które oferty zakończyć."}{" "}
          Zakończenie (END) jest odwracalne.
        </p>
      </CardContent>
    </Card>
  );
}

const GroupCard = React.memo(GroupCardInner, sameGroupCardProps);
