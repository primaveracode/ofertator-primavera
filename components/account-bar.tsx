"use client";

import { LogIn } from "lucide-react";

import { AccountMark } from "@/components/account-mark";
import { useSettings } from "@/components/settings-provider";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/**
 * Konto Allegro = zakres pracy. Funkcje bez zmian (wybór aktywnego konta,
 * zalogowanie kolejnego, środowisko); zmienił się układ (Ofertator 2.0):
 *  - `AccountSwitcher` — przełącznik w górnym pasku: monogram konta w jego
 *    stałej barwie, nazwa i środowisko; operacje idą na wybrane konto,
 *  - `AccountFooter` — na dole nawigacji: stan połączenia słowami
 *    i „Zaloguj kolejne konto".
 * Oba pokazują się tylko, gdy integracja Allegro jest skonfigurowana.
 */
export function AccountSwitcher({ className }: { className?: string }) {
  const { allegro, selectAccount } = useSettings();
  if (!allegro || !allegro.configured) return null;

  const isProd = allegro.env === "production";

  if (allegro.accounts.length === 0) {
    return (
      <Button asChild size="sm" className={className}>
        <a href="/api/allegro/auth">
          <LogIn />
          Zaloguj do Allegro
        </a>
      </Button>
    );
  }

  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <Select
        value={allegro.activeId ?? undefined}
        onValueChange={(id) => void selectAccount(id)}
      >
        <SelectTrigger
          aria-label="Konto Allegro, na którym pracujesz"
          className="h-8 w-auto min-w-[180px] max-w-[280px] gap-2 border-transparent bg-transparent pl-1.5 pr-2 hover:border-transparent hover:bg-foreground/[0.06] data-[state=open]:border-transparent data-[state=open]:bg-foreground/[0.06]"
        >
          <SelectValue placeholder="Wybierz konto" />
        </SelectTrigger>
        <SelectContent align="start">
          {allegro.accounts.map((a, i) => (
            <SelectItem key={a.id} value={a.id}>
              <span className="flex min-w-0 items-center gap-2">
                <AccountMark label={a.label} index={i} />
                <span className="truncate font-medium">{a.label}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span
        className={cn(
          "hidden shrink-0 text-[12px] sm:inline",
          isProd ? "text-muted-foreground" : "font-medium text-warning-ink",
        )}
      >
        {isProd ? "Produkcja" : "Sandbox"}
      </span>
    </div>
  );
}

export function AccountFooter() {
  const { allegro } = useSettings();
  if (!allegro || !allegro.configured) return null;

  const hasAccounts = allegro.accounts.length > 0;

  return (
    <div className="space-y-2 px-3 pb-4">
      <p className="flex items-center gap-2 px-2 text-[12px] leading-4 text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            allegro.connected ? "bg-success" : "bg-muted-foreground/50",
          )}
        />
        {allegro.connected
          ? "Połączone — operacje idą na wybrane konto."
          : "Brak połączenia — zaloguj konto, aby wykonywać operacje."}
      </p>
      {hasAccounts && (
        <a
          href="/api/allegro/auth"
          className="flex h-8 items-center gap-2.5 rounded-md px-2 text-[14px] text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
        >
          <LogIn className="h-4 w-4 shrink-0" />
          Zaloguj kolejne konto
        </a>
      )}
    </div>
  );
}
