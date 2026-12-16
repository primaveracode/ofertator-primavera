"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Ban,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PackagePlus,
  PowerOff,
  RotateCcw,
  Search,
  Upload,
  XCircle,
  Lightbulb,
  Download,
  History,
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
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
  ListOffersResponse,
  OfferListItem,
  PublicationOfferResult,
  PublicationRequestAction,
  PublicationResult,
} from "@/types";
import { exportTableCsv, exportTableXlsx, type TableCell } from "@/lib/export-table";
import type { PublicationHistoryDetail, PublicationHistoryEntry } from "@/lib/publication-history";

const PAGE_SIZE = 100;
/**
 * Od tylu ofert END / HARD_END / RESTORE_STOCK wymaga wpisania liczby ofert
 * w dialogu — jak w pozostałych zakładkach zapisujących (pakiet P3b). Wcześniej
 * 2000 ofert dało się trwale wyłączyć jednym kliknięciem.
 */
const TYPE_TO_CONFIRM_MIN = 25;

/** Ile wierszy kopii pokazujemy w podglądzie „Przywróć stany”. */
const STOCK_PREVIEW_ROWS = 200;

/** Data kopii stanów (dzień i godzina) w dialogu. */
function fmtBackupDate(ms: number): string {
  return new Date(ms).toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short" });
}

const ACTION_LABELS: Record<PublicationRequestAction, string> = {
  END: "Zakończenie",
  ACTIVATE: "Przywrócenie publikacji",
  HARD_END: "Trwałe wyłączenie",
  RESTORE_STOCK: "Przywrócenie stanów",
};

const OFFER_STATUS_LABELS: Record<PublicationOfferResult["status"], string> = {
  ok: "potwierdzone",
  error: "błąd",
  pending: "bez potwierdzenia",
};

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "ACTIVE", label: "Aktywne" },
  { value: "ENDED", label: "Zakończone" },
  { value: "INACTIVE", label: "Nieaktywne (szkice)" },
  { value: "ALL", label: "Wszystkie" },
];

/** „zostanie 1 / 5 ofert” vs „zostaną 2–4 oferty”. */
function pluralVerb(n: number): string {
  const d = n % 10;
  const h = n % 100;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? "zostaną" : "zostanie";
}

function statusBadge(status: string) {
  const s = status.toUpperCase();
  if (s === "ACTIVE") return <Badge variant="success">Aktywna</Badge>;
  if (s === "ENDED") return <Badge variant="secondary">Zakończona</Badge>;
  if (s === "INACTIVE") return <Badge variant="warning">Szkic</Badge>;
  if (s === "ACTIVATING") return <Badge>Aktywuje się</Badge>;
  return <Badge variant="secondary">{status || "—"}</Badge>;
}

