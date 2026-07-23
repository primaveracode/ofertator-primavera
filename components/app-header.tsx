import { Sparkles } from "lucide-react";

import { HeaderActions } from "@/components/header-actions";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-40 w-full bg-background/70 backdrop-blur-xl supports-[backdrop-filter]:bg-background/55">
      <div className="container flex h-16 items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-champagne text-primary-foreground shadow-soft ring-1 ring-inset ring-white/15">
            <Sparkles className="h-[18px] w-[18px]" />
          </div>
          <div className="leading-tight">
            <p className="font-display text-lg font-semibold tracking-tight">
              Ofertator{" "}
              <span className="text-brand-gradient">Primavera</span>
            </p>
            <p className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
              Zarządzanie ofertami Allegro
            </p>
          </div>
        </div>
        <HeaderActions />
      </div>
      {/* Sygnaturowa nić: szampan → orchidea → szampan */}
      <div className="brand-thread h-px w-full" />
    </header>
  );
}
