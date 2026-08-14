"use client";

import * as React from "react";
import { Copy, CopyCheck, ImageOff, PenLine, PowerOff, Sparkles } from "lucide-react";

import { TitleOptimizer } from "@/components/title-optimizer";
import { OfferCopy } from "@/components/offer-copy";
import { OfferDisable } from "@/components/offer-disable";
import { OfferCleanup } from "@/components/offer-cleanup";
import { OfferDescriptionEdit } from "@/components/offer-description-edit";
import { OfferDuplicates } from "@/components/offer-duplicates";
import { cn } from "@/lib/utils";

type Tab =
  | "optimize"
  | "copy"
  | "disable"
  | "cleanup"
  | "descriptions"
  | "duplicates";

const TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: "optimize", label: "Optymalizacja tytułów", icon: Sparkles },
  { id: "copy", label: "Kopiowanie ofert", icon: Copy },
  { id: "disable", label: "Wyłączanie ofert", icon: PowerOff },
  { id: "cleanup", label: "Analiza zaśmieconych ofert", icon: ImageOff },
  { id: "descriptions", label: "Edycja opisów", icon: PenLine },
  { id: "duplicates", label: "Duplikaty ofert", icon: CopyCheck },
];

export function MainTabs() {
  const [tab, setTab] = React.useState<Tab>("optimize");

  return (
    <div className="space-y-6">
      <div className="inline-flex flex-wrap gap-1 rounded-xl border bg-muted/50 p-1 shadow-soft">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              aria-pressed={active}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-all",
                active
                  ? "bg-card text-foreground shadow-soft"
                  : "text-muted-foreground hover:bg-card/50 hover:text-foreground",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 transition-colors",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              />
              {label}
            </button>
          );
        })}
      </div>

      {tab === "optimize" && <TitleOptimizer />}
      {tab === "copy" && <OfferCopy />}
      {tab === "disable" && <OfferDisable />}
      {tab === "cleanup" && <OfferCleanup />}
      {tab === "descriptions" && <OfferDescriptionEdit />}
      {tab === "duplicates" && <OfferDuplicates />}
    </div>
  );
}
