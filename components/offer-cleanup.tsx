"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileText,
  ImageOff,
  ImagePlus,
  Images,
  Loader2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
  Lightbulb,
} from "lucide-react";

import { DEFAULT_VISION_MODEL_ID, VISION_MODELS } from "@/config/models";
import { useSettings } from "@/components/settings-provider";
import { useWhiteBackgroundChoice } from "@/components/white-background-choice";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  PanelHeader,
  SectionHeader,
  Stat,
  StatGrid,
} from "@/components/ui/section";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { UPLOAD_MAX_BYTES } from "@/lib/ean-photo-publish";
import { prepareUploadBlob } from "@/lib/upload-blob";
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
  exportRowsToCsv,
  exportRowsToXlsx,
  toExportRows,
} from "@/lib/export-cleanup";
import {
  estimateInfographicUsdPer1k,
  INFOGRAPHIC_DEFAULT_MODEL,
  INFOGRAPHIC_IMAGE_PX,
} from "@/lib/image-infographic";
import { runWithConcurrency } from "@/lib/concurrency";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { CATEGORY_DEFINITIONS } from "@/lib/image-ruleset";
import { imageId } from "@/lib/ean-index";
import { catalogImageKeys, isCatalogLocked } from "@/lib/catalog-locked-images";
import { estimateImageCost } from "@/lib/image-cost";
import { cn } from "@/lib/utils";
import type {
  AnalysisMode,
  AnalysisSettings,
  AnalyzedImage,
  AnalyzeImagesResponse,
  DescriptionApplyResult,
  DetectionCriteria,
  DetectionSensitivity,
  ImageRemovalResult,
  ImageVerdict,
  ListOffersResponse,
  OfferAnalysisResult,
  OfferImagesInfo,
  OfferImagesResponse,
  OfferListItem,
  RemoveImagesResponse,
  ReplaceImageResponse,
  RestoreImagesItem,
  RestoreImagesResult,
} from "@/types";

const PAGE_SIZE = 100;

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "ACTIVE", label: "Aktywne" },
  { value: "ENDED", label: "Zakończone" },
  { value: "INACTIVE", label: "Nieaktywne (szkice)" },
  { value: "ALL", label: "Wszystkie" },
];

/**
 * Nazwy kategorii dla człowieka. Budowane Z RULESETU, nie przepisane ręcznie —
 * druga kopia listy rozjechałaby się przy pierwszej zmianie reguł, a użytkownik
 * zobaczyłby w pieczątce inną nazwę niż ta, którą dostaje model.
 */
const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  CATEGORY_DEFINITIONS.map((d) => [d.code, d.label]),
);

const SENSITIVITY_OPTIONS: { value: DetectionSensitivity; label: string }[] = [
  { value: "low", label: "Niska (tylko oczywiste)" },
  { value: "medium", label: "Średnia (zalecana)" },
  { value: "high", label: "Wysoka (surowa)" },
];

/*
 * Kryteria = FILTR WYŚWIETLANIA, nie instrukcja dla modelu. Model zawsze ocenia
 * pełnym zestawem kategorii, więc odznaczenie czegokolwiek jest darmowe i nie
 * unieważnia cache. Etykiety odpowiadają kategoriom z `lib/image-ruleset.ts`.
 *
 * ⚠️ Nie ma już „zdjęcia zrobionego telefonem": amatorski kadr nie łamie żadnej
 * reguły Allegro, więc nie jest tym, co Allegro mogłoby z oferty zdjąć.
 */
const CRITERIA_OPTIONS: { key: keyof DetectionCriteria; label: string }[] = [
  { key: "infographic", label: "Infografika / plansza z opisami (dowolny język)" },
  { key: "marketingOverlay", label: "Treści promocyjne: ceny, promocje, hasła" },
  { key: "sellerBranding", label: "Logo lub nazwa sklepu sprzedawcy" },
  { key: "contactData", label: "Dane kontaktowe, adres WWW, kod QR" },
  { key: "logistics", label: "Informacje o wysyłce, płatności, zwrotach" },
  { key: "watermark", label: "Znak wodny innego podmiotu" },
  { key: "collage", label: "Kolaż, nie ten towar, grafika myląca" },
  { key: "mainPhotoRules", label: "Miniaturka: białe tło, bez napisów i ramek" },
  { key: "prohibited", label: "Treści zakazane regulaminem" },
];

const DEFAULT_SETTINGS: AnalysisSettings = {
  sensitivity: "medium",
  criteria: {
    infographic: true,
    marketingOverlay: true,
    sellerBranding: true,
    contactData: true,
    logistics: true,
    watermark: true,
    collage: true,
    mainPhotoRules: true,
    prohibited: true,
  },
  skipFirstImage: false,
  /*
   * Domyślnie TRYB INFOGRAFIK: płacimy wyłącznie za wyłapanie zdjęć produktu
   * z nałożonym tekstem — za nie Allegro zdejmuje oferty. Pełny ruleset
   * (12 kategorii) jest kilkanaście razy droższy i trzeba go wybrać świadomie.
   */
  mode: "infographic",
  model: INFOGRAPHIC_DEFAULT_MODEL,
};

/** Domyślny model dla trybu — zmiana trybu przestawia model na jego domyślny. */
function defaultModelFor(mode: AnalysisMode | undefined): string {
  return mode === "infographic" ? INFOGRAPHIC_DEFAULT_MODEL : DEFAULT_VISION_MODEL_ID;
}

/** Kwota za 1000 zdjęć: grosze z dwoma miejscami, pełne dolary bez. */
function formatPer1k(usd: number): string {
  return usd < 10 ? usd.toFixed(2) : usd.toFixed(0);
}

type ResultFilter = "all" | "violations" | "uncertain";
type SortMode = "flagged" | "confidence";

/** Czy dla tego zdjęcia w ogóle jest ocena (a nie informacja o jej braku). */
function hasVerdict(verdict: ImageVerdict): boolean {
  return verdict !== "ANALYSIS_FAILED" && verdict !== "IMAGE_UNAVAILABLE";
}

/*
 * 🔴 PIĘĆ STANÓW, TRZY ZNACZENIA. „Niepewne" i „bez oceny" MUSZĄ wyglądać
 * inaczej niż naruszenie i inaczej niż zgodne z regulaminem — inaczej
 * użytkownik nie wie, czy zdjęcie jest w porządku, czy tylko nie udało się
 * go sprawdzić. Ton ostrzegawczy (nie czerwony) dla niepewnych, tak jak
 * „niepotwierdzone" w Duplikatach i w usuwaniu zdjęć.
 */
function verdictBadge(
  verdict: ImageVerdict,
  skipped?: boolean,
  mode?: AnalysisMode,
) {
  if (skipped) return <Badge variant="secondary">POMINIĘTE</Badge>;
  if (verdict === "IMAGE_UNAVAILABLE")
    return <Badge variant="secondary">BRAK ZDJĘCIA</Badge>;
  if (verdict === "ANALYSIS_FAILED")
    return <Badge variant="secondary">BEZ OCENY</Badge>;
  // Tryb infografik sprawdza JEDNĄ rzecz — „ZGODNE" sugerowałoby zgodność
  // z całym regulaminem, a zdjęcie bez infografiki może mieć np. logo sklepu.
  if (verdict === "VIOLATION")
    return (
      <Badge variant="destructive">
        {mode === "infographic" ? "INFOGRAFIKA" : "NARUSZENIE"}
      </Badge>
    );
  if (verdict === "UNCERTAIN") return <Badge variant="warning">NIEPEWNE</Badge>;
  return (
    <Badge variant="success">
      {mode === "infographic" ? "BEZ INFOGRAFIKI" : "ZGODNE"}
    </Badge>
  );
}

/**
 * Polska odmiana oferty w MIEJSCOWNIKU: „w 1 ofercie / 2 ofertach / 5 ofertach".
 *
 * ⚠️ `plOffers` z `lib/parse-offer-ids.ts` daje MIANOWNIK, więc po przyimku „w"
 * wychodziło „naruszenia w 1 oferta". Ta sama pułapka co w module bloków
 * (`plOffersGen` / `plOffersLoc` w `offer-blocks.tsx`, CLAUDE.md §12).
 */
function plOffersLoc(n: number): string {
  return n === 1 ? "ofercie" : "ofertach";
}

/** Polska odmiana „zdjęcie": 1 zdjęcie / 2 zdjęcia / 5 zdjęć. */
function plImages(n: number): string {
  if (n === 1) return "zdjęcie";
  const d = n % 10;
  const h = n % 100;
  if (d >= 2 && d <= 4 && !(h >= 12 && h <= 14)) return "zdjęcia";
  return "zdjęć";
}

/*
 * Ile ofert w jednym żądaniu usuwania / przywracania. Serwer przyjmuje
 * maksymalnie 10; mniejsza paczka to krótsze żądanie, a przy awarii sieci
 * „stan nieznany" dotyczy najwyżej pięciu ofert, nie całego przebiegu.
 */
const REMOVAL_BATCH = 5;

/*
 * Ile paczek usuwania leci RÓWNOLEGLE. Wcześniej paczki szły jedna po drugiej,
 * a każda oferta to GET + kopia + PATCH + odczyt (~1,5 s) — 2000 ofert to
 * prawie godzina. Allegro dopuszcza ~9000 zapytań/min na aplikację; 4 paczki
 * × 5 ofert (serwer robi je równolegle) to ułamek tego.
 */
const REMOVAL_PARALLEL = 4;

/*
 * Równoległość analizy. Wcześniej oferty szły ŚCIŚLE po jednej (~1,8 s każda:
 * odczyt z Allegro + wywołanie modelu) — 10 tys. ofert ≈ 5 godzin.
 * Startujemy od ANALYSIS_PARALLEL_START naraz; gdy Anthropic odpowie 429
 * (limit zapytań konta), zwalniamy, a po serii spokojnych odpowiedzi znowu
 * przyspieszamy, do ANALYSIS_PARALLEL_MAX. Koszt się NIE zmienia — te same
 * zdjęcia, ta sama liczba wywołań, tylko krócej.
 */
const ANALYSIS_PARALLEL_START = 8;
const ANALYSIS_PARALLEL_MAX = 12;
const ANALYSIS_PARALLEL_MIN = 2;
/** Po ilu odpowiedziach bez 429 dokładamy jedno równoległe zapytanie. */
const ANALYSIS_CALM_TO_GROW = 20;
/** Co ile ms wyniki trafiają na ekran (zamiast przerysowania po każdej ofercie). */
const RESULTS_FLUSH_MS = 600;
/** Ile ofert pokazuje lista wyników naraz (reszta pod „Pokaż kolejne"). */
const RESULTS_PAGE = 100;
/** Od tylu ofert realny zapis (usuwanie, przywracanie) wymaga wpisania ich liczby (zasada domu 4). */
const TYPE_CONFIRM_FROM = 25;

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Zmiana galerii zrobiona w tej sesji — do „Przywróć zdjęcia sprzed zmian". */
interface SessionChange {
  accountId: string;
  name: string;
  /** Kopia sprzed PIERWSZEJ zmiany tej oferty w sesji. */
  backupTimestamp: number;
}

/** Opis oferty zmieniony w tej sesji (podmiana zdjęcia w opisie) — do „Przywróć poprzednie opisy” (audyt M17). */
interface DescriptionChange {
  accountId: string;
  name: string;
  /** Kopia opisu sprzed PIERWSZEJ podmiany tej oferty w sesji. */
  backupTimestamp: number;
  /** Zdjęcia opisu sprzed pierwszej podmiany — siatka wraca do nich po przywróceniu. */
  images: string[];
}

function formatBackupDate(ts?: number): string {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleString("pl-PL", {
      dateStyle: "short",
      timeStyle: "short",
    });
  } catch {
    return String(ts);
  }
}

/**
 * Układa galerię oferty w UI według listy POTWIERDZONEJ przez Allegro.
 *
 * 🔴 Numeracja MUSI iść za stanem w Allegro. Podmiana zdjęcia działa po
 * numerze pozycji, więc stara numeracja po usunięciu zdjęcia #2 kazałaby
 * „podmień #3" trafić w zdjęcie, które w Allegro jest już #2 (serwer i tak
 * to teraz sprawdza — `expectedUrl` — ale UI nie powinien do tego prowadzić).
 *
 * Zdjęcia spoza listy zostają NA KOŃCU z flagą `removedFromOffer` — widać,
 * co zniknęło, ale nie da się ich już zaznaczyć ani podmienić. Zdjęcia, których
 * UI nie znał (dodane poza aplikacją, wgrane ponownie z kopii), dostają
 * „bez oceny" — model ich nie widział.
 */
function rebuildOfferImages(
  offer: OfferAnalysisResult,
  target: string[],
  /** Zdjęcia, które Allegro zostawiło/dołożyło po naszym zapisie (karta produktu). */
  leftByAllegro?: ReadonlySet<string>,
): OfferAnalysisResult {
  const byUrl = new Map(offer.images.map((im) => [im.url, im]));
  // Allegro potrafi oddać ten sam plik pod adresem z inną końcówką — ocena
  // zdjęcia zostaje przy pliku (identyfikator), nie przy dosłownym adresie.
  const fileKey = (u: string) => imageId(u) ?? u;
  const byFile = new Map(offer.images.map((im) => [fileKey(im.url), im]));
  const inTarget = new Set(target.map(fileKey));
  const kept: AnalyzedImage[] = target.map((url, i) => {
    const prev = byUrl.get(url) ?? byFile.get(fileKey(url));
    const base: AnalyzedImage = prev ?? {
      url,
      position: i + 1,
      isThumbnail: i === 0,
      verdict: "CLEAN",
      reason: "Zdjęcie spoza tej analizy — model go nie oceniał.",
      confidence: 0,
      notAnalyzed: true,
    };
    return {
      ...base,
      url,
      position: i + 1,
      isThumbnail: i === 0,
      removedFromOffer: undefined,
      leftByAllegro: leftByAllegro?.has(url) || undefined,
    };
  });
  const gone: AnalyzedImage[] = offer.images
    .filter((im) => !inTarget.has(fileKey(im.url)))
    .map((im) => ({ ...im, isThumbnail: false, removedFromOffer: true }));

  const live = kept.filter((im) => !im.skipped && !im.notAnalyzed);
  const violations = live.filter((im) => im.verdict === "VIOLATION");
  return {
    ...offer,
    thumbnail: target[0] ?? offer.thumbnail,
    imageCount: target.length,
    images: [...kept, ...gone],
    violationCount: violations.length,
    uncertainCount: live.filter((im) => im.verdict === "UNCERTAIN").length,
    failedCount: live.filter((im) => !hasVerdict(im.verdict)).length,
    maxConfidence: violations.reduce((m, im) => Math.max(m, im.confidence), 0),
  };
}

/**
 * Naruszenia do zaznaczenia w ofercie — BEZ zdjęć z karty produktu. Allegro
 * przywraca je po każdym zapisie (logi 3.11), więc ich „usunięcie” tylko
 * przestawiałoby kolejność galerii.
 */
function selectableViolations(offer: OfferAnalysisResult): string[] {
  const cardKeys = catalogImageKeys(offer.catalogImages);
  return offer.images
    .filter(
      (im) =>
        !im.skipped &&
        !im.removedFromOffer &&
        im.verdict === "VIOLATION" &&
        !isCatalogLocked(im.url, cardKeys),
    )
    .map((im) => im.url);
}

/** Ile zdjęć zakładamy na ofertę bez wczytanej galerii (szacunek kosztu). */
const ASSUMED_IMAGES_PER_OFFER = 8;
/** Pełny ruleset wysyła oryginał — zakładamy typowe 2000×2000 (koszt liczy warstwa modelu). */
const FULL_RULESET_ASSUMED_PX = 2000;
/** Prompt rulesetu v3 przypadający na zdjęcie (~4,1 tys. znaków) i odpowiedź. */
const FULL_RULESET_PROMPT_TOKENS = 1800;
const FULL_RULESET_OUTPUT_TOKENS = 200;

/** Odpowiedź, której nie da się przeczytać, albo 5xx = stan ofert NIEZNANY. */
const UNKNOWN_STATE_NOTE =
  "NIE WIADOMO, czy zmiana doszła do Allegro — wczytaj zdjęcia tej oferty ponownie („Wczytaj zdjęcia (bez analizy)”) przed ponowieniem.";

