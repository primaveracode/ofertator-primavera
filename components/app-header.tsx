"use client";

import { Menu } from "lucide-react";

import { AccountSwitcher } from "@/components/account-bar";
import { BrandMark } from "@/components/app-rail";
import { HeaderActions } from "@/components/header-actions";
import { Button } from "@/components/ui/button";

/**
 * Górny pasek — górne ramię ramy „Framed sheet": 48 px, to samo tło co
 * nawigacja, bez linii pod spodem. Trzyma tylko rzeczy prawdziwe:
 *  - od `lg`: przełącznik konta Allegro (zakres pracy) po lewej,
 *  - poniżej `lg`: przycisk menu, znak produktu i nazwę bieżącego narzędzia,
 *  - zawsze: akcje globalne po prawej.
 *
 * ⚠️ Koło zębate (Ustawienia) MUSI zostać w prawym górnym rogu — teksty pomocy
 * w zakładce „Optymalizacja tytułów" odsyłają wprost do „ikony koła zębatego
 * w prawym górnym rogu".
 */
export function AppHeader({
  label,
  onOpenRail,
  railOpen,
}: {
  label: string;
  onOpenRail: () => void;
  railOpen: boolean;
}) {
  return (
    <header className="sticky top-0 z-20 bg-background lg:static">
      <div className="flex h-12 items-center gap-2 px-3 lg:px-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenRail}
          aria-label="Otwórz nawigację"
          aria-expanded={railOpen}
          className="shrink-0 lg:hidden"
        >
          <Menu />
        </Button>
        <BrandMark className="h-6 w-6 lg:hidden" />
        <p className="min-w-0 truncate text-[15px] font-semibold lg:hidden">{label}</p>

        <AccountSwitcher className="hidden lg:flex" />

        <div className="ml-auto">
          <HeaderActions />
        </div>
      </div>
    </header>
  );
}
