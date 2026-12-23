"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileUp,
  ListChecks,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  X,
  Lightbulb,
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { useSessionState } from "@/lib/session-state";
import { exportTableCsv } from "@/lib/export-table";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { OFFSCREEN_ROW, usePaged } from "@/components/ui/show-more";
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
import type {
  CopyOfferFields,
  CopyOfferResponse,
  CopyOfferResultItem,
  CopyOverrides,
  CopyResolvedSettings,
  CopyTargetSettings,
  ListOffersResponse,
  OfferListItem,
  ResolvedSetting,
} from "@/types";

const FIELD_DEFS: { key: keyof CopyOfferFields; label: string }[] = [
  { key: "images", label: "Obrazy" },
  { key: "description", label: "Opis" },
  { key: "parameters", label: "Parametry" },
  { key: "delivery", label: "Dostawa" },
  { key: "returns", label: "Zwroty" },
  { key: "warranty", label: "Gwarancja" },
  { key: "price", label: "Cena" },
  { key: "quantity", label: "Ilość" },
];

const ALL_TRUE: CopyOfferFields = {
  images: true,
  description: true,
  parameters: true,
  delivery: true,
  returns: true,
  warranty: true,
  price: true,
  quantity: true,
};

/**
 * Ile ofert leci w JEDNYM żądaniu. Serwer dopuszcza 20, ale jedna oferta to
 * GET + przeładowanie zdjęć + POST, więc mniejsza paczka daje płynniejszy
 * postęp i mniejsze ryzyko dobicia do limitu czasu trasy.
 * Od 13.10 serwer kopiuje oferty z paczki po 3 naraz, więc paczka 10 trwa
 * mniej więcej tyle, co dawniej 5 — a przebieg 30 ofert to 3 żądania zamiast 6.
 */
const BATCH_SIZE = 10;
const PAGE_SIZE = 50;

/**
 * Ile ofert obejmuje JEDEN przebieg kopiowania.
 *
 * Pułap istnieje na wyraźne życzenie użytkownika: przy setkach ofert w jednym
 * podejściu rośnie tylko liczba błędów do rozplątania, a każda utworzona oferta
 * jest nieodwracalna (Allegro nie pozwala usunąć wystawionej oferty przez API —
 * można ją tylko zakończyć). Mniejsza porcja = wynik, który da się przejrzeć.
 *
 * Nadwyżki NIE usuwamy z pola ID — przebieg bierze pierwsze N, resztę
 * kopiujesz następnym. Kasowanie reszty listy byłoby cichą utratą danych
 * (ta sama pułapka, którą naprawiono w dialogu kosztu analizy zdjęć).
 */
const MAX_OFFERS_PER_RUN = 30;

/** Wartość „nie wymuszaj" w selektorach ustawień (Select nie przyjmuje ""). */
const AUTO = "__auto__";

/** Nazwy pozycji ustawień konta docelowego — do selektorów. */
const SETTING_LABELS: Array<{
  key: keyof CopyOverrides;
  listKey: keyof Omit<CopyTargetSettings, "warnings">;
  label: string;
  hint: string;
}> = [
  {
    key: "shippingRatesId",
    listKey: "shippingRates",
    label: "Cennik dostawy",
    hint: "Bez cennika Allegro nie opublikuje oferty — powstanie szkic.",
  },
  {
    key: "returnPolicyId",
    listKey: "returnPolicies",
    label: "Polityka zwrotów",
    hint: "Wymagana przy sprzedaży konsumenckiej.",
  },
  {
    key: "impliedWarrantyId",
    listKey: "impliedWarranties",
    label: "Rękojmia",
    hint: "Konta firmowe zwykle muszą ją podać, by wystawić ofertę.",
  },
  {
    key: "warrantyId",
    listKey: "warranties",
    label: "Gwarancja",
    hint: "Opcjonalna.",
  },
];

function statusBadge(status?: string) {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return <Badge variant="success">Aktywna</Badge>;
  if (s === "ACTIVATING") return <Badge variant="warning">Aktywuje się</Badge>;
  if (s === "DRY-RUN") return <Badge variant="outline">Tryb próbny</Badge>;
  if (s === "ERROR") return <Badge variant="destructive">Błąd</Badge>;
  if (s === "UNCERTAIN") return <Badge variant="warning">Nie wiadomo, czy powstała</Badge>;
  if (s === "UNKNOWN") return <Badge variant="warning">Status nieznany</Badge>;
  return <Badge variant="warning">Szkic</Badge>;
}

/** Status oferty słowami — do eksportu (te same znaczenia co pieczątki). */
function statusText(status?: string): string {
  const s = (status ?? "").toUpperCase();
  if (s === "ACTIVE") return "aktywna";
  if (s === "ACTIVATING") return "aktywuje się";
  if (s === "DRY-RUN") return "tryb próbny";
  if (s === "ERROR") return "błąd";
  if (s === "UNCERTAIN") return "nie wiadomo, czy powstała — sprawdź konto docelowe";
  if (s === "UNKNOWN") return "status nieznany — sprawdź ofertę";
  return "szkic";
}

