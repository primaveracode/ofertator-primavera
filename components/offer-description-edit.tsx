"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Ban,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FileText,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Search,
  Square,
  Trash2,
  Upload,
  Wrench,
  XCircle,
  Lightbulb,
} from "lucide-react";

import {
  DEFAULT_DESCRIPTION_MODEL_ID,
  DESCRIPTION_MODELS,
} from "@/config/models";
import { useSettings } from "@/components/settings-provider";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { MountInSteps, OFFSCREEN_ROW, usePaged } from "@/components/ui/show-more";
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
import { DescriptionPreview } from "@/components/description-preview";
import { DescriptionVisualEditor } from "@/components/description-visual-editor";
import {
  ALLOWED_TAGS,
  normalizeDescriptionHtml,
} from "@/lib/allegro-description-html";
import { diffWords } from "@/lib/description-diff";
import {
  collectDescriptionImages,
  countImageSlots,
  validateTemplate,
} from "@/lib/description-template";
import {
  appendIds,
  extractIdsFromFile,
  extractIdsFromPastedText,
  plOffers,
  uniqueNonEmptyLines,
} from "@/lib/parse-offer-ids";
import { runWithConcurrency } from "@/lib/concurrency";
import { useSessionRef, useSessionState } from "@/lib/session-state";
import { exportTableCsv, exportTableXlsx, type TableCell } from "@/lib/export-table";
import { cn } from "@/lib/utils";
import type {
  DescriptionApplyResponse,
  DescriptionApplyResult,
  DescriptionEditMode,
  DescriptionItemDiff,
  DescriptionOperation,
  DescriptionPreviewItem,
  DescriptionPreviewResponse,
  DescriptionProtection,
  DescriptionTemplate,
  ListOffersResponse,
  OfferListItem,
} from "@/types";

const PAGE_SIZE = 100;
/** Ile ofert zapisujemy w jednym żądaniu (serwer przyjmuje maks. 10). */
const APPLY_CHUNK = 5;
const RESULTS_PAGE = 100;
const NO_RESULTS: DescriptionApplyResult[] = [];
/** Ile paczek zapisu leci naraz. */
const APPLY_PARALLEL = 3;
/** Ile ofert przywracamy w jednym żądaniu (serwer przyjmuje maks. 10). */
const RESTORE_CHUNK = 10;
/** Od ilu ofert przywrócenie wymaga wpisania liczby (jak w innych zakładkach). */
const RESTORE_TYPE_COUNT_MIN = 25;
/** Od tylu ofert realny zapis opisów wymaga wpisania ich liczby (jak przywracanie). */
const APPLY_TYPE_COUNT_MIN = 25;

/** Odpowiedź, której nie da się przeczytać, albo 5xx przy zapisie = stan NIEZNANY. */
const UNKNOWN_STATE_NOTE =
  "NIE WIADOMO, czy zapis doszedł do Allegro — sprawdź opis oferty (albo przygotuj podgląd ponownie), zanim ponowisz.";

/** Polskie etykiety statusów w raporcie zapisu i przywracania. */
const APPLY_STATUS_LABELS: Record<DescriptionApplyResult["status"], string> = {
  ok: "zapisano",
  pending: "niepotwierdzone",
  "dry-run": "próbnie",
  skipped: "pominięte",
  error: "błąd",
};
/** Ile ofert przeliczamy naraz w podglądzie: bez AI (sam odczyt z Allegro) i z AI (płatne wywołanie). */
const PREVIEW_PARALLEL = 8;
const PREVIEW_PARALLEL_AI = 5;

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "ACTIVE", label: "Aktywne" },
  { value: "ENDED", label: "Zakończone" },
  { value: "INACTIVE", label: "Nieaktywne (szkice)" },
  { value: "ALL", label: "Wszystkie" },
];

type StructuralKind =
  | "none"
  | "layoutTemplate"
  | "addSection-end"
  | "addSection-start"
  | "replaceSection"
  | "template";

const STRUCTURAL_OPTIONS: { value: StructuralKind; label: string }[] = [
  {
    value: "layoutTemplate",
    label: "Ułóż CAŁY opis według szablonu (edytor wizualny)",
  },
  { value: "none", label: "Brak — tylko zamiany tekstu" },
  { value: "addSection-end", label: "Dodaj sekcję na KOŃCU opisu" },
  { value: "addSection-start", label: "Dodaj sekcję na POCZĄTKU opisu" },
  { value: "replaceSection", label: "Podmień sekcję zawierającą frazę" },
  { value: "template", label: "Podmień CAŁY tekst opisu szablonem (HTML)" },
];

/**
 * Szablon startowy. Pierwsza sekcja trzyma nazwę oferty przez znacznik
 * `{{nazwa}}` — bez tego masowy szablon skasowałby cechę wariantu i
 * weryfikacja ochrony zablokowałaby zapis (i słusznie).
 */
function starterTemplate(): DescriptionTemplate {
  return {
    sections: [
      { key: "start-1", layout: "TEXT", texts: ["<h1>{{nazwa}}</h1>"] },
      {
        key: "start-2",
        layout: "IMAGE_TEXT",
        texts: ["<h2>O produkcie</h2><p>Wpisz tu wspólny opis produktu.</p>"],
      },
    ],
  };
}

/** Przełączniki ochrony (same pola logiczne — listy fraz mają własne pola). */
type ProtectionFlag =
  | "freezeHeadings"
  | "freezeOfferName"
  | "freezeColorWords"
  | "verifyAfterEdit";

const PROTECTION_FLAGS: { key: ProtectionFlag; label: string }[] = [
  { key: "freezeHeadings", label: "Nie zmieniaj treści nagłówków <h1>/<h2>" },
  {
    key: "freezeOfferName",
    label: "Zamroź nazwę oferty i jej wyróżniki (marka, pojemność)",
  },
  {
    key: "freezeColorWords",
    label: "Zamroź nazwy kolorów (wbudowany słownik PL/EN)",
  },
  {
    key: "verifyAfterEdit",
    label: "Nie zapisuj oferty, jeśli chroniona fraza zniknęła",
  },
];

interface ReplaceRule {
  key: string;
  find: string;
  replaceWith: string;
  useRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

/**
 * Domyślna ochrona w UI. Świadoma kopia `DEFAULT_PROTECTION` z
 * `lib/description-edit.ts` — tamten moduł to silnik serwerowy i nie chcemy go
 * ciągnąć do bundla przeglądarki. Serwer i tak nakłada własne domyślne wartości
 * na to, co przyjdzie z UI, więc rozjazd może zmienić tylko wstępne zaznaczenia.
 */
const DEFAULT_PROTECTION_UI: DescriptionProtection = {
  freezeHeadings: true,
  freezeOfferName: true,
  freezeColorWords: true,
  frozenPhrases: [],
  frozenRegexes: [],
  verifyAfterEdit: true,
};

function newRule(): ReplaceRule {
  return {
    key: Math.random().toString(36).slice(2, 9),
    find: "",
    replaceWith: "",
    useRegex: false,
    caseSensitive: false,
    wholeWord: false,
  };
}

function statusBadge(status?: string) {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return <Badge variant="success">Aktywna</Badge>;
  if (s === "ENDED") return <Badge variant="secondary">Zakończona</Badge>;
  if (s === "INACTIVE") return <Badge variant="warning">Szkic</Badge>;
  if (s === "ACTIVATING") return <Badge>Aktywuje się</Badge>;
  return <Badge variant="secondary">{status || "—"}</Badge>;
}

/** Różnica słowo po słowie — dodane na zielono, usunięte przekreślone. */
function DiffText({ before, after }: { before?: string; after?: string }) {
  const parts = React.useMemo(
    () => diffWords(before ?? "", after ?? ""),
    [before, after],
  );
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed">
      {parts.map((p, i) => (
        <span
          key={i}
          className={cn(
            p.kind === "add" && "rounded bg-success/25 text-foreground",
            p.kind === "del" &&
              "rounded bg-destructive/15 text-muted-foreground line-through",
          )}
        >
          {p.value}
        </span>
      ))}
    </p>
  );
}

function diffLabel(kind: DescriptionItemDiff["kind"]) {
  if (kind === "modified") return <Badge variant="warning">zmieniony</Badge>;
  if (kind === "added") return <Badge variant="success">dodany</Badge>;
  if (kind === "removed") return <Badge variant="destructive">usunięty</Badge>;
  return <Badge variant="secondary">bez zmian</Badge>;
}

