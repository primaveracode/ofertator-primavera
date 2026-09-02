import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Przycisk „Atelier Noir".
 *
 * Trzy rzeczy odróżniają go od typowego przycisku bibliotecznego:
 *  1. Wypełnienie jest pionowym gradientem z rozjaśnioną górną krawędzią
 *     (`inset 0 1px 0`) — powierzchnia wygląda oświetlona z góry, a nie
 *     wypełniona jednolitym kolorem.
 *  2. Po najechaniu przechodzi po niej REFLEKS FOLII (`animate-foil-sweep`) —
 *     sygnaturowy detal marki, obecny tylko na akcjach wypełnionych.
 *  3. Skupienie rysuje pierścień w szampanie — pochodzi z jednej, globalnej
 *     reguły `:focus-visible` w `globals.css`, dlatego NIE MA tu
 *     `focus-visible:outline-none`. Dodanie go zgasiłoby wskazanie
 *     klawiaturowe w całej aplikacji.
 *
 * Zestaw wariantów i rozmiarów pozostaje zgodny z poprzednią wersją —
 * `variant="success"`, `size="icon"` i pozostałe działają jak dotąd.
 */

// Refleks folii — wspólny dla akcji wypełnionych.
const FOIL_SWEEP =
  "after:pointer-events-none after:absolute after:inset-0 after:content-[''] after:-translate-x-[130%] after:bg-[linear-gradient(100deg,transparent_18%,hsl(0_0%_100%/0.3),transparent_82%)] hover:after:animate-foil-sweep";

const buttonVariants = cva(
  cn(
    "relative isolate inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 overflow-hidden whitespace-nowrap",
    "rounded-[10px] text-[13px] font-medium tracking-[0.005em]",
    "transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-atelier",
    "active:translate-y-px",
    "disabled:pointer-events-none disabled:opacity-45 disabled:saturate-50 disabled:shadow-none",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  ),
  {
    variants: {
      variant: {
        default: cn(
          "bg-gradient-to-b from-primary to-primary/85 text-primary-foreground",
          "shadow-[inset_0_1px_0_hsl(0_0%_100%/0.22),0_1px_2px_hsl(315_30%_4%/0.3),0_8px_20px_-10px_hsl(var(--primary)/0.6)]",
          "hover:to-primary/95 hover:shadow-[inset_0_1px_0_hsl(0_0%_100%/0.28),0_2px_4px_hsl(315_30%_4%/0.32),0_14px_30px_-12px_hsl(var(--primary)/0.75)]",
          FOIL_SWEEP,
        ),
        destructive: cn(
          "bg-gradient-to-b from-destructive to-destructive/85 text-destructive-foreground",
          "shadow-[inset_0_1px_0_hsl(0_0%_100%/0.2),0_1px_2px_hsl(315_30%_4%/0.3)]",
          "hover:to-destructive/95 hover:shadow-[inset_0_1px_0_hsl(0_0%_100%/0.26),0_12px_28px_-12px_hsl(var(--destructive)/0.7)]",
          FOIL_SWEEP,
        ),
        success: cn(
          "bg-gradient-to-b from-success to-success/85 text-success-foreground",
          "shadow-[inset_0_1px_0_hsl(0_0%_100%/0.2),0_1px_2px_hsl(315_30%_4%/0.3)]",
          "hover:to-success/95 hover:shadow-[inset_0_1px_0_hsl(0_0%_100%/0.26),0_12px_28px_-12px_hsl(var(--success)/0.6)]",
          FOIL_SWEEP,
        ),
        /* Akcja sygnaturowa — foliowany kontur na szkle. Do wyróżnionych,
           nieniszczących operacji („Przywróć", „Wczytaj bez analizy"). */
        foil: cn(
          "border border-champagne/40 bg-champagne/10 text-champagne-ink",
          "shadow-[inset_0_1px_0_hsl(var(--edge-light))]",
          "hover:border-champagne/70 hover:bg-champagne/16 hover:shadow-foil",
        ),
        outline: cn(
          "border border-hairline/80 bg-surface-2/40 text-foreground",
          "shadow-[inset_0_1px_0_hsl(var(--edge-light))]",
          "hover:border-champagne/45 hover:bg-surface-3/80",
        ),
        secondary: cn(
          "bg-secondary/70 text-secondary-foreground ring-1 ring-inset ring-hairline/60",
          "hover:bg-secondary hover:ring-hairline",
        ),
        ghost:
          "text-muted-foreground hover:bg-surface-3/70 hover:text-foreground",
        link: "text-champagne-ink underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-4",
        sm: "h-8 rounded-[8px] px-3 text-xs",
        lg: "h-11 rounded-xl px-7 text-sm",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
