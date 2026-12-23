"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Download,
  Eraser,
  FileSpreadsheet,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  RefreshCw,
  RefreshCcw,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";

import { BlockEditor } from "@/components/block-editor";
import { DescriptionPreview } from "@/components/description-preview";
import { useSettings } from "@/components/settings-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OFFSCREEN_ROW, usePaged } from "@/components/ui/show-more";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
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
import {
  PanelHeader,
  SectionHeader,
  Stat,
  StatGrid,
  SubPanel,
} from "@/components/ui/section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { BLOCK_TYPE_LABELS, POSITION_LABELS } from "@/lib/content-blocks";
import { exportBlockReportCsv, exportBlockReportXlsx } from "@/lib/export-blocks";
import {
  appendIds,
  extractIdsFromFile,
  extractIdsFromPastedText,
  plOffers,
  uniqueNonEmptyLines,
} from "@/lib/parse-offer-ids";
import type {
  ApiErrorBody,
  BlockApplication,
  BlockLibraryResponse,
  BlockOperationResponse,
  BlockOperationResult,
  BlockPosition,
  ContentBlockWithCounts,
  ListOffersResponse,
} from "@/types";

/**
 * Zakładka 07 „Dodatkowe akapity".
 *
 * 🔴 SILNIK WSADOWY SIEDZI TUTAJ, PO STRONIE KLIENTA. W tym projekcie nie ma
 * kolejki ani workera (Next.js na Vercelu, `maxDuration = 300`), więc pracę
 * dzieli przeglądarka: paczki po `BATCH_SIZE`, pasek postępu, „Przerwij".
 * Dokładnie tak samo działa „Kopiowanie ofert". Konsekwencja, o której UI mówi
 * wprost: zamknięcie karty przerywa przebieg — to, co już poszło, zostaje.
 */

/** Pułap jednego przebiegu. Operacja jest odwracalna, więc wyżej niż w kopiowaniu. */
const MAX_OFFERS_PER_RUN = 500;
/** Ile ofert na JEDNO żądanie — musi zgadzać się z limitem tras `/api/blocks/*`. */
const BATCH_SIZE = 10;
/** Powyżej tylu ofert dialog żąda WPISANIA liczby, nie samego kliknięcia. */
const TYPED_CONFIRM_THRESHOLD = 25;
/** Ile wpisów naraz przyjmuje `/api/blocks/verify` (`MAX_OFFERS_PER_REQUEST` w trasie). */
const VERIFY_CHUNK = 50;

type View = "library" | "editor" | "apply" | "applications";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Odmiana „oferty" w przypadkach, których `plOffers` nie obsługuje.
 * `plOffers` daje MIANOWNIK („3 oferty"), a zdania typu „dodaj do 3 ofert"
 * i „aktywny w 3 ofertach" wymagają dopełniacza i miejscownika. Bez tego
 * interfejs mówi „Dodaj blok do 3 oferty", co po prostu wygląda na niedbalstwo.
 */
const plOffersGen = (n: number) => (n === 1 ? "oferty" : "ofert");
const plOffersLoc = (n: number) => (n === 1 ? "ofercie" : "ofertach");

/** Błąd, którego NIE wolno ponawiać (4xx — wejście się nie naprawi samo). */
class NonRetryableError extends Error {}

async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as ApiErrorBody)?.error ?? `Błąd ${res.status}`);
  }
  return data as T;
}

/** Odpowiedź nieczytelna albo 5xx przy ZAPISIE — nie wiadomo, czy blok trafił do opisu. */
class UnknownStateError extends Error {}

/**
 * Żądanie paczki z ponawianiem.
 *
 * Ponawiamy 429 (limit zapytań = „nie przetworzono", powtórka bezpieczna).
 * 5xx i awarie sieci ponawiamy WYŁĄCZNIE w trybie próbnym: przy zapisie serwer
 * mógł blok już wstawić i dopiero potem paść — powtórka dodałaby go DRUGI raz
 * (blokada „jedna oferta = jedno zastosowanie" działa na ewidencji, a wpis
 * mógł nie zdążyć powstać). Wtedy raport mówi „stan nieznany". Błąd 4xx to
 * odmowa walidacyjna: ponawianie go nic nie zmieni, a tylko opóźni raport.
 */
async function postBatch(
  url: string,
  body: { dryRun?: boolean } & Record<string, unknown>,
  signal: AbortSignal,
): Promise<BlockOperationResponse> {
  const isWrite = body.dryRun === false;
  let lastMessage = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok) {
        const ok = await res.json().catch(() => null);
        if (ok) return ok as BlockOperationResponse;
        throw new UnknownStateError(`Odpowiedź serwera nieczytelna (HTTP ${res.status}).`);
      }

      const data = await res.json().catch(() => ({}));
      const message = (data as ApiErrorBody)?.error ?? `Błąd ${res.status}`;
      if (res.status !== 429 && res.status < 500) {
        throw new NonRetryableError(message);
      }
      if (res.status !== 429 && isWrite) {
        throw new UnknownStateError(`Serwer odpowiedział błędem (HTTP ${res.status}).`);
      }
      lastMessage = message;
      const retryAfter = Number(res.headers.get("retry-after"));
      await delay(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30_000)
          : 1000 * 2 ** (attempt - 1),
      );
    } catch (err) {
      if (err instanceof NonRetryableError || err instanceof UnknownStateError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      // Awaria sieci przy zapisie: żądanie mogło dojść — bez powtórki w ciemno.
      if (isWrite) {
        throw new UnknownStateError("Brak odpowiedzi serwera.");
      }
      if (attempt === 3) throw err;
      lastMessage = err instanceof Error ? err.message : String(err);
      await delay(1000 * 2 ** (attempt - 1));
    }
  }
  throw new Error(lastMessage || "Nie udało się wykonać żądania.");
}

const UNKNOWN_STATE_NOTE =
  "NIE WIADOMO, czy zmiana doszła do Allegro — nie ponawiaj w ciemno; w „Zastosowaniach” użyj „Sprawdź ponownie” albo sprawdź opis oferty.";

/** Oferty, do których przebieg nie dotarł (przerwanie) — wracają w raporcie i w „Ponów". */
function notAttempted(ids: string[]): BlockOperationResult[] {
  return ids.map((offerId) => ({
    offerId,
    result: "skipped" as const,
    warnings: [],
    message: "Nie podjęto próby — przebieg przerwany.",
  }));
}

/** Paczka, której wynik jest NIEZNANY (5xx / brak odpowiedzi przy zapisie). */
function unknownState(ids: string[], dryRun: boolean, why = "Przerwano w trakcie wysyłki."): BlockOperationResult[] {
  return ids.map((offerId) => ({
    offerId,
    result: (dryRun ? "error" : "pending") as BlockOperationResult["result"],
    warnings: [],
    message: dryRun ? why : `${why} ${UNKNOWN_STATE_NOTE}`,
  }));
}

