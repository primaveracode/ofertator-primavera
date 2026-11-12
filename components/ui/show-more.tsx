"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";

/** Ile pozycji długiej listy trafia do DOM naraz. */
export const LIST_PAGE = 50;

/**
 * Klasy wiersza / karty długiej listy: przeglądarka nie układa ani nie maluje pozycji
 * poza ekranem (`content-visibility: auto`), a po pierwszym pokazaniu pamięta ich
 * wysokość (`contain-intrinsic-size: auto …`), więc pasek przewijania nie skacze.
 */
export const OFFSCREEN_ROW = "[contain-intrinsic-size:auto_64px] [content-visibility:auto]";

/**
 * Pokazywanie długiej listy porcjami. Do DOM trafia `visible`, pod listą `footer`
 * („Pokaż kolejne" / „Pokaż wszystkie"). To WYŁĄCZNIE ograniczenie renderu: dane,
 * zaznaczenia, liczniki i eksport zawsze liczone z pełnej listy u wywołującego.
 *
 * Po co: kilkaset kart renderowanych naraz w komponencie-monolicie oznaczało, że
 * każde kliknięcie i każdy znak w polu przeliczał je wszystkie (2026-11-12).
 */
export function usePaged<T>(
  items: readonly T[],
  page: number = LIST_PAGE,
): { visible: readonly T[]; footer: React.ReactNode } {
  const [shown, setShown] = React.useState(page);
  const visible = React.useMemo(
    () => (items.length > shown ? items.slice(0, shown) : items),
    [items, shown],
  );
  const rest = items.length - shown;
  const footer =
    rest > 0 ? (
      <div className="flex flex-wrap items-center justify-center gap-3 pt-1 text-sm text-muted-foreground">
        <span>
          Pokazano {shown} z {items.length}.
        </span>
        <Button variant="outline" size="sm" onClick={() => setShown((n) => n + page)}>
          Pokaż kolejne {Math.min(page, rest)}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setShown(items.length)}>
          Pokaż wszystkie
        </Button>
      </div>
    ) : null;
  return { visible, footer };
}