export function OfferDisable() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);
  const activeId = allegro?.activeId ?? null;
  const activeLabel =
    accounts.find((a) => a.id === activeId)?.label ??
    allegro?.activeLabel ??
    "—";

  const [text, setText] = React.useState("");
  const [confirmAction, setConfirmAction] =
    React.useState<PublicationRequestAction | null>(null);
  /**
   * ID, których dotyczy otwarty dialog: całe pole albo — przy „Ponów nieudane”
   * — tylko oferty z błędem / bez potwierdzenia. Pole ID zostaje nietknięte.
   */
  const [runIds, setRunIds] = React.useState<string[]>([]);
  const [isRetryRun, setIsRetryRun] = React.useState(false);
  /** Potwierdzenie wpisaniem liczby ofert (od `TYPE_TO_CONFIRM_MIN`). */
  const [confirmText, setConfirmText] = React.useState("");
  const [lastMode, setLastMode] =
    React.useState<PublicationRequestAction | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [result, setResult] = React.useState<PublicationResult | null>(null);
  /** „Przywróć oferty”: podgląd z trybu próbnego (W2, audyt 10.12) — co naprawdę zostanie przywrócone. */
  const [preview, setPreview] = React.useState<PublicationResult["preview"] | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  /** „Przywróć stany magazynowe”: ilość i data kopii każdej oferty (K2, audyt 10.12). */
  const [stockPreview, setStockPreview] = React.useState<PublicationResult["stockPreview"] | null>(null);
  const previewSeq = React.useRef(0);
  /** Historia operacji 03 (W3) — ładowana na żądanie. */
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [historyEntries, setHistoryEntries] = React.useState<PublicationHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = React.useState<string | null>(null);
  const [historyDetail, setHistoryDetail] = React.useState<PublicationHistoryDetail | null>(null);
  // Zmiana konta: historia poprzedniego konta nie może zostać na ekranie pod nazwą nowego.
  React.useEffect(() => {
    setHistoryOpen(false);
    setHistoryEntries(null);
    setHistoryDetail(null);
    setHistoryError(null);
  }, [activeId]);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Modal „Wybierz z listy"
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerLoading, setPickerLoading] = React.useState(false);
  const [offers, setOffers] = React.useState<OfferListItem[]>([]);
  const [totalCount, setTotalCount] = React.useState(0);
  const [offset, setOffset] = React.useState(0);
  const [phrase, setPhrase] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("ACTIVE");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());

  const lines = React.useMemo(() => uniqueNonEmptyLines(text), [text]);
  const count = lines.length;
  // Do wysyłki liczą się tylko ID numeryczne (Allegro). Resztę sygnalizujemy,
  // żeby licznik (liczy linie) nie rozjeżdżał się po cichu z tym, co poszło.
  const validIds = React.useMemo(
    () => lines.filter((l) => /^\d+$/.test(l)),
    [lines],
  );
  const invalidCount = count - validIds.length;

  const handleClear = () => {
    setText("");
    setResult(null);
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // reset — pozwala wgrać ten sam plik ponownie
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
    setSelected(new Set());
    setPickerOpen(true);
    void loadOffers(0);
  };

  const toggleSel = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const allOnPageSelected =
    offers.length > 0 && offers.every((o) => selected.has(o.id));

  const toggleAllOnPage = () =>
    setSelected((s) => {
      const n = new Set(s);
      if (allOnPageSelected) offers.forEach((o) => n.delete(o.id));
      else offers.forEach((o) => n.add(o.id));
      return n;
    });

  const applyPicked = () => {
    const picked = Array.from(selected);
    setText((prev) => appendIds(prev, picked));
    setPickerOpen(false);
    toast.success(`Dodano ${picked.length} ${plOffers(picked.length)}.`);
  };

  const requestRun = (action: PublicationRequestAction) => {
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    if (validIds.length === 0) {
      toast.error(
        "Brak prawidłowych ID ofert (każde ID to same cyfry, jedno w linii).",
      );
      return;
    }
    setRunIds(validIds);
    setIsRetryRun(false);
    setConfirmText("");
    setConfirmAction(action);
    if (action === "ACTIVATE" || action === "RESTORE_STOCK") void loadPreview(validIds, action);
  };

  /**
   * Tryb próbny „Przywróć oferty”: trasa czyta stan ofert (zero zapisów) i mówi, ile jest do
   * przywrócenia, ile już działa, czego nie udało się sprawdzić i ile ma zerowy stan.
   */
  const loadPreview = async (ids: string[], action: "ACTIVATE" | "RESTORE_STOCK") => {
    const seq = ++previewSeq.current;
    setPreview(null);
    setStockPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const res = await fetch("/api/allegro/publication", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: activeId, offerIds: ids, action, dryRun: true }),
      });
      const data = await res.json().catch(() => null);
      if (seq !== previewSeq.current) return;
      const got = action === "ACTIVATE" ? data?.preview : data?.stockPreview;
      if (!res.ok || !got) {
        setPreviewError(
          data?.error ||
            (action === "ACTIVATE"
              ? `Nie udało się sprawdzić stanu ofert (HTTP ${res.status}).`
              : `Nie udało się odczytać kopii stanów (HTTP ${res.status}).`),
        );
        return;
      }
      if (action === "ACTIVATE") setPreview(got);
      else setStockPreview(got);
    } catch {
      if (seq === previewSeq.current) setPreviewError("Błąd połączenia — nie udało się sprawdzić stanu ofert.");
    } finally {
      if (seq === previewSeq.current) setPreviewLoading(false);
    }
  };

  /** ID wysyłane przy ACTIVATE: do przywrócenia + niesprawdzone (bez już aktywnych); bez podglądu — wszystkie. */
  const activateIds = React.useMemo(() => {
    if (!preview) return runIds;
    const keep = new Set(preview.offers.filter((o) => o.plan !== "already_active").map((o) => o.offerId));
    return runIds.filter((id) => keep.has(id));
  }, [preview, runIds]);

  const loadHistory = React.useCallback(async () => {
    if (!activeId) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await fetch(`/api/allegro/publication?accountId=${encodeURIComponent(activeId)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data?.entries)) {
        setHistoryError(data?.error || `Nie udało się wczytać historii (HTTP ${res.status}).`);
        return;
      }
      setHistoryEntries(data.entries);
    } catch {
      setHistoryError("Błąd połączenia — historia niewczytana.");
    } finally {
      setHistoryLoading(false);
    }
  }, [activeId]);

  const openHistoryDetail = async (id: string) => {
    if (!activeId) return;
    try {
      const res = await fetch(
        `/api/allegro/publication?accountId=${encodeURIComponent(activeId)}&id=${encodeURIComponent(id)}`,
        { cache: "no-store" },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.operation) {
        toast.error(data?.error || "Nie udało się wczytać szczegółów operacji.");
        return;
      }
      setHistoryDetail(data.operation);
    } catch {
      toast.error("Błąd połączenia — szczegóły niewczytane.");
    }
  };

  const exportHistoryDetail = () => {
    if (!historyDetail) return;
    exportTableCsv(
      ["ID oferty", "Akcja", "Wynik", "Komunikat"],
      historyDetail.offers.map((o) => [o.offerId, ACTION_LABELS[historyDetail.action], OFFER_STATUS_LABELS[o.status], o.message ?? ""]),
      `wylaczanie-historia-${new Date(historyDetail.at).toISOString().slice(0, 10)}.csv`,
    );
  };

  /** Oferty z ostatniego wyniku, które warto ponowić: błąd albo brak potwierdzenia. */
  const retryIds = React.useMemo(
    () =>
      result && !result.dryRun
        ? (result.offers ?? [])
            .filter((o) => o.status !== "ok")
            .map((o) => o.offerId)
        : [],
    [result],
  );

  /**
   * „Ponów nieudane” — ta sama akcja na ofertach z błędem / bez potwierdzenia.
   * Przechodzi przez ten sam dialog (zapis do Allegro), a pole ID zostaje
   * nietknięte — zasada domu nr 6.
   */
  const requestRetry = () => {
    if (!lastMode || retryIds.length === 0) return;
    if (!allegro?.connected || !activeId) {
      toast.error("Wybierz połączone konto Allegro.");
      return;
    }
    setRunIds(retryIds);
    setIsRetryRun(true);
    setConfirmText("");
    setConfirmAction(lastMode);
    if (lastMode === "ACTIVATE" || lastMode === "RESTORE_STOCK") void loadPreview(retryIds, lastMode);
  };

  const exportRows = (): TableCell[][] =>
    (result?.offers ?? []).map((o) => {
      const row: TableCell[] = [
        o.offerId,
        ACTION_LABELS[result?.action ?? "END"],
        OFFER_STATUS_LABELS[o.status],
      ];
      if (result?.action === "HARD_END") {
        row.push(o.endConfirmed ? "tak" : "NIE POTWIERDZONO");
      }
      row.push(o.message ?? "");
      return row;
    });

  const exportHeaders = (): string[] =>
    result?.action === "HARD_END"
      ? ["ID oferty", "Akcja", "Wynik (stan wyzerowany)", "Zakończenie (END)", "Komunikat"]
      : ["ID oferty", "Akcja", "Wynik", "Komunikat"];

  const exportName = (ext: string) =>
    `wylaczanie-${(result?.action ?? "wynik").toLowerCase()}-${new Date()
      .toISOString()
      .slice(0, 10)}.${ext}`;

  const handleExportCsv = () => {
    if (!result?.offers?.length) return;
    exportTableCsv(exportHeaders(), exportRows(), exportName("csv"));
  };

  const handleExportXlsx = () => {
    if (!result?.offers?.length) return;
    void exportTableXlsx(exportHeaders(), exportRows(), exportName("xlsx"), "Wyłączanie").catch(
      () => toast.error("Nie udało się zapisać pliku XLSX."),
    );
  };

  const runAction = async () => {
    const action = confirmAction;
    const ids = action === "ACTIVATE" ? activateIds : runIds;
    setConfirmAction(null);
    if (!action || !activeId || ids.length === 0) return;
    setLastMode(action);
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch("/api/allegro/publication", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // `dryRun: false` świadomie — trasa domyślnie NIC nie zmienia.
        body: JSON.stringify({
          accountId: activeId,
          offerIds: ids,
          action,
          dryRun: false,
        }),
      });
      const data = await res.json().catch(() => null);
      if (data === null) {
        // Odpowiedź nie-JSON (np. 504 platformy): polecenia mogły dojść do Allegro.
        toast.error(
          "Stan nieznany — serwer nie oddał raportu (limit czasu?). Polecenia mogły zostać wykonane; sprawdź oferty w Allegro przed ponowieniem.",
        );
        return;
      }
      if (!res.ok) {
        toast.error(data?.error || "Operacja nie powiodła się.");
        return;
      }
      const r = data as PublicationResult;
      setResult(r);
      if (r.dryRun) {
        // Trasa domyślnie NIC nie zmienia. Gdyby żądanie kiedykolwiek poleciało
        // bez `dryRun: false`, komunikat musi to powiedzieć wprost, a nie
        // zameldować „zakończono 0 ofert".
        toast.warning(r.message || "Tryb próbny — nic nie zostało zmienione.");
      } else if (r.ok) {
        const verb =
          action === "ACTIVATE"
            ? "Przywrócono"
            : action === "HARD_END"
              ? "Trwale wyłączono"
              : action === "RESTORE_STOCK"
                ? "Przywrócono stany magazynowe"
                : "Zakończono";
        if (action === "HARD_END" && (r.endUnconfirmed ?? 0) > 0) {
          toast.warning(
            `${verb} ${r.success} ${plOffers(r.success)} (stan wyzerowany), ale zakończenia (END) Allegro nie potwierdziło dla ${r.endUnconfirmed} — szczegóły w wyniku.`,
          );
        } else {
          toast.success(`${verb} ${r.success} ${plOffers(r.success)} — potwierdzone odczytem z Allegro.`);
        }
      } else {
        toast.warning(r.message || "Zakończono z problemami.");
      }
    } catch {
      toast.error("Błąd połączenia. Spróbuj ponownie.");
    } finally {
      setLoading(false);
      if (historyOpen) void loadHistory();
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
            Wyłączanie ofert wymaga połączenia z Allegro. Skonfiguruj integrację
            i zaloguj konto (szczegóły w README / „Ustawienia").
          </p>
        </CardContent>
      </Card>
    );
  }

  const isActivate = confirmAction === "ACTIVATE";
  const isHard = confirmAction === "HARD_END";
  const isRestoreStock = confirmAction === "RESTORE_STOCK";
  /** Przy „Przywróć oferty” z podglądem liczymy tylko oferty, które naprawdę zostaną wysłane. */
  const dialogCount = isActivate && preview ? activateIds.length : runIds.length;
  // Od TYPE_TO_CONFIRM_MIN ofert zapis wymaga wpisania liczby (ACTIVATE to
  // naprawa — wystarczy zwykłe potwierdzenie).
  const needsTypedCount =
    confirmAction !== null &&
    confirmAction !== "ACTIVATE" &&
    runIds.length >= TYPE_TO_CONFIRM_MIN;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Wyłączanie ofert"
        description={
          <>
              Masowe kończenie i przywracanie publikacji ofert na wybranym
              koncie.
          </>
        }
      />

      <Card>
        <CardHeader>
          <PanelHeader title="Zakres i akcje" />
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="offer-ids">
              ID ofert do zakończenia (jedno na linię):
            </Label>
            <p className="text-xs text-muted-foreground">
              ID ofert (jedno na linię):
            </p>
          </div>

          {/* Trzy przyciski nad polem, wyrównane do prawej */}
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
            id="offer-ids"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePasteIds}
            placeholder="Wklej kolumnę z Excela albo wpisz ID, każde w nowej linii..."
            className="min-h-[240px] font-mono text-sm"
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
              {count} {plOffers(count)}
            </span>
          </div>

          {/* Przyciski akcji — wyśrodkowane */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              variant="outline"
              disabled={loading || validIds.length === 0}
              onClick={() => requestRun("END")}
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <PowerOff className="mr-1.5 h-4 w-4" />
              )}
              Zakończ oferty
            </Button>
            <Button
              variant="success"
              disabled={loading || validIds.length === 0}
              onClick={() => requestRun("ACTIVATE")}
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="mr-1.5 h-4 w-4" />
              )}
              Przywróć oferty
            </Button>
            <Button
              variant="destructive"
              disabled={loading || validIds.length === 0}
              onClick={() => requestRun("HARD_END")}
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Ban className="mr-1.5 h-4 w-4" />
              )}
              Trwałe wyłączenie
            </Button>
            <Button
              variant="outline"
              disabled={loading || validIds.length === 0}
              onClick={() => requestRun("RESTORE_STOCK")}
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <PackagePlus className="mr-1.5 h-4 w-4" />
              )}
              Przywróć stany magazynowe
            </Button>
          </div>
          <p className="mx-auto max-w-2xl text-center text-xs leading-relaxed text-muted-foreground">
            <strong className="text-foreground">Zakończ oferty</strong> jest
            odwracalne — ofertę można wznowić.{" "}
            <strong className="text-destructive">Trwałe wyłączenie</strong> kończy
            ofertę i zeruje stan, więc bez uzupełnienia zapasu nic się nie sprzeda
            (Allegro nie pozwala całkowicie usunąć wystawionej oferty). Przed
            wyzerowaniem <strong className="text-foreground">zapisujemy stany</strong>,
            więc ilości da się cofnąć przyciskiem{" "}
            <strong className="text-foreground">Przywróć stany magazynowe</strong> —
            a publikację osobno przyciskiem{" "}
            <strong className="text-foreground">Przywróć oferty</strong>.
          </p>
        </CardContent>
      </Card>

      {/* Podsumowanie */}
      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              Wynik operacji
              {result.ok ? (
                <Badge variant="success">
                  {lastMode === "ACTIVATE"
                    ? "Przywrócono"
                    : lastMode === "HARD_END"
                      ? "Trwale wyłączono"
                      : lastMode === "RESTORE_STOCK"
                        ? "Przywrócono stany"
                        : "Zakończono"}
                </Badge>
              ) : (
                <Badge variant="warning">Częściowo</Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="success" className="font-normal">
                <CheckCircle2 className="mr-1 h-3 w-3" />
                Potwierdzone: {result.success}
              </Badge>
              {result.failed > 0 && (
                <Badge variant="destructive" className="font-normal">
                  <XCircle className="mr-1 h-3 w-3" />
                  Błędy: {result.failed}
                </Badge>
              )}
              {/* 🔴 Oferty, o których Allegro NIE zgłosiło wyniku. Bez tej
                  pieczątki podsumowanie pokazywałoby „Potwierdzone: 0 / Wysłano: 5"
                  i nie mówiło, gdzie podziało się pięć ofert. Ta kategoria NIE
                  sumuje się z potwierdzonymi i nie jest błędem. */}
              {result.pending > 0 && (
                <Badge variant="warning" className="font-normal">
                  <AlertTriangle className="mr-1 h-3 w-3" />
                  Bez potwierdzenia: {result.pending}
                </Badge>
              )}
              <Badge variant="secondary" className="font-normal">
                Wysłano: {result.requested}
              </Badge>
            </div>

            {result.message && (
              <p className="text-muted-foreground">{result.message}</p>
            )}

            {/* Odczyt kontrolny (K1, audyt 10.12): „Potwierdzone” = odczyt oferty zgodny z akcją. */}
            {result.verification && (
              <p className="text-xs text-muted-foreground">
                Odczyt kontrolny z Allegro: potwierdzono {result.verification.confirmed}
                {result.verification.mismatched > 0 && (
                  <span className="font-medium text-destructive">
                    , rozbieżność {result.verification.mismatched} (Allegro zgłosiło wykonanie, a oferta ma inny stan)
                  </span>
                )}
                {result.verification.unread > 0 && <>, nie udało się odczytać {result.verification.unread}</>}.
              </p>
            )}
            {result.history && !result.history.saved && !result.dryRun && (
              <p className="text-xs text-warning-ink">
                Operacja wykonana, ale nie zapisała się w historii (problem z magazynem) — zachowaj eksport wyniku.
              </p>
            )}

            {/* Stan kopii stanów magazynowych — mówimy wprost, czy da się cofnąć. */}
            {result.stockBackup && (
              <div
                className={
                  result.stockBackup.missing > 0
                    ? "rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-xs"
                    : "rounded-md border border-success/40 bg-success/5 p-2.5 text-xs"
                }
              >
                {result.stockBackup.missing > 0 ? (
                  <>
                    <p className="font-medium text-destructive">
                      Kopia stanów magazynowych: zapisano{" "}
                      {result.stockBackup.saved}, BRAK dla{" "}
                      {result.stockBackup.missing}.
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Dla ofert bez kopii nie da się przywrócić ilości —
                      trzeba je uzupełnić ręcznie w Allegro. Wyłączenie i tak
                      zostało wykonane.
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    Zapisano stany magazynowe {result.stockBackup.saved} ofert
                    przed wyzerowaniem — ilości można przywrócić przyciskiem{" "}
                    <strong className="text-foreground">
                      „Przywróć stany magazynowe"
                    </strong>
                    .
                  </p>
                )}
              </div>
            )}

            {/* RESTORE_STOCK: znacznik „przywrócono” (K2) — bez niego zero po wyprzedaniu nie trafi do kopii. */}
            {result.stockMark && result.stockMark.missing > 0 && (
              <p className="rounded-md border border-warning/40 bg-warning/5 p-2.5 text-xs text-warning-ink">
                Stany przywrócone, ale dla {result.stockMark.missing} {plOffers(result.stockMark.missing)} nie zapisał się
                znacznik przywrócenia (problem z magazynem). Jeśli te oferty sprzedadzą się do zera i zostaną znów trwale
                wyłączone, kolejne „Przywróć stany” może zaproponować starą ilość — sprawdź daty kopii w podglądzie.
              </p>
            )}

            {/* HARD_END: wynik END nie jest już ignorowany (pakiet P3b). */}
            {result.action === "HARD_END" && (result.endUnconfirmed ?? 0) > 0 && (
              <div className="rounded-md border border-warning/40 bg-warning/5 p-2.5 text-xs">
                <p className="font-medium text-warning-ink">
                  Zakończenie (END) bez potwierdzenia: {result.endUnconfirmed}{" "}
                  {plOffers(result.endUnconfirmed ?? 0)}.
                </p>
                <p className="mt-1 text-muted-foreground">
                  Stan magazynowy tych ofert wyzerowano (patrz „Potwierdzone”), ale
                  Allegro nie potwierdziło ich zakończenia. Oferta z zerowym stanem
                  zwykle kończy się sama — sprawdź ją w Allegro albo użyj „Zakończ
                  oferty” dla tych numerów (lista w eksporcie, kolumna „Zakończenie
                  (END)”).
                </p>
              </div>
            )}

            {result.errors.length > 0 && (
              <div>
                <p className="font-medium text-destructive">
                  Nie powiodło się dla:
                </p>
                <ul className="mt-1 max-h-52 space-y-0.5 overflow-y-auto rounded-md border p-2 text-muted-foreground">
                  {result.errors.map((e, i) => (
                    <li key={i}>
                      {e.offerId ? (
                        <span className="font-mono">{e.offerId}</span>
                      ) : null}
                      {e.offerId ? " — " : ""}
                      {e.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Akcje na wyniku: eksport per oferta i ponowienie nieudanych (pakiet P3b). */}
            {!result.dryRun && (result.offers?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={handleExportCsv}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport CSV
                </Button>
                <Button variant="outline" size="sm" onClick={handleExportXlsx}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport XLSX
                </Button>
                {retryIds.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={requestRetry}
                  >
                    <RotateCcw className="mr-1.5 h-4 w-4" />
                    Ponów nieudane i niepotwierdzone ({retryIds.length})
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Historia operacji (W3, audyt 10.12) — także po zamknięciu karty i dla innych osób. */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4" />
            Historia operacji
          </CardTitle>
          <CardDescription>
            Każde zakończenie, przywrócenie, trwałe wyłączenie i przywrócenie stanów na koncie {activeLabel} — kiedy,
            ile ofert i z jakim wynikiem (ostatnie 100, przez 180 dni).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Button
            variant="outline"
            size="sm"
            disabled={historyLoading || !activeId}
            onClick={() => {
              setHistoryOpen(true);
              void loadHistory();
            }}
          >
            {historyLoading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <History className="mr-1.5 h-4 w-4" />}
            {historyOpen ? "Odśwież historię" : "Pokaż historię"}
          </Button>
          {historyError && <p className="text-destructive">{historyError}</p>}
          {historyOpen && historyEntries && historyEntries.length === 0 && !historyLoading && (
            <p className="text-muted-foreground">Brak zapisanych operacji na tym koncie.</p>
          )}
          {historyOpen && historyEntries && historyEntries.length > 0 && (
            <div className="max-h-80 overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/50 text-left">
                  <tr>
                    <th className="p-2 font-medium">Kiedy</th>
                    <th className="p-2 font-medium">Akcja</th>
                    <th className="p-2 font-medium">Wysłano</th>
                    <th className="p-2 font-medium">Potwierdzone</th>
                    <th className="p-2 font-medium">Błędy</th>
                    <th className="p-2 font-medium">Bez potwierdzenia</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {historyEntries.map((h) => (
                    <tr key={h.id} className="border-t">
                      <td className="p-2 font-mono">{new Date(h.at).toLocaleString("pl-PL")}</td>
                      <td className="p-2">{ACTION_LABELS[h.action]}</td>
                      <td className="p-2">{h.requested}</td>
                      <td className="p-2">{h.success}</td>
                      <td className="p-2">{h.failed}</td>
                      <td className="p-2">
                        {h.pending}
                        {(h.mismatched ?? 0) > 0 && <span className="text-destructive"> (rozbieżne {h.mismatched})</span>}
                      </td>
                      <td className="p-2 text-right">
                        <Button variant="ghost" size="sm" onClick={() => void openHistoryDetail(h.id)}>
                          Szczegóły
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {historyDetail && (
            <div className="space-y-2 rounded-md border p-2.5 text-xs">
              <p className="font-medium">
                {ACTION_LABELS[historyDetail.action]} — {new Date(historyDetail.at).toLocaleString("pl-PL")} —{" "}
                {historyDetail.offers.length} {plOffers(historyDetail.offers.length)}
              </p>
              <ul className="max-h-48 space-y-0.5 overflow-y-auto font-mono text-muted-foreground">
                {historyDetail.offers.slice(0, 200).map((o) => (
                  <li key={o.offerId}>
                    {o.offerId} — {OFFER_STATUS_LABELS[o.status]}
                    {o.message ? ` — ${o.message}` : ""}
                  </li>
                ))}
              </ul>
              {historyDetail.offers.length > 200 && (
                <p className="text-muted-foreground">Pokazano 200 z {historyDetail.offers.length} — pełna lista w eksporcie.</p>
              )}
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={exportHistoryDetail}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport CSV
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setHistoryDetail(null)}>
                  Zamknij
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialog potwierdzenia */}
      <Dialog
        open={confirmAction !== null}
        onOpenChange={(o) => !o && setConfirmAction(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {isHard
                ? "Trwale wyłączyć oferty?"
                : isActivate
                  ? "Przywrócić oferty?"
                  : isRestoreStock
                    ? "Przywrócić stany magazynowe?"
                    : "Zakończyć oferty?"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  {isHard
                    ? "Trwale wyłączonych"
                    : isActivate
                      ? "Przywróconych"
                      : isRestoreStock
                        ? "Objętych przywróceniem stanów"
                        : "Zakończonych"}{" "}
                  {pluralVerb(dialogCount)}{" "}
                  <strong>
                    {dialogCount} {plOffers(dialogCount)}
                  </strong>
                  {isActivate && preview && dialogCount !== runIds.length ? ` (z ${runIds.length} podanych)` : ""}{" "}
                  na koncie <strong>{activeLabel}</strong>
                  {isRetryRun
                    ? " — ponowienie ofert z błędem albo bez potwierdzenia z poprzedniego wyniku (pole ID bez zmian)."
                    : "."}
                </p>
                {!isRetryRun && invalidCount > 0 && (
                  <p className="text-warning">
                    Pominięto {invalidCount}{" "}
                    {invalidCount === 1 ? "linię" : "linii"} bez poprawnego ID
                    (nie same cyfry).
                  </p>
                )}
                {isHard ? (
                  <>
                    <p className="font-medium text-destructive">
                      Oferty zostaną zakończone, a ich stan magazynowy wyzerowany.
                      Nawet po przypadkowym wznowieniu nic się nie sprzeda — powrót
                      do sprzedaży wymaga uzupełnienia zapasu. Allegro nie pozwala
                      całkowicie usunąć wystawionej oferty; to najsilniejsza
                      dostępna blokada.
                    </p>
                    <p>
                      Przed wyzerowaniem <strong>zapisujemy obecne stany</strong>,
                      więc ilości da się później cofnąć („Przywróć stany
                      magazynowe"). Jeśli kopia się nie uda, wyłączenie i tak
                      zostanie wykonane — wynik powie wtedy, dla ilu ofert kopii
                      brakuje.
                    </p>
                  </>
                ) : isRestoreStock ? (
                  <div className="space-y-2">
                    <p>
                      Ilości zostaną ustawione na wartości{" "}
                      <strong>zapisane przed ostatnim trwałym wyłączeniem</strong>. Oferty bez
                      zapisanej kopii zostaną pominięte i wypisane w wyniku — nie
                      zgadujemy stanów, bo przywrócenie zmyślonej ilości uruchomiłoby
                      sprzedaż towaru, którego może nie być.
                    </p>
                    {previewLoading && (
                      <p className="flex items-center gap-2 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzam zapisane kopie…
                      </p>
                    )}
                    {previewError && (
                      <p className="text-warning-ink">
                        {previewError} Możesz przywrócić mimo to — ilość i tak weźmiemy z kopii, a wynik potwierdzi odczyt.
                      </p>
                    )}
                    {stockPreview && (
                      <div className="rounded-md border p-2.5 text-xs">
                        <p>
                          Z kopią: <strong>{stockPreview.withBackup}</strong>
                          {stockPreview.withoutBackup > 0 && (
                            <>
                              {" "}· bez kopii (pominięte): <strong>{stockPreview.withoutBackup}</strong>
                            </>
                          )}
                          {stockPreview.zeroBackups > 0 && (
                            <>
                              {" "}· kopia z zerem (zostanie 0): <strong>{stockPreview.zeroBackups}</strong>
                            </>
                          )}
                        </p>
                        {stockPreview.oldestAt !== undefined && (
                          <p className="mt-1 text-muted-foreground">
                            Kopie z {fmtBackupDate(stockPreview.oldestAt)}
                            {stockPreview.newestAt !== stockPreview.oldestAt
                              ? ` – ${fmtBackupDate(stockPreview.newestAt ?? stockPreview.oldestAt)}`
                              : ""}
                            . Jeśli od tej daty stan zmieniał się poza ofertatorem (dostawa, ręczna korekta,
                            sprzedaż), popraw ilość w Allegro zamiast przywracać.
                          </p>
                        )}
                        {stockPreview.withBackup > 0 && (
                          <div className="mt-2 max-h-40 overflow-y-auto rounded border">
                            <table className="w-full text-left">
                              <thead className="sticky top-0 bg-surface">
                                <tr>
                                  <th className="p-1.5 font-medium">ID oferty</th>
                                  <th className="p-1.5 font-medium">Ilość z kopii</th>
                                  <th className="p-1.5 font-medium">Kopia z</th>
                                </tr>
                              </thead>
                              <tbody>
                                {stockPreview.offers
                                  .filter((o) => o.available !== undefined)
                                  .slice(0, STOCK_PREVIEW_ROWS)
                                  .map((o) => (
                                    <tr key={o.offerId} className="border-t">
                                      <td className="p-1.5 font-mono">{o.offerId}</td>
                                      <td className="p-1.5 font-mono">{o.available}</td>
                                      <td className="p-1.5">{o.backupAt !== undefined ? fmtBackupDate(o.backupAt) : "—"}</td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {stockPreview.withBackup > STOCK_PREVIEW_ROWS && (
                          <p className="mt-1 text-muted-foreground">
                            Pokazano {STOCK_PREVIEW_ROWS} z {stockPreview.withBackup} — pełna lista w wyniku po przywróceniu.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ) : isActivate ? (
                  <div className="space-y-2">
                    <p>Najpierw sprawdzamy w Allegro stan każdej oferty (tryb próbny — nic nie jest zmieniane).</p>
                    {previewLoading && (
                      <p className="flex items-center gap-2 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzam stan ofert…
                      </p>
                    )}
                    {previewError && (
                      <p className="text-warning-ink">
                        {previewError} Możesz przywrócić mimo to — wynik i tak potwierdzi odczyt każdej oferty.
                      </p>
                    )}
                    {preview && (
                      <div className="rounded-md border p-2.5 text-xs">
                        <p>
                          Do przywrócenia: <strong>{preview.toActivate}</strong> · już aktywne (pominięte):{" "}
                          <strong>{preview.alreadyActive}</strong>
                          {preview.unknown > 0 && (
                            <>
                              {" "}· nie udało się sprawdzić (wyślemy mimo to): <strong>{preview.unknown}</strong>
                            </>
                          )}
                        </p>
                        {preview.zeroStock > 0 && (
                          <p className="mt-1 text-warning-ink">
                            {preview.zeroStock} {plOffers(preview.zeroStock)} do przywrócenia ma stan 0 — po przywróceniu
                            nic się nie sprzeda (Allegro może je odrzucić). Najpierw „Przywróć stany magazynowe”, jeśli
                            to oferty po trwałym wyłączeniu.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p>
                    Zakończone oferty znikną z listy aktywnych, ale{" "}
                    <strong>można je później przywrócić</strong>. Aby zablokować
                    sprzedaż na stałe, użyj „Trwałego wyłączenia".
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          {needsTypedCount && (
            <div className="space-y-1.5">
              <Label htmlFor="disable-confirm-count" className="text-sm">
                Wpisz liczbę ofert (<strong>{runIds.length}</strong>), żeby potwierdzić:
              </Label>
              <Input
                id="disable-confirm-count"
                inputMode="numeric"
                autoComplete="off"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                className="w-40 font-mono"
              />
            </div>
          )}
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmAction(null)}>
              Anuluj
            </Button>
            <Button
              // Przywracanie (publikacji albo stanów) to działanie naprawcze —
              // nie może wyglądać jak operacja destrukcyjna.
              variant={isActivate || isRestoreStock ? "success" : "destructive"}
              onClick={runAction}
              disabled={
                (needsTypedCount && confirmText.trim() !== String(runIds.length)) ||
                (isActivate && (previewLoading || activateIds.length === 0)) ||
                (isRestoreStock && (previewLoading || stockPreview?.withBackup === 0))
              }
            >
              {isActivate ? (
                <RotateCcw className="mr-1.5 h-4 w-4" />
              ) : isRestoreStock ? (
                <PackagePlus className="mr-1.5 h-4 w-4" />
              ) : isHard ? (
                <Ban className="mr-1.5 h-4 w-4" />
              ) : (
                <PowerOff className="mr-1.5 h-4 w-4" />
              )}
              {isHard
                ? "Trwale wyłącz"
                : isActivate
                  ? activateIds.length === 0 && !previewLoading
                    ? "Nic do przywrócenia"
                    : `Przywróć (${activateIds.length})`
                  : isRestoreStock
                    ? stockPreview?.withBackup === 0 && !previewLoading
                      ? "Brak kopii do przywrócenia"
                      : "Przywróć stany"
                    : "Zakończ"}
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
                onCheckedChange={toggleAllOnPage}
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
                      checked={selected.has(o.id)}
                      onCheckedChange={() => toggleSel(o.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{o.name || "—"}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {o.id}
                        {o.price ? ` · ${o.price} ${o.currency ?? ""}` : ""}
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
              Zaznaczono: <strong>{selected.size}</strong> · wyników:{" "}
              {totalCount}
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
            <Button onClick={applyPicked} disabled={selected.size === 0}>
              Dodaj zaznaczone ({selected.size})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
