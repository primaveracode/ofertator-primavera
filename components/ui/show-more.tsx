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
 * Dokłada pozycje listy do DOM partiami w kolejnych klatkach, aż będą wszystkie — efekt końcowy jest
 * ten sam, co przy zwykłym `map`, ale klik (powrót do narzędzia, „Pokaż kolejne") nie czeka na
 * zbudowanie całej listy. Pierwsza partia jest od razu.
 *
 * Osobny komponent, NIE hook w narzędziu: kolejna partia renderuje tylko listę, a nie cały monolit.
 * Na słabym komputerze powrót do 06 blokował kartę na 1,5–4 s (pomiar 17.12.2026).
 */
export function MountInSteps<T>({
  items,
  step = 5,
  children,
}: {
  items: readonly T[];
  step?: number;
  /** Musi zwracać element z `key` — jak w `map`. */
  children: (item: T, index: number) => React.ReactNode;
}): React.ReactNode {
  const total = items.length;
  const [mounted, setMounted] = React.useState(step);
  // Lista się skróciła — następne wydłużenie znów idzie partiami.
  const cap = Math.max(step, total);
  if (mounted > cap) setMounted(cap);
  React.useEffect(() => {
    if (mounted >= total) return;
    const id = requestAnimationFrame(() => {
      // Partie rosną o 1/8, żeby „Pokaż wszystkie" przy 10 tys. pozycji to było ~50 kroków, nie tysiące.
      React.startTransition(() => setMounted((n) => n + Math.max(step, Math.floor(n / 8))));
    });
    return () => cancelAnimationFrame(id);
  }, [mounted, total, step]);
  return <>{items.slice(0, mounted).map((item, i) => children(item, i))}</>;
}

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