/** Ponowienie ma sens dla błędów, niepotwierdzonych i ofert, do których nie podjęto próby. */
function retryableResults(results: BlockOperationResult[]): string[] {
  return results
    .filter(
      (r) =>
        r.result === "error" ||
        r.result === "pending" ||
        (r.result === "skipped" && (r.message ?? "").startsWith("Nie podjęto próby")),
    )
    .map((r) => r.offerId);
}

interface RunSummary {
  ok: number;
  pending: number;
  dryRun: number;
  skipped: number;
  manual: number;
  error: number;
}

function summarize(results: BlockOperationResult[]): RunSummary {
  const s: RunSummary = { ok: 0, pending: 0, dryRun: 0, skipped: 0, manual: 0, error: 0 };
  for (const r of results) {
    if (r.result === "ok") s.ok++;
    else if (r.result === "pending") s.pending++;
    else if (r.result === "dry-run") s.dryRun++;
    else if (r.result === "skipped") s.skipped++;
    else if (r.result === "manual") s.manual++;
    else s.error++;
  }
  return s;
}

const RESULT_BADGE: Record<
  BlockOperationResult["result"],
  { label: string; variant: "default" | "success" | "warning" | "destructive" | "outline" }
> = {
  ok: { label: "zrobione", variant: "success" },
  pending: { label: "niepotwierdzone", variant: "warning" },
  "dry-run": { label: "tryb próbny", variant: "outline" },
  skipped: { label: "pominięte", variant: "outline" },
  manual: { label: "do ręcznej decyzji", variant: "warning" },
  error: { label: "błąd", variant: "destructive" },
};

const STATUS_BADGE: Record<
  BlockApplication["status"],
  { label: string; variant: "default" | "success" | "warning" | "destructive" | "outline" }
> = {
  APPLIED: { label: "aktywny", variant: "success" },
  PENDING: { label: "niepotwierdzony", variant: "warning" },
  REMOVED: { label: "wycofany", variant: "outline" },
  FAILED: { label: "błąd", variant: "destructive" },
  ORPHANED: { label: "nie odnaleziono", variant: "warning" },
  MANUAL_REVIEW: { label: "do weryfikacji", variant: "warning" },
};

export function OfferBlocks() {
  const { allegro } = useSettings();
  const activeId = allegro?.activeId ?? null;
  const connected = Boolean(allegro?.connected);

  const [blocks, setBlocks] = React.useState<ContentBlockWithCounts[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [view, setView] = React.useState<View>("library");
  const [current, setCurrent] = React.useState<ContentBlockWithCounts | null>(null);

  const loadBlocks = React.useCallback(async () => {
    if (!connected || !activeId) {
      setBlocks([]);
      return;
    }
    setLoading(true);
    try {
      const data = await apiGet<BlockLibraryResponse>(
        `/api/blocks/library?accountId=${encodeURIComponent(activeId)}`,
      );
      setBlocks(data.blocks);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Nie udało się wczytać biblioteki.",
      );
    } finally {
      setLoading(false);
    }
  }, [connected, activeId]);

  React.useEffect(() => {
    void loadBlocks();
    setView("library");
    setCurrent(null);
  }, [loadBlocks]);

  const backToLibrary = () => {
    setView("library");
    setCurrent(null);
    void loadBlocks();
  };

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Dodatkowe akapity"
        description={
          <>
            Doklej jeden blok treści — zdjęcie z tekstem albo sam komunikat — do
            opisów wielu ofert naraz i tak samo hurtowo go wycofaj. Blok jest
            doklejany jako OSOBNA sekcja na początku albo na końcu opisu;
            pozostała treść nie jest ruszana ani przy dodawaniu, ani przy
            wycofywaniu.
          </>
        }
      />

      {!connected && (
        <Card>
          <CardContent className="py-8 text-center text-[14px] text-muted-foreground">
            Zaloguj konto Allegro (górny pasek albo dół nawigacji po lewej), żeby korzystać z bloków.
          </CardContent>
        </Card>
      )}

      {connected && view === "library" && (
        <LibraryPanel
          blocks={blocks}
          loading={loading}
          onNew={() => {
            setCurrent(null);
            setView("editor");
          }}
          onEdit={(b) => {
            setCurrent(b);
            setView("editor");
          }}
          onApply={(b) => {
            setCurrent(b);
            setView("apply");
          }}
          onApplications={(b) => {
            setCurrent(b);
            setView("applications");
          }}
          onChanged={loadBlocks}
          accountId={activeId ?? ""}
        />
      )}

      {connected && view === "editor" && (
        <BlockEditor
          block={current}
          accountId={activeId ?? ""}
          onSaved={backToLibrary}
          onBack={backToLibrary}
        />
      )}

      {connected && view === "apply" && current && (
        <ApplyPanel
          block={current}
          accountId={activeId ?? ""}
          onBack={backToLibrary}
        />
      )}

      {connected && view === "applications" && current && (
        <ApplicationsPanel
          block={current}
          accountId={activeId ?? ""}
          onBack={backToLibrary}
        />
      )}
    </div>
  );
}

/* ========================================================================== */
/* BIBLIOTEKA                                                                  */
/* ========================================================================== */

