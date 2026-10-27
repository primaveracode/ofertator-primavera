import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Pieczątka statusu: blade tło + ciemny tekst TEJ SAMEJ barwy (pary
 * `--pill-*` z `globals.css`, kontrast ≥ 6:1 w obu motywach). Zwykły zapis
 * zdaniowy, bez wersalików i rozstrzelenia; nigdy nie jest ściskana
 * (`whitespace-nowrap`, `flex-none`).
 *
 * Kolor nie jest jedynym nośnikiem znaczenia: wywołania w aplikacji podają
 * razem z pieczątką ikonę (`Check`, `AlertTriangle`, `Clock`) i słowo.
 *
 * Warianty zgodne z poprzednią wersją: `foil` i `secondary` to dziś ta sama
 * neutralna pieczątka (dawny akcent „foliowy” nie niesie już koloru).
 */
const badgeVariants = cva(
  cn(
    "inline-flex flex-none items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5",
    "text-[12px] font-medium leading-4 [font-variant-numeric:tabular-nums]",
    "[&_svg]:size-3 [&_svg]:shrink-0",
  ),
  {
    variants: {
      variant: {
        default: "bg-pill-brand-bg text-pill-brand-ink",
        secondary: "bg-pill-neutral-bg text-pill-neutral-ink",
        destructive: "bg-pill-negative-bg text-pill-negative-ink",
        success: "bg-pill-positive-bg text-pill-positive-ink",
        warning:
          "bg-pill-warning-bg text-pill-warning-ink shadow-[inset_0_0_0_1px_hsl(var(--pill-warning-edge))]",
        foil: "bg-pill-neutral-bg text-pill-neutral-ink",
        outline: "text-foreground shadow-[inset_0_0_0_1px_hsl(var(--input))]",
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
