"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  ClipboardCopy,
  Download,
  Eraser,
  FileUp,
  Loader2,
  PencilLine,
  Save,
  Sparkles,
  Square,
} from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PanelHeader, SectionHeader, Stat, StatGrid } from "@/components/ui/section";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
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
import { Separator } from "@/components/ui/separator";
import { AdvancedSettings } from "@/components/advanced-settings";
import { ResultsTable } from "@/components/results-table";
import { useSettings } from "@/components/settings-provider";

import { parseInput, parseInputReport, type RowWithoutTitle } from "@/lib/parse";
import {
  extractOfferTitlesFromFile,
  findDuplicateIds,
  plRows,
  plTitles,
  toIdTitleLines,
} from "@/lib/parse-offer-titles";
import { runWithConcurrency } from "@/lib/concurrency";
import { toCsv } from "@/lib/csv";
import { countChars, isValidForSave } from "@/lib/title";
import {
  TITLE_COST_CONFIRM_ABOVE,
  estimateTitleCost,
  formatUsd,
} from "@/lib/title-cost";
import {
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPT_VERSION,
} from "@/lib/prompt";
import type {
  AllegroSaveResponseBody,
  ApiErrorBody,
  OptimizeRequestBody,
  OptimizeResponseBody,
  ResultRow,
} from "@/types";

/*
 * Ile tytułów optymalizujemy naraz (wcześniej 3). Limit 429 z Anthropic obsługuje
 * każdy wiersz sam (odczekanie i ponowienie), więc wyższa liczba nie gubi tytułów.
 */
const CONCURRENCY_LIMIT = 8;
/** Wyniki AI trafiają do tabeli zbiorczo, najwyżej 4 razy na sekundę. */
const ROWS_FLUSH_MS = 250;
/** Ile paczek zapisu tytułów wysyłamy naraz (serwer w paczce robi 5 równolegle). */
const SAVE_PARALLEL = 3;
const MAX_RATE_LIMIT_RETRIES = 6;
const LS_PROMPT = "op_system_prompt";
const LS_PROMPT_VERSION = "op_system_prompt_version";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wynik optymalizacji jednego wiersza — do podsumowania przebiegu. */
type RowOutcome = "done" | "error" | "aborted";
const ABORTED_NOT_SENT = "Przerwano — tego tytułu nie wysłano do modelu (bez kosztu).";
const ABORTED_IN_FLIGHT =
  "Przerwano w trakcie — model mógł już przetworzyć ten tytuł, ale wyniku nie odebrano.";

const PLACEHOLDER = `18467972677\tJESSUP Makeup Tool Kit Mua Blushing zestaw pędzli do makijażu T292 15szt
18467972783\tSOLVERX Sensitive Skin for Women krem do twarzy skóra wrażliwa 50ml`;

