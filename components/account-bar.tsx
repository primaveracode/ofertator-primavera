"use client";

import { LogIn } from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Rule } from "@/components/ui/section";
import { cn } from "@/lib/utils";

/**
 * Blok konta Allegro w stopce szyny nawigacyjnej.
 *
 * Funkcje bez zmian: wybór aktywnego konta, zalogowanie kolejnego i informacja
 * o środowisku. Zmienił się układ — z poziomego paska nad treścią na pionowy
 * blok w szynie, żeby kontekst („na czym pracuję") stał obok nawigacji,
 * a nie zabierał pierwszy ekran treści.
 *
 * Stan połączenia niesie nie tylko kolor: jest DIODA (pulsująca, gdy konto
 * jest połączone) i słowo — „połączone" albo „brak połączenia".
 */
export function AccountBar() {
  const { allegro, selectAccount } = useSettings();

  // Blok pokazujemy tylko, gdy integracja Allegro jest skonfigurowana.
  if (!allegro || !allegro.configured) return null;

  const hasAccounts = allegro.accounts.length > 0;
  const isProd = allegro.env === "production";

  return (
    <div className="px-6 pb-6">
      <Rule className="mb-4 opacity-40" />

      <div className="mb-3 flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            allegro.connected
              ? "animate-breathe bg-success shadow-[0_0_10px_1px_hsl(var(--success)/0.7)]"
              : "bg-muted-foreground/40",
          )}
        />
        <p className="overline text-[10px] text-muted-foreground">
          Konto Allegro
        </p>
        <Badge
          variant={isProd ? "foil" : "secondary"}
          className="ml-auto text-[9px] tracking-[0.14em]"
        >
          {isProd ? "Produkcja" : "Sandbox"}
        </Badge>
      </div>

      {hasAccounts ? (
        <Select
          value={allegro.activeId ?? undefined}
          onValueChange={(id) => void selectAccount(id)}
        >
          <SelectTrigger className="h-9 w-full text-[13px]">
            <SelectValue placeholder="Wybierz konto" />
          </SelectTrigger>
          <SelectContent>
            {allegro.accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="rounded-[10px] border border-dashed border-hairline/70 px-3 py-2.5 text-[12px] text-muted-foreground">
          Brak połączonych kont.
        </p>
      )}

      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
        {allegro.connected
          ? "Połączone — operacje idą na to konto."
          : "Brak połączenia — zaloguj konto, aby wykonywać operacje."}
      </p>

      <Button
        asChild
        variant={hasAccounts ? "outline" : "default"}
        size="sm"
        className="mt-3 w-full"
      >
        <a href="/api/allegro/auth">
          <LogIn className="mr-1.5 h-4 w-4" />
          {hasAccounts ? "Zaloguj kolejne konto" : "Zaloguj do Allegro"}
        </a>
      </Button>
    </div>
  );
}
