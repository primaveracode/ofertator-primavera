import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Pieczątka statusu.
 *
 * Poprzednia wersja to były pełne, nasycone plamy koloru. Przy raportach,
 * w których na jednym ekranie widać kilkadziesiąt statusów, taka ściana
 * kolorowych bloków krzyczy i niczego nie porządkuje. Tutaj każdy status jest
 * PRZYGASZONYM tłem + cienkim pierścieniem + mocnym tonem tekstu — czyta się
 * jak stempel na dokumencie, a informacja o randze (błąd / sukces / uwaga)
 * zostaje.
 *
 * Ton tekstu to zawsze token `--*-ink`, dobrany osobno dla motywu jasnego
 * i ciemnego tak, żeby na przygaszonym tle utrzymać kontrast ≥ 4.5:1.
 * Nie zamieniaj go na `text-success` / `text-warning` — te są przeznaczone na
 * wypełnienia i na przygaszonym tle nie przechodzą kontrastu.
 *
 * Kolor NIGDY nie jest jedynym nośnikiem znaczenia: wywołania w aplikacji
 * podają razem z pieczątką ikonę (`Check`, `AlertTriangle`, `Clock`) i słowo.
 */
const badgeVariants = cva(
  cn(
    "inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-[3px]",
    "text-[10.5px] font-semibold uppercase leading-none tracking-[0.09em]",
    "ring-1 ring-inset transition-colors [font-variant-numeric:tabular-nums]",
    "[&_svg]:size-3 [&_svg]:shrink-0",
  ),
  {
    variants: {
      variant: {
        default: "bg-primary/14 text-primary-ink ring-primary/30",
        secondary: "bg-surface-3/80 text-muted-foreground ring-hairline/70",
        destructive:
          "bg-destructive/14 text-destructive-ink ring-destructive/35",
        success: "bg-success/14 text-success-ink ring-success/32",
        warning: "bg-warning/14 text-warning-ink ring-warning/32",
        /* Sygnaturowa — środowisko, konto, wyróżnienie neutralne. */
        foil: "bg-champagne/14 text-champagne-ink ring-champagne/35",
        outline: "bg-transparent text-foreground/85 ring-hairline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