/** Allegro nie odpowiedziało jednoznacznie na utworzenie oferty — mogła powstać. */
function isUncertain(r: CopyOfferResultItem): boolean {
  return !r.ok && (r.status ?? "").toLowerCase() === "uncertain";
}

/** Oferta powstała, ale odczyt kontrolny nie potwierdził jej statusu (W8). */
function isUnconfirmed(r: CopyOfferResultItem): boolean {
  return r.ok && (r.status ?? "").toUpperCase() === "UNKNOWN";
}

/** Allegro zgłosiło ofertę jako wystawioną, a odczyt pokazał inaczej (W8). */
function hasReadMismatch(r: CopyOfferResultItem): boolean {
  return r.warnings.some((w) => w.startsWith("ROZBIEŻNOŚĆ"));
}

/** Szkic (oferta niewystawiona) — tylko taki nie ma strony publicznej z założenia. */
function isDraftStatus(status?: string): boolean {
  return !["ACTIVE", "ACTIVATING", "DRY-RUN", "UNKNOWN", "ERROR", "UNCERTAIN"].includes(
    (status ?? "").toUpperCase(),
  );
}

function describeResolved(r?: ResolvedSetting): string {
  if (!r) return "—";
  if (r.id) return `${r.name || r.id} (${r.how})`;
  return `nie ustalono — ${r.detail ?? ""}`;
}

