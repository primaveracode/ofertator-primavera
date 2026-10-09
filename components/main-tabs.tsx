"use client";

import * as React from "react";
import {
  BetweenHorizontalStart,
  Copy,
  CopyCheck,
  ImageOff,
  ImageUp,
  Images,
  PenLine,
  PowerOff,
  Sparkles,
} from "lucide-react";

import { AppRail, type RailTab } from "@/components/app-rail";
import { AppHeader } from "@/components/app-header";
import dynamic from "next/dynamic";

import { TitleOptimizer } from "@/components/title-optimizer";

const OfferCopy = dynamic(() => import("@/components/offer-copy").then((m) => m.OfferCopy));
const OfferDisable = dynamic(() => import("@/components/offer-disable").then((m) => m.OfferDisable));
const OfferCleanup = dynamic(() => import("@/components/offer-cleanup").then((m) => m.OfferCleanup));
const OfferDescriptionEdit = dynamic(() => import("@/components/offer-description-edit").then((m) => m.OfferDescriptionEdit));
const OfferDuplicates = dynamic(() => import("@/components/offer-duplicates").then((m) => m.OfferDuplicates));
const OfferBlocks = dynamic(() => import("@/components/offer-blocks").then((m) => m.OfferBlocks));
const ThumbnailFix = dynamic(() => import("@/components/thumbnail-fix").then((m) => m.ThumbnailFix));
const EanPhotos = dynamic(() => import("@/components/ean-photos").then((m) => m.EanPhotos));

type Tab =
  | "optimize"
  | "copy"
  | "disable"
  | "cleanup"
  | "descriptions"
  | "duplicates"
  | "blocks"
  | "thumbnails"
  | "ean";

/**
 * Dziewięć narzędzi pracowni. Cyfry porządkowe są STAŁE i te same, które każda
 * zakładka pokazuje we własnym nagłówku — dzięki temu „03" w szynie, „03"
 * w ścieżce u góry i „03" nad tytułem to zawsze to samo miejsce.
 */
const TABS: (RailTab & { id: Tab })[] = [
  { id: "optimize", ordinal: "01", label: "Optymalizacja tytułów", icon: Sparkles },
  { id: "copy", ordinal: "02", label: "Kopiowanie ofert", icon: Copy },
  { id: "disable", ordinal: "03", label: "Wyłączanie ofert", icon: PowerOff },
  { id: "cleanup", ordinal: "04", label: "Analiza zaśmieconych ofert", icon: ImageOff },
  { id: "descriptions", ordinal: "05", label: "Edycja opisów", icon: PenLine },
  { id: "duplicates", ordinal: "06", label: "Duplikaty ofert", icon: CopyCheck },
  {
    id: "blocks",
    ordinal: "07",
    label: "Dodatkowe akapity",
    icon: BetweenHorizontalStart,
  },
  { id: "thumbnails", ordinal: "08", label: "Poprawa miniatur", icon: ImageUp },
  { id: "ean", ordinal: "09", label: "Zmiana zdjęć po EAN", icon: Images },
];

/**
 * Rama aplikacji: szyna nawigacyjna + kolumna treści.
 *
 * Zakładki są nadal montowane warunkowo — dokładnie jak dotąd — więc
 * przełączenie narzędzia czyści jego stan tak samo jak przed przebudową.
 */
export function MainTabs() {
  const [tab, setTab] = React.useState<Tab>("optimize");
  const [railOpen, setRailOpen] = React.useState(false);

  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  const handleSelect = React.useCallback((id: string) => {
    setTab(id as Tab);
    // Na wąskim ekranie szyna jest szufladą — po wyborze ustępuje z drogi.
    setRailOpen(false);
  }, []);

  const closeRail = React.useCallback(() => setRailOpen(false), []);

  return (
    <div className="relative z-[2]">
      <a
        href="#tresc"
        className="sr-only rounded-[10px] border border-champagne/50 bg-surface px-4 py-2 text-[13px] font-medium text-foreground shadow-panel focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60]"
      >
        Przejdź do treści
      </a>

      <AppRail
        tabs={TABS}
        activeId={tab}
        onSelect={handleSelect}
        open={railOpen}
        onClose={closeRail}
      />

      <div className="lg:pl-[268px]">
        <AppHeader
          ordinal={active.ordinal}
          label={active.label}
          onOpenRail={() => setRailOpen(true)}
          railOpen={railOpen}
        />

        <main
          id="tresc"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1240px] px-4 pb-24 pt-8 focus:outline-none sm:px-6 lg:px-10"
        >
          {/* `key` na opakowaniu daje delikatne wejście przy zmianie narzędzia. */}
          <div key={tab} className="animate-rise-in space-y-7">
            {tab === "optimize" && <TitleOptimizer />}
            {tab === "copy" && <OfferCopy />}
            {tab === "disable" && <OfferDisable />}
            {tab === "cleanup" && <OfferCleanup />}
            {tab === "descriptions" && <OfferDescriptionEdit />}
            {tab === "duplicates" && <OfferDuplicates />}
            {tab === "blocks" && <OfferBlocks />}
            {tab === "thumbnails" && <ThumbnailFix />}
            {tab === "ean" && <EanPhotos />}
          </div>
        </main>
      </div>
    </div>
  );
}