export function OfferCleanup() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);
  const activeId = allegro?.activeId ?? null;
  const activeLabel =
    accounts.find((a) => a.id === activeId)?.label ?? allegro?.activeLabel ?? "—";

  /*
   * 🔴 Stan przebiegu żyje w PAMIĘCI SESJI (`lib/session-state.ts`), nie
   * w komponencie. `main-tabs.tsx` odmontowuje nieaktywne zakładki: wcześniej
   * wyjście z „04" kasowało raport i listę „Przywróć", a płatna analiza (do 12
   * zapytań naraz) i usuwanie biegły dalej w tle — bez przycisku „Przerwij".
   * Teraz pętle piszą do sesji także po odmontowaniu, a powrót pokazuje postęp.
   * Przeładowanie strony czyści wszystko (tak ma być).
   */
  const sk = (name: string) => `cleanup:${name}`;
  const [text, setText] = useSessionState(sk("text"), "");
  const [settings, setSettings] = useSessionState<AnalysisSettings>(
    sk("settings"),
    DEFAULT_SETTINGS,
  );
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Analiza
  const [analyzing, setAnalyzing] = useSessionState(sk("analyzing"), false);
  const [progress, setProgress] = useSessionState(sk("progress"), () => ({
    done: 0,
    total: 0,
  }));
  const [results, setResults] = useSessionState<OfferAnalysisResult[]>(
    sk("results"),
    () => [],
  );
  const [stats, setStats] = useSessionState(sk("stats"), () => ({
    analyzed: 0,
    cached: 0,
    failed: 0,
  }));
  /** Tryb, w jakim powstały bieżące wyniki — ustawienia mogły się od tego czasu zmienić. */
  const [runMode, setRunMode] = useSessionState<AnalysisMode>(sk("runMode"), "full");
  const abortRef = useSessionRef<AbortController | null>(sk("abort"), null);

  // Wyniki: rozwinięcia, selekcja zdjęć, filtry
  const [expanded, setExpanded] = useSessionState<Set<string>>(
    sk("expanded"),
    () => new Set(),
  );
  const [selectedImages, setSelectedImages] = useSessionState<
    Map<string, Set<string>>
  >(sk("selectedImages"), () => new Map());
  const [filter, setFilterRaw] = useSessionState<ResultFilter>(sk("filter"), "all");
  const [shownCount, setShownCount] = useSessionState(sk("shownCount"), RESULTS_PAGE);
  // Zmiana filtra wraca do pierwszej strony wyników (dawniej efekt na `filter`,
  // który po powrocie do zakładki kasowałby też rozwiniętą listę).
  const setFilter = (f: ResultFilter) => {
    setFilterRaw(f);
    setShownCount(RESULTS_PAGE);
  };
  const [sortMode, setSortMode] = useSessionState<SortMode>(sk("sortMode"), "flagged");

  // Usuwanie
  const [dryRun, setDryRun] = useSessionState(sk("dryRun"), true); // domyślnie podgląd zmian
  const [confirmRemove, setConfirmRemove] = useSessionState(sk("confirmRemove"), false);
  const [confirmThumbnail, setConfirmThumbnail] = useSessionState(
    sk("confirmThumbnail"),
    false,
  );
  const [removing, setRemoving] = useSessionState(sk("removing"), false);
  const [removalResults, setRemovalResults] = useSessionState<
    ImageRemovalResult[] | null
  >(sk("removalResults"), null);
  const [lastRemovalWasDryRun, setLastRemovalWasDryRun] = useSessionState(
    sk("lastRemovalWasDryRun"),
    true,
  );
  const [removalProgress, setRemovalProgress] = useSessionState<{
    done: number;
    total: number;
  } | null>(sk("removalProgress"), null);
  const stopRemovalRef = useSessionRef(sk("stopRemoval"), false);
  /**
   * Oferty, których galerię zmieniliśmy W TEJ SESJI (usunięcie, podmiana),
   * z kopią sprzed PIERWSZEJ zmiany. Tylko te oferty obejmuje „Przywróć" —
   * wcześniej przycisk potrafił objąć wszystkie wczytane oferty i przywrócić
   * im kopie sprzed tygodni.
   */
  const [sessionChanges, setSessionChanges] = useSessionState<
    Map<string, SessionChange>
  >(sk("sessionChanges"), () => new Map());
  const [restorePreview, setRestorePreview] = useSessionState<
    RestoreImagesResult[] | null
  >(sk("restorePreview"), null);
  const [restoreResults, setRestoreResults] = useSessionState<
    RestoreImagesResult[] | null
  >(sk("restoreResults"), null);
  const [restoring, setRestoring] = useSessionState(sk("restoring"), false);
  /** Wiersz podglądu, dla którego właśnie przeliczamy tryb przywracania (audyt M4). */
  const [restoreToggling, setRestoreToggling] = React.useState<string | null>(null);
  /**
   * Oferty, w których W TEJ SESJI podmieniono zdjęcie w OPISIE — z kopią opisu sprzed pierwszej
   * podmiany. Wcześniej okno podmiany obiecywało cofnięcie przyciskiem od GALERII, który opisu
   * nie rusza (audyt 10.11, M17).
   */
  const [descChanges, setDescChanges] = useSessionState<Map<string, DescriptionChange>>(
    sk("descChanges"),
    () => new Map(),
  );
  const [descRestorePreview, setDescRestorePreview] = useSessionState<
    DescriptionApplyResult[] | null
  >(sk("descRestorePreview"), null);
  const [descRestoring, setDescRestoring] = useSessionState(sk("descRestoring"), false);
  const [descRestoreCountText, setDescRestoreCountText] = React.useState("");

  // Wczytanie zdjęć BEZ analizy (darmowe) — do podmiany nie trzeba oceny modelu.
  const [loadingImages, setLoadingImages] = useSessionState(sk("loadingImages"), false);
  const loadAbortRef = useSessionRef<AbortController | null>(sk("loadAbort"), null);

  // Podmiana pojedynczego zdjęcia plikiem z dysku
  const replaceInputRef = React.useRef<HTMLInputElement>(null);
  const [replaceTarget, setReplaceTarget] = React.useState<{
    offerId: string;
    name: string;
    position: number;
    oldUrl: string;
    total: number;
    /** Galeria oferty czy zdjęcie w treści opisu — inny endpoint, inne bramki. */
    kind: "gallery" | "description";
  } | null>(null);
  const [replaceFile, setReplaceFile] = React.useState<File | null>(null);
  const [replacePreview, setReplacePreview] = React.useState<string | null>(null);
  const [replaceNote, setReplaceNote] = React.useState<string | null>(null);
  const [replaceError, setReplaceError] = React.useState<string | null>(null);
  const [replaceBusy, setReplaceBusy] = React.useState(false);
  const [replaceResult, setReplaceResult] = React.useState<ReplaceImageResponse | null>(
    null,
  );
  const [confirmThumbReplace, setConfirmThumbReplace] = React.useState(false);
  /*
   * Etap 3 „Poprawy miniatur” (21.10): przy tle niebiałym propozycja wersji na
   * białym z podglądem przed/po; użytkownik wybiera. Dla miniatury (pozycja 1
   * galerii) domyślnie białe tło — tego wymaga Allegro; dla pozostałych oryginał.
   */
  const whiteChoice = useWhiteBackgroundChoice(replaceFile, {
    preferWhite: replaceTarget?.kind === "gallery" && replaceTarget.position === 1,
    // Ciało żądania na Vercelu: najwyżej 4,5 MB — wersja na białym zmniejszana do 4 MB.
    maxBytes: 4_000_000,
    // Ten sam próg co dla pliku z dysku (sprawdzenie wymiarów niżej).
    minSide: 500,
  });


  // Modal „Wybierz z listy"
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerLoading, setPickerLoading] = React.useState(false);
  const [offers, setOffers] = React.useState<OfferListItem[]>([]);
  const [totalCount, setTotalCount] = React.useState(0);
  const [offset, setOffset] = React.useState(0);
  const [phrase, setPhrase] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("ACTIVE");
  const [picked, setPicked] = React.useState<Set<string>>(new Set());

  const lines = React.useMemo(() => uniqueNonEmptyLines(text), [text]);
  const validIds = React.useMemo(
    () => lines.filter((l) => /^\d+$/.test(l)),
    [lines],
  );
  const invalidCount = lines.length - validIds.length;

  const selectedModel = React.useMemo(
    () =>
      VISION_MODELS.find(
        (m) => m.id === (settings.model ?? defaultModelFor(settings.mode)),
      ) ?? VISION_MODELS[0],
    [settings.model, settings.mode],
  );
  const isInfographicMode = settings.mode === "infographic";
  /**
   * Koszt 1000 zdjęć dla modelu w BIEŻĄCYM trybie. W trybie infografik liczony
   * z rozdzielczości (512 px) i cennika — `lib/image-infographic.ts`; w pełnym
   * rulesecie to stała `costPer1k` z `config/models.ts`.
   */
  const costPer1kFor = React.useCallback(
    (m: (typeof VISION_MODELS)[number]) =>
      isInfographicMode
        ? estimateInfographicUsdPer1k(m.id)
        : // Pełny ruleset wysyła ORYGINAŁY — koszt z rozdzielczości (warstwa modelu),
          // nie ze stałej sprzed modeli 5.x, która go zaniżała (audyt B).
          estimateImageCost({
            modelId: m.id,
            widthPx: FULL_RULESET_ASSUMED_PX,
            heightPx: FULL_RULESET_ASSUMED_PX,
            promptTokens: FULL_RULESET_PROMPT_TOKENS,
            promptCached: true,
            outputTokens: FULL_RULESET_OUTPUT_TOKENS,
          }).totalUsd * 1000,
    [isInfographicMode],
  );
  const costPer1k = costPer1kFor(selectedModel);
  /**
   * Ile zdjęć poleci do modelu: realna liczba, gdy galerie są już wczytane
   * („Wczytaj zdjęcia" albo wcześniejsza analiza), inaczej
   * `ASSUMED_IMAGES_PER_OFFER` na ofertę. Szacunek, nie górna granica.
   */
  const knownImageCounts = React.useMemo(() => {
    const m = new Map<string, number>();
    for (const r of results) if (!r.notChecked && r.imageCount > 0) m.set(r.offerId, r.imageCount);
    return m;
  }, [results]);
  const imagesFor = (ids: string[]) =>
    ids.reduce((sum, id) => sum + (knownImageCounts.get(id) ?? ASSUMED_IMAGES_PER_OFFER), 0);
  const knownFor = (ids: string[]) => ids.filter((id) => knownImageCounts.has(id)).length;
  const estimatedCost = (imagesFor(validIds) * costPer1k) / 1000;

  /**
   * Od ilu ofert analiza wymaga świadomego potwierdzenia kosztu.
   *
   * Poniżej tego progu (kilka ofert = kilkadziesiąt groszy) dialog byłby tylko
   * tarciem przy zwykłym sprawdzeniu jednej oferty. Powyżej — rachunek rośnie
   * liniowo z liczbą ZDJĘĆ, a kredyty Anthropic skończyły się już raz właśnie
   * na masowej analizie puszczonej bez zastanowienia.
   */
  const COST_CONFIRM_MIN_OFFERS = 5;

  /** Oferty czekające na potwierdzenie kosztu (null = dialog zamknięty). */
  const [costConfirm, setCostConfirm] = useSessionState<string[] | null>(
    sk("costConfirm"),
    null,
  );
  const [limitText, setLimitText] = useSessionState(sk("limitText"), "");
  /** Przebieg-ponowienie: wyniki tych ofert PODMIENIAJĄ wiersze, reszta raportu zostaje. */
  const [mergeRun, setMergeRun] = useSessionState(sk("mergeRun"), false);

  /**
   * Jedyne wejście do PŁATNEJ analizy. Obie drogi (przycisk „Analizuj oferty"
   * i „Analizuj wszystkie oferty z konta") przechodzą tędy, więc nie da się
   * ominąć potwierdzenia jedną z nich.
   */
  const requestAnalysis = (ids: string[], merge = false) => {
    if (ids.length === 0) {
      toast.error("Brak prawidłowych ID ofert.");
      return;
    }
    setMergeRun(merge);
    // Dialog kosztu OD `COST_CONFIRM_MIN_OFFERS` ofert (wcześniej `<=` dawało próg o 1 wyższy, audyt 10.11, L19).
    if (ids.length < COST_CONFIRM_MIN_OFFERS) {
      void runAnalysis(ids, merge);
      return;
    }
    setLimitText(String(ids.length));
    setCostConfirm(ids);
  };

  /** Liczba ofert wynikająca z pola „limit" (przycięta do dostępnych). */
  const confirmCount = React.useMemo(() => {
    if (!costConfirm) return 0;
    const parsed = Number.parseInt(limitText, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return costConfirm.length;
    return Math.min(parsed, costConfirm.length);
  }, [costConfirm, limitText]);

  const confirmIds = (costConfirm ?? []).slice(0, confirmCount);
  const confirmImages = imagesFor(confirmIds);
  const confirmKnown = knownFor(confirmIds);
  const confirmCost = (confirmImages * costPer1k) / 1000;

  const startConfirmedAnalysis = () => {
    if (!costConfirm) return;
    const picked = costConfirm.slice(0, confirmCount);
    setCostConfirm(null);
    // ⚠️ NIE nadpisujemy pola ID zawężoną listą. Pierwsza wersja to robiła, żeby
    // licznik nad polem zgadzał się z liczbą przeanalizowanych ofert — kosztem
    // SKASOWANIA reszty numerów. Przy skanie konta (2000 ofert, limit 100)
    // znikało 1900 ID i dokończenie roboty wymagało pobierania konta od nowa,
    // czyli dokładnie odwrotnie niż obiecuje dialog („resztę przeanalizujesz
    // później"). Pole opisane jest „ID ofert do sprawdzenia", więc pełna lista
    // jest w nim na miejscu; analiza obejmuje pierwsze N.
    void runAnalysis(picked, mergeRun);
  };

  const handleClear = () => {
    setText("");
    setResults([]);
    setRemovalResults(null);
    setSelectedImages(new Map());
    setExpanded(new Set());
  };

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

  /**
   * Wklejanie z arkusza: rozbiera kolumnę Excela (tabulatory, nagłówek,
   * separator tysięcy, adresy ofert) na jedno ID w linii. Gdy w schowku nie ma
   * nic, co przypomina ID, nie przeszkadzamy — wklejenie idzie normalnie.
   */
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

  // --- Modal wyboru ofert ---
  const loadOffers = React.useCallback(
    async (newOffset: number) => {
      if (!activeId) return;
      setPickerLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("accountId", activeId);
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(newOffset));
        if (phrase.trim()) params.set("phrase", phrase.trim());
        if (statusFilter !== "ALL") params.set("status", statusFilter);
        const res = await fetch(`/api/allegro/offers?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się pobrać ofert.");
          return;
        }
        const r = data as ListOffersResponse;
        setOffers(r.offers);
        setTotalCount(r.totalCount);
        setOffset(newOffset);
      } catch {
        toast.error("Błąd pobierania ofert.");
      } finally {
        setPickerLoading(false);
      }
    },
    [activeId, phrase, statusFilter],
  );

  const openPicker = () => {
    setPicked(new Set());
    setPickerOpen(true);
    void loadOffers(0);
  };

  const allOnPageSelected =
    offers.length > 0 && offers.every((o) => picked.has(o.id));

  const applyPicked = () => {
    const ids = Array.from(picked);
    setText((prev) => appendIds(prev, ids));
    setPickerOpen(false);
    toast.success(`Dodano ${ids.length} ${plOffers(ids.length)}.`);
  };

  /** Pobiera WSZYSTKIE aktywne ID ofert konta (stronicowanie po 1000). */
  const loadAllActiveIds = async (): Promise<string[]> => {
    if (!activeId) return [];
    const ids: string[] = [];
    let off = 0;
    for (let page = 0; page < 100; page++) {
      const params = new URLSearchParams();
      params.set("accountId", activeId);
      params.set("limit", "1000");
      params.set("offset", String(off));
      params.set("status", "ACTIVE");
      const res = await fetch(`/api/allegro/offers?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Błąd pobierania ofert.");
      const r = data as ListOffersResponse;
      ids.push(...r.offers.map((o) => o.id).filter(Boolean));
      off += r.offers.length;
      if (r.offers.length === 0 || off >= r.totalCount) break;
    }
    return ids;
  };

  const handleAnalyzeWholeAccount = async () => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    try {
      toast.info("Pobieram listę aktywnych ofert z konta…");
      const ids = await loadAllActiveIds();
      if (ids.length === 0) {
        toast.warning("Konto nie ma aktywnych ofert.");
        return;
      }
      setText(ids.join("\n"));
      toast.success(`Wczytano ${ids.length} ${plOffers(ids.length)}.`);
      // NIE startujemy od razu: przy całym koncie użytkownik nie zna liczby
      // ofert, dopóki ich nie pobierzemy, więc koszt musi zobaczyć TERAZ.
      requestAnalysis(ids);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Nie udało się pobrać ofert z konta.",
      );
    }
  };

  // --- Analiza ---
  const runAnalysis = async (idsOverride?: string[], merge = false) => {
    const ids = idsOverride ?? validIds;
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
    setAnalyzing(true);
    if (!merge) {
      setResults([]);
      setRemovalResults(null);
      setSelectedImages(new Map());
      setExpanded(new Set());
      setShownCount(RESULTS_PAGE);
    }
    setProgress({ done: 0, total: ids.length });
    setStats({ analyzed: 0, cached: 0, failed: 0 });
    const mode: AnalysisMode = settings.mode ?? "full";
    setRunMode(mode);
    // Tryb infografik ma pokazać wyłącznie oferty z infografikami — reszta
    // jest dostępna jednym przełączeniem filtra.
    if (mode === "infographic" && !merge) setFilter("violations");

    let analyzedTotal = 0;
    let cachedTotal = 0;
    let failedTotal = 0;
    let done = 0;
    let cursor = 0;
    let parallel = Math.min(ANALYSIS_PARALLEL_START, ids.length);
    let calm = 0;
    let fatal: string | null = null;
    let slowedDown = false;

    /*
     * Wyniki zbieramy w buforze i wypuszczamy na ekran co RESULTS_FLUSH_MS.
     * Wcześniej KAŻDA oferta kopiowała całą listę wyników i przerysowywała
     * wszystkie wiersze — przy tysiącach ofert sama przeglądarka zwalniała
     * z każdą kolejną.
     */
    let buffer: OfferAnalysisResult[] = [];
    const flush = () => {
      const batch = buffer;
      buffer = [];
      setStats({ analyzed: analyzedTotal, cached: cachedTotal, failed: failedTotal });
      setProgress({ done, total: ids.length });
      if (batch.length === 0) return;
      if (merge) {
        // Ponowienie: nowy wynik zastępuje wiersz tej samej oferty w raporcie.
        const byId = new Map(batch.map((r) => [r.offerId, r]));
        setResults((prev) => {
          const seen = new Set<string>();
          const next = prev.map((r) => {
            const fresh = byId.get(r.offerId);
            if (!fresh) return r;
            seen.add(r.offerId);
            return fresh;
          });
          return next.concat(batch.filter((r) => !seen.has(r.offerId)));
        });
      } else {
        setResults((prev) => prev.concat(batch));
      }
      /*
       * 🔴 Zaznaczamy WYŁĄCZNIE potwierdzone naruszenia. Zdjęcia niepewne
       * (UNCERTAIN) i te bez oceny trafiają na listę do obejrzenia, ale
       * NIGDY nie są zaznaczone do usunięcia — usunięcie zdjęcia z oferty
       * to zmiana na żywej ofercie, a niepewność nie jest podstawą.
       */
      setSelectedImages((prev) => {
        let next: Map<string, Set<string>> | null = null;
        for (const offer of batch) {
          const violating = selectableViolations(offer);
          if (violating.length) {
            next = next ?? new Map(prev);
            next.set(offer.offerId, new Set(violating));
          }
        }
        return next ?? prev;
      });
    };

    /** Oferta, której nie udało się sprawdzić — widoczna przy każdym filtrze. */
    const notChecked = (offerId: string, error: string): OfferAnalysisResult => ({
      offerId,
      name: "",
      imageCount: 0,
      violationCount: 0,
      uncertainCount: 0,
      failedCount: 0,
      maxConfidence: 0,
      images: [],
      catalogOnly: false,
      notChecked: true,
      error,
    });

    const worker = async (slot: number): Promise<void> => {
      while (!controller.signal.aborted && !fatal && cursor < ids.length) {
        // Po 429 część „pracowników" odpoczywa, dopóki równoległość nie wróci.
        if (slot >= parallel) {
          await sleepMs(500);
          continue;
        }
        const offerId = ids[cursor++];
        try {
          const res = await fetch("/api/cleanup/analyze", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountId: activeId, offerIds: [offerId], settings }),
            signal: controller.signal,
          });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data) {
            if (res.status >= 400 && res.status < 500 && data?.error) {
              // Odmowa serwera (np. brak konta, zły model) dotyczy CAŁEGO
              // przebiegu — powtarzanie jej 10 tys. razy nic nie da.
              fatal = data.error as string;
            } else {
              // Awaria jednego wywołania (limit czasu funkcji, sieć) — oferta
              // zostaje NIESPRAWDZONA i widoczna, przebieg idzie dalej.
              buffer.push(
                notChecked(
                  offerId,
                  `Serwer nie odpowiedział poprawnie (HTTP ${res.status}) — oferta nie została sprawdzona. Ponów ją osobno.`,
                ),
              );
            }
          } else {
            const r = data as AnalyzeImagesResponse;
            analyzedTotal += r.analyzedImages;
            cachedTotal += r.cachedImages;
            failedTotal += r.failedImages ?? 0;
            buffer.push(...r.results);
            if ((r.rateLimited ?? 0) > 0) {
              parallel = Math.max(ANALYSIS_PARALLEL_MIN, Math.floor(parallel * 0.6));
              calm = 0;
              slowedDown = true;
            } else if (++calm >= ANALYSIS_CALM_TO_GROW && parallel < ANALYSIS_PARALLEL_MAX) {
              parallel++;
              calm = 0;
            }
          }
        } catch (err) {
          if ((err as Error)?.name === "AbortError") return;
          buffer.push(
            notChecked(offerId, "Błąd połączenia — oferta nie została sprawdzona. Ponów ją osobno."),
          );
        }
        done++;
      }
    };

    const timer = setInterval(flush, RESULTS_FLUSH_MS);
    try {
      await Promise.all(
        Array.from({ length: ANALYSIS_PARALLEL_MAX }, (_, slot) => worker(slot)),
      );
    } finally {
      clearInterval(timer);
      // Sprzątamy WYŁĄCZNIE po własnym przebiegu. Po „Przerwij” i szybkim starcie
      // następnego `abortRef` wskazuje już nowy przebieg — wyzerowanie go tutaj
      // odbierało mu działające „Przerwij” i odblokowywało „Analizuj” w trakcie
      // (drugi płatny przebieg równolegle; audyt 10.11, M22).
      if (abortRef.current === controller) {
        flush();
        setAnalyzing(false);
        abortRef.current = null;
      }
    }

    if (fatal) {
      toast.error(fatal);
    } else if (controller.signal.aborted) {
      toast.warning("Analiza przerwana.");
    } else if (slowedDown) {
      toast.info(
        "Anthropic ograniczał liczbę zapytań (limit konta API) — analiza sama zwolniła, wyniki są kompletne.",
      );
    }
  };

  const abortAnalysis = () => {
    abortRef.current?.abort();
    setAnalyzing(false);
  };

  // --- Wczytanie zdjęć bez analizy (darmowe) ---
  /** Zamienia surowe zdjęcia oferty na wiersz wyniku — bez żadnej oceny. */
  const toUnanalyzedResult = (o: OfferImagesInfo): OfferAnalysisResult => {
    const urls = o.usesCatalogImages ? o.catalogImages : o.images;
    return {
      offerId: o.offerId,
      name: o.name,
      status: o.status,
      thumbnail: urls[0],
      imageCount: urls.length,
      violationCount: 0,
      uncertainCount: 0,
      failedCount: 0,
      maxConfidence: 0,
      images: urls.map((url, i) => ({
        url,
        position: i + 1,
        isThumbnail: i === 0,
        verdict: "CLEAN" as const,
        reason: "Wczytane bez analizy — model nie oceniał tego zdjęcia.",
        confidence: 0,
        notAnalyzed: true,
      })),
      catalogOnly: o.usesCatalogImages,
      // Gdy oferta ma własne zdjęcia, katalogowe pokazujemy OSOBNO (tylko do
      // wglądu) — inaczej nie da się wyjaśnić, skąd w ofercie na Allegro bierze
      // się zdjęcie, którego nie widać na naszej liście.
      catalogImages: o.usesCatalogImages ? undefined : o.catalogImages,
      descriptionImages: o.descriptionImages,
      error: o.usesCatalogImages
        ? "Zdjęcia z katalogu — brak możliwości edycji."
        : urls.length === 0
          ? "Oferta nie ma zdjęć."
          : undefined,
    };
  };

  /**
   * Pobiera galerie wskazanych ofert BEZ udziału modelu. Do podmiany zdjęcia
   * ocena nie jest potrzebna, więc nie ma po co płacić za analizę.
   */
  const loadImagesOnly = async () => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (validIds.length === 0) {
      toast.error("Brak prawidłowych ID ofert (każde ID to same cyfry, jedno w linii).");
      return;
    }

    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoadingImages(true);
    setResults([]);
    setRemovalResults(null);
    setSelectedImages(new Map());
    setExpanded(new Set());
    setStats({ analyzed: 0, cached: 0, failed: 0 });
    setProgress({ done: 0, total: validIds.length });

    /** Oferta, której galerii nie wczytano — widoczna na liście, z powodem. */
    const notLoaded = (offerId: string, error: string): OfferAnalysisResult => ({
      offerId,
      name: "",
      imageCount: 0,
      violationCount: 0,
      uncertainCount: 0,
      failedCount: 0,
      maxConfidence: 0,
      images: [],
      catalogOnly: false,
      notChecked: true,
      error,
    });

    const CHUNK = 20;
    let problems = 0;
    let stopped = false;
    try {
      for (let i = 0; i < validIds.length; i += CHUNK) {
        if (controller.signal.aborted) {
          stopped = true;
          break;
        }
        const chunk = validIds.slice(i, i + CHUNK);
        let rows: OfferAnalysisResult[];
        try {
          const res = await fetch("/api/cleanup/images", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountId: activeId, offerIds: chunk }),
            signal: controller.signal,
          });
          const data = await res.json().catch(() => null);
          if (res.status >= 400 && res.status < 500 && data?.error) {
            // Odmowa całego żądania (konto, dane) — kolejne paczki dostałyby to samo.
            toast.error(data.error);
            break;
          }
          if (!res.ok || !data) {
            // Awaria jednej paczki (np. limit czasu) nie przerywa wczytywania reszty.
            rows = chunk.map((id) => notLoaded(id, `Nie udało się wczytać zdjęć (HTTP ${res.status}) — ponów tę ofertę.`));
          } else {
            const r = data as OfferImagesResponse;
            rows = [
              ...r.offers.map(toUnanalyzedResult),
              // Oferty z błędem NIE znikają z listy — wcześniej było o nich tylko „N ofert" w komunikacie.
              ...r.errors.map((e) => notLoaded(e.offerId, e.message)),
            ];
          }
        } catch (err) {
          if ((err as Error)?.name === "AbortError") {
            stopped = true;
            break;
          }
          rows = chunk.map((id) => notLoaded(id, "Błąd połączenia — ponów tę ofertę."));
        }
        problems += rows.filter((r) => r.notChecked).length;
        setResults((prev) => [...prev, ...rows]);
        // Galerie rozwijamy od razu — po to je wczytujemy.
        setExpanded((prev) => {
          const next = new Set(prev);
          for (const row of rows) if (!row.notChecked) next.add(row.offerId);
          return next;
        });
        setProgress({ done: Math.min(i + CHUNK, validIds.length), total: validIds.length });
      }
      if (stopped) toast.warning("Wczytywanie przerwane.");
      else if (problems > 0) {
        toast.warning(`Nie udało się wczytać ${problems} ofert — są na liście z powodem.`);
      }
    } finally {
      setLoadingImages(false);
      loadAbortRef.current = null;
    }
  };

  // --- Podmiana zdjęcia ---
  const startReplace = (
    offer: OfferAnalysisResult,
    position: number,
    oldUrl: string,
    kind: "gallery" | "description" = "gallery",
  ) => {
    if (kind === "gallery" && offer.catalogOnly) {
      toast.error("Zdjęcia z katalogu produktów — Allegro nie pozwala ich podmienić z poziomu oferty.");
      return;
    }
    setReplaceTarget({
      offerId: offer.offerId,
      name: offer.name,
      position,
      oldUrl,
      kind,
      total:
        kind === "description"
          ? (offer.descriptionImages?.length ?? 0)
          : offer.images.filter((im) => !im.removedFromOffer).length,
    });
    setReplaceFile(null);
    setReplacePreview(null);
    setReplaceNote(null);
    setReplaceError(null);
    setReplaceResult(null);
    setConfirmThumbReplace(false);
    replaceInputRef.current?.click();
  };

  /**
   * Sprawdza plik JESZCZE PRZED wysyłką: format i wymiary. Limity są
   * z zasad Allegro dla galerii: dłuższy bok min. 500 px, maks. 2560×2560
   * (większe Allegro przeskaluje), maks. 26 Mpx.
   */
  const handleReplaceFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      setReplaceFile(null);
      setReplaceError(
        `Allegro przyjmuje tylko JPEG, PNG i WEBP — wybrany plik to „${file.type || "nieznany typ"}".`,
      );
      return;
    }

    const proceed = (picked: File, shrunkFrom?: number) => {
    const url = URL.createObjectURL(picked);
    const probe = new window.Image();
    probe.onload = () => {
      const longer = Math.max(probe.width, probe.height);
      const megapixels = (probe.width * probe.height) / 1_000_000;
      if (longer < 500) {
        URL.revokeObjectURL(url);
        setReplaceFile(null);
        setReplacePreview(null);
        setReplaceError(
          `Za małe zdjęcie: ${probe.width}×${probe.height} px. Allegro wymaga min. 500 px na dłuższym boku.`,
        );
        return;
      }
      if (megapixels > 26) {
        URL.revokeObjectURL(url);
        setReplaceFile(null);
        setReplacePreview(null);
        setReplaceError(
          `Za duża rozdzielczość: ${megapixels.toFixed(1)} Mpx (limit Allegro to 26 Mpx).`,
        );
        return;
      }
      setReplaceError(null);
      setReplaceFile(picked);
      setReplacePreview(url);
      setReplaceNote(
        `${probe.width}×${probe.height} px · ${(picked.size / 1024).toFixed(0)} kB` +
          (longer > 2560 ? " · Allegro przeskaluje do 2560 px" : "") +
          (shrunkFrom
            ? ` · zmniejszono z ${(shrunkFrom / 1_000_000).toFixed(1)} MB, żeby zmieścić się w limicie wysyłki`
            : ""),
      );
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      setReplaceFile(null);
      setReplacePreview(null);
      setReplaceError("Nie udało się odczytać tego pliku jako obrazu.");
    };
    probe.src = url;
    };

    // Plik ponad limit wysyłki (4 MB): zmniejszamy go przed wysłaniem, jak w 08 i 09. Wcześniej
    // serwer „pozwalał” na 20 MB, a platforma i tak ucinała żądanie powyżej 4,5 MB (audyt L21).
    if (file.size > UPLOAD_MAX_BYTES) {
      setReplaceError(null);
      setReplaceNote("Zmniejszam plik do limitu wysyłki…");
      void prepareUploadBlob(file, file.name).then(
        (blob) =>
          proceed(
            new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.jpg`, { type: blob.type || "image/jpeg" }),
            file.size,
          ),
        (err) => {
          setReplaceFile(null);
          setReplacePreview(null);
          setReplaceNote(null);
          setReplaceError(
            err instanceof Error
              ? err.message
              : `Plik waży ${(file.size / 1_000_000).toFixed(1)} MB i nie udało się go zmniejszyć — limit wysyłki to ${UPLOAD_MAX_BYTES / 1_000_000} MB.`,
          );
        },
      );
      return;
    }
    proceed(file);
  };

  const closeReplace = () => {
    if (replacePreview) URL.revokeObjectURL(replacePreview);
    setReplaceTarget(null);
    setReplaceFile(null);
    setReplacePreview(null);
    setReplaceNote(null);
    setReplaceError(null);
    setReplaceResult(null);
  };

  const runReplace = async () => {
    const target = replaceTarget;
    const fileToSend = whiteChoice.chosenFile;
    if (!target || !replaceFile || !fileToSend || !activeId) return;
    if (fileToSend.size > UPLOAD_MAX_BYTES) {
      // Np. wersja z białym tłem wyszła cięższa niż oryginał — platforma ucięłaby takie żądanie.
      setReplaceError(
        `Plik do wysłania waży ${(fileToSend.size / 1_000_000).toFixed(1)} MB — limit wysyłki to ${UPLOAD_MAX_BYTES / 1_000_000} MB. Wybierz mniejsze zdjęcie albo drugą wersję pliku.`,
      );
      return;
    }

    setReplaceBusy(true);
    setReplaceResult(null);
    try {
      const isDescription = target.kind === "description";
      const form = new FormData();
      form.set("accountId", activeId);
      form.set("offerId", target.offerId);
      form.set("dryRun", dryRun ? "true" : "false");
      form.set("image", fileToSend);
      if (isDescription) {
        form.set("index", String(target.position));
        // Serwer odmówi, gdy pod tą pozycją w opisie stoi dziś inne zdjęcie.
        form.set("expectedUrl", target.oldUrl);
      } else {
        form.set("position", String(target.position));
        // Serwer odmówi, gdy pod tą pozycją stoi dziś inne zdjęcie — np. po
        // usunięciu wcześniejszego zdjęcia numeracja w Allegro się przesunęła.
        form.set("expectedUrl", target.oldUrl);
        form.set(
          "allowThumbnailReplacement",
          confirmThumbReplace ? "true" : "false",
        );
      }

      const res = await fetch(
        isDescription
          ? "/api/descriptions/replace-image"
          : "/api/cleanup/replace",
        { method: "POST", body: form },
      );
      const data = await res.json().catch(() => null);
      if (!data) {
        // Odpowiedź nieczytelna (np. limit czasu bramy) — zapis MÓGŁ się wykonać.
        toast.error(
          dryRun
            ? `Serwer nie odpowiedział poprawnie (HTTP ${res.status}).`
            : `Serwer nie odpowiedział poprawnie (HTTP ${res.status}). ${UNKNOWN_STATE_NOTE}`,
          { duration: 12000 },
        );
        return;
      }
      if (!res.ok && !data?.status) {
        toast.error(data?.error || "Podmiana nie powiodła się.");
        return;
      }
      const r = data as ReplaceImageResponse;
      setReplaceResult(r);

      if (r.status === "ok" && r.newUrl && target.kind === "description") {
        if (typeof r.backupTimestamp === "number") {
          rememberDescriptionChange(target.offerId, target.name, r.backupTimestamp);
        }
        // Zdjęcie w opisie — podmieniamy adres w osobnej liście.
        const newUrl = r.newUrl;
        setResults((prev) =>
          prev.map((row) =>
            row.offerId !== target.offerId
              ? row
              : {
                  ...row,
                  descriptionImages: (row.descriptionImages ?? []).map((u, i) =>
                    i === target.position - 1 ? newUrl : u,
                  ),
                },
          ),
        );
        toast.success(`Podmieniono zdjęcie nr ${target.position} w opisie.`);
      } else if (r.status === "ok" && r.newUrl) {
        if (typeof r.backupTimestamp === "number") {
          rememberChange(target.offerId, target.name, r.backupTimestamp);
        }
        // Pokaż nowe zdjęcie od razu w siatce — bez tego trzeba by wczytywać ponownie.
        const newUrl = r.newUrl;
        // Siatka ZAWSZE z galerii zwróconej przez serwer (odczyt po zapisie, gdy Allegro
        // ułożyło ją po swojemu; inaczej lista wysłana) — przy zmienionych adresach
        // kolejna podmiana dostawała `stale_position`.
        const actual = r.images && r.images.length > 0 ? r.images : null;
        const oldFile = imageId(target.oldUrl) ?? target.oldUrl;
        const leftByAllegro = new Set(
          (actual ?? []).filter((u, i) => i !== target.position - 1 && (imageId(u) ?? u) === oldFile),
        );
        setResults((prev) =>
          prev.map((row) =>
            row.offerId !== target.offerId
              ? row
              : actual
                ? { ...rebuildOfferImages(row, actual, leftByAllegro), thumbnail: actual[0] }
                : {
                  ...row,
                  thumbnail: target.position === 1 ? newUrl : row.thumbnail,
                  images: row.images.map((im) =>
                    im.position === target.position
                      ? {
                          ...im,
                          url: newUrl,
                          verdict: "CLEAN" as const,
                          reason: "Zdjęcie podmienione — model go nie oceniał.",
                          confidence: 0,
                          notAnalyzed: true,
                          error: undefined,
                        }
                      : im,
                  ),
                },
          ),
        );
        // Z zaznaczenia usuwamy TYLKO podmieniony adres. Wcześniej leciała cała
        // oferta, co kasowało ptaszki postawione przy innych zdjęciach —
        // a przy pracy „to podmień, tamto wyrzuć" właśnie o nie chodzi.
        setSelectedImages((prev) => {
          const set = prev.get(target.offerId);
          if (!set?.has(target.oldUrl)) return prev;
          const next = new Map(prev);
          const updated = new Set(set);
          updated.delete(target.oldUrl);
          if (updated.size === 0) next.delete(target.offerId);
          else next.set(target.offerId, updated);
          return next;
        });
        if (r.warning) toast.warning(`Podmieniono zdjęcie nr ${target.position}. ${r.warning}`, { duration: 12000 });
        else toast.success(`Podmieniono zdjęcie nr ${target.position}.`);
      } else if (r.status === "pending") {
        // Zapis przyjęty, ale odczyt po nim go nie potwierdził — siatki NIE
        // zmieniamy (nie wiemy, co jest w ofercie), mówimy to wprost.
        // Zmiana MOGŁA wejść, więc kopia sprzed podmiany musi dać się przywrócić (audyt M18).
        const canUndo = typeof r.backupTimestamp === "number";
        if (canUndo && target.kind === "description") {
          rememberDescriptionChange(target.offerId, target.name, r.backupTimestamp!);
        } else if (canUndo) {
          rememberChange(target.offerId, target.name, r.backupTimestamp!);
        }
        toast.warning(
          (r.message || "Allegro przyjęło zapis, ale odczyt go nie potwierdził — sprawdź ofertę.") +
            (canUndo
              ? ` Kopia sprzed podmiany jest zapisana — w razie potrzeby użyj „${target.kind === "description" ? "Przywróć poprzednie opisy" : "Przywróć poprzednie zdjęcia"}”.`
              : ""),
          { duration: 12000 },
        );
      } else if (r.status === "dry-run") {
        toast.success("Tryb próbny — nic nie zostało wysłane do Allegro.");
      } else {
        toast.warning(r.message || "Oferta pominięta.");
      }
    } catch {
      toast.error("Błąd połączenia przy podmianie zdjęcia.");
    } finally {
      setReplaceBusy(false);
    }
  };

  // --- Selekcja zdjęć ---
  const toggleImage = (offerId: string, url: string) =>
    setSelectedImages((prev) => {
      const next = new Map(prev);
      const set = new Set(next.get(offerId) ?? []);
      if (set.has(url)) set.delete(url);
      else set.add(url);
      if (set.size === 0) next.delete(offerId);
      else next.set(offerId, set);
      return next;
    });

  const clearSelection = () => setSelectedImages(new Map());

  /**
   * „Zaznacz wszystkie” — każde POTWIERDZONE naruszenie we wszystkich wynikach (ta sama
   * reguła co automatyczne zaznaczenie po analizie: bez niepewnych, bez zdjęć bez oceny,
   * bez zdjęć z karty produktu i już usuniętych). Ręczne odznaczenia zastępuje.
   */
  const selectAllViolations = () => {
    const next = new Map<string, Set<string>>();
    for (const offer of results) {
      if (offer.excluded) continue;
      const violating = selectableViolations(offer);
      if (violating.length > 0) next.set(offer.offerId, new Set(violating));
    }
    setSelectedImages(next);
  };

  const toggleExpanded = (offerId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) next.delete(offerId);
      else next.add(offerId);
      return next;
    });

  // --- Podsumowania ---
  const totalSelected = React.useMemo(
    () => Array.from(selectedImages.values()).reduce((s, v) => s + v.size, 0),
    [selectedImages],
  );
  const offersWithSelection = selectedImages.size;
  /** Ile zdjęć zaznaczy „Zaznacz wszystkie” (potwierdzone naruszenia) i czy wszystkie już są zaznaczone. */
  const { selectableTotal, allViolationsSelected } = React.useMemo(() => {
    let total = 0;
    let all = true;
    for (const o of results) {
      if (o.excluded) continue;
      const urls = selectableViolations(o);
      total += urls.length;
      const sel = selectedImages.get(o.offerId);
      if (all && urls.some((u) => !sel?.has(u))) all = false;
    }
    return { selectableTotal: total, allViolationsSelected: all };
  }, [results, selectedImages]);

  // Potwierdzenie wpisaniem liczby ofert od `TYPE_CONFIRM_FROM` (audyt 10.11, M15). Tryb próbny — bez.
  const [removeCountText, setRemoveCountText] = React.useState("");
  const [restoreCountText, setRestoreCountText] = React.useState("");
  const removeNeedsCount = !dryRun && offersWithSelection >= TYPE_CONFIRM_FROM;
  const removeCountOk = !removeNeedsCount || removeCountText.trim() === String(offersWithSelection);
  const restoreReadyCount = (restorePreview ?? []).filter((r) => r.status === "dry-run").length;
  const restoreNeedsCount = restoreReadyCount >= TYPE_CONFIRM_FROM;
  const restoreCountOk = !restoreNeedsCount || restoreCountText.trim() === String(restoreReadyCount);

  const dirtyOffers = results.filter((r) => r.violationCount > 0).length;
  const notCheckedOffers = results.filter((r) => r.notChecked).length;
  const excludedOffers = results.filter((r) => r.excluded).length;
  const checkedOffers = results.length - notCheckedOffers - excludedOffers;
  const totalDirtyImages = results.reduce((s, r) => s + r.violationCount, 0);
  const totalUncertainImages = results.reduce((s, r) => s + r.uncertainCount, 0);
  const totalUnratedImages = results.reduce((s, r) => s + r.failedCount, 0);
  /** Oferty niesprawdzone albo ze zdjęciami bez oceny — kandydaci do ponowienia (cache nie płaci drugi raz). */
  const retryAnalysisIds = results
    .filter((r) => !r.excluded && (r.notChecked || r.failedCount > 0))
    .map((r) => r.offerId);

  /**
   * Oferty, w których zaznaczenie obejmuje miniaturę. Zgoda w dialogu idzie
   * do serwera PER OFERTA — wyłącznie dla tych ofert, a nie zbiorczo.
   */
  const thumbnailOffers = React.useMemo(() => {
    const out: { offerId: string; name: string }[] = [];
    for (const offer of results) {
      const sel = selectedImages.get(offer.offerId);
      if (!sel) continue;
      const thumb = offer.images.find((i) => i.isThumbnail && !i.removedFromOffer);
      if (thumb && sel.has(thumb.url)) {
        out.push({ offerId: offer.offerId, name: offer.name });
      }
    }
    return out;
  }, [results, selectedImages]);
  const selectionTouchesThumbnail = thumbnailOffers.length > 0;

  /** Oferty z infografikami poza zasięgiem analizy (karta produktu, opis). */
  const offersWithUncheckedSources = results.filter(
    (r) =>
      !r.catalogOnly &&
      ((r.catalogImages?.length ?? 0) > 0 ||
        (r.descriptionImages?.length ?? 0) > 0),
  ).length;

  const restoreCandidates = React.useMemo(
    () =>
      Array.from(sessionChanges.entries())
        .filter(([, v]) => v.accountId === activeId)
        .map(([offerId, v]) => ({ offerId, ...v })),
    [sessionChanges, activeId],
  );

  const descRestoreCandidates = React.useMemo(
    () =>
      Array.from(descChanges.entries())
        .filter(([, v]) => v.accountId === activeId)
        .map(([offerId, v]) => ({ offerId, ...v })),
    [descChanges, activeId],
  );
  const descRestoreReadyCount = (descRestorePreview ?? []).filter((r) => r.status === "dry-run").length;
  const descRestoreNeedsCount = descRestoreReadyCount >= TYPE_CONFIRM_FROM;
  const descRestoreCountOk =
    !descRestoreNeedsCount || descRestoreCountText.trim() === String(descRestoreReadyCount);

  const visibleResults = React.useMemo(() => {
    const filtered = results.filter((r) => {
      /*
       * 🔴 Oferty NIESPRAWDZONE i zdjęcia bez oceny widać przy KAŻDYM filtrze.
       * Filtr „tylko naruszenia" chowałby je, a pusta lista wyglądałaby jak
       * „brak naruszeń" — awaria udawałaby wynik (zasada domu nr 1).
       */
      if (r.notChecked || r.failedCount > 0 || r.excluded) return true;
      if (filter === "violations") return r.violationCount > 0;
      if (filter === "uncertain") return r.uncertainCount > 0;
      return true;
    });
    return [...filtered].sort((a, b) =>
      sortMode === "confidence"
        ? b.maxConfidence - a.maxConfidence
        : b.violationCount - a.violationCount,
    );
  }, [results, filter, sortMode]);

  // --- Usuwanie ---
  const requestRemoval = () => {
    if (totalSelected === 0) {
      toast.error("Nie zaznaczono żadnych zdjęć do usunięcia.");
      return;
    }
    setConfirmThumbnail(false);
    setRemoveCountText("");
    setConfirmRemove(true);
  };

  /** Zapamiętuje zmianę galerii — tylko PIERWSZA kopia oferty w sesji się liczy. */
  const rememberChange = (offerId: string, name: string, backupTimestamp: number) => {
    if (!activeId) return;
    const accountId = activeId;
    setSessionChanges((prev) => {
      if (prev.has(offerId)) return prev;
      const next = new Map(prev);
      next.set(offerId, { accountId, name, backupTimestamp });
      return next;
    });
  };

  /** Zapamiętuje podmianę w OPISIE — tylko PIERWSZA kopia oferty w sesji się liczy (audyt M17). */
  const rememberDescriptionChange = (offerId: string, name: string, backupTimestamp: number) => {
    if (!activeId) return;
    const accountId = activeId;
    const images = results.find((row) => row.offerId === offerId)?.descriptionImages ?? [];
    setDescChanges((prev) => {
      if (prev.has(offerId)) return prev;
      const next = new Map(prev);
      next.set(offerId, { accountId, name, backupTimestamp, images: [...images] });
      return next;
    });
  };

  /**
   * Nanosi na widok wynik REALNEGO usunięcia (nie trybu próbnego).
   * Zmieniamy widok wyłącznie tam, gdzie Allegro POTWIERDZIŁO stan odczytem.
   */
  const applyRemovalResults = (batch: ImageRemovalResult[]) => {
    const confirmed = new Map<string, ImageRemovalResult>();
    const dropFromSelection = new Map<string, Set<string>>();
    for (const r of batch) {
      // Siatka ZAWSZE z galerii odczytanej po zapisie, gdy ją mamy — także przy
      // „niepotwierdzone", bo wtedy widać zdjęcie, które Allegro przywróciło.
      if ((r.status === "ok" || r.status === "pending") && (r.actualImages ?? (r.status === "ok" ? r.keptUrls : undefined))) {
        confirmed.set(r.offerId, r);
      }
      const drop = [
        ...(r.removedUrls ?? []),
        ...(r.notFound ?? []),
        // Zaznaczone zdjęcie, które Allegro przywraca, nie zostaje zaznaczone —
        // kolejne „Usuń" niczego by nie zmieniło.
        ...(r.retryUseless ? (r.stillPresent ?? []) : []),
        // Zdjęcia z karty produktu serwer pominął — zostawione w zaznaczeniu
        // wracałyby przy każdym kolejnym „Usuń”.
        ...(r.catalogLocked ?? []),
      ];
      if (drop.length > 0) dropFromSelection.set(r.offerId, new Set(drop));
      if (typeof r.backupTimestamp === "number") {
        const name = results.find((o) => o.offerId === r.offerId)?.name ?? "";
        rememberChange(r.offerId, name, r.backupTimestamp);
      }
    }
    if (confirmed.size > 0) {
      setResults((prev) =>
        prev.map((offer) => {
          const r = confirmed.get(offer.offerId);
          if (!r) return offer;
          const actual = r.actualImages ?? r.keptUrls;
          if (!actual) return offer;
          const sent = new Set((r.keptUrls ?? []).map((u) => imageId(u) ?? u));
          // Oznaczamy tylko tam, gdzie wiemy, co się stało (sukces albo zdjęcie przywracane przez Allegro).
          const left =
            r.status === "ok" || r.retryUseless
              ? new Set(actual.filter((u) => !sent.has(imageId(u) ?? u)))
              : undefined;
          return rebuildOfferImages(offer, actual, left);
        }),
      );
    }
    if (dropFromSelection.size > 0) {
      setSelectedImages((prev) => {
        const next = new Map(prev);
        for (const [offerId, drop] of dropFromSelection) {
          const set = next.get(offerId);
          if (!set) continue;
          const updated = new Set([...set].filter((u) => !drop.has(u)));
          if (updated.size === 0) next.delete(offerId);
          else next.set(offerId, updated);
        }
        return next;
      });
    }
  };

  const runRemoval = async () => {
    if (!activeId) return;
    setConfirmRemove(false);
    setRemoving(true);
    setRemovalResults(null);
    stopRemovalRef.current = false;

    const accountId = activeId;
    const wasDryRun = dryRun;
    setLastRemovalWasDryRun(wasDryRun);
    const thumbIds = new Set(thumbnailOffers.map((o) => o.offerId));
    const targets = Array.from(selectedImages.entries()).map(
      ([offerId, urls]) => ({
        offerId,
        removeUrls: Array.from(urls),
        // Zgoda na miniaturę tylko dla ofert, które dialog wymienił z nazwy.
        allowThumbnailRemoval: confirmThumbnail && thumbIds.has(offerId),
      }),
    );

    /*
     * Paczki po REMOVAL_BATCH ofert. Wcześniej WSZYSTKIE oferty szły jednym
     * żądaniem: przy przekroczeniu limitu funkcji raport ginął w całości, choć
     * w części ofert zdjęcia już zniknęły.
     */
    const all: ImageRemovalResult[] = [];
    setRemovalProgress({ done: 0, total: targets.length });
    const batches: (typeof targets)[] = [];
    for (let i = 0; i < targets.length; i += REMOVAL_BATCH) {
      batches.push(targets.slice(i, i + REMOVAL_BATCH));
    }
    let doneOffers = 0;
    try {
      /*
       * REMOVAL_PARALLEL paczek naraz (wcześniej jedna po drugiej). Każda paczka
       * to osobne żądanie z własnym raportem — awaria jednej nie rusza innych,
       * a „Przerwij" zatrzymuje paczki jeszcze niewysłane.
       */
      await runWithConcurrency(batches, REMOVAL_PARALLEL, async (batch) => {
        if (stopRemovalRef.current) {
          all.push(
            ...batch.map((t) => ({
              offerId: t.offerId,
              status: "skipped" as const,
              removed: 0,
              message: "Nie podjęto próby — przebieg przerwany.",
            })),
          );
          return;
        }

        let batchResults: ImageRemovalResult[];
        try {
          const res = await fetch("/api/cleanup/remove", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              accountId,
              targets: batch,
              dryRun: wasDryRun,
              allowThumbnailRemoval: false,
            }),
          });
          const data = (await res.json().catch(() => null)) as
            | (RemoveImagesResponse & { error?: string })
            | null;
          if (res.ok && data && Array.isArray(data.results)) {
            batchResults = data.results;
          } else {
            const unknown = !wasDryRun && (!data || res.status >= 500);
            batchResults = batch.map((t) => ({
              offerId: t.offerId,
              status: "error" as const,
              removed: 0,
              message:
                (data?.error ?? `Serwer odpowiedział błędem (HTTP ${res.status}).`) +
                (unknown ? ` ${UNKNOWN_STATE_NOTE}` : ""),
            }));
          }
        } catch {
          batchResults = batch.map((t) => ({
            offerId: t.offerId,
            status: "error" as const,
            removed: 0,
            message: wasDryRun
              ? "Błąd połączenia."
              : `Brak odpowiedzi serwera. ${UNKNOWN_STATE_NOTE}`,
          }));
        }

        all.push(...batchResults);
        if (!wasDryRun) applyRemovalResults(batchResults);
        setRemovalResults([...all]);
        doneOffers += batch.length;
        setRemovalProgress({ done: doneOffers, total: targets.length });
      });
      setRemovalResults([...all]);

      const ok = all.filter((x) => x.status === "ok").length;
      const pending = all.filter((x) => x.status === "pending").length;
      const skipped = all.filter((x) => x.status === "skipped").length;
      const errors = all.filter((x) => x.status === "error").length;

      if (wasDryRun) {
        toast.success("Podgląd zmian gotowy — nic nie zostało wysłane do Allegro.");
      } else if (pending > 0) {
        // Niepotwierdzone NIGDY nie wchodzi do komunikatu o sukcesie — to
        // dokładnie ten przypadek, w którym aplikacja meldowała usunięcie
        // zdjęć, które w Allegro zostawały.
        toast.warning(
          `Potwierdzone: ${ok}. NIEPOTWIERDZONE: ${pending} — te zdjęcia mogą nadal być w ofercie.` +
            (skipped > 0 || errors > 0
              ? ` Pominięte: ${skipped}, błędy: ${errors}.`
              : ""),
        );
      } else if (errors === 0 && skipped === 0) {
        toast.success(
          `Usunięto zdjęcia w ${ok} ${plOffersLoc(ok)} — potwierdzone odczytem z Allegro.`,
        );
      } else {
        toast.warning(
          `Zakończono: OK ${ok}, pominięte ${skipped}, błędy ${errors}.`,
        );
      }
    } finally {
      setRemoving(false);
      setRemovalProgress(null);
    }
  };

  const retryFailed = async () => {
    // Niepotwierdzone są najważniejszym kandydatem do ponowienia — to przy nich
    // zdjęcia zostają w ofercie mimo „przyjętego" zapisu.
    // Oferty, w których Allegro samo przywraca zdjęcie, pomijamy — ponowienie nic nie da.
    const failed = (removalResults ?? [])
      .filter((r) => (r.status === "error" || r.status === "pending") && !r.retryUseless)
      .map((r) => r.offerId);
    if (failed.length === 0) return;
    setSelectedImages((prev) => {
      const next = new Map<string, Set<string>>();
      for (const id of failed) {
        const set = prev.get(id);
        if (set) next.set(id, set);
      }
      return next;
    });
    // `plOffers` odmienia w mianowniku („1 oferta"), a po „Ponawiam" trzeba
    // biernika — stąd liczba po dwukropku, niezależna od liczebnika.
    toast.info(`Ponawiam oferty: ${failed.length}.`);
    setRemoveCountText("");
    setConfirmRemove(true);
  };

  /** Wysyła przywracanie paczkami; `dry` = tylko podgląd. */
  const callRestore = async (
    items: RestoreImagesItem[],
    dry: boolean,
  ): Promise<RestoreImagesResult[]> => {
    const out: RestoreImagesResult[] = [];
    for (let i = 0; i < items.length; i += REMOVAL_BATCH) {
      const batch = items.slice(i, i + REMOVAL_BATCH);
      try {
        const res = await fetch("/api/cleanup/backups", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accountId: activeId, items: batch, dryRun: dry }),
        });
        const data = (await res.json().catch(() => null)) as
          | { results?: RestoreImagesResult[]; error?: string }
          | null;
        if (res.ok && data && Array.isArray(data.results)) {
          out.push(...data.results);
        } else {
          const unknown = !dry && (!data || res.status >= 500);
          out.push(
            ...batch.map((it) => ({
              offerId: it.offerId,
              status: "error" as const,
              backupTimestamp: it.backupTimestamp,
              message:
                (data?.error ?? `Serwer odpowiedział błędem (HTTP ${res.status}).`) +
                (unknown ? ` ${UNKNOWN_STATE_NOTE}` : ""),
            })),
          );
        }
      } catch {
        out.push(
          ...batch.map((it) => ({
            offerId: it.offerId,
            status: "error" as const,
            backupTimestamp: it.backupTimestamp,
            message: dry
              ? "Błąd połączenia."
              : `Brak odpowiedzi serwera. ${UNKNOWN_STATE_NOTE}`,
          })),
        );
      }
    }
    return out;
  };

  /** Krok 1 przywracania: PODGLĄD (nic nie jest zapisywane) + dialog. */
  const requestRestore = async () => {
    if (!activeId || restoreCandidates.length === 0) {
      toast.error(
        "Przywracanie obejmuje oferty zmienione w tej sesji — tu nie zmieniono jeszcze żadnej.",
      );
      return;
    }
    setRestoring(true);
    try {
      const preview = await callRestore(
        restoreCandidates.map((c) => ({
          offerId: c.offerId,
          backupTimestamp: c.backupTimestamp,
        })),
        true,
      );
      setRestoreCountText("");
      setRestorePreview(preview);
    } finally {
      setRestoring(false);
    }
  };

  /**
   * Przelicza podgląd JEDNEJ oferty w drugim trybie: „wróć usunięte” (reszta galerii zostaje)
   * albo pełne przywrócenie do stanu z kopii. Nic nie zapisuje (audyt 10.11, M4).
   */
  const toggleExactRestore = async (row: RestoreImagesResult, exact: boolean) => {
    if (restoreToggling) return;
    setRestoreToggling(row.offerId);
    try {
      const [fresh] = await callRestore(
        [{ offerId: row.offerId, backupTimestamp: row.backupTimestamp, exact: exact || undefined }],
        true,
      );
      if (!fresh) return;
      // Błąd podglądu nie może zgubić informacji, z której kopii i w jakim trybie liczyliśmy.
      const merged: RestoreImagesResult =
        fresh.status === "error"
          ? { ...row, status: "error", message: fresh.message, exact: exact || undefined }
          : fresh;
      setRestorePreview((prev) => (prev ?? []).map((r) => (r.offerId === row.offerId ? merged : r)));
      setRestoreCountText("");
    } finally {
      setRestoreToggling(null);
    }
  };

  /** Krok 2 przywracania: zapis — dopiero po potwierdzeniu w dialogu. */
  const runRestore = async () => {
    const items = (restorePreview ?? [])
      .filter((r) => r.status === "dry-run")
      .map((r) => ({ offerId: r.offerId, backupTimestamp: r.backupTimestamp, exact: r.exact }));
    setRestorePreview(null);
    if (items.length === 0) return;
    setRestoring(true);
    try {
      const out = await callRestore(items, false);
      setRestoreResults(out);

      const done = out.filter((r) => r.status === "ok" && r.targetImages);
      if (done.length > 0) {
        const byId = new Map(done.map((r) => [r.offerId, r.targetImages!]));
        setResults((prev) =>
          prev.map((offer) => {
            const target = byId.get(offer.offerId);
            return target ? rebuildOfferImages(offer, target) : offer;
          }),
        );
      }
      // Oferta przywrócona albo już zgodna z kopią przestaje być kandydatem.
      const finished = new Set(
        out
          .filter((r) => r.status === "ok" || (r.status === "skipped" && r.currentImages))
          .map((r) => r.offerId),
      );
      if (finished.size > 0) {
        setSessionChanges((prev) => {
          const next = new Map(prev);
          for (const id of finished) next.delete(id);
          return next;
        });
      }

      const ok = out.filter((r) => r.status === "ok").length;
      const pending = out.filter((r) => r.status === "pending").length;
      const errors = out.filter((r) => r.status === "error").length;
      if (pending > 0 || errors > 0) {
        toast.warning(
          `Przywrócono: ${ok}. Niepotwierdzone: ${pending}, błędy: ${errors} — szczegóły w raporcie.`,
        );
      } else {
        toast.success(
          `Przywrócono zdjęcia w ${ok} ${plOffersLoc(ok)} — potwierdzone odczytem z Allegro.`,
        );
      }
    } finally {
      setRestoring(false);
    }
  };

  /** Przywracanie OPISÓW po podmianie zdjęcia w opisie; `dry` = tylko podgląd (audyt M17). */
  const callDescriptionRestore = async (
    items: { offerId: string; backupTimestamp?: number; baseFingerprint?: string }[],
    dry: boolean,
  ): Promise<DescriptionApplyResult[]> => {
    const out: DescriptionApplyResult[] = [];
    for (let i = 0; i < items.length; i += REMOVAL_BATCH) {
      const batch = items.slice(i, i + REMOVAL_BATCH);
      const fail = (message: string) =>
        out.push(
          ...batch.map((it) => ({
            offerId: it.offerId,
            status: "error" as const,
            backupTimestamp: it.backupTimestamp,
            message,
          })),
        );
      try {
        const res = await fetch("/api/descriptions/restore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accountId: activeId, items: batch, dryRun: dry }),
        });
        const data = (await res.json().catch(() => null)) as
          | { results?: DescriptionApplyResult[]; error?: string }
          | null;
        if (res.ok && data && Array.isArray(data.results)) {
          out.push(...data.results);
        } else {
          const unknown = !dry && (!data || res.status >= 500);
          fail(
            (data?.error ?? `Serwer odpowiedział błędem (HTTP ${res.status}).`) +
              (unknown ? ` ${UNKNOWN_STATE_NOTE}` : ""),
          );
        }
      } catch {
        fail(dry ? "Błąd połączenia." : `Brak odpowiedzi serwera. ${UNKNOWN_STATE_NOTE}`);
      }
    }
    return out;
  };

  /** Krok 1: PODGLĄD przywracania opisów (nic nie jest zapisywane) + dialog. */
  const requestDescriptionRestore = async () => {
    if (!activeId || descRestoreCandidates.length === 0) return;
    setDescRestoring(true);
    try {
      const preview = await callDescriptionRestore(
        descRestoreCandidates.map((c) => ({ offerId: c.offerId, backupTimestamp: c.backupTimestamp })),
        true,
      );
      setDescRestoreCountText("");
      setDescRestorePreview(preview);
    } finally {
      setDescRestoring(false);
    }
  };

  /** Krok 2: zapis — dopiero po potwierdzeniu w dialogu; odsyłamy odcisk opisu z podglądu. */
  const runDescriptionRestore = async () => {
    const items = (descRestorePreview ?? [])
      .filter((r) => r.status === "dry-run")
      .map((r) => ({
        offerId: r.offerId,
        backupTimestamp: r.backupTimestamp,
        baseFingerprint: r.baseFingerprint,
      }));
    setDescRestorePreview(null);
    if (items.length === 0) return;
    setDescRestoring(true);
    try {
      const out = await callDescriptionRestore(items, false);
      const done = new Set(out.filter((r) => r.status === "ok").map((r) => r.offerId));
      if (done.size > 0) {
        // Siatka wraca do zdjęć opisu sprzed pierwszej podmiany; oferta przestaje być kandydatem.
        setResults((prev) =>
          prev.map((row) => {
            const change = done.has(row.offerId) ? descChanges.get(row.offerId) : undefined;
            return change ? { ...row, descriptionImages: [...change.images] } : row;
          }),
        );
        setDescChanges((prev) => {
          const next = new Map(prev);
          for (const id of done) next.delete(id);
          return next;
        });
      }
      const ok = done.size;
      const rest = out.filter((r) => r.status !== "ok");
      if (rest.length > 0) {
        toast.warning(
          `Opisy przywrócone: ${ok}. Bez potwierdzenia lub z błędem: ${rest.length} — ${rest[0].offerId}: ${rest[0].message ?? "sprawdź ofertę"}`,
          { duration: 14000 },
        );
      } else {
        toast.success(
          `Przywrócono opis w ${ok} ${plOffersLoc(ok)} — potwierdzone odczytem z Allegro.`,
        );
      }
    } finally {
      setDescRestoring(false);
    }
  };

  // --- Eksport ---
  const handleExport = async (kind: "csv" | "xlsx") => {
    if (results.length === 0) {
      toast.error("Brak wyników do eksportu.");
      return;
    }
    const rows = toExportRows(results);
    try {
      if (kind === "csv") exportRowsToCsv(rows);
      else await exportRowsToXlsx(rows);
      toast.success(`Wyeksportowano ${rows.length} wierszy.`);
    } catch {
      toast.error("Nie udało się wyeksportować wyników.");
    }
  };

  // --- Allegro niepodłączone ---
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
            Analiza zdjęć wymaga połączenia z Allegro. Skonfiguruj integrację i
            zaloguj konto (szczegóły w README / „Ustawienia").
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-7">
      <SectionHeader
        ordinal="04"
        overline="Zdjęcia ofert"
        title="Analiza zaśmieconych ofert"
        description={
          <>
              Wskazuje zdjęcia, które Allegro mogłoby z oferty usunąć, oraz
              infografiki: plansze z opisami cech (w dowolnym języku), treści
              promocyjne, logo sklepu, dane kontaktowe i adresy WWW, informacje
              o wysyłce, cudze znaki wodne, kolaże. Miniaturka ma surowsze
              zasady — białe tło, bez napisów, piktogramów i ramek.
              {" "}
              <strong>Nie jest naruszeniem</strong> zdjęcie aranżacyjne na
              dowolnym tle, nadruk i logo marki na samym produkcie, certyfikat,
              strzałka wskazująca detal ani „500 ml". Jakość zdjęcia i oświetlenie
              nie są przedmiotem tej oceny.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader step="1" title="Zakres analizy" />
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="cleanup-ids">ID ofert do analizy (jedno na linię):</Label>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={openPicker}>
              <Search className="mr-1.5 h-4 w-4" />
              Wybierz z listy
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="mr-1.5 h-4 w-4" />
              Importuj z pliku
            </Button>
            <Button type="button" variant="outline" onClick={handleClear}>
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

          <Textarea
            id="cleanup-ids"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePasteIds}
            placeholder="Wklej kolumnę z Excela albo wpisz ID, każde w nowej linii..."
            className="min-h-[200px] font-mono text-sm"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              <Lightbulb
                aria-hidden
                className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-champagne-ink"
              />
              Wklej wprost kolumnę z Excela (Ctrl+V) — rozpoznam ID mimo
              nagłówka, dodatkowych kolumn, spacji w liczbach i adresów ofert.
              Pliki: .csv, .xlsx, .xls, .txt
            </span>
            <span className="font-medium">
              {lines.length} {plOffers(lines.length)}
            </span>
          </div>

          {invalidCount > 0 && (
            <p className="text-xs text-warning">
              {invalidCount} {invalidCount === 1 ? "linia" : "linii"} bez
              poprawnego ID (nie same cyfry) zostanie pominięta.
            </p>
          )}

          {/* Tryb analizy — decyduje o koszcie, więc jest widoczny od razu. */}
          <div className="space-y-1.5">
            <Label>Co wyszukać</Label>
            <Select
              value={settings.mode ?? "full"}
              onValueChange={(v) =>
                setSettings((s) => ({
                  ...s,
                  mode: v as AnalysisMode,
                  model: defaultModelFor(v as AnalysisMode),
                }))
              }
            >
              <SelectTrigger className="sm:w-[420px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="infographic">
                  Tylko infografiki (produkt + tekst) — najtaniej
                </SelectItem>
                <SelectItem value="full">
                  Pełna zgodność z regulaminem (12 kategorii)
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {isInfographicMode ? (
                <>
                  Zgłasza wyłącznie zdjęcia produktu z <strong>nałożonym</strong>{" "}
                  tekstem: plansze z cechami, hasła, ceny, plakietki. Napis na
                  opakowaniu (etykieta, skład) nie jest zgłaszany. Model ogląda
                  zdjęcia w {INFOGRAPHIC_IMAGE_PX} px, całą ofertę jednym
                  wywołaniem — ~${formatPer1k(costPer1k)} za 1000 zdjęć.
                </>
              ) : (
                <>
                  Sprawdza 12 kategorii regulaminu (logo sklepu, dane kontaktowe,
                  znaki wodne, reguły miniaturki…), jedno wywołanie na zdjęcie,
                  w pełnej rozdzielczości — ~${formatPer1k(costPer1k)} za 1000
                  zdjęć.
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={analyzing || !allegro?.connected}
              onClick={() => void handleAnalyzeWholeAccount()}
            >
              <Sparkles className="mr-1.5 h-4 w-4" />
              Analizuj wszystkie oferty z konta
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <SlidersHorizontal className="mr-1.5 h-4 w-4" />
              Ustawienia analizy
              {settingsOpen ? (
                <ChevronDown className="ml-1.5 h-4 w-4" />
              ) : (
                <ChevronRight className="ml-1.5 h-4 w-4" />
              )}
            </Button>
          </div>

          {/* Panel ustawień */}
          {settingsOpen && (
            <div className="space-y-4 inset-surface rounded-lg p-4">
              {/* Model analizy — decyduje o koszcie (jedno wywołanie na zdjęcie). */}
              <div className="space-y-1.5">
                <Label>Model analizy</Label>
                <Select
                  value={settings.model ?? defaultModelFor(settings.mode)}
                  onValueChange={(v) => setSettings((s) => ({ ...s, model: v }))}
                >
                  <SelectTrigger className="sm:w-[340px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VISION_MODELS.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.label} · ~${formatPer1k(costPer1kFor(m))}/1000 zdjęć
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {selectedModel?.description}
                  {" — "}
                  szacowany koszt tej analizy:{" "}
                  <strong>
                    ~${estimatedCost.toFixed(2)}
                  </strong>{" "}
                  przy {validIds.length} {plOffers(validIds.length)} (zakładając ~6
                  zdjęć na ofertę; powtórki z cache są darmowe).
                </p>
                {isInfographicMode && selectedModel.id === "claude-haiku-5-5" && (
                  <p className="text-xs text-warning-ink">
                    Domyślny — najtańszy (ok. 20× taniej niż Sonnet 5), ale częściej
                    myli się w stronę „to infografika”: w pomiarze 08.10 wykrył
                    wszystkie 6 infografik i oznaczył 3 z 29 czystych zdjęć (Sonnet 5: 1).
                    Oznaczone zdjęcia trafiają od razu do zaznaczonych do usunięcia —
                    przejrzyj je przed usunięciem.
                  </p>
                )}
                {!isInfographicMode && selectedModel.id === "claude-haiku-5-5" && (
                  <p className="text-xs text-warning-ink">
                    Domyślny — najtańszy (ok. 15× taniej niż Sonnet 5). Pełnej analizy na tym
                    modelu nie sprawdzano jeszcze na zbiorze testowym: przejrzyj zdjęcia
                    oznaczone jako naruszenie przed usunięciem. Przy trudnych ofertach
                    (drobny tekst na planszach) wybierz Sonnet 5.
                  </p>
                )}
                {isInfographicMode && selectedModel.id.startsWith("claude-haiku-4-5") && (
                  <p className="text-xs text-warning-ink">
                    Niezalecany w tym trybie: w teście na żywych zdjęciach Haiku 4.5
                    zgłaszał jako infografikę napisy nadrukowane na pudełkach —
                    4 z 16 czystych zdjęć. Sonnet 5 kosztuje ~2× więcej i mylił
                    się raz na 16.
                  </p>
                )}
              </div>

              <Separator />

              {isInfographicMode ? (
                <p className="text-xs text-muted-foreground">
                  Czułość i kryteria dotyczą pełnej zgodności z regulaminem.
                  Tryb infografik ma jedno kryterium, a zdjęcia, przy których
                  model nie umie rozstrzygnąć, trafiają do „niepewnych" —
                  nigdy nie są zaznaczane do usunięcia.
                </p>
              ) : (
              <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
                <div className="space-y-1.5">
                  <Label>Czułość wykrywania</Label>
                  <Select
                    value={settings.sensitivity}
                    onValueChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        sensitivity: v as DetectionSensitivity,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SENSITIVITY_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Progi oceny (nie zmienia modelu ani kosztu).
                  </p>
                </div>
                <div className="space-y-2">
                  <Label>Kryteria wykrywania</Label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {CRITERIA_OPTIONS.map((c) => (
                      <label
                        key={c.key}
                        className="flex cursor-pointer items-center gap-2 rounded-lg border border-hairline/60 bg-surface-2/60 px-3 py-2 text-sm transition-colors hover:border-champagne/40"
                      >
                        <Checkbox
                          checked={settings.criteria[c.key]}
                          onCheckedChange={() =>
                            setSettings((s) => ({
                              ...s,
                              criteria: {
                                ...s.criteria,
                                [c.key]: !s.criteria[c.key],
                              },
                            }))
                          }
                        />
                        {c.label}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.skipFirstImage}
                  onCheckedChange={(v) =>
                    setSettings((s) => ({ ...s, skipFirstImage: v === true }))
                  }
                />
                Pomiń pierwsze zdjęcie (miniatura)
              </label>
            </div>
          )}

          <Separator />

          {/* Uruchomienie analizy */}
          <div className="flex flex-wrap items-center justify-center gap-3">
            {analyzing ? (
              <>
                <span className="flex items-center gap-2 text-sm">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  Analizuję ofertę {Math.min(progress.done + 1, progress.total)} z{" "}
                  {progress.total}
                </span>
                <Button variant="destructive" onClick={abortAnalysis}>
                  <Ban className="mr-1.5 h-4 w-4" />
                  Przerwij
                </Button>
              </>
            ) : (
              <>
                <Button
                  disabled={validIds.length === 0 || !allegro?.connected}
                  onClick={() => requestAnalysis(validIds)}
                >
                  <Eye className="mr-1.5 h-4 w-4" />
                  Analizuj oferty
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    loadingImages || validIds.length === 0 || !allegro?.connected
                  }
                  onClick={() => void loadImagesOnly()}
                >
                  {loadingImages ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Images className="mr-1.5 h-4 w-4" />
                  )}
                  {loadingImages
                    ? `Wczytuję ${Math.min(progress.done, progress.total)} z ${progress.total}`
                    : "Wczytaj zdjęcia (bez analizy)"}
                </Button>
                {loadingImages && (
                  <Button variant="destructive" onClick={() => loadAbortRef.current?.abort()}>
                    <Ban className="mr-1.5 h-4 w-4" />
                    Przerwij
                  </Button>
                )}
              </>
            )}
          </div>
          <p className="text-center text-xs text-muted-foreground">
            „Wczytaj zdjęcia" pokazuje galerie i pozwala podmieniać zdjęcia —{" "}
            <strong>nie zużywa modelu, więc nic nie kosztuje</strong>. Analiza
            modelem jest potrzebna tylko do oceny, które zdjęcia są zaśmiecone.
          </p>

          {analyzing && progress.total > 0 && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-[width,height,opacity,transform,color,background-color,border-color]"
                style={{
                  width: `${Math.round((progress.done / progress.total) * 100)}%`,
                }}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Wyniki */}
      {results.length > 0 && (
        <Card>
          <CardHeader className="space-y-3">
            <CardTitle className="text-base">Wyniki analizy</CardTitle>
            <p className="text-sm text-muted-foreground">
              Przeanalizowano <strong>{checkedOffers}</strong>{" "}
              {plOffers(checkedOffers)},{" "}
              {runMode === "infographic" ? "infografiki" : "naruszenia"} w{" "}
              <strong className="text-destructive">{dirtyOffers}</strong>{" "}
              {plOffersLoc(dirtyOffers)} ({totalDirtyImages}{" "}
              {plImages(totalDirtyImages)} do usunięcia).
              {/*
                🔴 Niepewne i bez oceny podajemy OSOBNO, nigdy w sumie
                z naruszeniami. Wcześniej jeden licznik sumował naruszenia
                z niepewnymi, więc „8 oznaczonych" znaczyło w praktyce
                2 naruszenia i 6 zdjęć do obejrzenia.
              */}
              {excludedOffers > 0 && (
                <>
                  {" "}
                  Pominięto z zakazu (NIVEA):{" "}
                  <strong>{excludedOffers}</strong> {plOffers(excludedOffers)} —
                  model ich nie sprawdzał.
                </>
              )}
              {notCheckedOffers > 0 && (
                <>
                  {" "}
                  <strong className="text-destructive">
                    Nie sprawdzono: {notCheckedOffers} {plOffers(notCheckedOffers)}
                  </strong>{" "}
                  — błąd pobrania albo analizy; przyczyna jest przy każdej
                  z nich na liście poniżej.
                </>
              )}
              {/*
                🔴 Analiza i usuwanie obejmują WYŁĄCZNIE galerię oferty.
                Infografika z karty produktu albo z opisu wygląda na Allegro
                tak samo, a „0 infografik" nie może sugerować, że jej nie ma.
              */}
              {offersWithUncheckedSources > 0 && (
                <>
                  {" "}
                  <strong className="text-warning-ink">
                    Poza zakresem: {offersWithUncheckedSources}{" "}
                    {plOffers(offersWithUncheckedSources)}
                  </strong>{" "}
                  ma też zdjęcia z karty produktu albo w opisie — ta analiza
                  ich nie sprawdza i ta zakładka ich nie usuwa (podgląd
                  w „Szczegóły”).
                </>
              )}
              {totalUncertainImages > 0 && (
                <>
                  {" "}
                  Niepewne (do ręcznego przejrzenia):{" "}
                  <strong className="text-warning-ink">
                    {totalUncertainImages}
                  </strong>{" "}
                  {plImages(totalUncertainImages)}. Nie są liczone jako
                  naruszenia i nie zostaną zaznaczone do usunięcia.
                </>
              )}
              {totalUnratedImages > 0 && (
                <>
                  {" "}
                  Bez oceny: <strong>{totalUnratedImages}</strong>{" "}
                  {plImages(totalUnratedImages)} — analiza się nie powiodła,
                  sprawdź ręcznie.
                </>
              )}
              {stats.cached > 0 && (
                <span className="text-xs">
                  {" "}
                  · z cache: {stats.cached}, nowych analiz: {stats.analyzed}
                </span>
              )}
              <span className="text-xs"> · model: {selectedModel.label}</span>
            </p>
            {retryAnalysisIds.length > 0 && !analyzing && !loadingImages && (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => requestAnalysis(retryAnalysisIds, true)}
                  title="Analiza tylko tych ofert; zdjęcia już ocenione biorą wynik z pamięci (bez opłaty). Powyżej 5 ofert — okno kosztu."
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Ponów niesprawdzone i bez oceny ({retryAnalysisIds.length})
                </Button>
              </div>
            )}

            {stats.failed > 0 && (
              <div className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <span>
                  <strong>
                    Nie udało się ocenić {stats.failed} {plImages(stats.failed)}
                  </strong>{" "}
                  — te zdjęcia nie mają werdyktu („BEZ OCENY" albo „BRAK
                  ZDJĘCIA") i nie da się ich zaznaczyć do usunięcia. To NIE
                  znaczy, że są zgodne z regulaminem — znaczy, że nie zostały
                  sprawdzone. Powód każdego przypadku jest w szczegółach oferty
                  (najczęściej: model odmówił oceny, nie zwrócił odpowiedzi
                  zgodnej z kontraktem albo zdjęcia nie dało się pobrać).
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={filter}
                onValueChange={(v) => setFilter(v as ResultFilter)}
              >
                <SelectTrigger className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie oferty</SelectItem>
                  <SelectItem value="violations">
                    {runMode === "infographic"
                      ? "Tylko z infografikami"
                      : "Tylko naruszenia"}
                  </SelectItem>
                  <SelectItem value="uncertain">Tylko niepewne</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={sortMode}
                onValueChange={(v) => setSortMode(v as SortMode)}
              >
                <SelectTrigger className="w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="flagged">
                    Sortuj: liczba oznaczonych zdjęć
                  </SelectItem>
                  <SelectItem value="confidence">Sortuj: pewność</SelectItem>
                </SelectContent>
              </Select>
              <div className="ml-auto flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleExport("csv")}
                >
                  <Download className="mr-1.5 h-4 w-4" />
                  CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleExport("xlsx")}
                >
                  <Download className="mr-1.5 h-4 w-4" />
                  XLSX
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="overflow-hidden rounded-md border">
              {/* Nagłówek tabeli */}
              <div className="flex items-center gap-3 border-b bg-muted/40 px-3 py-2 text-xs font-medium">
                <span className="w-5" />
                <span className="w-12">Zdjęcie</span>
                <span className="w-28">ID oferty</span>
                <span className="min-w-0 flex-1">Nazwa</span>
                <span className="w-16 text-center">Zdjęć</span>
                <span className="w-20 text-center">Oznaczone</span>
                <span className="w-20 text-center">Pewność</span>
                <span className="w-32" />
              </div>

              {visibleResults.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  Brak ofert dla wybranego filtru.
                </p>
              ) : (
                visibleResults.slice(0, shownCount).map((offer) => {
                  const isOpen = expanded.has(offer.offerId);
                  const sel = selectedImages.get(offer.offerId);
                  const cardKeys = catalogImageKeys(offer.catalogImages);
                  return (
                    <div key={offer.offerId} className="border-b last:border-0">
                      {/* Wiersz oferty */}
                      <div className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-muted/30">
                        <Checkbox
                          checked={Boolean(sel && sel.size > 0)}
                          onCheckedChange={() => {
                            setSelectedImages((prev) => {
                              const next = new Map(prev);
                              if (next.has(offer.offerId)) next.delete(offer.offerId);
                              else {
                                const dirty = selectableViolations(offer);
                                if (dirty.length) next.set(offer.offerId, new Set(dirty));
                              }
                              return next;
                            });
                          }}
                          disabled={offer.catalogOnly || offer.images.length === 0}
                          aria-label="Zaznacz ofertę"
                        />
                        <span className="w-12">
                          {offer.thumbnail ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={offer.thumbnail}
                              alt=""
                              className="h-10 w-10 rounded border object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <span className="flex h-10 w-10 items-center justify-center rounded border bg-muted">
                              <ImageOff className="h-4 w-4 text-muted-foreground" />
                            </span>
                          )}
                        </span>
                        <a
                          href={`https://allegro.pl/oferta/${offer.offerId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="w-28 font-mono text-xs text-primary underline-offset-4 hover:underline"
                        >
                          {offer.offerId}
                        </a>
                        <span className="min-w-0 flex-1 truncate">
                          {offer.name || "—"}
                          {offer.catalogOnly && (
                            <Badge variant="secondary" className="ml-2 font-normal">
                              zdjęcia z katalogu — brak edycji
                            </Badge>
                          )}
                          {offer.excluded && (
                            <>
                              <Badge variant="secondary" className="ml-2 font-normal">
                                pominięta — zakaz analizy
                              </Badge>
                              <span className="ml-2 text-xs text-muted-foreground">
                                {offer.excluded}
                              </span>
                            </>
                          )}
                          {offer.error && !offer.catalogOnly && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              {offer.error}
                            </span>
                          )}
                        </span>
                        <span className="w-16 text-center">{offer.imageCount}</span>
                        <span className="w-20 text-center">
                          {/*
                            🔴 Naruszenia, niepewne i brak oceny to TRZY RÓŻNE
                            rzeczy i muszą wyglądać różnie. „0" na zielono ma
                            znaczyć „sprawdzone, czyste" — nigdy „nie udało się
                            sprawdzić". Dlatego brak oceny wygrywa nad zerem.
                          */}
                          {offer.violationCount > 0 ? (
                            <Badge variant="destructive" className="font-normal">
                              {offer.violationCount}
                            </Badge>
                          ) : offer.uncertainCount > 0 ? (
                            <Badge variant="warning" className="font-normal">
                              ? {offer.uncertainCount}
                            </Badge>
                          ) : offer.failedCount > 0 ? (
                            <Badge variant="secondary" className="font-normal">
                              bez oceny: {offer.failedCount}
                            </Badge>
                          ) : (
                            <Badge variant="success" className="font-normal">
                              0
                            </Badge>
                          )}
                        </span>
                        <span className="w-20 text-center text-xs text-muted-foreground">
                          {offer.violationCount > 0
                            ? `${Math.round(offer.maxConfidence * 100)}%`
                            : "—"}
                        </span>
                        <span className="flex w-32 justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => toggleExpanded(offer.offerId)}
                            disabled={offer.images.length === 0}
                          >
                            {isOpen ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                            Szczegóły
                          </Button>
                          <Button variant="ghost" size="sm" asChild>
                            <a
                              href={`https://allegro.pl/oferta/${offer.offerId}`}
                              target="_blank"
                              rel="noreferrer"
                              aria-label="Otwórz w Allegro"
                            >
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          </Button>
                        </span>
                      </div>

                      {/* Rozwinięcie: siatka zdjęć */}
                      {isOpen && offer.images.length > 0 && (
                        <div className="grid grid-cols-2 gap-3 bg-muted/20 p-3 sm:grid-cols-3 lg:grid-cols-4">
                          {offer.images.map((img) => {
                            if (img.removedFromOffer) {
                              return (
                                <div
                                  key={img.url}
                                  className="space-y-2 rounded-lg border border-dashed border-hairline/70 bg-surface-2/40 p-2.5"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={img.url}
                                    alt="Zdjęcie usunięte z oferty"
                                    className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain opacity-40 grayscale"
                                    loading="lazy"
                                  />
                                  <Badge variant="outline">USUNIĘTE Z OFERTY</Badge>
                                  <p className="text-[11px] leading-snug text-muted-foreground">
                                    Allegro potwierdziło odczytem, że tego
                                    zdjęcia nie ma już w galerii.
                                  </p>
                                </div>
                              );
                            }
                            const checked = Boolean(sel?.has(img.url));
                            const fromCard = isCatalogLocked(img.url, cardKeys);
                            return (
                              <div
                                key={img.url}
                                className={cn(
                                  "space-y-2 rounded-lg border border-hairline/60 bg-surface-2/60 p-2.5 transition-colors hover:border-champagne/40",
                                  img.verdict === "VIOLATION" && !img.skipped
                                    ? "border-destructive/55 bg-destructive/[0.07]"
                                    : img.verdict === "UNCERTAIN" && !img.skipped
                                      ? "border-warning/55 bg-warning/[0.07]"
                                      : !hasVerdict(img.verdict)
                                        ? "border-dashed border-hairline/70"
                                        : "",
                                )}
                              >
                                <div className="relative">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={img.url}
                                    alt={`Zdjęcie ${img.position}`}
                                    className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain"
                                    loading="lazy"
                                  />
                                  {img.isThumbnail && (
                                    <Badge className="absolute left-1.5 top-1.5 bg-primary text-[11px] text-primary-foreground">
                                      MINIATURA
                                    </Badge>
                                  )}
                                </div>
                                {fromCard && (
                                  <Badge
                                    variant="warning"
                                    className="whitespace-normal text-[11px] leading-snug"
                                    title="To zdjęcie pochodzi z karty produktu Allegro. Allegro przywraca je po każdym zapisie, więc z poziomu oferty nie da się go usunąć — zmiana tylko w karcie produktu w katalogu Allegro."
                                  >
                                    Z KARTY PRODUKTU
                                  </Badge>
                                )}
                                {img.leftByAllegro && !fromCard && (
                                  <Badge
                                    variant="warning"
                                    className="text-[11px]"
                                    title="Allegro zostawiło to zdjęcie w galerii po naszym zapisie — zwykle to zdjęcie z karty produktu, którego z poziomu oferty nie da się usunąć."
                                  >
                                    ZOSTAWIONE PRZEZ ALLEGRO (KARTA PRODUKTU)
                                  </Badge>
                                )}
                                <div className="flex items-center justify-between gap-1">
                                  {img.notAnalyzed ? (
                                    <Badge variant="outline">BEZ OCENY</Badge>
                                  ) : (
                                    verdictBadge(img.verdict, img.skipped, img.analysisMode)
                                  )}
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    #{img.position}
                                    {!img.skipped &&
                                      !img.notAnalyzed &&
                                      img.analysisMode !== "infographic" &&
                                      ` · ${Math.round(img.confidence * 100)}%`}
                                  </span>
                                </div>
                                <p className="min-h-[2.5rem] text-[11px] leading-snug text-muted-foreground">
                                  {img.error ?? img.reason}
                                </p>
                                {img.categories && img.categories.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {img.categories.map((code) => (
                                      <Badge
                                        key={code}
                                        variant="outline"
                                        className="text-[11px]"
                                      >
                                        {CATEGORY_LABELS[code] ?? code}
                                      </Badge>
                                    ))}
                                  </div>
                                )}
                                <label
                                  className={cn(
                                    "flex items-center gap-2 text-[11px]",
                                    !hasVerdict(img.verdict) || offer.catalogOnly || fromCard
                                      ? "cursor-not-allowed text-muted-foreground"
                                      : "cursor-pointer",
                                  )}
                                >
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={() =>
                                      toggleImage(offer.offerId, img.url)
                                    }
                                    /*
                                     * Zdjęcia BEZ OCENY nie wolno zaznaczyć do
                                     * usunięcia. Brak oceny to nie jest łagodna
                                     * wersja naruszenia — o tym zdjęciu nie
                                     * wiemy nic i decyzja należy do człowieka.
                                     * Zdjęcia z karty produktu Allegro przywraca
                                     * po każdym zapisie — zaznaczenie nic by nie dało.
                                     */
                                    disabled={
                                      offer.catalogOnly || !hasVerdict(img.verdict) || fromCard
                                    }
                                  />
                                  {fromCard
                                    ? "z karty produktu — usuwa się w katalogu Allegro"
                                    : !hasVerdict(img.verdict)
                                      ? "brak oceny — sprawdź ręcznie"
                                      : "usuń to zdjęcie"}
                                </label>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="w-full"
                                  disabled={offer.catalogOnly}
                                  onClick={() =>
                                    startReplace(offer, img.position, img.url)
                                  }
                                >
                                  <ImagePlus className="mr-1.5 h-4 w-4" />
                                  Podmień to zdjęcie
                                </Button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Zdjęcia z TREŚCI OPISU — inne pole w API niż galeria,
                          więc podmiana zdjęcia galerii ich nie dotyka. */}
                      {isOpen && (offer.descriptionImages?.length ?? 0) > 0 && (
                        <div className="space-y-2 border-t bg-primary/5 p-3">
                          <p className="flex items-start gap-2 text-xs">
                            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <span>
                              <strong>
                                {offer.descriptionImages?.length} zdjęcie w treści
                                opisu
                              </strong>{" "}
                              — to <strong>osobne miejsce</strong> niż galeria,
                              dlatego podmiana zdjęcia wyżej go nie zmienia. Tu
                              podmienisz je wprost; tekst opisu i układ sekcji
                              zostają nietknięte.
                            </span>
                          </p>
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                            {offer.descriptionImages?.map((url, i) => (
                              <div
                                key={`${url}-${i}`}
                                className="space-y-2 rounded-lg border border-hairline/60 bg-surface-2/60 p-2.5 transition-colors hover:border-champagne/40"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={url}
                                  alt={`Zdjęcie w opisie ${i + 1}`}
                                  className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain"
                                  loading="lazy"
                                />
                                <div className="flex items-center justify-between gap-1">
                                  <Badge variant="outline">W OPISIE</Badge>
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    #{i + 1}
                                  </span>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="w-full"
                                  onClick={() =>
                                    startReplace(offer, i + 1, url, "description")
                                  }
                                >
                                  <ImagePlus className="mr-1.5 h-4 w-4" />
                                  Podmień w opisie
                                </Button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Zdjęcia z karty produktu — Allegro dokłada je do
                          galerii oferty, ale nie da się ich stąd zmienić. */}
                      {isOpen && (offer.catalogImages?.length ?? 0) > 0 && (
                        <div className="space-y-2 border-t bg-warning/5 p-3">
                          <p className="flex items-start gap-2 text-xs">
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                            <span>
                              <strong>
                                Dodatkowo {offer.catalogImages?.length} zdjęcie
                                z karty produktu Allegro
                              </strong>{" "}
                              — Allegro pokazuje je w tej ofercie razem z Twoimi,
                              ale <strong>nie należy do oferty</strong>, więc nie da
                              się go tu podmienić ani usunąć. Zmiana wymaga edycji
                              produktu w katalogu Allegro (albo odpięcia oferty od
                              produktu).
                            </span>
                          </p>
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                            {offer.catalogImages?.map((url) => (
                              <div
                                key={url}
                                className="space-y-1 rounded-lg border border-dashed border-hairline/70 bg-card p-2"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={url}
                                  alt="Zdjęcie z karty produktu"
                                  className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain opacity-80"
                                  loading="lazy"
                                />
                                <Badge
                                  variant="secondary"
                                  className="w-full justify-center whitespace-normal text-center leading-snug"
                                >
                                  Z KATALOGU — TYLKO PODGLĄD
                                </Badge>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {visibleResults.length > shownCount && (
              <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-muted-foreground">
                <span>
                  Pokazano {shownCount} z {visibleResults.length}.
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShownCount((n) => n + RESULTS_PAGE)}
                >
                  Pokaż kolejne {Math.min(RESULTS_PAGE, visibleResults.length - shownCount)}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShownCount(visibleResults.length)}
                >
                  Pokaż wszystkie
                </Button>
              </div>
            )}

            {/* Pasek akcji usuwania — przyklejony, zostaje w kadrze przy długich listach */}
            <div className="sticky bottom-3 z-20 space-y-3 rounded-lg border border-border bg-card p-4 shadow-panel">
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  checked={dryRun}
                  onCheckedChange={(v) => setDryRun(v !== false)}
                />
                <span>
                  <strong>Podgląd zmian (dry-run)</strong> — pokaż dokładnie, jaki
                  payload poleci do Allegro, bez wysyłania.{" "}
                  <span className="text-muted-foreground">
                    Odznacz, aby faktycznie usunąć zdjęcia.
                  </span>
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm">
                  Zaznaczono <strong>{totalSelected}</strong>{" "}
                  {plImages(totalSelected)} w <strong>{offersWithSelection}</strong>{" "}
                  {plOffersLoc(offersWithSelection)}.
                  {removalProgress && (
                    <span className="ml-2 text-muted-foreground">
                      {lastRemovalWasDryRun ? "Podgląd" : "Usuwanie"}:{" "}
                      {removalProgress.done} z {removalProgress.total}…
                    </span>
                  )}
                </span>
                {removalProgress && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      stopRemovalRef.current = true;
                      toast.info("Zatrzymam po bieżącej paczce.");
                    }}
                  >
                    Przerwij
                  </Button>
                )}
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={selectAllViolations}
                    disabled={removing || selectableTotal === 0 || allViolationsSelected}
                    title="Zaznacza wszystkie zdjęcia ocenione jako naruszenie (bez niepewnych i bez oceny)."
                  >
                    Zaznacz wszystkie ({selectableTotal})
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={clearSelection}
                    disabled={totalSelected === 0 || removing}
                  >
                    Odznacz wszystko
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void requestRestore()}
                    disabled={removing || restoring || restoreCandidates.length === 0}
                    title={
                      restoreCandidates.length === 0
                        ? "Przywracanie obejmuje oferty, w których zmieniono zdjęcia w tej sesji."
                        : undefined
                    }
                  >
                    {restoring ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-1.5 h-4 w-4" />
                    )}
                    Przywróć poprzednie zdjęcia ({restoreCandidates.length})
                  </Button>
                  {descRestoreCandidates.length > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void requestDescriptionRestore()}
                      disabled={descRestoring}
                    >
                      {descRestoring ? (
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                      ) : (
                        <RotateCcw className="mr-1.5 h-4 w-4" />
                      )}
                      Przywróć poprzednie opisy ({descRestoreCandidates.length})
                    </Button>
                  )}
                  <Button
                    variant={dryRun ? "default" : "destructive"}
                    size="sm"
                    onClick={requestRemoval}
                    disabled={totalSelected === 0 || removing}
                  >
                    {removing ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : dryRun ? (
                      <Eye className="mr-1.5 h-4 w-4" />
                    ) : (
                      <Trash2 className="mr-1.5 h-4 w-4" />
                    )}
                    {dryRun ? "Podejrzyj zmiany" : "Usuń zaznaczone zdjęcia"}
                  </Button>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Raport operacji */}
      {removalResults && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {lastRemovalWasDryRun ? "Podgląd zmian (nic nie wysłano)" : "Raport operacji"}
              {lastRemovalWasDryRun && <Badge variant="warning">dry-run</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ul className="max-h-72 space-y-1.5 overflow-y-auto rounded-md border p-2">
              {removalResults.map((r, i) => (
                <li key={i} className="flex items-start gap-2">
                  {r.status === "ok" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  ) : r.status === "error" ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  )}
                  <span className="min-w-0">
                    <span className="font-mono text-xs">{r.offerId}</span>
                    {r.status === "pending" && (
                      <Badge variant="warning" className="ml-1.5">
                        niepotwierdzone
                      </Badge>
                    )}
                    {r.removed > 0 && (
                      <span className="ml-1.5">
                        — {r.removed} {plImages(r.removed)}{" "}
                        {lastRemovalWasDryRun
                          ? "do usunięcia"
                          : r.status === "pending"
                            ? "ubyło (reszta niepotwierdzona)"
                            : "usunięto"}
                      </span>
                    )}
                    {r.message && (
                      <span className="ml-1.5 text-muted-foreground">{r.message}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {removalResults.some(
              (r) => (r.status === "error" || r.status === "pending") && !r.retryUseless,
            ) && (
              <Button variant="outline" size="sm" onClick={() => void retryFailed()}>
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Ponów nieudane i niepotwierdzone
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Dialog potwierdzenia KOSZTU analizy — jedyna bramka przed wydaniem pieniędzy */}
      <Dialog
        open={costConfirm !== null}
        onOpenChange={(o) => !o && setCostConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Analiza modelem jest płatna — potwierdź zakres</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Wybrano{" "}
                  <strong>
                    {costConfirm?.length ?? 0} {plOffers(costConfirm?.length ?? 0)}
                  </strong>
                  .{" "}
                  {isInfographicMode ? (
                    <>
                      Tryb infografik: cała oferta idzie <strong>jednym
                      wywołaniem</strong>, zdjęcia w {INFOGRAPHIC_IMAGE_PX} px.
                      Rachunek i tak rośnie z liczbą zdjęć — model musi zobaczyć
                      każde, żeby wiedzieć, że jest czyste.
                    </>
                  ) : (
                    <>
                      Model dostaje <strong>jedno wywołanie na każde zdjęcie</strong>,
                      więc rachunek rośnie z liczbą zdjęć, nie ofert.
                    </>
                  )}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="inset-surface rounded-lg p-3">
              <div className="grid grid-cols-3 gap-3 text-center">
                <div>
                  <p className="text-xs text-muted-foreground">Oferty</p>
                  <p className="font-mono text-lg font-semibold">{confirmCount}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    {confirmKnown === confirmCount
                      ? "Zdjęcia (z wczytanych galerii)"
                      : `Zdjęcia (~${ASSUMED_IMAGES_PER_OFFER}/ofertę${confirmKnown ? `, znane: ${confirmKnown}` : ""})`}
                  </p>
                  <p className="font-mono text-lg font-semibold">
                    {confirmImages}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Szacowany koszt</p>
                  <p className="font-mono text-lg font-semibold text-warning">
                    ~${confirmCost.toFixed(2)}
                  </p>
                </div>
              </div>
              <p className="mt-2 text-center text-xs text-muted-foreground">
                Model: {selectedModel.label} (~${formatPer1k(costPer1k)}/1000 zdjęć)
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cost-limit">Analizuj maksymalnie ofert:</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="cost-limit"
                  type="number"
                  min={1}
                  max={costConfirm?.length ?? 1}
                  value={limitText}
                  onChange={(e) => setLimitText(e.target.value)}
                  className="w-28 font-mono"
                />
                {[25, 100, 250].map((n) =>
                  (costConfirm?.length ?? 0) > n ? (
                    <Button
                      key={n}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setLimitText(String(n))}
                    >
                      {n}
                    </Button>
                  ) : null,
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setLimitText(String(costConfirm?.length ?? 0))}
                >
                  wszystkie ({costConfirm?.length ?? 0})
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Zawężenie zakresu bierze pierwsze N ofert z listy — resztę
                przeanalizujesz później, gdy ocenisz wyniki na próbce.
              </p>
            </div>

            <p className="text-xs text-muted-foreground">
              {/*
                🔴 Poprzednia wersja twierdziła, że szacunek to „górna granica"
                i że zmiana czułości/kryteriów unieważnia pamięć. Oba zdania były
                nieprawdziwe od rulesetu v3 (błąd 4 w docs/AUDIT.md).
              */}
              To <strong>szacunek, nie górna granica</strong>: dla ofert bez
              wczytanej galerii zakłada ~{ASSUMED_IMAGES_PER_OFFER} zdjęć — oferta
              z większą galerią kosztuje proporcjonalnie więcej, a zdjęcie,
              którego odpowiedź trzeba poprawić, kosztuje drugi raz. Zdjęcia
              ocenione wcześniej tym samym modelem i w tym samym trybie idą
              z pamięci i są darmowe. Czułość i kryteria można zmieniać za
              darmo; zmiana modelu albo trybu każe zapłacić od nowa.{" "}
              <strong className="text-foreground">
                „Wczytaj zdjęcia (bez analizy)"
              </strong>{" "}
              nie kosztuje nic — użyj tego, jeśli chcesz tylko podmienić zdjęcia.
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCostConfirm(null)}>
              Anuluj
            </Button>
            <Button
              onClick={startConfirmedAnalysis}
              disabled={confirmCount < 1}
            >
              <Eye className="mr-1.5 h-4 w-4" />
              Analizuj {confirmCount} {plOffers(confirmCount)} (~$
              {confirmCost.toFixed(2)})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Raport przywracania */}
      {restoreResults && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Raport przywracania</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <ul className="max-h-72 space-y-1.5 overflow-y-auto rounded-md border p-2">
              {restoreResults.map((r, i) => (
                <li key={i} className="flex items-start gap-2">
                  {r.status === "ok" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  ) : r.status === "error" ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  )}
                  <span className="min-w-0">
                    <span className="font-mono text-xs">{r.offerId}</span>
                    {r.status === "pending" && (
                      <Badge variant="warning" className="ml-1.5">
                        niepotwierdzone
                      </Badge>
                    )}
                    {r.message && (
                      <span className="ml-1.5 text-muted-foreground">{r.message}</span>
                    )}
                    {r.reuploaded && r.reuploaded.length > 0 && (
                      <span className="mt-1 block break-all text-[11px] text-muted-foreground">
                        Nowe adresy:{" "}
                        {r.reuploaded.map((x) => `${x.from} → ${x.to}`).join("; ")}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Dialog przywracania — pokazuje PODGLĄD, zapis dopiero po potwierdzeniu */}
      <Dialog
        open={restorePreview !== null}
        onOpenChange={(o) => !o && setRestorePreview(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Przywrócić zdjęcia sprzed zmian?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Podgląd dla ofert zmienionych w tej sesji na koncie{" "}
                  <strong>{activeLabel}</strong>. Nic jeszcze nie zostało
                  wysłane do Allegro.
                </p>
                <p className="text-muted-foreground">
                  Po usunięciu zdjęcia wracają na swoje dawne pozycje, a reszta
                  galerii zostaje. Po podmianie galeria wraca dokładnie do stanu
                  z kopii. Przed zapisem zapisujemy kopię stanu obecnego.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-2 text-sm">
            {(restorePreview ?? []).map((r) => (
              <li key={r.offerId} className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs">{r.offerId}</span>
                  {r.status === "dry-run" ? (
                    <Badge variant="outline">do przywrócenia</Badge>
                  ) : r.status === "skipped" ? (
                    <Badge variant="outline">bez zmian</Badge>
                  ) : (
                    <Badge variant="destructive">błąd</Badge>
                  )}
                  {r.name && (
                    <span className="truncate text-xs text-muted-foreground">
                      {r.name}
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Kopia z {formatBackupDate(r.backupTimestamp)}
                  {r.currentImages && r.targetImages
                    ? ` · teraz ${r.currentImages.length} → po przywróceniu ${r.targetImages.length} ${plImages(r.targetImages.length)}`
                    : ""}
                  {r.message ? ` · ${r.message}` : ""}
                </p>
                {(r.droppedUrls?.length ?? 0) > 0 && (
                  <p className="text-xs font-medium text-destructive">
                    Uwaga: z oferty zniknie {r.droppedUrls!.length}{" "}
                    {plImages(r.droppedUrls!.length)} dodanych po kopii.
                  </p>
                )}
                {(r.extraUrls?.length ?? 0) > 0 && (
                  <p className="text-xs font-medium text-warning-ink">
                    W galerii {r.extraUrls!.length === 1 ? "jest" : "są"} {r.extraUrls!.length}{" "}
                    {plImages(r.extraUrls!.length)} spoza kopii (dodane albo podmienione po niej) —
                    w tym trybie zostaną obok przywróconych, więc oferta może mieć stare i nowe
                    zdjęcie naraz.
                  </p>
                )}
                {r.backupReason === "remove" &&
                  r.status !== "error" &&
                  (r.exact === true ||
                    (r.extraUrls?.length ?? 0) > 0 ||
                    (r.status === "skipped" && r.matchesBackup === false)) && (
                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <Checkbox
                        checked={r.exact === true}
                        disabled={restoreToggling !== null || restoring}
                        onCheckedChange={(v) => void toggleExactRestore(r, v === true)}
                      />
                      Przywróć dokładnie stan z kopii (zdejmie zdjęcia spoza kopii)
                      {restoreToggling === r.offerId && (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      )}
                    </label>
                  )}
              </li>
            ))}
          </ul>
          {restoreNeedsCount && (
            <div className="space-y-1.5">
              <Label htmlFor="cleanup-restore-count" className="text-xs">
                Wpisz liczbę ofert ({restoreReadyCount}), żeby potwierdzić
              </Label>
              <Input
                id="cleanup-restore-count"
                inputMode="numeric"
                value={restoreCountText}
                onChange={(e) => setRestoreCountText(e.target.value)}
                className="w-32"
                autoComplete="off"
              />
            </div>
          )}
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestorePreview(null)}>
              Anuluj
            </Button>
            <Button
              variant="destructive"
              disabled={
                !(restorePreview ?? []).some((r) => r.status === "dry-run") || !restoreCountOk
              }
              onClick={() => void runRestore()}
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Przywróć w Allegro (
              {(restorePreview ?? []).filter((r) => r.status === "dry-run").length})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog przywracania OPISÓW po podmianie zdjęcia w opisie — PODGLĄD, zapis po potwierdzeniu */}
      <Dialog
        open={descRestorePreview !== null}
        onOpenChange={(o) => !o && setDescRestorePreview(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Przywrócić opisy sprzed podmiany zdjęć?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Podgląd dla ofert, w których w tej sesji podmieniono zdjęcie w opisie, na koncie{" "}
                  <strong>{activeLabel}</strong>. Nic jeszcze nie zostało wysłane do Allegro.
                </p>
                <p className="text-muted-foreground">
                  Opis wraca do stanu sprzed pierwszej podmiany w tej sesji. Oferta, której opis
                  zmienił się od podglądu, zostanie pominięta. Przed zapisem zapisujemy kopię
                  stanu obecnego.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-2 text-sm">
            {(descRestorePreview ?? []).map((r) => (
              <li key={r.offerId} className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs">{r.offerId}</span>
                  {r.status === "dry-run" ? (
                    <Badge variant="outline">do przywrócenia</Badge>
                  ) : r.status === "skipped" ? (
                    <Badge variant="outline">bez zmian</Badge>
                  ) : (
                    <Badge variant="destructive">błąd</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Kopia z {formatBackupDate(r.backupTimestamp)}
                  {r.message ? ` · ${r.message}` : ""}
                </p>
              </li>
            ))}
          </ul>
          {descRestoreNeedsCount && (
            <div className="space-y-1.5">
              <Label htmlFor="cleanup-desc-restore-count" className="text-xs">
                Wpisz liczbę ofert ({descRestoreReadyCount}), żeby potwierdzić
              </Label>
              <Input
                id="cleanup-desc-restore-count"
                inputMode="numeric"
                value={descRestoreCountText}
                onChange={(e) => setDescRestoreCountText(e.target.value)}
                className="w-32"
                autoComplete="off"
              />
            </div>
          )}
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDescRestorePreview(null)}>
              Anuluj
            </Button>
            <Button
              variant="destructive"
              disabled={descRestoreReadyCount === 0 || !descRestoreCountOk}
              onClick={() => void runDescriptionRestore()}
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Przywróć opisy w Allegro ({descRestoreReadyCount})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog potwierdzenia usuwania */}
      <Dialog open={confirmRemove} onOpenChange={(o) => !o && setConfirmRemove(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dryRun ? "Pokazać podgląd zmian?" : "Usunąć zaznaczone zdjęcia?"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Operacja obejmie{" "}
                  <strong>
                    {totalSelected} {plImages(totalSelected)}
                  </strong>{" "}
                  w{" "}
                  <strong>
                    {offersWithSelection} {plOffersLoc(offersWithSelection)}
                  </strong>{" "}
                  na koncie <strong>{activeLabel}</strong>.
                </p>
                {dryRun ? (
                  <p className="text-muted-foreground">
                    Tryb podglądu — nic nie zostanie wysłane do Allegro. Zobaczysz
                    dokładną listę zdjęć, która zostałaby zapisana w każdej ofercie.
                  </p>
                ) : (
                  <p className="font-medium text-destructive">
                    Zdjęcia zostaną usunięte z ofert w Allegro. Przed zmianą
                    zapisujemy kopię listy adresów zdjęć — przycisk „Przywróć
                    poprzednie zdjęcia" wstawi je z powrotem na te same pozycje.
                    Kopia to adres, nie plik: jeśli Allegro skasuje odpięty plik,
                    aplikacja spróbuje wgrać go ponownie spod tego adresu.
                  </p>
                )}
                <p className="text-muted-foreground">
                  Oferty, w których zaznaczono wszystkie zdjęcia, zostaną pominięte —
                  każda oferta musi zachować co najmniej jedno zdjęcie.
                </p>
                {selectionTouchesThumbnail && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-md border border-destructive/50 bg-destructive/5 p-2 text-sm">
                    <Checkbox
                      checked={confirmThumbnail}
                      onCheckedChange={(v) => setConfirmThumbnail(v === true)}
                    />
                    <span>
                      W zaznaczeniu jest <strong>pierwsze zdjęcie (miniatura)</strong>{" "}
                      w {thumbnailOffers.length} {plOffersLoc(thumbnailOffers.length)}:{" "}
                      <span className="font-mono text-xs">
                        {thumbnailOffers
                          .slice(0, 8)
                          .map((o) => o.offerId)
                          .join(", ")}
                        {thumbnailOffers.length > 8 ? " …" : ""}
                      </span>
                      . Potwierdzam usunięcie miniatury w TYCH ofertach — miniaturą
                      zostanie kolejne zdjęcie. Bez zaznaczenia te oferty zostaną
                      pominięte.
                    </span>
                  </label>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          {removeNeedsCount && (
            <div className="space-y-1.5">
              <Label htmlFor="cleanup-remove-count" className="text-xs">
                Wpisz liczbę ofert ({offersWithSelection}), żeby potwierdzić
              </Label>
              <Input
                id="cleanup-remove-count"
                inputMode="numeric"
                value={removeCountText}
                onChange={(e) => setRemoveCountText(e.target.value)}
                className="w-32"
                autoComplete="off"
              />
            </div>
          )}
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRemove(false)}>
              Anuluj
            </Button>
            <Button
              variant={dryRun ? "default" : "destructive"}
              disabled={!removeCountOk}
              onClick={() => void runRemoval()}
            >
              {dryRun ? (
                <>
                  <Eye className="mr-1.5 h-4 w-4" />
                  Pokaż podgląd
                </>
              ) : (
                <>
                  <Trash2 className="mr-1.5 h-4 w-4" />
                  Usuń zdjęcia
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal „Wybierz z listy" */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Wybierz oferty z konta „{activeLabel}"</DialogTitle>
            <DialogDescription>
              Zaznacz oferty — ich ID trafią do pola bez duplikatów.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void loadOffers(0)}
                placeholder="Szukaj po nazwie…"
                className="pl-8"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTERS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={() => void loadOffers(0)}>
              <Search className="mr-1.5 h-4 w-4" />
              Szukaj
            </Button>
          </div>

          <div className="rounded-md border">
            <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs font-medium">
              <Checkbox
                checked={allOnPageSelected}
                onCheckedChange={() =>
                  setPicked((s) => {
                    const n = new Set(s);
                    if (allOnPageSelected) offers.forEach((o) => n.delete(o.id));
                    else offers.forEach((o) => n.add(o.id));
                    return n;
                  })
                }
                aria-label="Zaznacz wszystko na stronie"
              />
              <span className="flex-1">Oferta</span>
            </div>
            <div className="max-h-[45vh] overflow-y-auto">
              {pickerLoading ? (
                <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Ładowanie ofert…
                </div>
              ) : offers.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  Brak ofert dla wybranych filtrów.
                </p>
              ) : (
                offers.map((o) => (
                  <label
                    key={o.id}
                    className="flex cursor-pointer items-center gap-2 border-b px-3 py-2 text-sm last:border-0 hover:bg-muted/40"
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
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{o.name || "—"}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {o.id}
                      </span>
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Zaznaczono: <strong>{picked.size}</strong> · wyników: {totalCount}
            </span>
            <span className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={offset === 0 || pickerLoading}
                onClick={() => void loadOffers(Math.max(0, offset - PAGE_SIZE))}
              >
                Poprzednia
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={offset + offers.length >= totalCount || pickerLoading}
                onClick={() => void loadOffers(offset + PAGE_SIZE)}
              >
                Następna
              </Button>
            </span>
          </div>

          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPickerOpen(false)}>
              Anuluj
            </Button>
            <Button onClick={applyPicked} disabled={picked.size === 0}>
              Dodaj zaznaczone ({picked.size})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Ukryte pole pliku — otwierane przyciskiem „Podmień" na kafelku zdjęcia */}
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={handleReplaceFile}
      />

      {/* Podmiana zdjęcia */}
      <Dialog
        open={replaceTarget !== null}
        onOpenChange={(o) => !o && closeReplace()}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {replaceTarget?.kind === "description"
                ? `Podmiana zdjęcia nr ${replaceTarget?.position} z ${replaceTarget?.total} w OPISIE`
                : `Podmiana zdjęcia nr ${replaceTarget?.position} z ${replaceTarget?.total} w galerii`}
            </DialogTitle>
            <DialogDescription>
              Oferta <span className="font-mono">{replaceTarget?.offerId}</span>
              {replaceTarget?.name ? ` — ${replaceTarget.name}` : ""}.{" "}
              {replaceTarget?.kind === "description"
                ? "Zmienia się wyłącznie ten jeden obraz w treści opisu — tekst, układ sekcji i pozostałe zdjęcia zostają bez zmian."
                : "Zmienia się wyłącznie to jedno zdjęcie; pozostałe i ich kolejność zostają bez zmian."}
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <p className="text-[12px] font-medium text-muted-foreground">
                Obecne
              </p>
              {replaceTarget && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={replaceTarget.oldUrl}
                  alt=""
                  className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain"
                />
              )}
            </div>
            <div className="space-y-1">
              <p className="text-[12px] font-medium text-muted-foreground">
                Nowe
              </p>
              {replacePreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={whiteChoice.chosenPreview ?? replacePreview}
                  alt=""
                  className="aspect-square w-full rounded-lg border border-hairline/40 bg-surface-3 object-contain"
                />
              ) : (
                <div className="flex aspect-square w-full items-center justify-center rounded border border-dashed border-hairline/70 text-xs text-muted-foreground">
                  brak pliku
                </div>
              )}
            </div>
          </div>

          {replaceNote && (
            <p className="text-xs text-muted-foreground">{replaceNote}</p>
          )}
          {whiteChoice.panel}
          {replaceError && (
            <p className="rounded-md border border-destructive/50 bg-destructive/10 p-2 text-xs text-destructive">
              {replaceError}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => replaceInputRef.current?.click()}
            >
              <Upload className="mr-1.5 h-4 w-4" />
              {replaceFile ? "Wybierz inny plik" : "Wybierz plik z dysku"}
            </Button>
          </div>

          {replaceTarget?.kind === "gallery" && replaceTarget?.position === 1 && (
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">
              <Checkbox
                checked={confirmThumbReplace}
                onCheckedChange={(v) => setConfirmThumbReplace(v === true)}
              />
              <span>
                To <strong>miniatura</strong> — zdjęcie widoczne na listach i w
                wyszukiwarce Allegro. Potwierdzam podmianę.
              </span>
            </label>
          )}

          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <Checkbox
              checked={dryRun}
              onCheckedChange={(v) => setDryRun(v === true)}
            />
            <span>
              <strong>Tryb próbny</strong> — sprawdź wszystko, ale nie wgrywaj
              pliku i nie zapisuj zmiany. Odznacz, aby faktycznie podmienić
              zdjęcie w Allegro.
            </span>
          </label>

          {replaceResult && (
            <div className="space-y-1 rounded-md border p-2 text-xs">
              {/* `div`, nie `p` — Badge renderuje `div`, a `div` w `p` psuje hydrację. */}
              <div className="flex items-center gap-1.5 font-medium">
                {replaceResult.status === "ok" ? (
                  <Badge variant="success">Podmieniono</Badge>
                ) : replaceResult.status === "dry-run" ? (
                  <Badge>Tryb próbny</Badge>
                ) : replaceResult.status === "skipped" ? (
                  <Badge variant="warning">Pominięto</Badge>
                ) : replaceResult.status === "pending" ? (
                  <Badge variant="warning">Niepotwierdzone</Badge>
                ) : (
                  <Badge variant="destructive">Błąd</Badge>
                )}
              </div>
              {replaceResult.message && (
                <p className="text-muted-foreground">{replaceResult.message}</p>
              )}
              {replaceResult.status === "ok" && replaceResult.warning && (
                <p className="text-warning-ink">{replaceResult.warning}</p>
              )}
              {replaceResult.status === "ok" && (
                <p className="text-muted-foreground">
                  {replaceTarget?.kind === "description"
                    ? "Poprzedni opis został zapisany — możesz cofnąć zmianę przyciskiem „Przywróć poprzednie opisy”."
                    : "Stara lista zdjęć została zapisana — możesz cofnąć zmianę przyciskiem „Przywróć poprzednie zdjęcia”."}
                </p>
              )}
            </div>
          )}

          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={closeReplace}>
              {replaceResult?.status === "ok" ? "Zamknij" : "Anuluj"}
            </Button>
            <Button
              variant={dryRun ? "default" : "destructive"}
              disabled={
                replaceBusy ||
                !replaceFile ||
                whiteChoice.busy ||
                Boolean(replaceError) ||
                (replaceTarget?.kind === "gallery" &&
                  replaceTarget?.position === 1 &&
                  !confirmThumbReplace)
              }
              onClick={() => void runReplace()}
            >
              {replaceBusy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <ImagePlus className="mr-1.5 h-4 w-4" />
              )}
              {dryRun ? "Sprawdź bez wysyłania" : "Podmień w Allegro"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}