export function OfferDescriptionEdit() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);
  const activeId = allegro?.activeId ?? null;
  const activeLabel =
    accounts.find((a) => a.id === activeId)?.label ?? allegro?.activeLabel ?? "—";
  /**
   * Stan, który PRZEŻYWA zmianę zakładki (`main-tabs` odmontowuje nieaktywne) — osobno
   * dla każdego konta. Wcześniej wyjście z zakładki gubiło podgląd, raport zapisu i listę
   * do „Przywróć poprzednie opisy”, a rozpoczęty przebieg (w trybie AI płatny) biegł dalej
   * do stanu, którego już nie było (audyt 10.11, M14). Teraz przebieg kończy się w tle,
   * wyniki czekają po powrocie, a „Przerwij” działa (kontrolery w `useSessionRef`).
   */
  const sk = (name: string) => `descriptions:${activeId ?? "brak-konta"}:${name}`;

  // --- Wejście: ID ofert ---
  const [text, setText] = useSessionState(sk("text"), "");
  const fileRef = React.useRef<HTMLInputElement>(null);

  // --- Definicja zmiany ---
  const [mode, setMode] = React.useState<DescriptionEditMode>("manual");
  const [rules, setRules] = React.useState<ReplaceRule[]>([newRule()]);
  // Domyślnie od razu edytor wizualny — to jest główny sposób pracy w tej
  // zakładce, więc nie może być schowany za rozwijaną listą.
  const [structuralKind, setStructuralKind] =
    React.useState<StructuralKind>("layoutTemplate");
  const [rulesOpen, setRulesOpen] = React.useState(false);
  const [structuralHtml, setStructuralHtml] = React.useState("");
  const [matchPhrase, setMatchPhrase] = React.useState("");
  const [template, setTemplate] = React.useState<DescriptionTemplate>(starterTemplate);
  const [instruction, setInstruction] = React.useState("");
  const [model, setModel] = React.useState(DEFAULT_DESCRIPTION_MODEL_ID);

  // --- Ochrona wariantów ---
  const [protection, setProtection] =
    React.useState<DescriptionProtection>(DEFAULT_PROTECTION_UI);
  const [frozenPhrasesText, setFrozenPhrasesText] = React.useState("");
  const [frozenRegexText, setFrozenRegexText] = React.useState("");
  const [protectionOpen, setProtectionOpen] = React.useState(false);
  const [normalizeUntouched, setNormalizeUntouched] = React.useState(false);

  // --- Podgląd ---
  const [previewing, setPreviewing] = useSessionState(sk("previewing"), false);
  const [progress, setProgress] = useSessionState(sk("progress"), () => ({ done: 0, total: 0 }));
  const [items, setItems] = useSessionState<DescriptionPreviewItem[]>(sk("items"), () => []);
  const pagedItems = usePaged(items);
  const [tokens, setTokens] = useSessionState(sk("tokens"), () => ({ input: 0, output: 0 }));
  const [selected, setSelected] = useSessionState<Set<string>>(sk("selected"), () => new Set());
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  /**
   * Oferty, dla których użytkownik ŚWIADOMIE zaakceptował utratę chronionej
   * frazy. Bramka utraty frazy jest miękka (patrz `okIfPhraseLossAccepted`),
   * więc nadpisanie dotyczy POJEDYNCZEJ oferty i nie osłabia ochrony
   * pozostałych. Bramek twardych — format Allegro i zmiana obrazów w opisie —
   * to nie dotyczy; serwer sprawdza je ponownie przy zapisie.
   */
  const [acceptPhraseLoss, setAcceptPhraseLoss] = useSessionState<Set<string>>(
    sk("acceptPhraseLoss"),
    () => new Set(),
  );
  const [showHtml, setShowHtml] = React.useState<Set<string>>(new Set());
  /** Jak pokazać wynik: układ jak na Allegro albo różnice słowo po słowie. */
  const [previewMode, setPreviewMode] = React.useState<"visual" | "diff">("visual");
  const abortRef = useSessionRef<AbortController | null>(sk("previewAbort"), null);
  /**
   * Trwa zapis albo przywracanie (L18). Ref, nie stan: dwa szybkie kliknięcia przed
   * kolejnym renderem przechodziły przez `disabled` i odpalały dwa przebiegi naraz.
   */
  const writeBusyRef = useSessionRef(sk("writeBusy"), false);
  const [confirmPreview, setConfirmPreview] = React.useState(false);

  // --- Zapis ---
  const [dryRun, setDryRun] = React.useState(true);
  const [confirmApply, setConfirmApply] = React.useState(false);
  const [applying, setApplying] = useSessionState(sk("applying"), false);
  const [applyResults, setApplyResults] = useSessionState<DescriptionApplyResult[] | null>(
    sk("applyResults"),
    null,
  );
  // Do DOM porcja wyników; liczniki, ponawianie i eksport liczone z całości.
  const pagedApplyResults = usePaged(applyResults ?? NO_RESULTS, RESULTS_PAGE);
  const [lastApplyWasDryRun, setLastApplyWasDryRun] = useSessionState(sk("lastApplyWasDryRun"), true);
  /**
   * Skąd pochodzi raport w `applyResults`. Raport PRZYWRACANIA nie może prowadzić
   * do dialogu zapisu edycji — „Ponów” zapisałoby edycję ponownie i nadpisało
   * przywrócony opis (audyt 10.11, H5).
   */
  const [resultsKind, setResultsKind] = useSessionState<"apply" | "restore">(sk("resultsKind"), "apply");
  /** Wpisana liczba ofert — potwierdzenie zapisu od `APPLY_TYPE_COUNT_MIN` ofert (zasada 4). */
  const [applyCountText, setApplyCountText] = React.useState("");
  const applyAbortRef = useSessionRef<AbortController | null>(sk("applyAbort"), null);
  /**
   * Oferty, którym W TEJ SESJI zapisaliśmy opis (także „niepotwierdzone").
   * Tylko je obejmuje „Przywróć poprzednie opisy" — wcześniej przycisk po
   * przebiegu próbnym brał WSZYSTKIE zaznaczone oferty i nadpisywał je kopią
   * sprzed nawet 180 dni.
   */
  const [savedThisSession, setSavedThisSession] = useSessionState<Set<string>>(
    sk("savedThisSession"),
    () => new Set(),
  );
  /** Podgląd przywracania (tryb próbny serwera) — null = dialog zamknięty. */
  const [restorePreview, setRestorePreview] = React.useState<
    DescriptionApplyResult[] | null
  >(null);
  const [restoreCountText, setRestoreCountText] = React.useState("");

  // --- Modal „Wybierz z listy" ---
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
    () => DESCRIPTION_MODELS.find((m) => m.id === model) ?? DESCRIPTION_MODELS[0],
    [model],
  );
  const estimatedCost = (validIds.length * selectedModel.costPer100) / 100;

  /** Podgląd tego, co realnie poleci do Allegro po normalizacji HTML-a. */
  const htmlPreview = React.useMemo(() => {
    if (!structuralHtml.trim()) return null;
    return normalizeDescriptionHtml(structuralHtml);
  }, [structuralHtml]);

  const operations = React.useMemo<DescriptionOperation[]>(() => {
    const ops: DescriptionOperation[] = [];
    for (const r of rules) {
      if (!r.find.trim()) continue;
      ops.push({
        type: "replace",
        find: r.find,
        replaceWith: r.replaceWith,
        useRegex: r.useRegex,
        caseSensitive: r.caseSensitive,
        wholeWord: r.wholeWord,
      });
    }
    if (structuralKind === "addSection-end" && structuralHtml.trim()) {
      ops.push({ type: "addSection", html: structuralHtml, position: "end" });
    }
    if (structuralKind === "addSection-start" && structuralHtml.trim()) {
      ops.push({ type: "addSection", html: structuralHtml, position: "start" });
    }
    if (structuralKind === "replaceSection" && structuralHtml.trim() && matchPhrase.trim()) {
      ops.push({ type: "replaceSection", html: structuralHtml, matchPhrase });
    }
    if (structuralKind === "template" && structuralHtml.trim()) {
      ops.push({ type: "template", html: structuralHtml });
    }
    if (structuralKind === "layoutTemplate" && template.sections.length > 0) {
      ops.push({ type: "layoutTemplate", template });
    }
    return ops;
  }, [rules, structuralKind, structuralHtml, matchPhrase, template]);

  /** Problemy szablonu — pokazujemy je od razu, nie po starcie przetwarzania. */
  const templateProblems = React.useMemo(
    () => (structuralKind === "layoutTemplate" ? validateTemplate(template) : []),
    [structuralKind, template],
  );
  const templateImageSlots = React.useMemo(
    () => countImageSlots(template),
    [template],
  );
  /**
   * Zdjęcia pierwszej wczytanej oferty — pokazujemy je w slotach szablonu, żeby
   * było widać, KTÓRE zdjęcie trafi w które miejsce.
   */
  const sampleImages = React.useMemo(
    () => collectDescriptionImages(items[0]?.original ?? null),
    [items],
  );

  /** Przełącza jeden logiczny przełącznik ochrony (bez klucza wyliczanego w spreadzie). */
  const toggleFlag = React.useCallback((key: ProtectionFlag) => {
    setProtection((p) => {
      const next: DescriptionProtection = { ...p };
      next[key] = !p[key];
      return next;
    });
  }, []);

  const effectiveProtection = React.useMemo<DescriptionProtection>(
    () => ({
      ...protection,
      frozenPhrases: uniqueNonEmptyLines(frozenPhrasesText),
      frozenRegexes: uniqueNonEmptyLines(frozenRegexText),
    }),
    [protection, frozenPhrasesText, frozenRegexText],
  );

  // --- Wejście: plik / lista / czyszczenie ---
  const handleClear = () => {
    setText("");
    setItems([]);
    setApplyResults(null);
    setSelected(new Set());
    setAcceptPhraseLoss(new Set());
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

  /** Wklejanie kolumny z Excela — jak w „Analizie zaśmieconych ofert". */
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

  // --- Podgląd zmian ---
  const requestPreview = () => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (validIds.length === 0) {
      toast.error("Wpisz ID ofert (same cyfry, jedno w linii).");
      return;
    }
    if (mode === "manual" && operations.length === 0) {
      toast.error("Zdefiniuj zmianę: reguła zamiany albo treść sekcji/szablonu.");
      return;
    }
    if (mode === "ai" && instruction.trim().length < 5) {
      toast.error("Opisz, co model ma zmienić w opisach.");
      return;
    }
    // W trybie AI każda oferta to płatne wywołanie — pytamy o zgodę na koszt.
    if (mode === "ai") setConfirmPreview(true);
    else void runPreview();
  };

  const runPreview = async () => {
    setConfirmPreview(false);
    if (!activeId) return;
    // Blokada ponownego wejścia (L18): trwa podgląd albo zapis — drugi przebieg nie startuje.
    if (abortRef.current || writeBusyRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setPreviewing(true);
    setItems([]);
    setApplyResults(null);
    setSelected(new Set());
    setAcceptPhraseLoss(new Set());
    setExpanded(new Set());
    setTokens({ input: 0, output: 0 });
    setProgress({ done: 0, total: validIds.length });

    let input = 0;
    let output = 0;

    /*
     * Po jednej ofercie na żądanie (dokładny progres, przerwanie, w trybie AI
     * kontrola kosztu w trakcie), ale KILKA żądań naraz — wcześniej szły ściśle
     * jedno po drugim. Wyniki trafiają na ekran porcjami, nie po każdej ofercie.
     */
    const parallel = mode === "ai" ? PREVIEW_PARALLEL_AI : PREVIEW_PARALLEL;
    let cursor = 0;
    let done = 0;
    let stopError: string | null = null;
    let buffer: DescriptionPreviewItem[] = [];
    const flush = () => {
      const batch = buffer;
      buffer = [];
      setTokens({ input, output });
      setProgress({ done, total: validIds.length });
      if (batch.length === 0) return;
      setItems((prev) => prev.concat(batch));
      // Do zapisu zaznaczamy tylko oferty, które przeszły wszystkie kontrole.
      setSelected((prev) => {
        const next = new Set(prev);
        for (const item of batch) if (item.ok) next.add(item.offerId);
        return next;
      });
    };
    const worker = async () => {
      while (!controller.signal.aborted && !stopError && cursor < validIds.length) {
        const offerId = validIds[cursor++];
        try {
          const res = await fetch("/api/descriptions/preview", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              accountId: activeId,
              offerIds: [offerId],
              mode,
              operations,
              instruction,
              model,
              protection: effectiveProtection,
              normalizeUntouched,
            }),
            signal: controller.signal,
          });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data) {
            stopError = data?.error || "Nie udało się przygotować podglądu.";
            return;
          }
          const r = data as DescriptionPreviewResponse;
          input += r.inputTokens ?? 0;
          output += r.outputTokens ?? 0;
          buffer.push(...r.items);
          done++;
        } catch (err) {
          if ((err as Error)?.name === "AbortError") return;
          stopError = "Błąd połączenia w trakcie przygotowania podglądu.";
          return;
        }
      }
    };

    const timer = setInterval(flush, 500);
    try {
      await Promise.all(Array.from({ length: parallel }, () => worker()));
    } finally {
      clearInterval(timer);
      flush();
      setPreviewing(false);
      abortRef.current = null;
    }
    if (stopError) toast.error(stopError);

    if (controller.signal.aborted) toast.warning("Podgląd przerwany.");
  };

  const abortPreview = () => {
    abortRef.current?.abort();
    setPreviewing(false);
  };

  const toggleSelected = (offerId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) next.delete(offerId);
      else next.add(offerId);
      return next;
    });

  /**
   * Czy ofertę wolno zapisać: albo przeszła wszystkie kontrole, albo jedyną
   * przeszkodą była utrata chronionej frazy i użytkownik ją zaakceptował.
   */
  const isSaveable = (item: DescriptionPreviewItem) =>
    item.ok ||
    (item.okIfPhraseLossAccepted && acceptPhraseLoss.has(item.offerId));

  const togglePhraseLoss = (offerId: string) =>
    setAcceptPhraseLoss((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) {
        next.delete(offerId);
        // Zdjęcie zgody musi też odznaczyć ofertę — inaczej zostałaby
        // zaznaczona do zapisu bez podstawy, która ją odblokowała.
        setSelected((sel) => {
          const s2 = new Set(sel);
          s2.delete(offerId);
          return s2;
        });
      } else {
        next.add(offerId);
      }
      return next;
    });

  const toggleExpanded = (offerId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(offerId)) next.delete(offerId);
      else next.add(offerId);
      return next;
    });

  const toggleHtml = (key: string) =>
    setShowHtml((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const changedCount = items.filter((i) => i.changed).length;
  const readyCount = items.filter((i) => isSaveable(i)).length;
  const problemCount = items.filter(
    (i) => i.error || (!isSaveable(i) && i.changed),
  ).length;

  // --- Zapis ---
  const requestApply = () => {
    if (selected.size === 0) {
      toast.error("Nie zaznaczono żadnej oferty do zapisania.");
      return;
    }
    setApplyCountText("");
    setConfirmApply(true);
  };

  const runApply = async () => {
    setConfirmApply(false);
    if (!activeId) return;

    const payload = items
      .filter((i) => selected.has(i.offerId) && i.proposed && isSaveable(i))
      .map((i) => ({
        offerId: i.offerId,
        description: i.proposed!,
        // Serwer odmówi, gdy opis w Allegro zmienił się po podglądzie.
        baseFingerprint: i.baseFingerprint,
      }));

    if (payload.length === 0) {
      toast.error("Zaznaczone oferty nie mają poprawnej propozycji zmiany.");
      return;
    }

    // Blokada ponownego wejścia (L18): drugi zapis nie startuje, póki trwa pierwszy (albo przywracanie).
    if (writeBusyRef.current) return;
    writeBusyRef.current = true;

    const wasDryRun = dryRun;
    const controller = new AbortController();
    applyAbortRef.current = controller;
    setApplying(true);
    setApplyResults(null);
    setResultsKind("apply");
    setLastApplyWasDryRun(wasDryRun);
    const collected: DescriptionApplyResult[] = [];

    const chunks: (typeof payload)[] = [];
    for (let i = 0; i < payload.length; i += APPLY_CHUNK) {
      chunks.push(payload.slice(i, i + APPLY_CHUNK));
    }

    /** Paczka, której nie wysłano — zostaje w raporcie i w „Ponów". */
    const notAttempted = (chunk: typeof payload, why: string) =>
      chunk.map((it) => ({
        offerId: it.offerId,
        status: "skipped" as const,
        message: `Nie podjęto próby — ${why}.`,
      }));

    try {
      // APPLY_PARALLEL paczek naraz (serwer w paczce robi 5 ofert równolegle).
      let stopReason: string | null = null;
      await runWithConcurrency(chunks, APPLY_PARALLEL, async (chunk) => {
        if (controller.signal.aborted) stopReason = stopReason ?? "przebieg przerwany";
        if (stopReason) {
          collected.push(...notAttempted(chunk, stopReason));
          setApplyResults([...collected]);
          return;
        }
        let batch: DescriptionApplyResult[];
        try {
          const res = await fetch("/api/descriptions/apply", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountId: activeId, items: chunk, dryRun: wasDryRun }),
            signal: controller.signal,
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data && Array.isArray(data.results)) {
            batch = (data as DescriptionApplyResponse).results;
          } else {
            const unknown = !wasDryRun && (!data || res.status >= 500);
            batch = chunk.map((it) => ({
              offerId: it.offerId,
              status: "error" as const,
              message:
                (data?.error ?? `Serwer odpowiedział błędem (HTTP ${res.status}).`) +
                (unknown ? ` ${UNKNOWN_STATE_NOTE}` : ""),
            }));
            // Odmowa całego żądania (4xx z treścią) dotyczy też kolejnych paczek.
            if (res.status >= 400 && res.status < 500 && data?.error) {
              stopReason = `serwer odmówił: ${data.error}`;
            }
          }
        } catch (err) {
          const aborted = (err as Error)?.name === "AbortError";
          batch = chunk.map((it) => ({
            offerId: it.offerId,
            status: "error" as const,
            message: aborted
              ? `Przerwano w trakcie wysyłki. ${wasDryRun ? "" : UNKNOWN_STATE_NOTE}`.trim()
              : wasDryRun
                ? "Błąd połączenia."
                : `Brak odpowiedzi serwera. ${UNKNOWN_STATE_NOTE}`,
          }));
        }
        collected.push(...batch);
        if (!wasDryRun) {
          const written = batch
            .filter((r) => r.status === "ok" || r.status === "pending")
            .map((r) => r.offerId);
          if (written.length > 0) {
            setSavedThisSession((prev) => new Set([...prev, ...written]));
          }
        }
        setApplyResults([...collected]);
      });

      const ok = collected.filter((r) => r.status === "ok").length;
      const pending = collected.filter((r) => r.status === "pending").length;
      const skipped = collected.filter((r) => r.status === "skipped").length;
      const errors = collected.filter((r) => r.status === "error").length;

      if (controller.signal.aborted) {
        toast.warning(`Zapis przerwany. Zapisane: ${ok}, niepotwierdzone: ${pending}, pozostałe w raporcie.`);
      } else if (wasDryRun) {
        toast.success("Przeliczono bez wysyłania — nic nie trafiło do Allegro.");
      } else if (pending > 0) {
        // Niepotwierdzone NIGDY nie wchodzi do komunikatu o sukcesie.
        toast.warning(
          `Zapisane i potwierdzone: ${ok}. NIEPOTWIERDZONE: ${pending} — sprawdź te opisy w Allegro.` +
            (skipped || errors ? ` Pominięte: ${skipped}, błędy: ${errors}.` : ""),
        );
      } else if (errors === 0 && skipped === 0) {
        toast.success(`Zapisano opisy w ${ok} ${plOffers(ok)} — potwierdzone odczytem z Allegro.`);
      } else {
        toast.warning(
          `Zakończono: zapisane ${ok}, pominięte ${skipped}, błędy ${errors}.`,
        );
      }
    } finally {
      setApplying(false);
      applyAbortRef.current = null;
      writeBusyRef.current = false;
    }
  };

  const abortApply = () => {
    applyAbortRef.current?.abort();
  };

  // Realny zapis od 25 ofert wymaga wpisania liczby (zasada domu 4; audyt 10.11, M15). Tryb próbny — nie.
  const applyNeedsCount = !dryRun && selected.size >= APPLY_TYPE_COUNT_MIN;
  const applyCountOk = !applyNeedsCount || applyCountText.trim() === String(selected.size);

  /** Do ponowienia: błędy, niepotwierdzone i oferty, do których nie podjęto próby. */
  const retryableIds = (applyResults ?? [])
    .filter(
      (r) =>
        r.status === "error" ||
        r.status === "pending" ||
        (r.status === "skipped" && (r.message ?? "").startsWith("Nie podjęto próby")),
    )
    .map((r) => r.offerId);

  const retryFailed = () => {
    // Raport przywracania: ponawiamy PRZYWRACANIE (podgląd + dialog), nigdy zapis edycji.
    // Nieprzywrócone oferty nadal są w `savedThisSession`, więc podgląd obejmie właśnie je.
    if (resultsKind === "restore") {
      void restorePrevious();
      return;
    }
    const failed = retryableIds.filter((id) => items.some((i) => i.offerId === id));
    if (failed.length === 0) return;
    setSelected(new Set(failed));
    toast.info(`Do ponowienia: ${failed.length} ${plOffers(failed.length)}.`);
    setApplyCountText("");
    setConfirmApply(true);
  };

  /** Raport podglądu i zapisu: jeden wiersz na ofertę (CSV/XLSX). */
  const exportReport = async (kind: "csv" | "xlsx") => {
    const byId = new Map((applyResults ?? []).map((r) => [r.offerId, r]));
    // Mapa zamiast `items.find` na wiersz: przy 5 000 ofert eksport blokował kartę na ~1 s. Pierwszy wygrywa, jak w `find`.
    const itemById = new Map<string, DescriptionPreviewItem>();
    for (const i of items) if (!itemById.has(i.offerId)) itemById.set(i.offerId, i);
    const ids = Array.from(new Set([...items.map((i) => i.offerId), ...byId.keys()]));
    const headers = [
      "ID oferty",
      "Nazwa",
      "Zmieniony w podglądzie",
      "Gotowy do zapisu",
      "Uwagi z podglądu",
      lastApplyWasDryRun ? "Wynik (tryb próbny)" : "Wynik zapisu",
      "Komunikat",
    ];
    const rows: TableCell[][] = ids.map((id) => {
      const it = itemById.get(id);
      const r = byId.get(id);
      return [
        id,
        it?.name ?? "",
        it ? (it.changed ? "tak" : "nie") : "",
        it ? (isSaveable(it) ? "tak" : "nie") : "",
        it ? [it.error, ...it.warnings].filter(Boolean).join(" • ") : "",
        r ? APPLY_STATUS_LABELS[r.status] ?? r.status : "",
        r?.message ?? "",
      ];
    });
    try {
      if (kind === "csv") exportTableCsv(headers, rows, "edycja-opisow.csv");
      else await exportTableXlsx(headers, rows, "edycja-opisow.xlsx", "Edycja opisów");
    } catch {
      toast.error("Nie udało się wyeksportować raportu.");
    }
  };

  /** Wysyła przywracanie paczkami; `dry` = tylko podgląd (serwer nic nie zapisuje). */
  const callRestore = async (
    list: { offerId: string; backupTimestamp?: number; baseFingerprint?: string }[],
    dry: boolean,
  ): Promise<DescriptionApplyResult[]> => {
    const out: DescriptionApplyResult[] = [];
    for (let i = 0; i < list.length; i += RESTORE_CHUNK) {
      const batch = list.slice(i, i + RESTORE_CHUNK);
      try {
        const res = await fetch("/api/descriptions/restore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accountId: activeId, items: batch, dryRun: dry }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data && Array.isArray(data.results)) {
          out.push(...(data as DescriptionApplyResponse).results);
        } else {
          const unknown = !dry && (!data || res.status >= 500);
          out.push(
            ...batch.map((it) => ({
              offerId: it.offerId,
              status: "error" as const,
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
            message: dry ? "Błąd połączenia." : `Brak odpowiedzi serwera. ${UNKNOWN_STATE_NOTE}`,
          })),
        );
      }
    }
    return out;
  };

  /** Krok 1 przywracania: PODGLĄD — tylko oferty zapisane w tej sesji. */
  const restorePrevious = async () => {
    if (!activeId) return;
    const ids = Array.from(savedThisSession);
    if (ids.length === 0) {
      toast.error(
        "Przywracanie obejmuje oferty, którym zapisano opis w tej sesji — tu nie zapisano jeszcze żadnej.",
      );
      return;
    }
    if (writeBusyRef.current) return; // L18: trwa zapis albo przywracanie
    writeBusyRef.current = true;
    setApplying(true);
    try {
      const preview = await callRestore(
        ids.map((offerId) => ({ offerId })),
        true,
      );
      setRestoreCountText("");
      setRestorePreview(preview);
    } finally {
      setApplying(false);
      writeBusyRef.current = false;
    }
  };

  const restoreReady = (restorePreview ?? []).filter(
    (r) => r.status === "dry-run" && typeof r.backupTimestamp === "number",
  );
  const restoreNeedsCount = restoreReady.length >= RESTORE_TYPE_COUNT_MIN;
  const restoreCountOk =
    !restoreNeedsCount || restoreCountText.trim() === String(restoreReady.length);

  /** Krok 2 przywracania: zapis — dopiero po potwierdzeniu w dialogu. */
  const runRestore = async () => {
    const list = restoreReady.map((r) => ({
      offerId: r.offerId,
      backupTimestamp: r.backupTimestamp,
      // Odcisk opisu z podglądu — serwer odmówi, gdy opis zmienił się od tamtej chwili (audyt 10.11, L17).
      baseFingerprint: r.baseFingerprint,
    }));
    setRestorePreview(null);
    if (list.length === 0 || !activeId) return;
    if (writeBusyRef.current) return; // L18: trwa zapis albo przywracanie
    writeBusyRef.current = true;
    setApplying(true);
    try {
      const out = await callRestore(list, false);
      setApplyResults(out);
      setResultsKind("restore");
      setLastApplyWasDryRun(false);
      const restored = out.filter((r) => r.status === "ok").map((r) => r.offerId);
      if (restored.length > 0) {
        setSavedThisSession((prev) => {
          const next = new Set(prev);
          for (const id of restored) next.delete(id);
          return next;
        });
      }
      const ok = restored.length;
      const pending = out.filter((r) => r.status === "pending").length;
      const errors = out.filter((r) => r.status === "error").length;
      if (pending > 0 || errors > 0) {
        toast.warning(
          `Przywrócono: ${ok}. Niepotwierdzone: ${pending}, błędy: ${errors} — szczegóły w raporcie.`,
        );
      } else {
        toast.success(`Przywrócono opisy w ${ok} ${plOffers(ok)} — potwierdzone odczytem z Allegro.`);
      }
    } finally {
      setApplying(false);
      writeBusyRef.current = false;
    }
  };

  // --- Allegro nieskonfigurowane ---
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
            Masowa edycja opisów wymaga połączenia z Allegro. Skonfiguruj
            integrację i zaloguj konto (szczegóły w README / „Ustawienia").
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Masowa edycja opisów"
        description={
          <>
              Pobiera opisy wskazanych ofert, wprowadza zmianę i — po Twoim
              zatwierdzeniu — zapisuje je z powrotem w Allegro. Nazwa produktu,
              linia i kolor są chronione przed nadpisaniem.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader title="Zakres i zmiana" />
        </CardHeader>

        <CardContent className="space-y-4">
          {/* --- ID ofert --- */}
          <div className="space-y-1">
            <Label htmlFor="desc-ids">ID ofert do edycji (jedno na linię):</Label>
            <p className="text-xs text-muted-foreground">
              Edytowane są dokładnie te oferty, które podasz — nic nie jest
              dobierane automatycznie.
            </p>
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
            id="desc-ids"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePasteIds}
            placeholder="Wklej kolumnę z Excela albo wpisz ID, każde w nowej linii..."
            className="min-h-[160px] font-mono text-sm"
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

          <Separator />

          {/* --- Tryb --- */}
          <div className="space-y-2">
            <Label>Tryb edycji</Label>
            <div className="inline-flex flex-wrap gap-1 inset-surface rounded-lg p-1">
              <button
                type="button"
                onClick={() => setMode("manual")}
                aria-pressed={mode === "manual"}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-[width,height,opacity,transform,color,background-color,border-color] duration-200 ease-atelier",
                  mode === "manual"
                    ? "bg-champagne/14 text-champagne-ink ring-1 ring-inset ring-champagne/40"
                    : "text-muted-foreground hover:bg-surface-3/70 hover:text-foreground",
                )}
              >
                <Wrench className="h-4 w-4" />
                Bez API — mechanicznie
              </button>
              <button
                type="button"
                onClick={() => setMode("ai")}
                aria-pressed={mode === "ai"}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-[width,height,opacity,transform,color,background-color,border-color] duration-200 ease-atelier",
                  mode === "ai"
                    ? "bg-champagne/14 text-champagne-ink ring-1 ring-inset ring-champagne/40"
                    : "text-muted-foreground hover:bg-surface-3/70 hover:text-foreground",
                )}
              >
                <Bot className="h-4 w-4" />
                Z API Anthropic — inteligentnie
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              {mode === "manual"
                ? "Zamiany i podmiany wykonywane dosłownie, bez żadnych połączeń zewnętrznych. Darmowe, szybkie i w pełni przewidywalne. Warianty chroni na podstawie reguł poniżej."
                : "Model czyta opis każdej oferty i sam rozpoznaje nazwę produktu, linię i kolor, stosując zmianę do pozostałej treści. Jedno płatne wywołanie na ofertę."}
            </p>
          </div>

          {/* --- Tryb bez API --- */}
          {mode === "manual" && (
            <div className="space-y-4 inset-surface rounded-lg p-4">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setRulesOpen((v) => !v)}
                  className="flex items-center gap-1.5 text-sm font-medium"
                >
                  {rulesOpen ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                  Znajdź i zamień w istniejącym tekście (opcjonalnie)
                </button>
                {rulesOpen && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setRules((r) => [...r, newRule()])}
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Dodaj regułę
                  </Button>
                )}
              </div>

              {rulesOpen &&
                rules.map((rule, idx) => (
                <div
                  key={rule.key}
                  className="space-y-2 rounded-lg border border-hairline/60 bg-surface-2/60 p-3"
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Szukany tekst</Label>
                      <Input
                        value={rule.find}
                        onChange={(e) =>
                          setRules((rs) =>
                            rs.map((r) =>
                              r.key === rule.key ? { ...r, find: e.target.value } : r,
                            ),
                          )
                        }
                        placeholder="np. Wysyłka w 48h"
                        className="font-mono text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Zamień na</Label>
                      <Input
                        value={rule.replaceWith}
                        onChange={(e) =>
                          setRules((rs) =>
                            rs.map((r) =>
                              r.key === rule.key
                                ? { ...r, replaceWith: e.target.value }
                                : r,
                            ),
                          )
                        }
                        placeholder="np. Wysyłka w 24h (puste = usuń)"
                        className="font-mono text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <Checkbox
                        checked={rule.useRegex}
                        onCheckedChange={(v) =>
                          setRules((rs) =>
                            rs.map((r) =>
                              r.key === rule.key ? { ...r, useRegex: v === true } : r,
                            ),
                          )
                        }
                      />
                      wyrażenie regularne
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <Checkbox
                        checked={rule.caseSensitive}
                        onCheckedChange={(v) =>
                          setRules((rs) =>
                            rs.map((r) =>
                              r.key === rule.key
                                ? { ...r, caseSensitive: v === true }
                                : r,
                            ),
                          )
                        }
                      />
                      rozróżniaj wielkość liter
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <Checkbox
                        checked={rule.wholeWord}
                        onCheckedChange={(v) =>
                          setRules((rs) =>
                            rs.map((r) =>
                              r.key === rule.key ? { ...r, wholeWord: v === true } : r,
                            ),
                          )
                        }
                      />
                      całe słowa
                    </label>
                    {rules.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto text-destructive"
                        onClick={() =>
                          setRules((rs) => rs.filter((r) => r.key !== rule.key))
                        }
                      >
                        <Trash2 className="mr-1.5 h-4 w-4" />
                        Usuń regułę {idx + 1}
                      </Button>
                    )}
                  </div>
                </div>
              ))}

              <Separator />

              <div className="space-y-2">
                <Label>Co zrobić z opisem</Label>
                <Select
                  value={structuralKind}
                  onValueChange={(v) => setStructuralKind(v as StructuralKind)}
                >
                  <SelectTrigger className="sm:w-[400px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STRUCTURAL_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {structuralKind === "layoutTemplate" && (
                  <div className="space-y-3">
                    <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs leading-relaxed">
                      <p className="font-medium text-foreground">
                        Szablon układa opis każdej oferty na nowo: tekst bierze
                        z szablonu, a zdjęcia — z SAMEJ OFERTY.
                      </p>
                      <ul className="mt-1.5 space-y-1 text-muted-foreground">
                        <li>
                          • Żadne zdjęcie nie jest wgrywane, usuwane ani
                          podmieniane. Wchodzą dokładnie te, które oferta już ma,
                          w swojej kolejności — szablon decyduje tylko, w którym
                          miejscu układu stoją.
                        </li>
                        <li>
                          • Miejsc na zdjęcia w tym szablonie:{" "}
                          <strong>{templateImageSlots}</strong>. Jeśli oferta ma
                          więcej zdjęć, nadwyżka trafi na koniec opisu (nic nie
                          ginie); jeśli mniej — nadmiarowe miejsca są pomijane.
                        </li>
                        <li>
                          • Znaczniki{" "}
                          <span className="font-mono">{"{{nazwa}}"}</span>,{" "}
                          <span className="font-mono">{"{{naglowek}}"}</span>,{" "}
                          <span className="font-mono">{"{{kolor}}"}</span>{" "}
                          wstawiają dane konkretnej oferty — dzięki nim jeden
                          szablon nie ujednolica wariantów.
                        </li>
                        <li>
                          • Szablon zastępuje CAŁY tekst, więc frazy z dawnego
                          opisu (np. nazwa koloru w akapicie) mogą zniknąć. Przy
                          włączonej weryfikacji ochrony taka oferta zostanie{" "}
                          <strong>wstrzymana</strong> — wstaw wtedy{" "}
                          <span className="font-mono">{"{{kolor}}"}</span> do
                          szablonu albo świadomie wyłącz weryfikację w panelu
                          ochrony poniżej.
                        </li>
                      </ul>
                    </div>

                    {templateProblems.length > 0 && (
                      <ul className="space-y-0.5 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">
                        {templateProblems.slice(0, 6).map((p, i) => (
                          <li key={i}>• {p}</li>
                        ))}
                      </ul>
                    )}

                    <DescriptionVisualEditor
                      value={template}
                      onChange={setTemplate}
                      offerImages={
                        sampleImages.length > 0 ? sampleImages : undefined
                      }
                    />

                    {sampleImages.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        W miejscach na zdjęcia widzisz zdjęcia oferty{" "}
                        <span className="font-mono">{items[0]?.offerId}</span> —
                        przykładowo, żeby ocenić układ. Każda oferta dostanie
                        swoje.
                      </p>
                    )}
                  </div>
                )}

                {structuralKind === "replaceSection" && (
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Fraza identyfikująca sekcję do podmiany
                    </Label>
                    <Input
                      value={matchPhrase}
                      onChange={(e) => setMatchPhrase(e.target.value)}
                      placeholder="np. O sprzedawcy"
                      className="font-mono text-sm sm:w-[360px]"
                    />
                  </div>
                )}

                {structuralKind !== "none" && structuralKind !== "layoutTemplate" && (
                  <div className="space-y-1">
                    <Label className="text-xs">Treść (HTML w podzbiorze Allegro)</Label>
                    <Textarea
                      value={structuralHtml}
                      onChange={(e) => setStructuralHtml(e.target.value)}
                      placeholder={
                        "<h2>Wysyłka</h2><p>Zamówienia pakujemy tego samego dnia.</p><ul><li>Kurier 24h</li><li>Paczkomat</li></ul>"
                      }
                      className="min-h-[120px] font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      Dozwolone znaczniki:{" "}
                      <span className="font-mono">
                        {ALLOWED_TAGS.map((t) => `<${t}>`).join(" ")}
                      </span>
                      . Znaczniki treści:{" "}
                      <span className="font-mono">{"{{nazwa}}"}</span> (nazwa oferty),{" "}
                      <span className="font-mono">{"{{naglowek}}"}</span> (pierwszy
                      nagłówek opisu),{" "}
                      <span className="font-mono">{"{{kolor}}"}</span> (wykryty kolor) —
                      dzięki nim jeden szablon nie ujednolica wariantów.
                    </p>
                    {htmlPreview && (
                      <div className="space-y-1 rounded-lg border border-hairline/60 bg-surface-2/60 p-2">
                        <p className="text-xs font-medium">
                          Po normalizacji poleci do Allegro:
                        </p>
                        <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
                          {htmlPreview.html || "(pusto — treść nie zawiera dozwolonych elementów)"}
                        </pre>
                        {htmlPreview.notes.length > 0 && (
                          <ul className="space-y-0.5 text-[11px] text-warning">
                            {htmlPreview.notes.map((n, i) => (
                              <li key={i}>• {n}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* --- Tryb AI --- */}
          {mode === "ai" && (
            <div className="space-y-4 inset-surface rounded-lg p-4">
              <div className="space-y-1.5">
                <Label>Model</Label>
                <Select value={model} onValueChange={setModel}>
                  <SelectTrigger className="sm:w-[360px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DESCRIPTION_MODELS.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.label} · ~${m.costPer100.toFixed(2)}/100 ofert
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {selectedModel.description} — szacowany koszt tej operacji:{" "}
                  <strong>~${estimatedCost.toFixed(2)}</strong> przy{" "}
                  {validIds.length} {plOffers(validIds.length)}. Podgląd to jedno
                  wywołanie na ofertę; sam zapis do Allegro jest darmowy.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="desc-instruction">Polecenie zmiany</Label>
                <Textarea
                  id="desc-instruction"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder={
                    "np. W sekcji o wysyłce zamień informację o 48h na 24h i skróć ją do dwóch zdań. Nie zmieniaj nazwy produktu, linii ani koloru."
                  }
                  className="min-h-[120px] text-sm"
                  maxLength={4000}
                />
                {instruction.length > 3500 && (
                  <p className="text-xs text-muted-foreground">
                    {instruction.length}/4000 znaków — polecenie leci do modelu przy każdej ofercie.
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Model zwraca tylko nowe wersje istniejących fragmentów tekstu —
                  nie może usunąć ani przestawić obrazów, bo ich nie dostaje.
                </p>
              </div>
            </div>
          )}

          {/* --- Ochrona wariantów --- */}
          <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 text-left"
              onClick={() => setProtectionOpen((v) => !v)}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <Lock className="h-4 w-4 text-primary" />
                Ochrona wariantów: nazwa produktu, linia i kolor
              </span>
              {protectionOpen ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>
            <p className="text-xs text-muted-foreground">
              {[
                protection.freezeHeadings && "nagłówki",
                protection.freezeOfferName && "nazwa oferty",
                protection.freezeColorWords && "nazwy kolorów",
                effectiveProtection.frozenPhrases.length > 0 &&
                  `${effectiveProtection.frozenPhrases.length} własnych fraz`,
                effectiveProtection.frozenRegexes.length > 0 &&
                  `${effectiveProtection.frozenRegexes.length} wzorców`,
              ]
                .filter(Boolean)
                .join(" · ") || "wszystko wyłączone — masowa zmiana może nadpisać warianty"}
              {protection.verifyAfterEdit
                ? " · weryfikacja po edycji WŁĄCZONA"
                : " · weryfikacja po edycji WYŁĄCZONA"}
            </p>

            {protectionOpen && (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  {PROTECTION_FLAGS.map(({ key, label }) => (
                    <label
                      key={key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-hairline/60 bg-surface-2/60 px-3 py-2 text-sm transition-colors hover:border-champagne/40"
                    >
                      <Checkbox
                        checked={protection[key]}
                        onCheckedChange={() => toggleFlag(key)}
                      />
                      {label}
                    </label>
                  ))}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Dodatkowe frazy zamrożone (jedna na linię)
                    </Label>
                    <Textarea
                      value={frozenPhrasesText}
                      onChange={(e) => setFrozenPhrasesText(e.target.value)}
                      placeholder={"Eau de Parfum\nLimited Edition\n50 ml"}
                      className="min-h-[90px] font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Wzorce zamrożone — wyrażenia regularne (jedno na linię)
                    </Label>
                    <Textarea
                      value={frozenRegexText}
                      onChange={(e) => setFrozenRegexText(e.target.value)}
                      placeholder={"\\d+\\s?ml\n(?:kolor|odcień):\\s?\\p{L}+"}
                      className="min-h-[90px] font-mono text-xs"
                    />
                  </div>
                </div>

                <label className="flex cursor-pointer items-start gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={normalizeUntouched}
                    onCheckedChange={(v) => setNormalizeUntouched(v === true)}
                  />
                  <span>
                    Napraw niezgodny z Allegro HTML także w sekcjach, których zmiana
                    nie dotyczy. Domyślnie WYŁĄCZONE — bez tego nietknięte treści
                    wracają do Allegro dokładnie takie, jakie były.
                  </span>
                </label>
              </div>
            )}
          </div>

          <Separator />

          {/* --- Uruchomienie podglądu --- */}
          <div className="flex flex-wrap items-center justify-center gap-3">
            {previewing ? (
              <>
                <span className="flex items-center gap-2 text-sm">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  Przygotowuję ofertę {Math.min(progress.done + 1, progress.total)} z{" "}
                  {progress.total}
                </span>
                <Button variant="destructive" onClick={abortPreview}>
                  <Ban className="mr-1.5 h-4 w-4" />
                  Przerwij
                </Button>
              </>
            ) : (
              <Button
                disabled={validIds.length === 0 || !allegro?.connected}
                onClick={requestPreview}
              >
                <Eye className="mr-1.5 h-4 w-4" />
                Podejrzyj zmiany
              </Button>
            )}
          </div>

          {previewing && progress.total > 0 && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-[width,height,opacity,transform,color,background-color,border-color]"
                style={{
                  width: `${Math.round((progress.done / progress.total) * 100)}%`,
                }}
              />
            </div>
          )}
          <p className="text-center text-xs text-muted-foreground">
            Podgląd niczego nie zapisuje. Zmiany trafią do Allegro dopiero po
            zatwierdzeniu w sekcji poniżej.
          </p>
        </CardContent>
      </Card>

      {/* --- Wyniki podglądu --- */}
      {items.length > 0 && (
        <Card>
          <CardHeader className="space-y-3">
            <CardTitle className="text-base">Podgląd zmian</CardTitle>
            <p className="text-sm text-muted-foreground">
              Przygotowano <strong>{items.length}</strong> {plOffers(items.length)}:{" "}
              <strong className="text-foreground">{changedCount}</strong> ze zmianami,{" "}
              <strong className="text-success">{readyCount}</strong> gotowych do
              zapisu
              {problemCount > 0 && (
                <>
                  ,{" "}
                  <strong className="text-destructive">{problemCount}</strong> z
                  problemami
                </>
              )}
              .
              {mode === "ai" && (tokens.input > 0 || tokens.output > 0) && (
                <span className="text-xs">
                  {" "}
                  · tokeny: {tokens.input.toLocaleString("pl-PL")} wej. /{" "}
                  {tokens.output.toLocaleString("pl-PL")} wyj. · model:{" "}
                  {selectedModel.label}
                </span>
              )}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Podgląd:</span>
              <div className="inline-flex gap-0.5 inset-surface rounded-lg p-0.5">
                {(
                  [
                    ["visual", "Układ jak na Allegro"],
                    ["diff", "Różnice w tekście"],
                  ] as Array<["visual" | "diff", string]>
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setPreviewMode(value)}
                    aria-pressed={previewMode === value}
                    className={cn(
                      "cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium transition-[width,height,opacity,transform,color,background-color,border-color] duration-200 ease-atelier",
                      previewMode === value
                        ? "bg-champagne/14 text-champagne-ink ring-1 ring-inset ring-champagne/40"
                        : "text-muted-foreground hover:bg-surface-3/70 hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-3">
            <MountInSteps items={pagedItems.visible}>
            {(item) => {
              const open = expanded.has(item.offerId);
              const changes = item.diffs.filter((d) => d.kind !== "unchanged");
              return (
                <div key={item.offerId} className={`rounded-lg border ${OFFSCREEN_ROW}`}>
                  <div className="flex items-start gap-3 p-3">
                    <Checkbox
                      className="mt-1"
                      checked={selected.has(item.offerId)}
                      disabled={!isSaveable(item)}
                      onCheckedChange={() => toggleSelected(item.offerId)}
                      aria-label="Zapisz tę ofertę"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium">
                          {item.name || "(bez nazwy)"}
                        </span>
                        {statusBadge(item.status)}
                        {item.error ? (
                          <Badge variant="destructive">BŁĄD</Badge>
                        ) : !item.changed ? (
                          <Badge variant="secondary">bez zmian</Badge>
                        ) : item.ok ? (
                          <Badge variant="success">gotowe do zapisu</Badge>
                        ) : isSaveable(item) ? (
                          <Badge variant="warning">zapis mimo utraty frazy</Badge>
                        ) : (
                          <Badge variant="warning">wstrzymane</Badge>
                        )}
                        {changes.length > 0 && (
                          <Badge variant="outline">
                            {changes.length}{" "}
                            {changes.length === 1 ? "zmiana" : "zmian"}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <a
                          href={`https://allegro.pl/oferta/${item.offerId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-primary underline-offset-4 hover:underline"
                        >
                          {item.offerId}
                        </a>
                        <span>
                          · {item.textItems} sekcji tekstu · {item.imageItems}{" "}
                          obrazów (bez zmian)
                        </span>
                      </div>
                      {!item.ok &&
                        item.okIfPhraseLossAccepted &&
                        item.lostPhrases.length > 0 && (
                          <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-2 text-xs">
                            <Checkbox
                              className="mt-0.5"
                              checked={acceptPhraseLoss.has(item.offerId)}
                              onCheckedChange={() =>
                                togglePhraseLoss(item.offerId)
                              }
                              aria-label="Zapisz tę ofertę mimo utraty chronionej frazy"
                            />
                            <span className="min-w-0">
                              <span className="font-medium">
                                Zapisz mimo utraty chronionej frazy
                              </span>{" "}
                              <span className="text-muted-foreground">
                                — zniknęło:{" "}
                                {item.lostPhrases
                                  .slice(0, 5)
                                  .map((ph) => `„${ph}"`)
                                  .join(", ")}
                                {item.lostPhrases.length > 5 ? "…" : ""}. Zgoda
                                dotyczy TYLKO tej oferty — ochrona pozostałych
                                zostaje włączona. Format opisu i niezmienność
                                obrazów są sprawdzane osobno i tego nadpisać
                                nie można.
                              </span>
                            </span>
                          </label>
                        )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => toggleExpanded(item.offerId)}
                    >
                      {open ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                      {open ? "Zwiń" : "Szczegóły"}
                    </Button>
                  </div>

                  {item.error && (
                    <p className="border-t bg-destructive/10 px-3 py-2 text-sm text-destructive">
                      {item.error}
                    </p>
                  )}

                  {open && (
                    <div className="space-y-3 border-t p-3">
                      {item.protectedPhrases.length > 0 && (
                        <div className="space-y-1">
                          <p className="flex items-center gap-1.5 text-xs font-medium">
                            <Lock className="h-3.5 w-3.5 text-primary" />
                            Chronione w tej ofercie:
                          </p>
                          <div className="flex flex-wrap gap-1">
                            {item.protectedPhrases.slice(0, 20).map((p) => (
                              <Badge key={p} variant="outline" className="font-normal">
                                {p}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      )}

                      {item.aiNote && (
                        <p className="inset-surface rounded-lg px-3 py-2 text-xs">
                          <strong>Uwaga modelu:</strong> {item.aiNote}
                        </p>
                      )}

                      {item.warnings.length > 0 && (
                        <ul className="space-y-0.5 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">
                          {item.warnings.map((w, i) => (
                            <li key={i}>• {w}</li>
                          ))}
                        </ul>
                      )}

                      {previewMode === "visual" ? (
                        <div className="grid gap-3 lg:grid-cols-2">
                          <div className="space-y-1">
                            <p className="text-[12px] font-medium text-muted-foreground">
                              Przed
                            </p>
                            <DescriptionPreview description={item.original} />
                          </div>
                          <div className="space-y-1">
                            <p className="text-[12px] font-medium text-muted-foreground">
                              Po
                            </p>
                            <DescriptionPreview
                              description={item.proposed}
                              emptyLabel="Brak propozycji zmiany."
                            />
                          </div>
                        </div>
                      ) : changes.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          Nic się nie zmieniło — ta oferta nie zostanie zapisana.
                        </p>
                      ) : (
                        changes.map((d, i) => {
                          const key = `${item.offerId}:${i}`;
                          return (
                            <div key={key} className="space-y-2 rounded-md border p-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                                  {diffLabel(d.kind)}
                                  sekcja {d.sectionIndex + 1}, element{" "}
                                  {d.itemIndex + 1}
                                </span>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => toggleHtml(key)}
                                >
                                  <Code2 className="mr-1.5 h-4 w-4" />
                                  {showHtml.has(key) ? "Ukryj HTML" : "Pokaż HTML"}
                                </Button>
                              </div>

                              <DiffText before={d.before} after={d.after} />

                              {showHtml.has(key) && (
                                <div className="grid gap-2 sm:grid-cols-2">
                                  <div className="space-y-1">
                                    <p className="text-[11px] font-medium text-muted-foreground">
                                      PRZED
                                    </p>
                                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-[11px]">
                                      {d.before ?? "(brak)"}
                                    </pre>
                                  </div>
                                  <div className="space-y-1">
                                    <p className="text-[11px] font-medium text-muted-foreground">
                                      PO
                                    </p>
                                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-[11px]">
                                      {d.after ?? "(usunięte)"}
                                    </pre>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            }}
            </MountInSteps>
            {pagedItems.footer}

            <Separator />

            {/* --- Zapis --- */}
            <div className="space-y-3">
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  checked={dryRun}
                  onCheckedChange={(v) => setDryRun(v === true)}
                />
                <span>
                  <strong>Tryb próbny</strong> — przelicz i sprawdź wszystko, ale{" "}
                  <strong>nie wysyłaj</strong> do Allegro. Odznacz, aby faktycznie
                  zapisać opisy.
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button
                  variant={dryRun ? "default" : "destructive"}
                  disabled={applying || selected.size === 0}
                  onClick={requestApply}
                >
                  {applying ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : dryRun ? (
                    <FileText className="mr-1.5 h-4 w-4" />
                  ) : (
                    <Save className="mr-1.5 h-4 w-4" />
                  )}
                  {dryRun
                    ? `Przelicz bez wysyłania (${selected.size})`
                    : `Zapisz w Allegro (${selected.size})`}
                </Button>
                {applying && applyAbortRef.current && (
                  <Button variant="outline" onClick={abortApply}>
                    <Square className="mr-1.5 h-4 w-4" />
                    Przerwij
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={applying || savedThisSession.size === 0}
                  onClick={() => void restorePrevious()}
                  title="Obejmuje wyłącznie oferty, którym zapisano opis w tej sesji."
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Przywróć poprzednie opisy ({savedThisSession.size})
                </Button>
              </div>
            </div>

            {/* --- Raport zapisu --- */}
            {applyResults && (
              <div className="space-y-2 rounded-lg border p-3">
                {/* `div`, nie `p` — Badge renderuje `div`, a `div` w `p` psuje hydrację. */}
                <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                  {lastApplyWasDryRun ? (
                    <Badge>TRYB PRÓBNY — nic nie wysłano</Badge>
                  ) : resultsKind === "restore" ? (
                    <Badge variant="success">Przywracanie opisów w Allegro</Badge>
                  ) : (
                    <Badge variant="success">Zapis w Allegro</Badge>
                  )}
                  <Badge variant="success" className="font-normal">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    OK: {applyResults.filter((r) => r.status === "ok").length}
                  </Badge>
                  {applyResults.some((r) => r.status === "pending") && (
                    <Badge variant="warning" className="font-normal">
                      Niepotwierdzone: {applyResults.filter((r) => r.status === "pending").length}
                    </Badge>
                  )}
                  <Badge variant="secondary" className="font-normal">
                    Próbnie: {applyResults.filter((r) => r.status === "dry-run").length}
                  </Badge>
                  <Badge variant="warning" className="font-normal">
                    Pominięte: {applyResults.filter((r) => r.status === "skipped").length}
                  </Badge>
                  {applyResults.some((r) => r.status === "error") && (
                    <Badge variant="destructive" className="font-normal">
                      <XCircle className="mr-1 h-3 w-3" />
                      Błędy: {applyResults.filter((r) => r.status === "error").length}
                    </Badge>
                  )}
                </div>

                <ul className="max-h-60 space-y-1 overflow-y-auto text-xs">
                  {pagedApplyResults.visible.map((r, i) => (
                    <li key={`${r.offerId}-${i}`} className="flex gap-2">
                      <span className="font-mono">{r.offerId}</span>
                      <span
                        className={cn(
                          "shrink-0",
                          r.status === "error" && "text-destructive",
                          (r.status === "skipped" || r.status === "pending") && "text-warning",
                          r.status === "ok" && "text-success",
                        )}
                      >
                        {APPLY_STATUS_LABELS[r.status] ?? r.status}
                      </span>
                      <span className="text-muted-foreground">{r.message}</span>
                    </li>
                  ))}
                </ul>
                {pagedApplyResults.footer}

                <div className="flex flex-wrap gap-2">
                  {retryableIds.length > 0 && !applying && (
                    <Button variant="outline" size="sm" onClick={retryFailed}>
                      <RotateCcw className="mr-1.5 h-4 w-4" />
                      {resultsKind === "restore"
                        ? `Ponów przywracanie (${retryableIds.length})`
                        : `Ponów nieudane i niepotwierdzone (${retryableIds.length})`}
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => void exportReport("csv")}>
                    <FileText className="mr-1.5 h-4 w-4" />
                    Raport CSV
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void exportReport("xlsx")}>
                    <FileText className="mr-1.5 h-4 w-4" />
                    Raport XLSX
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* --- Potwierdzenie kosztu (tryb AI) --- */}
      <Dialog open={confirmPreview} onOpenChange={setConfirmPreview}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Uruchomić edycję modelem?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Model przetworzy{" "}
                  <strong>
                    {validIds.length} {plOffers(validIds.length)}
                  </strong>{" "}
                  — jedno płatne wywołanie na ofertę.
                </p>
                <p>
                  Model: <strong>{selectedModel.label}</strong>, szacowany koszt:{" "}
                  <strong>~${estimatedCost.toFixed(2)}</strong> (rząd wielkości, nie
                  faktura).
                </p>
                <p>
                  To tylko podgląd — do Allegro nic jeszcze nie poleci.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmPreview(false)}>
              Anuluj
            </Button>
            <Button onClick={() => void runPreview()}>
              <Bot className="mr-1.5 h-4 w-4" />
              Uruchom model
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- Potwierdzenie zapisu --- */}
      <Dialog open={confirmApply} onOpenChange={setConfirmApply}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dryRun ? "Przeliczyć bez wysyłania?" : "Zapisać opisy w Allegro?"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Dotyczy{" "}
                  <strong>
                    {selected.size} {plOffers(selected.size)}
                  </strong>{" "}
                  na koncie <strong>{activeLabel}</strong>.
                </p>
                {dryRun ? (
                  <p>
                    Nic nie zostanie wysłane. Zobaczysz, co dokładnie poleciałoby do
                    Allegro i czy przeszłoby walidację.
                  </p>
                ) : (
                  <p className="font-medium text-destructive">
                    Opisy zostaną nadpisane w Allegro. Przed każdą zmianą zapisujemy
                    kopię starego opisu, więc zmianę można cofnąć przyciskiem
                    „Przywróć poprzednie opisy". Zdjęcia oferty i pozostałe pola
                    (cena, stan, dostawa) nie są ruszane.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          {applyNeedsCount && (
            <div className="space-y-1.5">
              <Label htmlFor="apply-count" className="text-xs">
                Wpisz liczbę ofert ({selected.size}), żeby potwierdzić
              </Label>
              <Input
                id="apply-count"
                inputMode="numeric"
                value={applyCountText}
                onChange={(e) => setApplyCountText(e.target.value)}
                className="w-32"
                autoComplete="off"
              />
            </div>
          )}
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmApply(false)}>
              Anuluj
            </Button>
            <Button
              variant={dryRun ? "default" : "destructive"}
              disabled={!applyCountOk}
              onClick={() => void runApply()}
            >
              {dryRun ? (
                <FileText className="mr-1.5 h-4 w-4" />
              ) : (
                <Save className="mr-1.5 h-4 w-4" />
              )}
              {dryRun ? "Przelicz" : "Zapisz"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- Podgląd i potwierdzenie przywracania opisów --- */}
      <Dialog
        open={restorePreview !== null}
        onOpenChange={(o) => !o && setRestorePreview(null)}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Przywrócić poprzednie opisy?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Podgląd dla ofert, którym zapisano opis w tej sesji — nic jeszcze
                  nie zostało zmienione. Przed przywróceniem zapiszemy kopię
                  BIEŻĄCEGO opisu, więc i ten krok da się cofnąć ręcznie.
                </p>
                <p>
                  Do przywrócenia:{" "}
                  <strong>
                    {restoreReady.length} {plOffers(restoreReady.length)}
                  </strong>{" "}
                  na koncie <strong>{activeLabel}</strong>.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 space-y-1.5 overflow-y-auto text-xs">
            {(restorePreview ?? []).map((r) => (
              <li key={r.offerId} className="flex gap-2">
                <span className="shrink-0 font-mono">{r.offerId}</span>
                <span
                  className={cn(
                    "shrink-0",
                    r.status === "error" && "text-destructive",
                    r.status === "skipped" && "text-warning",
                  )}
                >
                  {r.status === "dry-run" ? "do przywrócenia" : APPLY_STATUS_LABELS[r.status]}
                </span>
                <span className="min-w-0 text-muted-foreground">{r.message}</span>
              </li>
            ))}
          </ul>
          {restoreNeedsCount && (
            <div className="space-y-1.5">
              <Label htmlFor="restore-count" className="text-xs">
                Wpisz liczbę ofert ({restoreReady.length}), żeby potwierdzić
              </Label>
              <Input
                id="restore-count"
                inputMode="numeric"
                value={restoreCountText}
                onChange={(e) => setRestoreCountText(e.target.value)}
                className="w-32"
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
              disabled={restoreReady.length === 0 || !restoreCountOk}
              onClick={() => void runRestore()}
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Przywróć ({restoreReady.length})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- Modal „Wybierz z listy" --- */}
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
              <span>Status</span>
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
                    {statusBadge(o.status)}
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
    </div>
  );
}