export function OfferCopy() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);

  const [text, setText] = React.useState("");
  const [sourceId, setSourceId] = React.useState("");
  const [targetId, setTargetId] = React.useState("");
  const [publish, setPublish] = React.useState(true);
  const [fields, setFields] = React.useState<CopyOfferFields>(ALL_TRUE);
  const [overrides, setOverrides] = React.useState<CopyOverrides>({});
  const [showSettings, setShowSettings] = React.useState(false);

  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** Lista ofert dla przebiegu „Ponów tylko nieudane" — pole ID zostaje nietknięte. */
  const [runOverride, setRunOverride] = React.useState<string[] | null>(null);
  /**
   * Oferty ŹRÓDŁOWE skopiowane W TEJ SESJI na to konto docelowe. Ponowne
   * „Kopiuj" tworzyło duplikaty (nieodwracalne — da się je tylko zakończyć),
   * bo skopiowane ID zostawały w polu. Teraz są pomijane, chyba że użytkownik
   * świadomie zaznaczy „Kopiuj ponownie mimo to".
   */
  const [copiedIds, setCopiedIds] = useSessionState<string[]>(
    `copy:done:${sourceId}->${targetId}`,
    () => [],
  );
  /**
   * Oferty ŹRÓDŁOWE, przy których Allegro (albo nasz serwer) nie odpowiedziało
   * jednoznacznie na utworzenie kopii — MOGŁY powstać (audyt 10.11, H1). Pomijane
   * tak samo jak skopiowane, dopóki użytkownik nie zaznaczy „Kopiuj ponownie mimo to".
   */
  const [uncertainIds, setUncertainIds] = useSessionState<string[]>(
    `copy:uncertain:${sourceId}->${targetId}`,
    () => [],
  );
  const [allowRecopy, setAllowRecopy] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  /** Trwa przebieg — ustawiane od razu, bo `running` blokuje przyciski dopiero po przerysowaniu. */
  const runningRef = React.useRef(false);
  /** „Przerwij" przy realnym kopiowaniu: kończymy bieżącą paczkę i nie zaczynamy następnej (M20). */
  const [stopping, setStopping] = React.useState(false);
  const stopRef = React.useRef(false);
  const [progress, setProgress] = React.useState({ done: 0, total: 0 });
  const [results, setResults] = React.useState<CopyOfferResultItem[]>([]);
  const pagedResults = usePaged(results);
  const [resolved, setResolved] = React.useState<CopyResolvedSettings>({});
  const [lastDryRun, setLastDryRun] = React.useState(true);
  const abortRef = React.useRef<AbortController | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Ustawienia konta docelowego
  const [targetSettings, setTargetSettings] =
    React.useState<CopyTargetSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = React.useState(false);

  // Modal „Wybierz z listy" (z konta ŹRÓDŁOWEGO)
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerLoading, setPickerLoading] = React.useState(false);
  const [offers, setOffers] = React.useState<OfferListItem[]>([]);
  const [totalCount, setTotalCount] = React.useState(0);
  const [offset, setOffset] = React.useState(0);
  const [phrase, setPhrase] = React.useState("");
  const [picked, setPicked] = React.useState<Set<string>>(new Set());

  // domyślne konto źródłowe = aktywne
  React.useEffect(() => {
    if (accounts.length > 0 && !sourceId) {
      setSourceId(allegro?.activeId ?? accounts[0].id);
    }
  }, [accounts, allegro?.activeId, sourceId]);

  // Ustawienia konta docelowego pobieramy po jego wybraniu. Trasa jest tylko
  // do odczytu i nic nie kosztuje, więc robimy to od razu — użytkownik ma
  // wtedy gotową listę do wskazania odpowiednika cennika.
  React.useEffect(() => {
    if (!targetId) {
      setTargetSettings(null);
      return;
    }
    let cancelled = false;
    setSettingsLoading(true);
    setOverrides({});
    (async () => {
      try {
        const res = await fetch(
          `/api/allegro/copy-settings?accountId=${encodeURIComponent(targetId)}`,
        );
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się pobrać ustawień konta docelowego.");
          setTargetSettings(null);
          return;
        }
        setTargetSettings(data as CopyTargetSettings);
      } catch {
        if (!cancelled) setTargetSettings(null);
      } finally {
        if (!cancelled) setSettingsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetId]);

  const lines = React.useMemo(() => uniqueNonEmptyLines(text), [text]);
  const validIds = React.useMemo(
    () => lines.filter((l) => /^\d+$/.test(l)),
    [lines],
  );
  const invalidCount = lines.length - validIds.length;
  const copiedSet = React.useMemo(() => new Set(copiedIds), [copiedIds]);
  const uncertainSet = React.useMemo(() => new Set(uncertainIds), [uncertainIds]);
  /** Ile ID z pola skopiowano już w tej sesji na to konto docelowe. */
  const alreadyCopied = React.useMemo(
    () => validIds.filter((id) => copiedSet.has(id)).length,
    [validIds, copiedSet],
  );
  /** Ile ID z pola ma nieznany stan kopii (mogły powstać) i nie jest potwierdzonych jako skopiowane. */
  const uncertainInField = React.useMemo(
    () => validIds.filter((id) => uncertainSet.has(id) && !copiedSet.has(id)).length,
    [validIds, uncertainSet, copiedSet],
  );
  const pendingIds = React.useMemo(
    () =>
      allowRecopy
        ? validIds
        : validIds.filter((id) => !copiedSet.has(id) && !uncertainSet.has(id)),
    [validIds, copiedSet, uncertainSet, allowRecopy],
  );
  /** Oferty objęte TYM przebiegiem — pierwsze `MAX_OFFERS_PER_RUN` z listy. */
  const idsToRun = React.useMemo(
    () => pendingIds.slice(0, MAX_OFFERS_PER_RUN),
    [pendingIds],
  );
  const overLimit = pendingIds.length - idsToRun.length;
  /** Co faktycznie poleci po potwierdzeniu: ponowienie nieudanych albo bieżące pole. */
  const runIds = runOverride ?? idsToRun;

  const toggleField = (key: keyof CopyOfferFields) =>
    setFields((f) => ({ ...f, [key]: !f[key] }));

  const sourceLabel = accounts.find((a) => a.id === sourceId)?.label ?? "—";
  const targetLabel = accounts.find((a) => a.id === targetId)?.label ?? "—";

  const handleExportCsv = () => {
    if (results.length === 0) return;
    exportTableCsv(
      [
        "ID oferty źródłowej",
        "Konto źródłowe",
        "ID nowej oferty",
        "Konto docelowe",
        "Status",
        "Nazwa",
        "Ostrzeżenia / błąd",
      ],
      results.map((r) => [
        r.offerId,
        sourceLabel,
        r.newOfferId ?? "",
        targetLabel,
        lastDryRun ? "tryb próbny — nic nie utworzono" : statusText(r.status),
        r.name ?? "",
        [r.message, ...r.warnings].filter(Boolean).join(" | "),
      ]),
      `kopiowanie-${lastDryRun ? "proba-" : ""}${new Date().toISOString().slice(0, 10)}.csv`,
    );
  };
  const selectedFields = FIELD_DEFS.filter((d) => fields[d.key]).map((d) => d.label);

  const canCopy =
    Boolean(allegro?.connected) &&
    idsToRun.length > 0 &&
    sourceId.length > 0 &&
    targetId.length > 0 &&
    sourceId !== targetId &&
    selectedFields.length > 0 &&
    !running;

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

  const loadOffers = React.useCallback(
    async (newOffset: number) => {
      if (!sourceId) return;
      setPickerLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("accountId", sourceId);
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(newOffset));
        if (phrase.trim()) params.set("phrase", phrase.trim());
        params.set("status", "ACTIVE");
        const res = await fetch(`/api/allegro/offers?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się pobrać listy ofert.");
          return;
        }
        const r = data as ListOffersResponse;
        setOffers(r.offers ?? []);
        setTotalCount(r.totalCount ?? 0);
        setOffset(newOffset);
      } catch {
        toast.error("Błąd połączenia przy pobieraniu ofert.");
      } finally {
        setPickerLoading(false);
      }
    },
    [sourceId, phrase],
  );

  const openPicker = () => {
    if (!sourceId) {
      toast.error("Najpierw wybierz konto źródłowe.");
      return;
    }
    setPickerOpen(true);
    setPicked(new Set());
    void loadOffers(0);
  };

  const confirmPicked = () => {
    if (picked.size === 0) {
      setPickerOpen(false);
      return;
    }
    setText((prev) => appendIds(prev, Array.from(picked)));
    toast.success(`Dodano ${picked.size} ${plOffers(picked.size)} z listy.`);
    setPickerOpen(false);
  };

  /** Jeden przebieg kopiowania — paczkami, z postępem i możliwością przerwania. */
  const run = async (dryRun: boolean, ids: string[] = idsToRun) => {
    // Drugie kliknięcie albo Enter w zamykające się okno tworzyło każdą kopię dwa razy.
    if (runningRef.current) return;
    runningRef.current = true;
    setConfirmOpen(false);
    setRunOverride(null);
    setRunning(true);
    setResults([]);
    setResolved({});
    setLastDryRun(dryRun);
    setProgress({ done: 0, total: ids.length });
    stopRef.current = false;
    setStopping(false);

    const controller = new AbortController();
    abortRef.current = controller;
    const collected: CopyOfferResultItem[] = [];
    /** Zapamiętuje skopiowane źródła — kolejny przebieg ich nie powtórzy. */
    const remember = (items: CopyOfferResultItem[]) => {
      if (dryRun) return;
      // `ok` przy realnym kopiowaniu = Allegro przyjęło utworzenie oferty (także gdy
      // nie podało numeru) — taka oferta nie może polecieć drugi raz.
      const done = items.filter((r) => r.ok).map((r) => r.offerId);
      const unsure = items.filter((r) => isUncertain(r)).map((r) => r.offerId);
      if (done.length > 0) {
        setCopiedIds((prev) => Array.from(new Set([...prev, ...done])));
        setUncertainIds((prev) => prev.filter((id) => !done.includes(id)));
      }
      if (unsure.length > 0) setUncertainIds((prev) => Array.from(new Set([...prev, ...unsure])));
    };

    try {
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        if (controller.signal.aborted || stopRef.current) break;
        const batch = ids.slice(i, i + BATCH_SIZE);
        const res = await fetch("/api/allegro/copy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            offerIds: batch,
            sourceAccountId: sourceId,
            targetAccountId: targetId,
            publish,
            fields,
            overrides,
            // Jawne `dryRun` — trasa domyślnie NIC nie tworzy.
            dryRun,
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);
        if (!data) {
          // Odpowiedź nieczytelna (np. limit czasu bramy): oferty z tej paczki
          // MOGŁY powstać — mówimy to wprost i nie idziemy dalej w ciemno. Przy
          // realnym kopiowaniu to „stan nieznany", nie błąd do ponowienia (H1).
          const lost: CopyOfferResultItem[] = batch.map((offerId) => ({
            offerId,
            ok: false,
            status: dryRun ? "error" : "uncertain",
            copied: [],
            skipped: [],
            warnings: [],
            message: dryRun
              ? `Serwer nie odpowiedział poprawnie (HTTP ${res.status}).`
              : `Serwer nie odpowiedział poprawnie (HTTP ${res.status}) — NIE WIADOMO, czy oferta powstała. Sprawdź konto docelowe, zanim skopiujesz ją ponownie.`,
          }));
          collected.push(...lost);
          remember(lost);
          setResults([...collected]);
          toast.error("Kopiowanie zatrzymane — serwer nie odpowiedział poprawnie. Sprawdź raport.");
          break;
        }
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się skopiować ofert.");
          break;
        }
        const r = data as CopyOfferResponse;
        collected.push(...(r.results ?? []));
        remember(r.results ?? []);
        setResults([...collected]);
        setResolved((prev) => ({ ...r.resolved, ...prev }));
        setProgress({
          done: Math.min(i + batch.length, ids.length),
          total: ids.length,
        });
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        toast.error("Błąd połączenia w trakcie kopiowania.");
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
      setStopping(false);
      abortRef.current = null;
    }

    if (controller.signal.aborted) {
      // Zrywamy tylko tryb próbny — realne kopiowanie kończy bieżącą paczkę (M20).
      toast.warning(
        dryRun
          ? "Sprawdzanie przerwane — nic nie utworzono."
          : "Kopiowanie przerwane — oferty utworzone do tej pory zostają.",
      );
      return;
    }

    const okCount = collected.filter((r) => r.ok).length;
    const activeCount = collected.filter(
      (r) => (r.status ?? "").toUpperCase() === "ACTIVE",
    ).length;
    const unsureCount = collected.filter(isUncertain).length;
    const errCount = collected.filter((r) => !r.ok).length - unsureCount;
    const unconfirmedCount = collected.filter(isUnconfirmed).length;
    const mismatchCount = collected.filter(hasReadMismatch).length;

    if (!dryRun && stopRef.current && collected.length < ids.length) {
      const left = ids.length - collected.length;
      toast.warning(
        `Kopiowanie przerwane po paczce: skopiowano ${okCount}, nie zaczęto ${left} ${plOffers(left)}. Raport poniżej.`,
      );
      return;
    }
    if (!dryRun && unsureCount > 0) {
      toast.warning(
        `Skopiowano ${okCount}, błędów: ${errCount}, o nieznanym stanie: ${unsureCount} — sprawdź konto docelowe, zanim skopiujesz je ponownie.`,
      );
      return;
    }

    if (dryRun) {
      toast.success(
        `Tryb próbny: sprawdzono ${collected.length} ${plOffers(collected.length)}. Nic nie utworzono.`,
      );
    } else if (errCount === 0 && (unconfirmedCount > 0 || mismatchCount > 0)) {
      // Odczyt kontrolny nowych ofert (W8) nie potwierdził części statusów.
      toast.warning(
        `Skopiowano ${okCount} ${plOffers(okCount)}, aktywnych wg odczytu: ${activeCount}` +
          (mismatchCount > 0 ? `, niewystawionych mimo aktywacji: ${mismatchCount}` : "") +
          (unconfirmedCount > 0 ? `, bez potwierdzenia: ${unconfirmedCount}` : "") +
          " — sprawdź raport poniżej.",
      );
    } else if (errCount === 0) {
      toast.success(
        `Skopiowano ${okCount} ${plOffers(okCount)}, aktywnych: ${activeCount}.`,
      );
    } else {
      toast.warning(
        `Skopiowano ${okCount}, błędów: ${errCount}. Sprawdź raport poniżej.`,
      );
    }
  };

  /**
   * Ponowienie WYŁĄCZNIE nieudanych — pole ID zostaje nietknięte (wcześniej
   * nadpisanie pola kasowało nadwyżkę ponad 30 ofert, zasada domu nr 6).
   */
  const retryFailed = () => {
    // Bez ofert o nieznanym stanie — mogły powstać, ponowienie zrobiłoby duplikat (H1).
    const failed = results
      .filter((r) => !r.ok && !isUncertain(r))
      .map((r) => r.offerId)
      .filter((id) => !copiedSet.has(id) && !uncertainSet.has(id));
    if (failed.length === 0) return;
    setRunOverride(failed);
    setConfirmOpen(true);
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
            Kopiowanie ofert wymaga połączenia z Allegro. Skonfiguruj integrację
            i zaloguj konta (szczegóły w README / „Ustawienia").
          </p>
        </CardContent>
      </Card>
    );
  }

  const okCount = results.filter((r) => r.ok).length;
  const activeCount = results.filter(
    (r) => (r.status ?? "").toUpperCase() === "ACTIVE",
  ).length;
  const draftCount = results.filter((r) => r.ok && isDraftStatus(r.status)).length;
  const unconfirmedCount = results.filter(isUnconfirmed).length;
  const uncertainCount = results.filter(isUncertain).length;
  const errCount = results.filter((r) => !r.ok).length - uncertainCount;

  const deliveryProblem =
    fields.delivery && resolved.shippingRates && !resolved.shippingRates.id;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Kopiowanie ofert"
        description={
          <>
            Kopiuj oferty z jednego konta Allegro na inne — pojedynczo lub
            masowo. Obrazy są przeładowywane na konto docelowe. Cennik dostawy,
            zwroty, gwarancję i rękojmię podstawiamy z konta docelowego: wskaż
            je wprost, jeśli konta nazywają je inaczej.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader title="Oferty i konto docelowe" />
        </CardHeader>
        <CardContent className="space-y-5">
          {accounts.length < 2 && (
            <p className="rounded-md border border-dashed border-hairline/70 px-3 py-2 text-sm text-muted-foreground">
              Aby kopiować między kontami, zaloguj co najmniej 2 konta Allegro
              (na dole nawigacji po lewej: „Zaloguj kolejne konto”).
            </p>
          )}

          {/* Konta źródło -> cel */}
          <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
            <div className="space-y-1.5">
              <Label>Konto źródłowe (skąd)</Label>
              <Select value={sourceId} onValueChange={setSourceId}>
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
            <ArrowRight className="mx-auto mb-2.5 hidden h-4 w-4 text-muted-foreground sm:block" />
            <div className="space-y-1.5">
              <Label>Konto docelowe (dokąd)</Label>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz konto" />
                </SelectTrigger>
                <SelectContent>
                  {accounts
                    .filter((a) => a.id !== sourceId)
                    .map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.label}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* ID ofert */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="copy-offer-ids">
                ID ofert do skopiowania (jedno na linię)
              </Label>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={openPicker}>
                  <ListChecks className="mr-1.5 h-4 w-4" />
                  Wybierz z listy
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                >
                  <FileUp className="mr-1.5 h-4 w-4" />
                  Importuj z pliku
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,.txt,.xlsx,.xls"
                  className="hidden"
                  onChange={handleFile}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setText("");
                    setResults([]);
                  }}
                >
                  <X className="mr-1.5 h-4 w-4" />
                  Wyczyść
                </Button>
              </div>
            </div>
            <Textarea
              id="copy-offer-ids"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={handlePasteIds}
              placeholder={"18467972677\n18467972783"}
              rows={6}
              className="font-mono text-sm"
            />
            <p className="text-xs text-muted-foreground">
              <Lightbulb
                aria-hidden
                className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-champagne-ink"
              />
              Wklej wprost kolumnę z Excela (Ctrl+V) — rozpoznam ID mimo
              nagłówka, dodatkowych kolumn, spacji w liczbach i adresów ofert.
              Pliki: .csv, .xlsx, .xls, .txt
            </p>
            <p className="text-sm">
              <strong>{idsToRun.length}</strong> {plOffers(idsToRun.length)} w tym
              przebiegu
              {invalidCount > 0 && (
                <span className="text-warning">
                  {" "}
                  · {invalidCount} {invalidCount === 1 ? "linia" : "linii"} bez
                  poprawnego ID zostanie pominięta
                </span>
              )}
            </p>

            {(alreadyCopied > 0 || uncertainInField > 0) && (
              <div className="space-y-1.5 rounded-md border border-warning/50 bg-warning/5 px-3 py-2 text-sm">
                {alreadyCopied > 0 && (
                  <p className="text-warning">
                    <strong>{alreadyCopied}</strong> {plOffers(alreadyCopied)} z listy
                    skopiowano już w tej sesji na konto <strong>{targetLabel}</strong>
                    {allowRecopy
                      ? " — zostaną skopiowane PONOWNIE (powstaną duplikaty)."
                      : " — pomijam je, żeby nie powstały duplikaty."}
                  </p>
                )}
                {uncertainInField > 0 && (
                  <p className="text-warning">
                    <strong>{uncertainInField}</strong> {plOffers(uncertainInField)} z listy
                    ma nieznany stan — Allegro nie odpowiedziało jednoznacznie, kopia na
                    koncie <strong>{targetLabel}</strong> MOGŁA powstać
                    {allowRecopy
                      ? " — zostaną skopiowane PONOWNIE (mogą powstać duplikaty)."
                      : " — pomijam je; najpierw sprawdź konto docelowe."}
                  </p>
                )}
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={allowRecopy}
                    onCheckedChange={(v) => setAllowRecopy(v === true)}
                  />
                  Kopiuj ponownie mimo to
                </label>
              </div>
            )}

            {overLimit > 0 && (
              <p className="rounded-md border border-warning/50 bg-warning/5 px-3 py-2 text-sm text-warning">
                Do skopiowania jest <strong>{pendingIds.length}</strong>{" "}
                {plOffers(pendingIds.length)}, a jeden przebieg obejmuje maksymalnie{" "}
                <strong>{MAX_OFFERS_PER_RUN}</strong>. Skopiuję{" "}
                <strong>pierwsze {MAX_OFFERS_PER_RUN}</strong>; pozostałe{" "}
                <strong>{overLimit}</strong> zostaje w polu i weźmiesz je
                następnym przebiegiem (te już skopiowane zostaną wtedy pominięte).
              </p>
            )}
          </div>

          {/* Checkboxy pól */}
          <div className="space-y-2">
            <Label>Co skopiować?</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {FIELD_DEFS.map((d) => (
                <label
                  key={d.key}
                  className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm"
                >
                  <Checkbox
                    checked={fields[d.key]}
                    onCheckedChange={() => toggleField(d.key)}
                  />
                  {d.label}
                </label>
              ))}
            </div>
          </div>

          {/* Ustawienia konta docelowego */}
          <div className="rounded-lg border">
            <button
              type="button"
              className="flex w-full items-center justify-between px-3 py-2.5 text-left text-sm font-medium"
              onClick={() => setShowSettings((v) => !v)}
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4" />
                Ustawienia konta docelowego (dostawa, zwroty, gwarancja)
              </span>
              <span className="text-xs font-normal text-muted-foreground">
                {showSettings ? "ukryj" : "pokaż"}
              </span>
            </button>

            {showSettings && (
              <div className="space-y-3 border-t px-3 py-3">
                <p className="text-xs text-muted-foreground">
                  Te ustawienia <strong>należą do konta</strong>, więc ID z konta
                  źródłowego jest na docelowym bezwartościowe. Domyślnie
                  dopasowujemy je <strong>po nazwie</strong>; gdy konta nazwały
                  je inaczej, dopasowanie nie ma czego znaleźć i oferta powstaje
                  jako <strong>szkic</strong>. Wskaż wtedy odpowiednik wprost —
                  wybór obowiązuje dla wszystkich kopiowanych ofert.
                </p>

                {!targetId && (
                  <p className="text-sm text-muted-foreground">
                    Najpierw wybierz konto docelowe.
                  </p>
                )}

                {targetId && settingsLoading && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Pobieram ustawienia konta {targetLabel}…
                  </p>
                )}

                {targetId && !settingsLoading && targetSettings && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {SETTING_LABELS.map((s) => {
                      const list = targetSettings[s.listKey] ?? [];
                      return (
                        <div key={s.key} className="space-y-1.5">
                          <Label className="text-xs">
                            {s.label}{" "}
                            <span className="font-normal text-muted-foreground">
                              ({list.length})
                            </span>
                          </Label>
                          <Select
                            value={overrides[s.key] ?? AUTO}
                            onValueChange={(v) =>
                              setOverrides((o) => ({
                                ...o,
                                [s.key]: v === AUTO ? undefined : v,
                              }))
                            }
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={AUTO}>
                                Automatycznie (po nazwie)
                              </SelectItem>
                              {list.map((o) => (
                                <SelectItem key={o.id} value={o.id}>
                                  {o.name || o.id}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <p className="text-xs text-muted-foreground">{s.hint}</p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {targetSettings?.warnings?.length ? (
                  <ul className="list-inside list-disc text-xs text-warning">
                    {targetSettings.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
          </div>

          {/* Publikacja */}
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={publish}
              onCheckedChange={(v) => setPublish(v === true)}
            />
            Opublikuj od razu (aktywne oferty). Odznacz, by tworzyć szkice.
          </label>

          {running && (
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
                Przetworzono {progress.done} z {progress.total}{" "}
                {plOffers(progress.total)}…
              </p>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {running ? (
              <Button
                variant="outline"
                disabled={stopping}
                onClick={() => {
                  // Tryb próbny zrywamy od razu (nic nie tworzy). Realne kopiowanie
                  // kończy bieżącą paczkę: zerwane żądanie i tak dobiegało na serwerze
                  // do końca, a numery utworzonych ofert ginęły (audyt 10.11, M20).
                  if (lastDryRun) abortRef.current?.abort();
                  else {
                    stopRef.current = true;
                    setStopping(true);
                  }
                }}
              >
                <X className="mr-1.5 h-4 w-4" />
                {stopping ? "Przerwę po bieżącej paczce…" : "Przerwij"}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => void run(true)}
                  disabled={!canCopy}
                >
                  <ListChecks className="mr-1.5 h-4 w-4" />
                  Sprawdź bez kopiowania ({idsToRun.length})
                </Button>
                <Button onClick={() => setConfirmOpen(true)} disabled={!canCopy}>
                  <Copy className="mr-1.5 h-4 w-4" />
                  Kopiuj oferty ({idsToRun.length})
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Wynik */}
      {results.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {lastDryRun ? "Wynik trybu próbnego" : "Wynik kopiowania"}
              <Badge variant="outline">{results.length} sprawdzonych</Badge>
              {!lastDryRun && (
                <>
                  <Badge variant="success">{activeCount} aktywnych</Badge>
                  {draftCount > 0 && (
                    <Badge variant="warning">{draftCount} szkiców</Badge>
                  )}
                  {unconfirmedCount > 0 && (
                    <Badge variant="warning">{unconfirmedCount} bez potwierdzenia</Badge>
                  )}
                </>
              )}
              {errCount > 0 && (
                <Badge variant="destructive">{errCount} z błędem</Badge>
              )}
              {uncertainCount > 0 && (
                <Badge variant="warning">{uncertainCount} o nieznanym stanie</Badge>
              )}
            </CardTitle>
            {lastDryRun && (
              <CardDescription>
                Nic nie zostało utworzone na koncie {targetLabel}. To podgląd
                tego, co powstanie.
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {/* Co podstawiono */}
            <div className="inset-surface rounded-lg p-3">
              <p className="mb-1.5 font-medium">
                Ustawienia podstawione na koncie docelowym:
              </p>
              <ul className="space-y-0.5 text-muted-foreground">
                <li>• Cennik dostawy: {describeResolved(resolved.shippingRates)}</li>
                <li>• Zwroty: {describeResolved(resolved.returnPolicy)}</li>
                <li>• Rękojmia: {describeResolved(resolved.impliedWarranty)}</li>
                <li>• Gwarancja: {describeResolved(resolved.warranty)}</li>
              </ul>
              {deliveryProblem && (
                <p className="mt-2 rounded border border-warning/50 bg-warning/5 p-2 text-warning">
                  <strong>To jest powód, dla którego powstają szkice.</strong>{" "}
                  Nie udało się ustalić cennika dostawy na koncie docelowym.
                  Rozwiń „Ustawienia konta docelowego" i wskaż właściwy cennik —
                  nazwy nie muszą się zgadzać.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Eksport „źródłowa → nowa oferta” (pakiet P3b) — przy kilkudziesięciu
                  kopiach numery nowych ofert są potrzebne poza aplikacją. */}
              <Button variant="outline" size="sm" onClick={handleExportCsv}>
                <Download className="mr-1.5 h-4 w-4" />
                Eksport CSV
              </Button>
              {errCount > 0 && !lastDryRun && (
                <Button variant="outline" size="sm" onClick={retryFailed}>
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Ponów tylko nieudane ({errCount})
                </Button>
              )}
            </div>

            {/* Lista per oferta */}
            <div className="space-y-2">
              {pagedResults.visible.map((r) => (
                <div key={r.offerId} className={`rounded-lg border p-3 ${OFFSCREEN_ROW}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    {statusBadge(r.status)}
                    <span className="font-mono text-xs">{r.offerId}</span>
                    {r.name && (
                      <span className="min-w-0 truncate text-sm">{r.name}</span>
                    )}
                    {r.newOfferId && (
                      <span className="text-xs text-muted-foreground">
                        → nowa: <span className="font-mono">{r.newOfferId}</span>
                      </span>
                    )}
                    {r.editUrl && (
                      <a
                        href={r.editUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                      >
                        otwórz <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {r.verified && (
                      <span className="text-xs text-muted-foreground">
                        status sprawdzony odczytem
                      </span>
                    )}
                    {r.newOfferId && !r.editUrl && isDraftStatus(r.status) && (
                      <span className="text-xs text-muted-foreground">
                        (szkic nie ma strony publicznej — znajdziesz go w panelu
                        Allegro)
                      </span>
                    )}
                  </div>

                  {r.copied.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {r.copied.map((c, i) => (
                        <Badge key={i} variant="success" className="font-normal">
                          <CheckCircle2 className="mr-1 h-3 w-3" />
                          {c}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {r.skipped.length > 0 && (
                    <ul className="mt-1.5 list-inside list-disc text-xs text-warning">
                      {r.skipped.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  )}

                  {r.warnings.length > 0 && (
                    <ul className="mt-1.5 list-inside list-disc text-xs text-muted-foreground">
                      {r.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  )}

                  {r.message && (
                    <p
                      className={`mt-1.5 text-xs ${r.ok ? "text-muted-foreground" : "text-destructive"}`}
                    >
                      {r.message}
                    </p>
                  )}
                </div>
              ))}
              {pagedResults.footer}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Modal „Wybierz z listy" */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Wybierz oferty z konta {sourceLabel}</DialogTitle>
            <DialogDescription>
              Pokazujemy oferty aktywne. Zaznaczone dopiszemy do listy ID.
            </DialogDescription>
          </DialogHeader>

          <div className="flex gap-2">
            <Input
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="Filtruj po nazwie…"
              onKeyDown={(e) => {
                if (e.key === "Enter") void loadOffers(0);
              }}
            />
            <Button variant="outline" onClick={() => void loadOffers(0)}>
              Szukaj
            </Button>
          </div>

          <div className="max-h-[50vh] space-y-1 overflow-y-auto">
            {pickerLoading ? (
              <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Pobieram…
              </p>
            ) : offers.length === 0 ? (
              <p className="py-6 text-sm text-muted-foreground">
                Brak ofert do pokazania.
              </p>
            ) : (
              offers.map((o) => (
                <label
                  key={o.id}
                  className="flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={picked.has(o.id)}
                    onCheckedChange={() =>
                      setPicked((p) => {
                        const next = new Set(p);
                        if (next.has(o.id)) next.delete(o.id);
                        else next.add(o.id);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0">
                    <span className="font-mono text-xs">{o.id}</span>{" "}
                    <span>{o.name}</span>
                  </span>
                </label>
              ))
            )}
          </div>

          <DialogFooter className="flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                variant="ghost"
                size="sm"
                disabled={offset === 0 || pickerLoading}
                onClick={() => void loadOffers(Math.max(0, offset - PAGE_SIZE))}
              >
                Poprzednie
              </Button>
              <span>
                {offset + 1}–{offset + offers.length} z {totalCount}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={offset + PAGE_SIZE >= totalCount || pickerLoading}
                onClick={() => void loadOffers(offset + PAGE_SIZE)}
              >
                Następne
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setPickerOpen(false)}>
                Anuluj
              </Button>
              <Button onClick={confirmPicked}>
                Dodaj zaznaczone ({picked.size})
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Potwierdzenie kopiowania */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(o) => {
          setConfirmOpen(o);
          if (!o) setRunOverride(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {runOverride ? "Ponowić" : "Skopiować"} {runIds.length} {plOffers(runIds.length)}?
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Z konta <strong>{sourceLabel}</strong> na{" "}
                  <strong>{targetLabel}</strong>.
                </p>
                <p>Pola: {selectedFields.join(", ")}.</p>
                {publish ? (
                  <p className="font-medium text-destructive">
                    Nowe oferty zostaną OPUBLIKOWANE (aktywne). Oferty
                    wystawionej nie da się przez API usunąć — można ją tylko
                    zakończyć.
                  </p>
                ) : (
                  <p>Nowe oferty powstaną jako szkice (nieaktywne).</p>
                )}
                <p className="text-muted-foreground">
                  Jeśli nie sprawdziłeś jeszcze wyniku, użyj najpierw „Sprawdź
                  bez kopiowania".
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <Separator />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setConfirmOpen(false);
                setRunOverride(null);
              }}
            >
              Anuluj
            </Button>
            {/* Okno po zamknięciu jeszcze chwilę znika i przycisk działa — wtedy nic nie robi. */}
            <Button
              onClick={() => {
                if (confirmOpen) void run(false, runIds);
              }}
              disabled={runIds.length === 0}
            >
              <Copy className="mr-1.5 h-4 w-4" />
              Kopiuj
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
