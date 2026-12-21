"use client";

import * as React from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Loader2,
  RefreshCw,
} from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { MountInSteps } from "@/components/ui/show-more";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  countChars,
  titleSeverity,
  TITLE_MAX_LENGTH,
  TITLE_TARGET_MIN,
  TITLE_TARGET_MAX,
} from "@/lib/title";
import type {
  AllegroSaveStatus,
  ResultRow,
  RowStatus,
} from "@/types";

/** Ile wierszy trafia do DOM naraz; reszta po „Pokaż kolejne" (dane i zaznaczenia zawsze pełne). */
const ROWS_PAGE = 100;

interface ResultsTableProps {
  rows: ResultRow[];
  connected: boolean;
  onTitleChange: (key: string, value: string) => void;
  onRetry: (key: string) => void;
  onToggleSelect: (key: string, value: boolean) => void;
  onToggleSelectAll: (value: boolean) => void;
}

export function ResultsTable({
  rows,
  connected,
  onTitleChange,
  onRetry,
  onToggleSelect,
  onToggleSelectAll,
}: ResultsTableProps) {
  const allSelected = rows.length > 0 && rows.every((r) => r.selected);
  const [shown, setShown] = React.useState(ROWS_PAGE);

  // Funkcje rodzica zmieniają się przy każdym jego renderze — wiersze dostają stałe
  // pośredniki, które wołają zawsze najnowszą wersję (inaczej `React.memo` nic by nie dał).
  const latest = React.useRef({ onTitleChange, onRetry, onToggleSelect });
  React.useEffect(() => {
    latest.current = { onTitleChange, onRetry, onToggleSelect };
  });
  const stable = React.useMemo(
    () => ({
      onTitleChange: (key: string, value: string) => latest.current.onTitleChange(key, value),
      onRetry: (key: string) => latest.current.onRetry(key),
      onToggleSelect: (key: string, value: boolean) => latest.current.onToggleSelect(key, value),
    }),
    [],
  );

  return (
    <div className="overflow-hidden rounded-lg border border-hairline/60">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-10">
              <Checkbox
                checked={allSelected}
                onCheckedChange={(v) => onToggleSelectAll(v === true)}
                aria-label="Zaznacz wszystkie"
              />
            </TableHead>
            <TableHead className="w-28">ID oferty</TableHead>
            <TableHead className="w-[26%]">Tytuł stary</TableHead>
            <TableHead>Tytuł nowy (edytowalny)</TableHead>
            <TableHead className="w-40">Status</TableHead>
            <TableHead className="w-14 text-right">Akcje</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {/* Klucz = pozycja, nie `row.key`: wiersze nie zmieniają kolejności i nie mają własnego stanu,
              a nowy przebieg AI (nowe klucze) przebudowywał od zera wszystkie pokazane wiersze. */}
          <MountInSteps items={rows.slice(0, shown)} step={10}>
            {(row, i) => (
              <ResultsTableRow
                key={i}
                row={row}
                connected={connected}
                onTitleChange={stable.onTitleChange}
                onRetry={stable.onRetry}
                onToggleSelect={stable.onToggleSelect}
              />
            )}
          </MountInSteps>
        </TableBody>
      </Table>
      {rows.length > shown && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-t border-hairline/60 p-3 text-sm text-muted-foreground">
          <span>
            Pokazano {shown} z {rows.length}. Zaznaczenia i zapis obejmują wszystkie wiersze.
          </span>
          <Button variant="outline" size="sm" onClick={() => setShown((n) => n + ROWS_PAGE)}>
            Pokaż kolejne {Math.min(ROWS_PAGE, rows.length - shown)}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setShown(rows.length)}>
            Pokaż wszystkie
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Jeden wiersz — zapamiętywany: wpisanie znaku w tytule albo dojście wyniku jednej
 * oferty renderuje JEDEN wiersz, a nie całą tabelę (przy 1000 ofert każde naciśnięcie
 * klawisza przeliczało 1000 wierszy z polami i podpowiedziami).
 */
const ResultsTableRow = React.memo(function ResultsTableRow({
  row,
  connected,
  onTitleChange,
  onRetry,
  onToggleSelect,
}: {
  row: ResultRow;
  connected: boolean;
  onTitleChange: (key: string, value: string) => void;
  onRetry: (key: string) => void;
  onToggleSelect: (key: string, value: boolean) => void;
}) {
  return (
    <TableRow data-state={row.selected ? "selected" : undefined}>
      <TableCell className="align-top pt-4">
        <Checkbox
          checked={row.selected}
          onCheckedChange={(v) => onToggleSelect(row.key, v === true)}
          aria-label={`Zaznacz ofertę ${row.id || row.key}`}
        />
      </TableCell>

      <TableCell className="align-top pt-3.5">
        <span className="font-mono text-xs text-champagne-ink">
          {row.id || "—"}
        </span>
      </TableCell>

      <TableCell className="align-top pt-3.5">
        <div className="max-w-[260px] space-y-1">
          <p
            className="line-clamp-2 text-sm text-muted-foreground"
            title={row.originalTitle}
          >
            {row.originalTitle}
          </p>
          <span className="font-mono text-[11px] text-muted-foreground">
            {countChars(row.originalTitle)} zn.
          </span>
        </div>
      </TableCell>

      <TableCell className="align-top">
        {row.status === "loading" ? (
          <div className="flex h-9 items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Generowanie…
          </div>
        ) : (
          <div className="space-y-1.5">
            <Input
              value={row.newTitle}
              placeholder={
                row.status === "error"
                  ? "Błąd — popraw ręcznie lub ponów"
                  : "—"
              }
              onChange={(e) => onTitleChange(row.key, e.target.value)}
              className="h-9"
            />
            <div className="flex flex-wrap items-center gap-2">
              <CharCounter value={row.newTitle} />
              {row.status === "error" && row.error && (
                <span className="text-xs text-destructive">
                  {row.error}
                </span>
              )}
            </div>
          </div>
        )}
      </TableCell>

      <TableCell className="align-top pt-3.5">
        <div className="flex flex-col items-start gap-1.5">
          <StatusBadge status={row.status} />
          {connected && <AllegroBadge status={row.allegroStatus} message={row.allegroMessage} />}
        </div>
      </TableCell>

      <TableCell className="align-top pt-3 text-right">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              disabled={row.status === "loading"}
              onClick={() => onRetry(row.key)}
              aria-label="Ponów optymalizację"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Ponów optymalizację tej oferty</TooltipContent>
        </Tooltip>
      </TableCell>
    </TableRow>
  );
});

function CharCounter({ value }: { value: string }) {
  const len = countChars(value);
  const severity = titleSeverity(value);

  const variant =
    severity === "over-limit"
      ? "destructive"
      : severity === "near-limit" || severity === "short"
        ? "warning"
        : severity === "ok"
          ? "success"
          : "outline";

  const hint =
    severity === "over-limit"
      ? `Przekroczono twardy limit ${TITLE_MAX_LENGTH} znaków — Allegro odrzuci taki tytuł.`
      : severity === "near-limit"
        ? `Blisko limitu. Optymalny zakres to ${TITLE_TARGET_MIN}–${TITLE_TARGET_MAX} znaków.`
        : severity === "short"
          ? `Krótki tytuł — wykorzystaj limit: dodaj słowa kluczowe (cel ${TITLE_TARGET_MIN}–${TITLE_TARGET_MAX} znaków).`
          : severity === "empty"
            ? "Brak tytułu."
            : `Tytuł dobrze wykorzystuje limit (${TITLE_TARGET_MIN}–${TITLE_TARGET_MAX} znaków).`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant={variant} className="cursor-default font-mono tabular-nums">
          {len}/{TITLE_MAX_LENGTH}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

function StatusBadge({ status }: { status: RowStatus }) {
  switch (status) {
    case "queued":
      return (
        <Badge variant="secondary">
          <Clock className="mr-1 h-3 w-3" />w kolejce
        </Badge>
      );
    case "loading":
      return (
        <Badge variant="secondary">
          <Loader2 className="mr-1 h-3 w-3 animate-spin" />generowanie
        </Badge>
      );
    case "done":
      return (
        <Badge variant="success">
          <Check className="mr-1 h-3 w-3" />gotowe
        </Badge>
      );
    case "error":
      return (
        <Badge variant="destructive">
          <AlertTriangle className="mr-1 h-3 w-3" />błąd
        </Badge>
      );
    default:
      return <Badge variant="outline">—</Badge>;
  }
}

function AllegroBadge({
  status,
  message,
}: {
  status: AllegroSaveStatus;
  message?: string;
}) {
  if (status === "none") return null;

  const content = (() => {
    switch (status) {
      case "saving":
        return (
          <Badge variant="secondary">
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />Allegro: zapis…
          </Badge>
        );
      case "pending":
        return (
          <Badge variant="warning">
            <Clock className="mr-1 h-3 w-3" />Allegro: w toku
          </Badge>
        );
      case "unconfirmed":
        return (
          <Badge variant="warning">
            <AlertTriangle className="mr-1 h-3 w-3" />Allegro: niepotwierdzone
          </Badge>
        );
      case "saved":
        return (
          <Badge variant="success">
            <Check className="mr-1 h-3 w-3" />Allegro: zapisano
          </Badge>
        );
      case "error":
        return (
          <Badge variant="destructive">
            <AlertTriangle className="mr-1 h-3 w-3" />Allegro: błąd
          </Badge>
        );
      default:
        return null;
    }
  })();

  if ((status === "error" || status === "unconfirmed" || status === "pending") && message) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="cursor-default">{content}</span>
        </TooltipTrigger>
        <TooltipContent>{message}</TooltipContent>
      </Tooltip>
    );
  }
  return content;
}
