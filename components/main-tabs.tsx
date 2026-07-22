"use client";

import * as React from "react";
import { Copy, PowerOff, Sparkles } from "lucide-react";

import { TitleOptimizer } from "@/components/title-optimizer";
import { OfferCopy } from "@/components/offer-copy";
import { OfferDisable } from "@/components/offer-disable";
import { cn } from "@/lib/utils";

type Tab = "optimize" | "copy" | "disable";

export function MainTabs() {
  const [tab, setTab] = React.useState<Tab>("optimize");

  const tabClass = (active: boolean) =>
    cn(
      "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
      active
        ? "bg-background text-foreground shadow-sm"
        : "text-muted-foreground hover:text-foreground",
    );

  return (
    <div className="space-y-6">
      <div className="inline-flex rounded-lg border bg-muted/40 p-1">
        <button
          type="button"
          onClick={() => setTab("optimize")}
          className={tabClass(tab === "optimize")}
        >
          <Sparkles className="h-4 w-4" />
          Optymalizacja tytułów
        </button>
        <button
          type="button"
          onClick={() => setTab("copy")}
          className={tabClass(tab === "copy")}
        >
          <Copy className="h-4 w-4" />
          Kopiowanie ofert
        </button>
        <button
          type="button"
          onClick={() => setTab("disable")}
          className={tabClass(tab === "disable")}
        >
          <PowerOff className="h-4 w-4" />
          Wyłączanie ofert
        </button>
      </div>

      {tab === "optimize" && <TitleOptimizer />}
      {tab === "copy" && <OfferCopy />}
      {tab === "disable" && <OfferDisable />}
    </div>
  );
}
