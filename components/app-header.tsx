import { Sparkles } from "lucide-react";

import { HeaderActions } from "@/components/header-actions";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container flex h-16 items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="leading-tight">
            <p className="text-sm font-semibold">Ofertator Primavera</p>
            <p className="text-xs text-muted-foreground">
              Optymalizacja tytułów Allegro · SEO
            </p>
          </div>
        </div>
        <HeaderActions />
      </div>
    </header>
  );
}