export function TitleOptimizer() {
  const { model, setModel, models, allegro } = useSettings();

  const [inputText, setInputText] = React.useState("");
  const [rows, setRows] = React.useState<ResultRow[]>([]);
  const [systemPrompt, setSystemPrompt] = React.useState(DEFAULT_SYSTEM_PROMPT);
  const [isOptimizing, setIsOptimizing] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  /** Dialog kosztu przed dużym przebiegiem AI (null = zamknięty). */
  const [costConfirm, setCostConfirm] = React.useState<{ count: number } | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  /** Trwa płatny przebieg albo zapis — ustawiane od razu, bo stan blokuje przyciski dopiero po przerysowaniu. */
  const optimizingRef = React.useRef(false);
  const savingRef = React.useRef(false);
  const hydrated = React.useRef(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const updateRow = React.useCallback(
    (key: string, patch: Partial<ResultRow>) => {
      setRows((prev) =>
        prev.map((r) => (r.key === key ? { ...r, ...patch } : r)),
      );
    },
    [],
  );

  /**
   * Wyniki AI zbierane i wpisywane do tabeli najwyżej co ROWS_FLUSH_MS. Każdy tytuł to dwie zmiany stanu,
   * a każda kopiowała CAŁĄ listę i renderowała narzędzie (5 000 tytułów = 10 000 razy, pomiar 17.12.2026).
   * Ponowienie jednego wiersza idzie od razu przez `updateRow` — przycisk musi się natychmiast zablokować.
   */
  const pendingRows = React.useRef<Map<string, Partial<ResultRow>>>(new Map());
  const flushTimer = React.useRef<number | null>(null);
  const flushRows = React.useCallback(() => {
    if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
    flushTimer.current = null;
    if (pendingRows.current.size === 0) return;
    const patches = pendingRows.current;
    pendingRows.current = new Map();
    setRows((prev) =>
      prev.map((r) => {
        const patch = patches.get(r.key);
        return patch ? { ...r, ...patch } : r;
      }),
    );
  }, []);
  const queueRow = React.useCallback(
    (key: string, patch: Partial<ResultRow>) => {
      pendingRows.current.set(key, { ...pendingRows.current.get(key), ...patch });
      if (flushTimer.current === null) flushTimer.current = window.setTimeout(flushRows, ROWS_FLUSH_MS);
    },
    [flushRows],
  );

  // system prompt — wczytanie/zapis w przeglądarce. Gdy zmieni się domyślny
  // prompt (DEFAULT_SYSTEM_PROMPT_VERSION), przeglądarka automatycznie przyjmuje
  // nową wersję zamiast trzymać starą zapisaną lokalnie.
  React.useEffect(() => {
    const saved = localStorage.getItem(LS_PROMPT);
    const savedVersion = localStorage.getItem(LS_PROMPT_VERSION);
    if (saved && savedVersion === DEFAULT_SYSTEM_PROMPT_VERSION) {
      setSystemPrompt(saved);
    } else {
      setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
      localStorage.setItem(LS_PROMPT_VERSION, DEFAULT_SYSTEM_PROMPT_VERSION);
    }
    hydrated.current = true;
  }, []);
  React.useEffect(() => {
    if (hydrated.current) localStorage.setItem(LS_PROMPT, systemPrompt);
  }, [systemPrompt]);

  // --- optymalizacja ---------------------------------------------------------
  const runOptimizeForRow = React.useCallback(
    async (
      key: string,
      originalTitle: string,
      modelId: string,
      prompt: string,
      signal?: AbortSignal,
      /** Domyślnie od razu; przebieg masowy podaje `queueRow` (zbieranie zmian). */
      update: (key: string, patch: Partial<ResultRow>) => void = updateRow,
    ): Promise<RowOutcome> => {
      // „Przerwij”: wiersz, do którego nie doszliśmy, NIE był wysłany do modelu
      // — nic za niego nie zapłacono; zostaje do ponowienia.
      if (signal?.aborted) {
        update(key, { status: "error", error: ABORTED_NOT_SENT });
        return "aborted";
      }
      update(key, { status: "loading", error: undefined });
      const body: OptimizeRequestBody = {
        title: originalTitle,
        model: modelId,
        systemPrompt: prompt,
      };
      let rateLimitHits = 0;

      // Pętla z automatycznym ponawianiem przy limicie zapytań (429):
      // odczekujemy zalecany czas i próbujemy ponownie, rozkładając ruch pod
      // limit konta Anthropic — dzięki temu (prawie) wszystkie się udają.
      while (true) {
        let res: Response;
        try {
          res = await fetch("/api/optimize", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          });
        } catch {
          if (signal?.aborted) {
            update(key, { status: "error", error: ABORTED_IN_FLIGHT });
            return "aborted";
          }
          update(key, {
            status: "error",
            error: "Błąd połączenia. Spróbuj ponownie.",
          });
          return "error";
        }

        const data = await res.json().catch(() => ({}));

        if (res.ok) {
          update(key, {
            status: "done",
            newTitle: (data as OptimizeResponseBody).title,
          });
          return "done";
        }

        const errBody = data as ApiErrorBody;

        // Limit zapytań — odczekaj zalecany czas (lub rosnący odstęp) i ponów.
        if (
          errBody?.code === "rate_limit" &&
          rateLimitHits < MAX_RATE_LIMIT_RETRIES
        ) {
          rateLimitHits++;
          const baseSeconds =
            errBody.retryAfter && errBody.retryAfter > 0
              ? errBody.retryAfter
              : Math.min(30, 4 * 2 ** (rateLimitHits - 1));
          await sleep(baseSeconds * 1000 + Math.floor(Math.random() * 1000));
          // Po odczekaniu limitu nie wysyłamy już nic, jeśli użytkownik przerwał.
          if (signal?.aborted) {
            update(key, { status: "error", error: ABORTED_NOT_SENT });
            return "aborted";
          }
          continue;
        }

        update(key, {
          status: "error",
          error: errBody?.error || "Nie udało się zoptymalizować tytułu.",
        });
        return "error";
      }
    },
    [updateRow],
  );

  /**
   * „Optymalizuj tytuły (AI)”. Każdy tytuł to płatne zapytanie, więc powyżej
   * `TITLE_COST_CONFIRM_ABOVE` pokazujemy najpierw dialog z liczbą tytułów
   * i szacunkiem kosztu (pakiet P3b) — bez potwierdzenia nic nie leci.
   */
  const handleOptimize = () => {
    const { rows: parsed, withoutTitle } = parseInputReport(inputText);
    warnWithoutTitle(withoutTitle);
    if (parsed.length === 0) {
      if (withoutTitle.length === 0) {
        toast.error(
          "Brak danych do optymalizacji. Wklej listę w formacie: ID [TAB] tytuł.",
        );
      }
      return;
    }
    if (parsed.length > TITLE_COST_CONFIRM_ABOVE) {
      setCostConfirm({ count: parsed.length });
      return;
    }
    void startOptimize(parsed);
  };

  const startOptimize = async (parsed: ReturnType<typeof parseInput>) => {
    // Drugie kliknięcie albo Enter w zamykające się okno płaciłoby za każdy tytuł dwa razy.
    if (optimizingRef.current) return;
    optimizingRef.current = true;
    warnDuplicateIds(parsed);
    // Wiersz bez numeru oferty to dozwolony tryb (same tytuły do skopiowania), ale
    // płatny i bez zapisu w Allegro — mówimy to wprost (audyt 07.10.2026).
    const withoutId = parsed.filter((p) => !/^\d+$/.test(p.id)).length;
    if (withoutId > 0) {
      toast.warning(
        `${withoutId} ${plRows(withoutId)} bez numeru oferty — AI je zoptymalizuje (płatnie), ale wyniku nie da się zapisać w Allegro, tylko skopiować.`,
      );
    }

    const stamp = Date.now();
    const newRows: ResultRow[] = parsed.map((p, i) => ({
      key: `${stamp}-${i}`,
      id: p.id,
      originalTitle: p.originalTitle,
      newTitle: "",
      status: "queued",
      selected: false,
      allegroStatus: "none",
    }));
    setRows(newRows);
    setIsOptimizing(true);

    const currentModel = model;
    const currentPrompt = systemPrompt;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const outcomes = await runWithConcurrency(newRows, CONCURRENCY_LIMIT, (row) =>
        runOptimizeForRow(
          row.key,
          row.originalTitle,
          currentModel,
          currentPrompt,
          controller.signal,
          queueRow,
        ),
      );
      // Gotowe i błędy liczone OSOBNO — wcześniej toast mówił „Zoptymalizowano N”
      // także wtedy, gdy część tytułów skończyła się błędem (audyt 19.10).
      const done = outcomes.filter((o) => o === "done").length;
      const failed = outcomes.filter((o) => o === "error").length;
      const aborted = outcomes.filter((o) => o === "aborted").length;
      const parts = [`gotowe: ${done}`];
      if (failed > 0) parts.push(`z błędem: ${failed}`);
      if (aborted > 0) parts.push(`przerwane: ${aborted}`);
      const summary = `${controller.signal.aborted ? "Przerwano" : "Zakończono"} optymalizację — ${parts.join(", ")}.`;
      if (failed === 0 && aborted === 0) {
        toast.success(`Zoptymalizowano ${done} ${plTitles(done)}.`);
      } else if (done === 0) {
        toast.error(`${summary} Nieudane ponowisz przyciskiem ponowienia przy wierszu.`);
      } else {
        toast.warning(`${summary} Nieudane ponowisz przyciskiem ponowienia przy wierszu.`);
      }
    } finally {
      flushRows();
      abortRef.current = null;
      optimizingRef.current = false;
      setIsOptimizing(false);
    }
  };

  const handleAbortOptimize = () => {
    abortRef.current?.abort();
  };

  /**
   * OPTYMALIZACJA RĘCZNA — wczytuje oferty do tabeli BEZ wywołania modelu.
   *
   * Pole „nowy tytuł" dostaje kopię starego, żeby dało się go poprawić, a nie
   * przepisywać od zera. Status zostaje `idle` (badge „—"), więc na pierwszy rzut
   * oka widać, że to NIE jest propozycja AI — inaczej ręczna kopia wyglądałaby
   * w tabeli identycznie jak wynik modelu.
   *
   * Koszt API: ZERO. Zapis na Allegro działa tak samo jak po optymalizacji.
   */
  /**
   * Ostrzega, gdy ta sama oferta jest na liście dwa razy.
   *
   * Łatwo to wywołać: import dokłada wiersze do pola, więc dwa importy tego
   * samego pliku dają podwójne wiersze. Przy zapisie na Allegro obie wersje
   * poleciałyby na tę samą ofertę i wygrałaby OSTATNIA — cicho, bez błędu.
   * Nie blokujemy, tylko mówimy wprost; usunięcie wiersza to decyzja człowieka.
   */
  const warnDuplicateIds = (parsed: { id: string }[]) => {
    const dups = findDuplicateIds(parsed.map((p) => p.id));
    if (dups.length === 0) return;
    toast.warning(
      `Ta sama oferta występuje więcej niż raz: ${dups.slice(0, 5).join(", ")}` +
        (dups.length > 5 ? ` i ${dups.length - 5} więcej` : "") +
        ". Przy zapisie wygra ostatni wiersz — usuń zbędne.",
    );
  };

  /** Wiersz z samym numerem oferty nie trafia do tabeli — mówimy, który (pole wklejania zostaje nietknięte). */
  const warnWithoutTitle = (skipped: RowWithoutTitle[]) => {
    if (skipped.length === 0) return;
    toast.warning(
      `Bez tytułu, więc poza tabelą: ${skipped.length} ${plRows(skipped.length)} (` +
        skipped
          .slice(0, 5)
          .map((s) => `w. ${s.lineNumber} — ${s.id}`)
          .join("; ") +
        (skipped.length > 5 ? `; i ${skipped.length - 5} więcej` : "") +
        "). Dopisz tytuł w polu wklejania albo usuń wiersz.",
    );
  };

  const handleManual = () => {
    const { rows: parsed, withoutTitle } = parseInputReport(inputText);
    warnWithoutTitle(withoutTitle);
    if (parsed.length === 0) {
      if (withoutTitle.length === 0) {
        toast.error(
          "Brak danych. Wklej listę w formacie: ID [TAB] tytuł albo zaimportuj plik.",
        );
      }
      return;
    }
    warnDuplicateIds(parsed);
    const stamp = Date.now();
    setRows(
      parsed.map((p, i) => ({
        key: `${stamp}-${i}`,
        id: p.id,
        originalTitle: p.originalTitle,
        newTitle: p.originalTitle,
        status: "idle" as const,
        selected: false,
        allegroStatus: "none" as const,
      })),
    );
    toast.success(
      `Wczytano ${parsed.length} ${plTitles(parsed.length)} do edycji ręcznej (bez AI).`,
    );
  };

  /**
   * IMPORT Z PLIKU — bierze z arkusza DWIE kolumny: ID oferty i tytuł.
   *
   * Rozpoznanie kolumn opiera się na nagłówku (`lib/parse-offer-titles.ts`).
   * Wynik wstawiamy do pola tekstowego jako `ID <TAB> tytuł`, czyli w formacie,
   * który zakładka już rozumie — dzięki temu użytkownik WIDZI, co zostało
   * zaimportowane, i może to poprawić przed uruchomieniem czegokolwiek.
   */
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // reset — pozwala wgrać ten sam plik ponownie
    if (!file) return;
    try {
      const res = await extractOfferTitlesFromFile(file);

      if (res.error) {
        toast.error(res.error);
        return;
      }

      setInputText((prev) => {
        const lines = toIdTitleLines(res.rows);
        return prev.trim() ? `${prev.replace(/\s+$/, "")}\n${lines}` : lines;
      });

      toast.success(
        `Zaimportowano ${res.rows.length} ${res.rows.length === 1 ? "ofertę" : "ofert"}` +
          (res.columns
            ? ` (kolumny: „${res.columns.id}" + „${res.columns.title}").`
            : "."),
      );

      if (res.scientific > 0) {
        toast.warning(
          `${res.scientific} ${res.scientific === 1 ? "ID przyszło" : "ID przyszły"} w skróconym zapisie Excela (np. 1,23457E+10) — takiego numeru nie da się odtworzyć, więc te wiersze pominąłem. W Excelu ustaw kolumnie format TEKSTOWY i wyeksportuj ponownie.`,
        );
      }
      const other = res.skipped.filter(
        (x) => !x.reason.includes("skróconym zapisie"),
      );
      if (other.length > 0) {
        toast.warning(
          `Pominięto ${other.length} ${plRows(other.length)}: ` +
            other
              .slice(0, 3)
              .map((x) => `w. ${x.line} — ${x.reason}`)
              .join("; ") +
            (other.length > 3 ? " …" : ""),
        );
      }
    } catch {
      toast.error("Nie udało się odczytać pliku.");
    }
  };

  const handleRetry = (key: string) => {
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    void runOptimizeForRow(key, row.originalTitle, model, systemPrompt);
  };

  // --- edycja / zaznaczanie --------------------------------------------------
  const handleTitleChange = (key: string, value: string) => {
    updateRow(key, { newTitle: value });
  };
  const handleToggleSelect = (key: string, value: boolean) => {
    updateRow(key, { selected: value });
  };
  const handleToggleSelectAll = (value: boolean) => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: value })));
  };
  const handleClear = () => {
    setInputText("");
    setRows([]);
  };

  // --- eksport ---------------------------------------------------------------
  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const csv = toCsv(
      rows.map((r) => ({
        id: r.id,
        originalTitle: r.originalTitle,
        newTitle: r.newTitle,
        charCount: countChars(r.newTitle),
        status: csvStatusLabel(r),
      })),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tytuly-allegro-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Wyeksportowano CSV.");
  };

  const handleCopy = async () => {
    const lines = rows
      .filter((r) => r.newTitle.trim())
      .map((r) => `${r.id}\t${r.newTitle}`);
    if (lines.length === 0) {
      toast.error("Brak nowych tytułów do skopiowania.");
      return;
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success(`Skopiowano ${lines.length} tytuł(ów) do schowka.`);
    } catch {
      toast.error("Nie udało się skopiować do schowka.");
    }
  };

  // --- zapis na Allegro ------------------------------------------------------
  const connected = allegro?.connected ?? false;
  const allegroConfigured = allegro?.configured ?? false;

  const selectedRows = rows.filter((r) => r.selected);
  const savableRows = selectedRows.filter(
    (r) => /^\d+$/.test(r.id) && isValidForSave(r.newTitle),
  );
  const skippedCount = selectedRows.length - savableRows.length;

  const handleConfirmSave = async () => {
    // Okno po zamknięciu jeszcze chwilę znika i przycisk działa: drugie kliknięcie wysyłało cały zapis ponownie.
    if (!confirmOpen || savingRef.current) return;
    setConfirmOpen(false);
    if (savableRows.length === 0) return;
    savingRef.current = true;
    const targets = savableRows;
    // Konto z okna, które właśnie potwierdzono — jedno dla wszystkich paczek (audyt 10.12, D2).
    const accountId = allegro?.activeId ?? undefined;
    setIsSaving(true);
    targets.forEach((r) =>
      updateRow(r.key, { allegroStatus: "saving", allegroMessage: undefined }),
    );

    /**
     * Zapis idzie PACZKAMI. Serwer zapisuje oferty sekwencyjnie (PATCH + polling
     * statusu operacji), więc jedna oferta zajmuje do ~8 s — długa lista w jednym
     * żądaniu przekraczała `maxDuration` i ginęła w timeoucie. Wtedy zapisana
     * część była już na Allegro, a UI pokazywał błąd dla WSZYSTKICH ofert.
     * Mała paczka mieści się w limicie i każda kończy się własnym raportem.
     */
    const BATCH_SIZE = 10;
    /** Wiersze, które dostały już ostateczny status z serwera. */
    const settled = new Set<string>();
    let saved = 0;
    let pendingTotal = 0;
    let unconfirmed = 0;
    let failed = 0;

    const batches: (typeof targets)[] = [];
    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
      batches.push(targets.slice(i, i + BATCH_SIZE));
    }
    /*
     * SAVE_PARALLEL paczek naraz (serwer w każdej robi 5 ofert równolegle).
     * Błąd krytyczny (konto, konfiguracja) zatrzymuje paczki jeszcze niewysłane;
     * wysłane kończą się normalnie i mają własny raport.
     */
    let fatalError: Error | null = null;

    try {
      await runWithConcurrency(batches, SAVE_PARALLEL, async (batch) => {
        if (fatalError) return;
        try {
          await saveBatch(batch);
        } catch (err) {
          fatalError = fatalError ?? (err instanceof Error ? err : new Error(String(err)));
        }
      });
      if (fatalError) throw fatalError;

      const parts = [`${saved} potwierdzonych odczytem`];
      if (pendingTotal) parts.push(`${pendingTotal} w toku`);
      if (unconfirmed) parts.push(`${unconfirmed} NIEPOTWIERDZONYCH`);
      if (failed) parts.push(`${failed} z błędem`);
      const summary = `Zapis na Allegro: ${parts.join(", ")}.`;
      if (failed || unconfirmed) toast.warning(summary);
      else toast.success(summary);
    } catch (err) {
      // Błędem oznaczamy WYŁĄCZNIE oferty bez własnego statusu. Nadpisanie
      // wszystkich kłamałoby o tych, które w poprzednich paczkach zapisały się
      // na Allegro — dokładnie ten fałszywy komunikat był tu problemem.
      targets
        .filter((r) => !settled.has(r.key))
        .forEach((r) =>
          updateRow(r.key, {
            allegroStatus: "error",
            allegroMessage:
              err instanceof Error ? err.message : "Nieznany błąd zapisu.",
          }),
        );
      toast.error(
        err instanceof Error ? err.message : "Nie udało się zapisać na Allegro.",
      );
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }

    async function saveBatch(batch: typeof targets) {
      {
        const res = await fetch("/api/allegro/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            accountId,
            items: batch.map((r) => ({ offerId: r.id, title: r.newTitle })),
            // Serwer domyślnie robi tryb próbny — zapis tylko na jawne `false`
            // (wysyłane wyłącznie po potwierdzeniu w oknie dialogowym).
            dryRun: false,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!data) {
          // Odpowiedź, której nie da się przeczytać (np. 504): tytuły MOGŁY się
          // zapisać. To nie jest błąd krytyczny — reszta paczek leci dalej.
          batch.forEach((row) => {
            settled.add(row.key);
            updateRow(row.key, {
              allegroStatus: "unconfirmed",
              allegroMessage: `Serwer nie odpowiedział poprawnie (HTTP ${res.status}) — stan nieznany, sprawdź ofertę przed ponowieniem.`,
            });
            unconfirmed++;
          });
          return;
        }
        if (!res.ok) {
          // Błąd krytyczny w trakcie paczki: serwer oddaje też wyniki ofert, które już
          // rozstrzygnął. Zapisane / w toku / niepotwierdzone dostają WŁASNY status —
          // resztę (bez statusu) oznaczy błędem `catch` wyżej (audyt 10.11, M2).
          const partial = (data as Partial<AllegroSaveResponseBody>).results;
          if (Array.isArray(partial)) {
            const done = new Map(partial.map((r) => [r.offerId, r]));
            batch.forEach((row) => {
              const r = done.get(row.id);
              if (!r || (r.status !== "saved" && r.status !== "pending" && r.status !== "unconfirmed")) return;
              settled.add(row.key);
              updateRow(row.key, { allegroStatus: r.status, allegroMessage: r.message });
              if (r.status === "saved") saved++;
              else if (r.status === "pending") pendingTotal++;
              else unconfirmed++;
            });
          }
          throw new Error((data as ApiErrorBody)?.error || "Błąd zapisu.");
        }
        const results = (data as AllegroSaveResponseBody).results ?? [];
        // Dopasowanie po ID OFERTY, nie po pozycji w tablicy: przy raporcie
        // częściowym pozycje się rozjeżdżają i status trafiałby do złego wiersza.
        const byOfferId = new Map(results.map((r) => [r.offerId, r]));
        batch.forEach((row) => {
          settled.add(row.key);
          const r = byOfferId.get(row.id);
          if (!r) {
            updateRow(row.key, {
              allegroStatus: "error",
              allegroMessage: "Brak odpowiedzi dla tej oferty.",
            });
            failed++;
            return;
          }
          const status =
            r.status === "saved" || r.status === "pending" || r.status === "unconfirmed"
              ? r.status
              : "error";
          updateRow(row.key, {
            allegroStatus: status,
            allegroMessage:
              r.status === "dry-run"
                ? "Serwer wykonał tylko tryb próbny — nic nie zapisano."
                : r.message,
          });
          if (status === "saved") saved++;
          else if (status === "pending") pendingTotal++;
          else if (status === "unconfirmed") unconfirmed++;
          else failed++;
        });
      }
    }
  };

  const doneCount = rows.filter((r) => r.status === "done").length;
  const errorCount = rows.filter((r) => r.status === "error").length;

  return (
    <div className="space-y-7">
      <SectionHeader
        title="Optymalizacja tytułów"
        description={
          <>
            Dwa tory pracy nad tytułami ofert:{" "}
            <strong className="font-semibold text-foreground">AI</strong> proponuje
            nowe (płatne — jedno wywołanie na tytuł), albo poprawiasz je{" "}
            <strong className="font-semibold text-foreground">ręcznie</strong>, bez
            żadnego kosztu. Zapis idzie na aktywne konto Allegro.
          </>
        }
      />

      {/* KROK 1 — WEJŚCIE */}
      <Card>
        <CardHeader>
          <PanelHeader
            title="Wklej oferty"
            description={
              <>
                Każdy wiersz:{" "}
                <span className="font-mono text-champagne-ink">
                  ID&nbsp;[TAB]&nbsp;tytuł
                </span>
                . Możesz wkleić wiele wierszy naraz, również prosto z
                Excela/arkusza, albo zaimportować plik z kolumnami{" "}
                <strong className="font-semibold text-foreground">ID oferty</strong>{" "}
                i <strong className="font-semibold text-foreground">tytuł</strong>.
                Potem wybierz:{" "}
                <strong className="font-semibold text-foreground">AI</strong>
                {" "}proponuje nowe tytuły (płatne), a{" "}
                <strong className="font-semibold text-foreground">
                  edycja ręczna
                </strong>{" "}
                tylko wczytuje je do tabeli, żebyś poprawił je sam (bez kosztu).
              </>
            }
          />
        </CardHeader>
        <CardContent className="space-y-4">
          <Textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={PLACEHOLDER}
            rows={8}
            spellCheck={false}
            className="font-mono text-xs leading-relaxed"
          />

          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1.5">
              <Label htmlFor="model-select">Model Anthropic</Label>
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger id="model-select" className="w-full sm:w-72">
                  <SelectValue placeholder="Wybierz model" />
                </SelectTrigger>
                <SelectContent>
                  {models.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(inputText || rows.length > 0) && (
                <Button
                  variant="ghost"
                  onClick={handleClear}
                  disabled={isOptimizing}
                >
                  <Eraser className="mr-1.5 h-4 w-4" />
                  Wyczyść
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => fileRef.current?.click()}
                disabled={isOptimizing}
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
              {/* Optymalizacja RĘCZNA — bez AI, więc bez kosztu API. */}
              <Button
                variant="outline"
                onClick={handleManual}
                disabled={isOptimizing || !inputText.trim()}
              >
                <PencilLine className="mr-1.5 h-4 w-4" />
                Edytuj ręcznie (bez AI)
              </Button>
              {isOptimizing && (
                <Button variant="outline" onClick={handleAbortOptimize}>
                  <Square className="mr-1.5 h-4 w-4" />
                  Przerwij
                </Button>
              )}
              <Button onClick={handleOptimize} disabled={isOptimizing}>
                {isOptimizing ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="mr-1.5 h-4 w-4" />
                )}
                Optymalizuj tytuły (AI)
              </Button>
            </div>
          </div>

          <AdvancedSettings
            systemPrompt={systemPrompt}
            onChange={setSystemPrompt}
            onReset={() => {
              setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
              toast.success("Przywrócono domyślny system prompt.");
            }}
          />
        </CardContent>
      </Card>

      {/* KROK 2 — WYNIKI */}
      {rows.length > 0 && (
        <Card>
          <CardHeader>
            <PanelHeader
              title="Wyniki"
              description="Tytuł nowy jest edytowalny w każdym wierszu — licznik znaków przelicza się na żywo."
              actions={
                <>
                <Button variant="outline" size="sm" onClick={handleCopy}>
                  <ClipboardCopy className="mr-1.5 h-4 w-4" />
                  Kopiuj
                </Button>
                <Button variant="outline" size="sm" onClick={handleExportCsv}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Eksport CSV
                </Button>
                {allegroConfigured && (
                  <Button
                    size="sm"
                    onClick={() => setConfirmOpen(true)}
                    disabled={!connected || savableRows.length === 0 || isSaving}
                  >
                    {isSaving ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="mr-1.5 h-4 w-4" />
                    )}
                    Zapisz na Allegro
                    {savableRows.length > 0 ? ` (${savableRows.length})` : ""}
                  </Button>
                )}
                </>
              }
            />
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Podsumowanie przebiegu — czytelne z jednego spojrzenia,
                zanim użytkownik zejdzie do tabeli. */}
            <StatGrid>
              <Stat label="Ofert" value={rows.length} tone="foil" />
              <Stat label="Gotowych" value={doneCount} tone="success" />
              <Stat
                label="Z błędem"
                value={errorCount}
                tone={errorCount > 0 ? "danger" : "default"}
              />
              <Stat
                label="Do zapisu"
                value={savableRows.length}
                tone={savableRows.length > 0 ? "primary" : "default"}
                hint="zaznaczone i gotowe"
              />
            </StatGrid>
            <ResultsTable
              rows={rows}
              connected={connected}
              onTitleChange={handleTitleChange}
              onRetry={handleRetry}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAll}
            />
            {allegroConfigured && connected && allegro?.activeLabel && (
              <p className="mt-3 text-xs text-muted-foreground">
                Zapis na konto: <strong>{allegro.activeLabel}</strong>{" "}
                ({allegro.env === "production" ? "produkcja" : "sandbox"}). Konto
                zmienisz w Ustawieniach (ikona koła zębatego).
              </p>
            )}
            {allegroConfigured && !connected && (
              <p className="mt-3 text-xs text-muted-foreground">
                Aby zapisać zmiany na Allegro, zaloguj konto w Ustawieniach
                (ikona koła zębatego w prawym górnym rogu).
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Okno kosztu przed dużym przebiegiem AI (pakiet P3b) */}
      <Dialog
        open={costConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setCostConfirm(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Zoptymalizować {costConfirm?.count ?? 0}{" "}
              {plTitles(costConfirm?.count ?? 0)} modelem?
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Każdy tytuł to osobne, płatne zapytanie do modelu{" "}
                  <strong>{models.find((m) => m.id === model)?.label ?? model}</strong>.
                </p>
                {costConfirm && (
                  <p>
                    Szacowany koszt:{" "}
                    <strong>
                      ~
                      {formatUsd(
                        estimateTitleCost(model, costConfirm.count, systemPrompt.length)
                          .totalUsd,
                      )}
                    </strong>{" "}
                    (ok.{" "}
                    {formatUsd(
                      estimateTitleCost(model, 1, systemPrompt.length).perTitleUsd,
                    )}{" "}
                    za tytuł). To szacunek z zapasem, nie górna granica — tytuły
                    za długie model poprawia dodatkowym zapytaniem.
                  </p>
                )}
                <p>
                  W trakcie możesz kliknąć <strong>„Przerwij”</strong> — tytuły,
                  do których jeszcze nie doszło, nie zostaną wysłane.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCostConfirm(null)}>
              Anuluj
            </Button>
            <Button
              onClick={() => {
                if (!costConfirm) return; // okno już się zamyka
                setCostConfirm(null);
                void startOptimize(parseInput(inputText));
              }}
            >
              <Sparkles className="mr-1.5 h-4 w-4" />
              Optymalizuj {costConfirm?.count ?? 0} {plTitles(costConfirm?.count ?? 0)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Okno potwierdzenia zapisu na Allegro */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Zapisać zmiany na Allegro?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Zmienisz tytuły w{" "}
                  <strong>{savableRows.length} ofert(ach)</strong> na koncie{" "}
                  <strong>{allegro?.activeLabel ?? "Allegro"}</strong>
                  {allegro ? (
                    <>
                      {" "}
                      (środowisko:{" "}
                      <strong>
                        {allegro.env === "production" ? "PRODUKCJA" : "SANDBOX"}
                      </strong>
                      )
                    </>
                  ) : null}
                  . Tej operacji nie da się cofnąć automatycznie (stary tytuł
                  zapisujemy w kopii do ręcznego ratunku), a po zapisie
                  sprawdzamy odczytem, czy tytuł faktycznie się zmienił.
                </p>
                {skippedCount > 0 && (
                  <p className="text-warning">
                    {skippedCount} zaznaczonych pozycji zostanie pominiętych
                    (brak numerycznego ID lub tytuł poza limitem 12–75 znaków).
                  </p>
                )}
                {allegro?.env === "production" && (
                  <p className="font-medium text-destructive">
                    Uwaga: działasz na PRODUKCJI — zmiany dotyczą prawdziwych
                    ofert.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>

          {savableRows.length > 0 && (
            <div className="max-h-48 overflow-auto inset-surface rounded-lg p-2 text-xs">
              {savableRows.slice(0, 50).map((r) => (
                <div
                  key={r.key}
                  className="flex gap-2 border-b py-1 last:border-0"
                >
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {r.id}
                  </span>
                  <span className="truncate">{r.newTitle}</span>
                </div>
              ))}
              {savableRows.length > 50 && (
                <p className="pt-1 text-muted-foreground">
                  …i {savableRows.length - 50} więcej
                </p>
              )}
            </div>
          )}

          <Separator />

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button
              onClick={handleConfirmSave}
              disabled={savableRows.length === 0}
            >
              <Save className="mr-1.5 h-4 w-4" />
              Zapisz {savableRows.length} ofert
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function csvStatusLabel(row: ResultRow): string {
  const base: Record<ResultRow["status"], string> = {
    idle: "-",
    queued: "w kolejce",
    loading: "generowanie",
    done: "gotowe",
    error: `błąd: ${row.error ?? ""}`,
  };
  let label = base[row.status];
  if (row.allegroStatus === "saved") label += "; Allegro: zapisano";
  else if (row.allegroStatus === "pending") label += "; Allegro: w toku";
  else if (row.allegroStatus === "unconfirmed") label += "; Allegro: niepotwierdzone";
  else if (row.allegroStatus === "error") label += "; Allegro: błąd";
  return label;
}