function LibraryPanel({
  blocks,
  loading,
  accountId,
  onNew,
  onEdit,
  onApply,
  onApplications,
  onChanged,
}: {
  blocks: ContentBlockWithCounts[];
  loading: boolean;
  accountId: string;
  onNew: () => void;
  onEdit: (b: ContentBlockWithCounts) => void;
  onApply: (b: ContentBlockWithCounts) => void;
  onApplications: (b: ContentBlockWithCounts) => void;
  onChanged: () => void;
}) {
  const archive = async (b: ContentBlockWithCounts) => {
    try {
      const res = await fetch(
        `/api/blocks/library?blockId=${encodeURIComponent(b.id)}&accountId=${encodeURIComponent(accountId)}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error((data as ApiErrorBody)?.error ?? "Błąd");
      toast.success("Blok zarchiwizowany.");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zarchiwizować.");
    }
  };

  return (
    <Card>
      <CardHeader>
        <PanelHeader
          title="Biblioteka bloków"
          description="Bloki wielokrotnego użytku dla tego konta. Blok z innego konta nigdy się tu nie pojawi."
          actions={
            <Button type="button" onClick={onNew}>
              <Plus className="mr-1.5 h-4 w-4" />
              Nowy blok
            </Button>
          }
        />
      </CardHeader>

      <CardContent>
        {loading && (
          <p className="flex items-center gap-2 py-6 text-[13px] text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Wczytuję bibliotekę…
          </p>
        )}

        {!loading && blocks.length === 0 && (
          <div className="rounded-lg border border-dashed border-hairline/70 p-8 text-center">
            <p className="text-[14px] text-muted-foreground">
              Nie masz jeszcze żadnego bloku. Zacznij od „Nowy blok" — np.
              stopka o ekologicznym pakowaniu albo komunikat o terminach
              przedświątecznych.
            </p>
          </div>
        )}

        <div className="space-y-3">
          {blocks.map((b) => (
            <div
              key={b.id}
              className="inset-surface flex flex-col gap-4 rounded-lg p-4 sm:flex-row sm:items-start"
            >
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-hairline/60 bg-surface-2">
                {b.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={b.imageUrl} alt="" className="h-full w-full object-contain" />
                ) : (
                  <ImageIcon className="h-5 w-5 text-muted-foreground" />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-display text-[15px] font-semibold leading-tight">
                  {b.name}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{BLOCK_TYPE_LABELS[b.type]}</Badge>
                  <Badge variant="outline">{POSITION_LABELS[b.defaultPosition]}</Badge>
                  {b.counts.active > 0 && (
                    <Badge variant="success">
                      aktywny w {b.counts.active} {plOffersLoc(b.counts.active)}
                    </Badge>
                  )}
                  {b.counts.unresolved > 0 && (
                    <Badge variant="warning">
                      {b.counts.unresolved} do weryfikacji
                    </Badge>
                  )}
                  {b.counts.stale > 0 && (
                    <Badge variant="warning">
                      rozjazd treści w {b.counts.stale}
                    </Badge>
                  )}
                  {b.expired && (
                    <Badge variant="warning">
                      <CalendarClock className="mr-1 h-3 w-3" />
                      do wycofania
                    </Badge>
                  )}
                  {b.expiresAt && !b.expired && (
                    <Badge variant="outline">
                      wygasa {new Date(b.expiresAt).toLocaleDateString("pl-PL")}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                <Button type="button" size="sm" variant="outline" onClick={() => onApply(b)}>
                  Zastosuj
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onApplications(b)}
                >
                  <ClipboardList className="mr-1.5 h-3.5 w-3.5" />
                  Zastosowania
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onEdit(b)}
                >
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  Edytuj
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void archive(b)}
                >
                  <Archive className="mr-1.5 h-3.5 w-3.5" />
                  Archiwizuj
                </Button>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/* ========================================================================== */
/* KREATOR ZASTOSOWANIA                                                        */
/* ========================================================================== */

function ApplyPanel({
  block,
  accountId,
  onBack,
}: {
  block: ContentBlockWithCounts;
  accountId: string;
  onBack: () => void;
}) {
  const [text, setText] = React.useState("");
  const [position, setPosition] = React.useState<BlockPosition>(block.defaultPosition);
  const [results, setResults] = React.useState<BlockOperationResult[]>([]);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [running, setRunning] = React.useState(false);
  const [lastDryRun, setLastDryRun] = React.useState(true);
  const [progress, setProgress] = React.useState({ done: 0, total: 0 });
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [loadingAll, setLoadingAll] = React.useState(false);
  /** Powód zatrzymania CAŁEGO przebiegu (odmowa wstępna) — pokazywany raz. */
  const [fatal, setFatal] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  /** Trwa przebieg — ustawiane od razu, bo `running` blokuje przyciski dopiero po przerysowaniu. */
  const runningRef = React.useRef(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const allIds = React.useMemo(
    () => uniqueNonEmptyLines(text).filter((l) => /^\d+$/.test(l)),
    [text],
  );
  const totalLines = React.useMemo(() => uniqueNonEmptyLines(text).length, [text]);
  const badLines = totalLines - allIds.length;
  /** Oferty objęte TYM przebiegiem — nadwyżka ZOSTAJE w polu, nie kasujemy jej. */
  const ids = React.useMemo(
    () => allIds.slice(0, MAX_OFFERS_PER_RUN),
    [allIds],
  );
  /** Lista z pola (pierwsze `MAX_OFFERS_PER_RUN`) — domyślny zakres przebiegu. */
  const runIdsDefault = ids;

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const raw = e.clipboardData.getData("text/plain");
    if (!raw) return;
    const { ids: pasted, skipped, scientific } = extractIdsFromPastedText(raw);
    if (pasted.length === 0 && scientific === 0) return;
    e.preventDefault();
    if (pasted.length > 0) {
      setText((prev) => appendIds(prev, pasted));
      toast.success(
        `Wklejono ${pasted.length} ${plOffers(pasted.length)}` +
          (skipped > 0 ? ` (pominięto ${skipped} pól bez ID).` : "."),
      );
    }
    if (scientific > 0) {
      toast.warning(
        `${scientific} ${scientific === 1 ? "numer przyszedł" : "numerów przyszło"} w skróconym zapisie Excela (np. 1,23457E+10) — takiego ID nie da się odtworzyć. W Excelu ustaw kolumnie format TEKSTOWY i skopiuj ponownie.`,
      );
    }
  };

  const handleFile = async (file: File) => {
    try {
      const imported = await extractIdsFromFile(file);
      if (imported.length === 0) {
        toast.error("Nie znalazłem w pliku żadnego ID oferty.");
        return;
      }
      setText((prev) => appendIds(prev, imported));
      toast.success(`Zaimportowano ${imported.length} ${plOffers(imported.length)}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się wczytać pliku.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  /** Wczytuje WSZYSTKIE aktywne oferty konta (scenariusz „komunikat wszędzie"). */
  const loadWholeAccount = async () => {
    setLoadingAll(true);
    try {
      const collected: string[] = [];
      let offset = 0;
      for (let page = 0; page < 40; page++) {
        const data = await apiGet<ListOffersResponse>(
          `/api/allegro/offers?accountId=${encodeURIComponent(accountId)}&status=ACTIVE&limit=100&offset=${offset}`,
        );
        collected.push(...data.offers.map((o) => o.id));
        offset += 100;
        if (collected.length >= data.totalCount || data.offers.length === 0) break;
      }
      if (collected.length === 0) {
        toast.error("Konto nie ma aktywnych ofert.");
        return;
      }
      setText((prev) => appendIds(prev, collected));
      toast.success(
        `Wczytano ${collected.length} ${plOffers(collected.length)} z konta (tylko aktywne).`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się pobrać ofert.");
    } finally {
      setLoadingAll(false);
    }
  };

  /** Oferty dla przebiegu „Ponów" — pole ID zostaje nietknięte (zasada domu nr 6). */
  const [retryIds, setRetryIds] = React.useState<string[] | null>(null);

  const run = async (dryRun: boolean, idsOverride?: string[]) => {
    if (runningRef.current) return;
    const ids = idsOverride ?? runIdsDefault;
    setRetryIds(null);
    if (ids.length === 0) {
      toast.error("Brak ofert z poprawnym ID.");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    runningRef.current = true;
    setRunning(true);
    setLastDryRun(dryRun);
    setResults([]);
    setWarnings([]);
    setFatal(null);
    setProgress({ done: 0, total: ids.length });

    const collected: BlockOperationResult[] = [];
    const collectedWarnings = new Set<string>();
    let fatalMessage: string | null = null;

    try {
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        if (controller.signal.aborted) {
          collected.push(...notAttempted(ids.slice(i)));
          break;
        }
        const batch = ids.slice(i, i + BATCH_SIZE);
        try {
          const data = await postBatch(
            "/api/blocks/apply",
            { accountId, blockId: block.id, offerIds: batch, position, dryRun },
            controller.signal,
          );
          collected.push(...data.results);
          for (const w of data.warnings) collectedWarnings.add(w);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            // Paczka w locie: stan nieznany; reszta — „nie podjęto próby".
            collected.push(...unknownState(batch, dryRun), ...notAttempted(ids.slice(i + BATCH_SIZE)));
            break;
          }
          if (err instanceof UnknownStateError) {
            collected.push(...unknownState(batch, dryRun, err.message));
            setResults([...collected]);
            setProgress({ done: Math.min(i + BATCH_SIZE, ids.length), total: ids.length });
            continue;
          }
          /*
           * ODMOWA WSTĘPNA (4xx) dotyczy CAŁEGO przebiegu, nie pojedynczej
           * oferty: brak zdjęcia w bloku, blok zarchiwizowany, rozjazd treści.
           * Rozsmarowanie jej po wszystkich ofertach dawałoby „500 błędów"
           * zamiast jednej czytelnej przyczyny — więc zatrzymujemy przebieg,
           * pokazujemy powód RAZ, a ofert, których nie tknęliśmy, nie gubimy:
           * wracają jako „nie podjęto próby".
           */
          if (err instanceof NonRetryableError) {
            fatalMessage = err.message;
            setFatal(err.message);
            collected.push(
              ...ids.slice(i).map((offerId) => ({
                offerId,
                result: "skipped" as const,
                warnings: [],
                message: "Nie podjęto próby — przebieg zatrzymany.",
              })),
            );
            setResults([...collected]);
            break;
          }
          // Awaria przejściowa po trzech próbach — każda oferta paczki wraca
          // jako błąd, z powodem. Nigdy nie znika po cichu.
          const message =
            err instanceof Error ? err.message : "Żądanie nie powiodło się.";
          collected.push(
            ...batch.map((offerId) => ({
              offerId,
              result: "error" as const,
              warnings: [],
              message,
            })),
          );
        }
        setResults([...collected]);
        setWarnings([...collectedWarnings]);
        setProgress({ done: Math.min(i + BATCH_SIZE, ids.length), total: ids.length });
      }
      // „Przerwij” wychodzi z pętli przed zapisem raportu, a on ma pokazać też oferty, do których nie doszło.
      setResults([...collected]);
    } finally {
      runningRef.current = false;
      setRunning(false);
      abortRef.current = null;
    }

    const s = summarize(collected);
    if (fatalMessage) {
      toast.error(fatalMessage);
    } else if (controller.signal.aborted) {
      toast.warning(
        `Przerwano. Przetworzono ${collected.length} z ${ids.length} ${plOffersGen(ids.length)} — to, co już poszło, zostaje.`,
      );
    } else if (dryRun) {
      toast.success(
        `Tryb próbny: ${s.dryRun} ${plOffers(s.dryRun)} do zmiany. Nic nie zapisano.`,
      );
    } else if (s.error > 0 || s.pending > 0) {
      toast.warning(
        `Dodano: ${s.ok}. NIEPOTWIERDZONE: ${s.pending}. Błędy: ${s.error}. Sprawdź raport.`,
      );
    } else {
      toast.success(`Blok dodany w ${s.ok} ${plOffersLoc(s.ok)}.`);
    }
  };

  const askConfirm = () => {
    setTyped("");
    setConfirmOpen(true);
  };

  const confirmIds = retryIds ?? runIdsDefault;
  const needsTyped = confirmIds.length > TYPED_CONFIRM_THRESHOLD;
  const confirmOk = !needsTyped || typed.trim() === String(confirmIds.length);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <PanelHeader
            title={`Zastosuj blok: ${block.name}`}
            description="Wybierz oferty. Wklej kolumnę z Excela, zaimportuj plik albo wczytaj wszystkie aktywne oferty konta."
            actions={
              <Button type="button" variant="outline" onClick={onBack}>
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Wróć do biblioteki
              </Button>
            }
          />
        </CardHeader>

        <CardContent className="space-y-4">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            rows={8}
            placeholder={"Jedno ID oferty w linii, np.\n1818481194\n1234567890"}
            className="font-mono text-[13px]"
          />

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.txt,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="mr-1.5 h-3.5 w-3.5" />
              Importuj z pliku
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingAll}
              onClick={() => void loadWholeAccount()}
            >
              {loadingAll ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-3.5 w-3.5" />
              )}
              Wczytaj wszystkie aktywne oferty konta
            </Button>
            {text && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setText("")}
              >
                <Eraser className="mr-1.5 h-3.5 w-3.5" />
                Wyczyść
              </Button>
            )}
          </div>

          <p className="text-[13px] text-muted-foreground">
            <strong className="text-foreground">
              {ids.length} {plOffers(ids.length)}
            </strong>{" "}
            w tym przebiegu
            {badLines > 0 && ` · ${badLines} ${badLines === 1 ? "linia bez poprawnego ID" : "linii bez poprawnego ID"}`}
          </p>

          {allIds.length > MAX_OFFERS_PER_RUN && (
            <div className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-[13px] text-warning-ink">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Lista ma {allIds.length} ofert, a jeden przebieg obejmuje{" "}
                <strong>{MAX_OFFERS_PER_RUN}</strong>. Wezmę pierwsze{" "}
                {MAX_OFFERS_PER_RUN}; pozostałe{" "}
                {allIds.length - MAX_OFFERS_PER_RUN}{" "}
                <strong>zostaje w polu</strong> — uruchom kolejny przebieg.
              </p>
            </div>
          )}

          <SubPanel title="Pozycja w opisie">
            <Select
              value={position}
              onValueChange={(v) => setPosition(v as BlockPosition)}
            >
              <SelectTrigger className="max-w-[18rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="TOP">{POSITION_LABELS.TOP}</SelectItem>
                <SelectItem value="BOTTOM">{POSITION_LABELS.BOTTOM}</SelectItem>
              </SelectContent>
            </Select>
          </SubPanel>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={running || ids.length === 0}
              onClick={() => void run(true)}
            >
              {running && lastDryRun ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : null}
              Sprawdź bez zapisywania ({ids.length})
            </Button>
            <Button
              type="button"
              disabled={running || ids.length === 0}
              onClick={askConfirm}
            >
              Dodaj blok do {ids.length} {plOffersGen(ids.length)}
            </Button>
            {running && (
              <Button
                type="button"
                variant="outline"
                onClick={() => abortRef.current?.abort()}
              >
                Przerwij
              </Button>
            )}
          </div>

          {running && (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full bg-champagne transition-[width,height,opacity,transform,color,background-color,border-color]"
                  style={{
                    width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <p className="text-[12px] text-muted-foreground">
                Przetworzono {progress.done} z {progress.total} {plOffersGen(progress.total)}…
                Nie zamykaj karty — przebieg działa w przeglądarce.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {fatal && (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive-ink" />
          <div className="space-y-1 text-[13px] leading-relaxed text-destructive-ink">
            <p className="font-semibold">Przebieg zatrzymany — nic nie zostało zmienione.</p>
            <p>{fatal}</p>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <ReportPanel
          results={results}
          warnings={warnings}
          dryRun={lastDryRun}
          onRetryFailed={() => {
            const failed = retryableResults(results);
            if (failed.length === 0) return;
            // Ponowienie przez to samo okno potwierdzenia; pole ID zostaje nietknięte.
            setRetryIds(failed);
            setTyped("");
            setConfirmOpen(true);
          }}
        />
      )}

      <Dialog
        open={confirmOpen}
        onOpenChange={(o) => {
          setConfirmOpen(o);
          if (!o) setRetryIds(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {retryIds ? "Ponowić — dodać" : "Dodać"} blok do {confirmIds.length} {plOffersGen(confirmIds.length)}?
            </DialogTitle>
            <DialogDescription>
              Blok „{block.name}" zostanie doklejony{" "}
              {position === "TOP" ? "na początku" : "na końcu"} opisu każdej
              z tych ofert. Operacja jest odwracalna — możesz go później wycofać
              jednym kliknięciem.
            </DialogDescription>
          </DialogHeader>

          {needsTyped && (
            <div className="space-y-2">
              <Label htmlFor="potwierdz">
                To dużo ofert. Wpisz liczbę <strong>{confirmIds.length}</strong>, żeby potwierdzić:
              </Label>
              <Input
                id="potwierdz"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={String(confirmIds.length)}
                className="max-w-[10rem] font-mono"
              />
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button
              type="button"
              disabled={!confirmOk}
              onClick={() => {
                // Okno po zamknięciu jeszcze chwilę znika i przycisk działa; przy ponowieniu drugie
                // kliknięcie puszczało przebieg na CAŁEJ liście, nie tylko na nieudanych.
                if (!confirmOpen) return;
                setConfirmOpen(false);
                void run(false, confirmIds);
              }}
            >
              Dodaj blok
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ========================================================================== */
/* ZASTOSOWANIA + WYCOFYWANIE                                                  */
/* ========================================================================== */

function ApplicationsPanel({
  block,
  accountId,
  onBack,
}: {
  block: ContentBlockWithCounts;
  accountId: string;
  onBack: () => void;
}) {
  const [items, setItems] = React.useState<BlockApplication[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [filter, setFilter] = React.useState<"all" | "active" | "attention">("all");
  const [results, setResults] = React.useState<BlockOperationResult[]>([]);
  const [running, setRunning] = React.useState(false);
  const [lastDryRun, setLastDryRun] = React.useState(true);
  const [progress, setProgress] = React.useState({ done: 0, total: 0 });
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** Dialog aktualizacji bloku w ofertach (D-12). */
  const [updateConfirmOpen, setUpdateConfirmOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [fatal, setFatal] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  /** Trwa przebieg — ustawiane od razu, bo `running` blokuje przyciski dopiero po przerysowaniu. */
  const runningRef = React.useRef(false);

  /**
   * Czy przy wycofywaniu zdjąć zdjęcie bloku także z GALERII oferty.
   *
   * 🔴 Galeria (`images`) to INNE pole oferty niż opis — samo wycięcie sekcji
   * zostawia zdjęcie na karcie oferty. Domyślnie WŁĄCZONE, bo „wycofuję zmianę
   * graficzną, a ona zostaje w galerii" było właśnie zgłoszonym problemem;
   * checkbox jest widoczny, żeby dało się to wyłączyć, gdy zdjęcie bloku pełni
   * w ofercie także rolę zwykłej fotografii produktu.
   */
  const [removeGalleryImage, setRemoveGalleryImage] = React.useState(true);
  /** Blok bez zdjęcia nie ma czego sprzątać z galerii — checkbox się nie pokazuje. */
  const blockHasImage = Boolean(block.imageUrl);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<{ items: BlockApplication[] }>(
        `/api/blocks/applications?blockId=${encodeURIComponent(block.id)}&accountId=${encodeURIComponent(accountId)}`,
      );
      setItems(data.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się wczytać ewidencji.");
    } finally {
      setLoading(false);
    }
  }, [block.id, accountId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const activeIds = React.useMemo(
    () =>
      items
        .filter((i) => i.status === "APPLIED" || i.status === "PENDING")
        .map((i) => i.offerId),
    [items],
  );

  /**
   * Aktywne wpisy z POPRZEDNIĄ wersją bloku (inny odcisk niż bieżąca treść) —
   * do „Zaktualizuj w ofertach” (D-12).
   */
  const staleIds = React.useMemo(
    () =>
      items
        .filter(
          (i) =>
            (i.status === "APPLIED" || i.status === "PENDING") &&
            i.sectionFingerprint !== block.fingerprint,
        )
        .map((i) => i.offerId),
    [items, block.fingerprint],
  );

  const shownAll = React.useMemo(() => {
    if (filter === "active") {
      return items.filter((i) => i.status === "APPLIED" || i.status === "PENDING");
    }
    if (filter === "attention") {
      return items.filter(
        (i) =>
          i.status === "ORPHANED" ||
          i.status === "MANUAL_REVIEW" ||
          i.status === "FAILED",
      );
    }
    return items;
  }, [items, filter]);
  const { visible: shown, footer: shownFooter } = usePaged(shownAll);

  /**
   * Silnik wsadowy panelu: wycofywanie (`remove`) albo aktualizacja bloku
   * w ofertach (`update`, D-12) — paczki po BATCH_SIZE, „Przerwij”, stan
   * nieznany przy braku odpowiedzi, odmowa wstępna zatrzymuje przebieg.
   */
  const runBatch = async (op: "remove" | "update", ids: string[], dryRun: boolean) => {
    if (ids.length === 0) {
      toast.error(op === "update" ? "Nie ma czego aktualizować." : "Nie ma czego wycofywać.");
      return;
    }
    if (runningRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    runningRef.current = true;
    setRunning(true);
    setLastDryRun(dryRun);
    setResults([]);
    setFatal(null);
    setProgress({ done: 0, total: ids.length });

    const collected: BlockOperationResult[] = [];
    let fatalMessage: string | null = null;
    try {
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        if (controller.signal.aborted) {
          collected.push(...notAttempted(ids.slice(i)));
          break;
        }
        const batch = ids.slice(i, i + BATCH_SIZE);
        try {
          const data = await postBatch(
            op === "update" ? "/api/blocks/update" : "/api/blocks/remove",
            op === "update"
              ? { accountId, blockId: block.id, offerIds: batch, dryRun }
              : { accountId, blockId: block.id, offerIds: batch, dryRun, removeGalleryImage },
            controller.signal,
          );
          collected.push(...data.results);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            collected.push(...unknownState(batch, dryRun), ...notAttempted(ids.slice(i + BATCH_SIZE)));
            break;
          }
          if (err instanceof UnknownStateError) {
            collected.push(...unknownState(batch, dryRun, err.message));
            setResults([...collected]);
            setProgress({ done: Math.min(i + BATCH_SIZE, ids.length), total: ids.length });
            continue;
          }
          /*
           * ODMOWA WSTĘPNA (4xx) dotyczy CAŁEGO przebiegu, nie pojedynczej
           * oferty: brak zdjęcia w bloku, blok zarchiwizowany, rozjazd treści.
           * Rozsmarowanie jej po wszystkich ofertach dawałoby „500 błędów"
           * zamiast jednej czytelnej przyczyny — więc zatrzymujemy przebieg,
           * pokazujemy powód RAZ, a ofert, których nie tknęliśmy, nie gubimy:
           * wracają jako „nie podjęto próby".
           */
          if (err instanceof NonRetryableError) {
            fatalMessage = err.message;
            setFatal(err.message);
            collected.push(
              ...ids.slice(i).map((offerId) => ({
                offerId,
                result: "skipped" as const,
                warnings: [],
                message: "Nie podjęto próby — przebieg zatrzymany.",
              })),
            );
            setResults([...collected]);
            break;
          }
          const message =
            err instanceof Error ? err.message : "Żądanie nie powiodło się.";
          collected.push(
            ...batch.map((offerId) => ({
              offerId,
              result: "error" as const,
              warnings: [],
              message,
            })),
          );
        }
        setResults([...collected]);
        setProgress({ done: Math.min(i + BATCH_SIZE, ids.length), total: ids.length });
      }
      // „Przerwij” wychodzi z pętli przed zapisem raportu, a on ma pokazać też oferty, do których nie doszło.
      setResults([...collected]);
    } finally {
      runningRef.current = false;
      setRunning(false);
      abortRef.current = null;
      await load();
    }

    const s = summarize(collected);
    const verb = op === "update" ? "Zaktualizowano" : "Wycofano";
    if (fatalMessage) {
      toast.error(fatalMessage);
    } else if (dryRun) {
      toast.success(
        `Tryb próbny: ${s.dryRun} do ${op === "update" ? "aktualizacji" : "wycofania"}, ${s.manual} do ręcznej decyzji. Nic nie zapisano.`,
      );
    } else if (s.error > 0 || s.pending > 0 || s.manual > 0) {
      toast.warning(
        `${verb}: ${s.ok}. Do ręcznej decyzji: ${s.manual}. NIEPOTWIERDZONE: ${s.pending}. Błędy: ${s.error}.`,
      );
    } else {
      toast.success(
        op === "update"
          ? `Blok zaktualizowany w ${s.ok} ${plOffersLoc(s.ok)}.`
          : `Blok wycofany z ${s.ok} ${plOffersGen(s.ok)}.`,
      );
    }
  };

  const pendingCount = items.filter((i) => i.status === "PENDING").length;
  const [verifying, setVerifying] = React.useState(false);
  /** Ponowny ODCZYT ofert z wpisem „niepotwierdzony" — zero zapisów do Allegro. */
  const verifyPending = async () => {
    setVerifying(true);
    try {
      // Trasa przyjmuje do VERIFY_CHUNK ofert na żądanie i odmawia CAŁEGO większego —
      // przy > 50 wpisach „niepotwierdzonych” jedno żądanie zawsze kończyło się błędem
      // (audyt 10.11, M6). Wysyłamy paczkami; pierwsza nieudana zatrzymuje resztę.
      const pendingIds = items.filter((i) => i.status === "PENDING").map((i) => i.offerId);
      const list: { outcome: string }[] = [];
      let failure: string | null = null;
      for (let i = 0; i < pendingIds.length && !failure; i += VERIFY_CHUNK) {
        const res = await fetch("/api/blocks/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accountId,
            blockId: block.id,
            offerIds: pendingIds.slice(i, i + VERIFY_CHUNK),
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) {
          failure = data?.error ?? `Nie udało się sprawdzić (HTTP ${res.status}).`;
          break;
        }
        list.push(...((data.items ?? []) as { outcome: string }[]));
      }
      const present = list.filter((x) => x.outcome === "present").length;
      const absent = list.filter((x) => x.outcome === "absent").length;
      // Wariant bloku w opisie → wpis „do weryfikacji”, nie zwolniony (audyt 10.11, M5).
      const manual = list.filter((x) => x.outcome === "manual").length;
      const unknown = list.length - present - absent - manual;
      const summary = `Sprawdzono ${list.length} z ${pendingIds.length}: blok jest w ${present}, nie ma go w ${absent} (wpisy zwolnione)${manual ? `, do weryfikacji (zmieniona wersja bloku): ${manual}` : ""}${unknown ? `, bez odczytu: ${unknown}` : ""}.`;
      if (failure) toast.error(`${failure} ${list.length > 0 ? summary : ""}`.trim());
      else toast.info(summary);
      if (list.length > 0) await load();
    } finally {
      setVerifying(false);
    }
  };

  const forget = async (offerId: string) => {
    try {
      const res = await fetch(
        `/api/blocks/applications?blockId=${encodeURIComponent(block.id)}&offerId=${encodeURIComponent(offerId)}&accountId=${encodeURIComponent(accountId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("Nie udało się usunąć wpisu.");
      toast.success("Wpis usunięty z ewidencji. Blok można znów dodać do tej oferty.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Błąd.");
    }
  };

  const needsTyped = activeIds.length > TYPED_CONFIRM_THRESHOLD;
  const confirmOk = !needsTyped || typed.trim() === String(activeIds.length);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <PanelHeader
            title={`Zastosowania bloku: ${block.name}`}
            description="Gdzie ten blok wisi, od kiedy i w jakim stanie. Wycofanie wycina WYŁĄCZNIE sekcję bloku — reszta opisu zostaje nietknięta, także w ofertach, które edytowałeś po dodaniu."
            actions={
              <Button type="button" variant="outline" onClick={onBack}>
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Wróć do biblioteki
              </Button>
            }
          />
        </CardHeader>

        <CardContent className="space-y-4">
          <StatGrid>
            <Stat label="Aktywnych" value={block.counts.active} tone="success" />
            <Stat label="Wycofanych" value={block.counts.removed} />
            <Stat
              label="Do weryfikacji"
              value={block.counts.unresolved}
              tone={block.counts.unresolved > 0 ? "warning" : "default"}
              hint={block.counts.unresolved > 0 ? "opisy NIE zostały zmienione" : undefined}
            />
            <Stat
              label="Błędów"
              value={block.counts.failed}
              tone={block.counts.failed > 0 ? "danger" : "default"}
            />
          </StatGrid>

          {/* D-12: blok zmieniono po dodaniu do ofert — aktualizacja na miejscu. */}
          {staleIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-warning-ink" />
              <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-warning-ink">
                Blok zmieniono po dodaniu do ofert: <strong>{staleIds.length}</strong>{" "}
                {staleIds.length === 1
                  ? "oferta ma"
                  : staleIds.length % 10 >= 2 && staleIds.length % 10 <= 4 && (staleIds.length % 100 < 12 || staleIds.length % 100 > 14)
                    ? "oferty mają"
                    : "ofert ma"}{" "}
                poprzednią wersję. Aktualizacja
                podmienia w opisie WYŁĄCZNIE sekcję tego bloku — reszta opisu zostaje nietknięta.
                Do czasu aktualizacji nie da się dodać bloku do nowych ofert.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={running}
                onClick={() => void runBatch("update", staleIds, true)}
              >
                Sprawdź aktualizację bez zapisywania ({staleIds.length})
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={running}
                onClick={() => {
                  setTyped("");
                  setUpdateConfirmOpen(true);
                }}
              >
                <RefreshCcw className="mr-1.5 h-3.5 w-3.5" />
                Zaktualizuj w ofertach ({staleIds.length})
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={running || activeIds.length === 0}
              onClick={() => void runBatch("remove", activeIds, true)}
            >
              Sprawdź wycofanie bez zapisywania ({activeIds.length})
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={running || activeIds.length === 0}
              onClick={() => {
                setTyped("");
                setConfirmOpen(true);
              }}
            >
              <Undo2 className="mr-1.5 h-4 w-4" />
              Wycofaj wszędzie ({activeIds.length})
            </Button>
            {pendingCount > 0 && (
              <Button
                type="button"
                variant="outline"
                disabled={running || verifying}
                onClick={() => void verifyPending()}
                title="Odczytuje opisy ofert z wpisem „niepotwierdzony” i porządkuje ewidencję. Nic nie zapisuje w Allegro."
              >
                {verifying ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 h-4 w-4" />
                )}
                Sprawdź ponownie niepotwierdzone ({pendingCount})
              </Button>
            )}
            {running && (
              <Button
                type="button"
                variant="outline"
                onClick={() => abortRef.current?.abort()}
              >
                Przerwij
              </Button>
            )}
          </div>

          {running && (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full bg-champagne transition-[width,height,opacity,transform,color,background-color,border-color]"
                  style={{
                    width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <p className="text-[12px] text-muted-foreground">
                Przetworzono {progress.done} z {progress.total}…
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["all", "Wszystkie"],
                ["active", "Aktywne"],
                ["attention", "Wymagają uwagi"],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={filter === key ? "selected" : "outline"}
                onClick={() => setFilter(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          {loading && (
            <p className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Wczytuję ewidencję…
            </p>
          )}

          {!loading && shown.length === 0 && (
            <p className="rounded-lg border border-dashed border-hairline/70 p-6 text-center text-[13px] text-muted-foreground">
              Brak wpisów w tym widoku.
            </p>
          )}

          <div className="space-y-2">
            {shown.map((item) => {
              // Nieznany status NIE MOŻE położyć całego panelu. Bez tego
              // zabezpieczenia jeden nietypowy wpis w ewidencji (np. po zmianie
              // modelu statusów) daje pustą białą stronę zamiast listy — objaw
              // zupełnie nieczytelny dla użytkownika.
              const badge = STATUS_BADGE[item.status] ?? {
                label: String(item.status ?? "nieznany"),
                variant: "outline" as const,
              };
              const attention =
                item.status === "ORPHANED" || item.status === "MANUAL_REVIEW";
              // Wpis „niepotwierdzony" też da się zwolnić ręcznie (po sprawdzeniu oferty).
              const canForget = attention || item.status === "PENDING";
              return (
                <div
                  key={item.offerId}
                  className={
                    attention
                      ? "rounded-lg border border-warning/40 bg-warning/10 p-3.5"
                      : "inset-surface rounded-lg p-3.5"
                  }
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={`https://allegro.pl/oferta/${item.offerId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-[13px] underline decoration-hairline underline-offset-2"
                    >
                      {item.offerId}
                    </a>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                    {(item.status === "APPLIED" || item.status === "PENDING") &&
                      item.sectionFingerprint !== block.fingerprint && (
                        <Badge variant="warning">poprzednia wersja bloku</Badge>
                      )}
                    <Badge variant="outline">
                      {POSITION_LABELS[item.position]} · sekcja {item.sectionIndex + 1}
                    </Badge>
                    {item.offerName && (
                      <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">
                        {item.offerName}
                      </span>
                    )}
                    {canForget && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void forget(item.offerId)}
                      >
                        <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                        Usuń wpis z ewidencji
                      </Button>
                    )}
                  </div>
                  {item.lastError && (
                    <p className="mt-1.5 text-[12px] leading-relaxed text-warning-ink">
                      {item.lastError}
                    </p>
                  )}
                </div>
              );
            })}
            {shownFooter}
          </div>
        </CardContent>
      </Card>

      {fatal && (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive-ink" />
          <div className="space-y-1 text-[13px] leading-relaxed text-destructive-ink">
            <p className="font-semibold">Przebieg zatrzymany — nic nie zostało zmienione.</p>
            <p>{fatal}</p>
          </div>
        </div>
      )}

      {results.length > 0 && (
        <ReportPanel results={results} warnings={[]} dryRun={lastDryRun} />
      )}

      <Dialog open={updateConfirmOpen} onOpenChange={setUpdateConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Zaktualizować blok w {staleIds.length} {plOffersLoc(staleIds.length)}?
            </DialogTitle>
            <DialogDescription>
              W każdym opisie poprzednia wersja tego bloku zostanie podmieniona na aktualną.
              Pozostałe sekcje opisu zostają nietknięte, a po zapisie sprawdzamy odczytem,
              czy zmiana się udała. Oferty, w których bloku nie da się jednoznacznie odnaleźć,
              zostaną bez zmian i trafią do ręcznej decyzji.
            </DialogDescription>
          </DialogHeader>
          {staleIds.length > TYPED_CONFIRM_THRESHOLD && (
            <div className="space-y-2">
              <Label htmlFor="potwierdz-aktualizacje">
                Wpisz liczbę <strong>{staleIds.length}</strong>, żeby potwierdzić:
              </Label>
              <Input
                id="potwierdz-aktualizacje"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={String(staleIds.length)}
                className="max-w-[10rem] font-mono"
              />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setUpdateConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button
              type="button"
              disabled={
                staleIds.length > TYPED_CONFIRM_THRESHOLD && typed.trim() !== String(staleIds.length)
              }
              onClick={() => {
                if (!updateConfirmOpen) return; // okno już się zamyka
                setUpdateConfirmOpen(false);
                void runBatch("update", staleIds, false);
              }}
            >
              Zaktualizuj
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Wycofać blok z {activeIds.length} {plOffersGen(activeIds.length)}?
            </DialogTitle>
            <DialogDescription>
              Z każdego opisu zostanie wycięta WYŁĄCZNIE sekcja tego bloku.
              Oferty, w których bloku nie da się jednoznacznie odnaleźć, zostaną
              nietknięte i trafią na listę do ręcznej decyzji.
            </DialogDescription>
          </DialogHeader>

          {/* 🔴 GALERIA to osobne pole oferty niż OPIS. Bez tego kroku zdjęcie
              bloku zostaje na karcie oferty, mimo że sam blok został wycofany. */}
          {blockHasImage && (
            <label className="flex items-start gap-2.5 rounded-lg border border-hairline/70 bg-surface-2/60 p-3 text-[13px] leading-relaxed">
              <Checkbox
                checked={removeGalleryImage}
                onCheckedChange={(v: boolean | "indeterminate") =>
                  setRemoveGalleryImage(v === true)
                }
                className="mt-0.5"
              />
              <span>
                Usuń zdjęcie bloku także z <strong>galerii oferty</strong>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Galeria to inne miejsce niż opis — bez tego zdjęcie zostanie na
                  karcie oferty, choć sam blok zniknie z opisu. Usuwane jest
                  WYŁĄCZNIE zdjęcie o adresie tego bloku; miniatura (pozycja 1)
                  i jedyne zdjęcie oferty są pomijane.
                </span>
              </span>
            </label>
          )}

          {needsTyped && (
            <div className="space-y-2">
              <Label htmlFor="potwierdz-wycofanie">
                Wpisz liczbę <strong>{activeIds.length}</strong>, żeby potwierdzić:
              </Label>
              <Input
                id="potwierdz-wycofanie"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={String(activeIds.length)}
                className="max-w-[10rem] font-mono"
              />
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!confirmOk}
              onClick={() => {
                if (!confirmOpen) return; // okno już się zamyka
                setConfirmOpen(false);
                void runBatch("remove", activeIds, false);
              }}
            >
              Wycofaj wszędzie
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ========================================================================== */
/* RAPORT                                                                      */
/* ========================================================================== */

function ReportPanel({
  results,
  warnings,
  dryRun,
  onRetryFailed,
}: {
  results: BlockOperationResult[];
  warnings: string[];
  dryRun: boolean;
  onRetryFailed?: () => void;
}) {
  const s = summarize(results);
  const withProblems = s.error + s.pending + s.manual;
  const [open, setOpen] = React.useState<string | null>(null);
  const paged = usePaged(results);

  return (
    <Card>
      <CardHeader>
        <PanelHeader
          title={dryRun ? "Raport trybu próbnego" : "Raport operacji"}
          description={
            dryRun
              ? "Nic nie zostało zapisane w Allegro. Poniżej dokładnie to, co by się stało."
              : withProblems > 0
                ? "Operacja zakończona z zastrzeżeniami — przejrzyj pozycje wymagające uwagi."
                : "Wszystkie oferty przeszły bez zastrzeżeń."
          }
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => exportBlockReportCsv(results)}
              >
                <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />
                CSV
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void exportBlockReportXlsx(results)}
              >
                <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />
                XLSX
              </Button>
              {onRetryFailed && s.error + s.pending > 0 && (
                <Button type="button" size="sm" variant="outline" onClick={onRetryFailed}>
                  Ponów nieudane i niepotwierdzone
                </Button>
              )}
            </div>
          }
        />
      </CardHeader>

      <CardContent className="space-y-4">
        <StatGrid>
          {dryRun ? (
            <Stat label="Do wykonania" value={s.dryRun} tone="foil" />
          ) : (
            <Stat label="Zrobione" value={s.ok} tone="success" />
          )}
          <Stat
            label="Niepotwierdzone"
            value={s.pending}
            tone={s.pending > 0 ? "warning" : "default"}
            hint={s.pending > 0 ? "sprawdź te oferty w Allegro" : undefined}
          />
          <Stat
            label="Do ręcznej decyzji"
            value={s.manual}
            tone={s.manual > 0 ? "warning" : "default"}
            hint={s.manual > 0 ? "opisy NIE zostały zmienione" : undefined}
          />
          <Stat label="Pominięte" value={s.skipped} />
          <Stat
            label="Błędy"
            value={s.error}
            tone={s.error > 0 ? "danger" : "default"}
          />
        </StatGrid>

        {warnings.map((w, i) => (
          <div
            key={i}
            className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-[13px] text-warning-ink"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{w}</p>
          </div>
        ))}

        <div className="space-y-2">
          {paged.visible.map((r) => {
            const badge = RESULT_BADGE[r.result];
            const hasPreview = Boolean(r.before || r.after);
            return (
              <div key={r.offerId} className={`inset-surface rounded-lg p-3.5 ${OFFSCREEN_ROW}`}>
                <div className="flex flex-wrap items-center gap-2">
                  {r.result === "ok" ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success-ink" />
                  ) : r.result === "error" ? (
                    <XCircle className="h-4 w-4 shrink-0 text-destructive-ink" />
                  ) : r.result === "pending" || r.result === "manual" ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning-ink" />
                  ) : null}
                  <span className="font-mono text-[13px]">{r.offerId}</span>
                  <Badge variant={badge.variant}>{badge.label}</Badge>
                  {r.offerName && (
                    <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">
                      {r.offerName}
                    </span>
                  )}
                  {hasPreview && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setOpen(open === r.offerId ? null : r.offerId)}
                    >
                      {open === r.offerId ? "Ukryj podgląd" : "Podgląd przed → po"}
                    </Button>
                  )}
                </div>
                {r.message && (
                  <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
                    {r.message}
                  </p>
                )}
                {/* 🔴 GALERIA — osobne pole oferty niż opis, więc osobny wiersz
                    w raporcie. „Nie było czego usuwać" MUSI wyglądać inaczej niż
                    „usunięto", inaczej użytkownik nie wie, czy zdjęcie zniknęło
                    z karty oferty, czy nigdy go tam nie było. */}
                {r.gallery && (
                  <p
                    className={`mt-1 text-[12px] leading-relaxed ${
                      r.gallery.state === "removed"
                        ? "text-success-ink"
                        : r.gallery.state === "not-present"
                          ? "text-muted-foreground"
                          : "text-warning-ink"
                    }`}
                  >
                    <span className="overline mr-1.5">galeria</span>
                    {r.gallery.message}
                  </p>
                )}
                {open === r.offerId && hasPreview && (
                  <div className="mt-3 grid gap-3 lg:grid-cols-2">
                    <div className="space-y-1.5">
                      <p className="overline text-muted-foreground">Przed</p>
                      <DescriptionPreview description={r.before ?? null} />
                    </div>
                    <div className="space-y-1.5">
                      <p className="overline text-champagne-ink">Po</p>
                      <DescriptionPreview description={r.after ?? null} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {paged.footer}
        </div>
      </CardContent>
    </Card>
  );
}
