"use client";

import { ChevronRight, Menu } from "lucide-react";

import { HeaderActions } from "@/components/header-actions";
import { Button } from "@/components/ui/button";

/**
 * Górny pasek kolumny treści.
 *
 * Sygnatura marki przeniosła się do szyny, więc pasek robi tylko trzy rzeczy:
 * otwiera nawigację na wąskich ekranach, mówi ścieżką, gdzie stoimy, i trzyma
 * akcje globalne po prawej.
 *
 * ⚠️ Koło zębate (Ustawienia) MUSI zostać w prawym górnym rogu — teksty pomocy
 * w zakładce „Optymalizacja tytułów" odsyłają wprost do „ikony koła zębatego
 * w prawym górnym rogu". Przeniesienie go do szyny unieważniłoby te podpowiedzi.
 */
export function AppHeader({
  ordinal,
  label,
  onOpenRail,
  railOpen,
}: {
  ordinal: string;
  label: string;
  onOpenRail: () => void;
  railOpen: boolean;
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-hairline/50 bg-background/70 backdrop-blur-xl supports-[backdrop-filter]:bg-background/55">
      <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:px-10">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenRail}
          aria-label="Otwórz nawigację"
          aria-expanded={railOpen}
          className="-ml-1 shrink-0 lg:hidden"
        >
          <Menu />
        </Button>

        <nav aria-label="Ścieżka" className="flex min-w-0 items-center gap-2">
          <span className="overline hidden text-[10px] text-muted-foreground sm:inline">
            Pracownia
          </span>
          <ChevronRight
            aria-hidden
            className="hidden h-3 w-3 shrink-0 text-muted-foreground sm:inline"
          />
          <span className="ordinal shrink-0 text-[12px] font-semibold text-champagne-ink">
            {ordinal}
          </span>
          <span className="truncate text-[13px] font-medium text-foreground">
            {label}
          </span>
        </nav>

        <div className="ml-auto">
          <HeaderActions />
        </div>
      </div>
    </header>
  );
}
