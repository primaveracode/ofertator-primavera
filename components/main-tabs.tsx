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
  Repeat,
  Sparkles,
} from "lucide-react";

import { AppRail, type RailGroup } from "@/components/app-rail";
import { AppHeader } from "@/components/app-header";
import { useDupWatchStatus, useDupWatchTicker } from "@/components/dup-watch";
import { useSettings } from "@/components/settings-provider";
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
const RepublishOffers = dynamic(() => import("@/components/republish-offers").then((m) => m.RepublishOffers));

type Tab =
  | "optimize"
  | "copy"
  | "disable"
  | "cleanup"
  | "descriptions"
  | "duplicates"
  | "blocks"
  | "thumbnails"
  | "ean"
  | "republish";

/**
 * Dziesięć narzędzi w trzech grupach (Ofertator 2.0): treść ofert, zdjęcia,
 * oferty na kontach. Bez cyfr 01–09 — kolejność i grupy mówią same za siebie.
 * Narzędzie startowe bez zmian: „Optymalizacja tytułów".
 */
const GROUPS: (RailGroup & { tabs: { id: Tab; label: string; icon: React.ElementType }[] })[] = [
  {
    label: "Treść ofert",
    tabs: [
      { id: "optimize", label: "Optymalizacja tytułów", icon: Sparkles },
      { id: "descriptions", label: "Edycja opisów", icon: PenLine },
      { id: "blocks", label: "Dodatkowe akapity", icon: BetweenHorizontalStart },
    ],
  },
  {
    label: "Zdjęcia",
    tabs: [
      { id: "cleanup", label: "Analiza zaśmieconych ofert", icon: ImageOff },
      { id: "thumbnails", label: "Poprawa miniatur", icon: ImageUp },
      { id: "ean", label: "Zmiana zdjęć po EAN", icon: Images },
    ],
  },
  {
    label: "Oferty na kontach",
    tabs: [
      { id: "copy", label: "Kopiowanie ofert", icon: Copy },
      { id: "disable", label: "Wyłączanie ofert", icon: PowerOff },
      { id: "duplicates", label: "Duplikaty ofert", icon: CopyCheck },
      { id: "republish", label: "Oferty z wznawianiem", icon: Repeat },
    ],
  },
];

const ALL_TABS = GROUPS.flatMap((g) => g.tabs);

/**
 * Rama aplikacji „Framed sheet": nawigacja i górny pasek na jednym tle (rama),
 * narzędzie na białym arkuszu z własnym przewijaniem (od `lg`). Na telefonie
 * rama znika: arkusz jest ekranem, a nawigacja szufladą.
 *
 * Zakładki są nadal montowane warunkowo — dokładnie jak dotąd — więc
 * przełączenie narzędzia czyści jego stan tak samo jak przed przebudową.
 */
export function MainTabs() {
  const [tab, setTab] = React.useState<Tab>("optimize");
  const [railOpen, setRailOpen] = React.useState(false);
  const sheetRef = React.useRef<HTMLElement>(null);
  // Checker dubli na żywo (Etap 3 audytu): krok co kilka minut z otwartej karty, licznik w menu.
  const { allegro } = useSettings();
  useDupWatchTicker(Boolean(allegro?.connected));
  const [dupWatch] = useDupWatchStatus();
  const badges = React.useMemo(() => ({ duplicates: dupWatch?.pending ?? 0 }), [dupWatch?.pending]);

  const active = ALL_TABS.find((t) => t.id === tab) ?? ALL_TABS[0];

  const handleSelect = React.useCallback((id: string) => {
    setTab(id as Tab);
    // Na wąskim ekranie nawigacja jest szufladą — po wyborze ustępuje z drogi.
    setRailOpen(false);
  }, []);

  // Nowe narzędzie zaczyna się od góry arkusza (od `lg` arkusz przewija się sam).
  React.useEffect(() => {
    sheetRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  const closeRail = React.useCallback(() => setRailOpen(false), []);

  return (
    <div className="min-h-screen bg-background lg:h-screen lg:overflow-hidden">
      <a
        href="#tresc"
        className="sr-only rounded-md border border-border bg-card px-4 py-2 text-[14px] font-medium text-foreground shadow-panel focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60]"
      >
        Przejdź do treści
      </a>

      <AppRail
        groups={GROUPS}
        activeId={tab}
        onSelect={handleSelect}
        open={railOpen}
        onClose={closeRail}
        badges={badges}
      />

      <div className="flex min-h-screen flex-col lg:h-screen lg:pl-[248px]">
        <AppHeader
          label={active.label}
          onOpenRail={() => setRailOpen(true)}
          railOpen={railOpen}
        />

        <main
          id="tresc"
          ref={sheetRef}
          tabIndex={-1}
          className="flex-1 bg-surface focus:outline-none lg:mb-2 lg:mr-2 lg:min-h-0 lg:overflow-y-auto lg:rounded-sheet lg:border lg:border-border"
        >
          <div className="mx-auto w-full max-w-[1280px] space-y-6 px-4 pb-16 pt-6 sm:px-6 lg:px-8">
            {tab === "optimize" && <TitleOptimizer />}
            {tab === "copy" && <OfferCopy />}
            {tab === "disable" && <OfferDisable />}
            {tab === "cleanup" && <OfferCleanup />}
            {tab === "descriptions" && <OfferDescriptionEdit />}
            {tab === "duplicates" && <OfferDuplicates />}
            {tab === "blocks" && <OfferBlocks />}
            {tab === "thumbnails" && <ThumbnailFix />}
            {tab === "ean" && <EanPhotos />}
            {tab === "republish" && <RepublishOffers />}
          </div>
        </main>
      </div>
    </div>
  );
}
