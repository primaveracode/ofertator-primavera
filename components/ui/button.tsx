import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/**
 * Przycisk Ofertatora 2.0 — płaski, jednolity kolor, bez gradientu i cienia.
 *
 *  - `default` — JEDNA główna akcja ekranu, wypełniona kolorem marki
 *    (pomarańcz z ikony, przyciemniony do kontrastu 4,7:1 z białym napisem),
 *  - `success` — akcja zapisująca do Allegro: wypełnienie atramentem (prawie
 *    czerń); zieleń zostaje dla statusów, nie dla przycisków,
 *  - `destructive` — czerwień, tylko dla operacji niszczących,
 *  - `outline` / `foil` — biały z krawędzią kontrolki (drugorzędne akcje),
 *  - `secondary` — szara pastylka, `ghost` — sam tekst, `link` — link,
 *  - `selected` — zaznaczona opcja przełącznika (tryb, filtr); niezaznaczone
 *    opcje to `outline`.
 *
 * Wysokość kontrolki 36 px (`sm` 32 px), promień 6 px. Skupienie rysuje
 * globalna reguła `:focus-visible` w `globals.css` — dlatego NIE MA tu
 * `focus-visible:outline-none`.
 *
 * Zestaw wariantów i rozmiarów jest zgodny z poprzednią wersją —
 * `variant="foil"`, `size="icon"` i pozostałe działają jak dotąd.
 */
const buttonVariants = cva(
  cn(
    "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap",
    "rounded-md text-[14px] font-medium leading-5",
    "transition-[background-color,border-color,color] duration-150",
    "active:translate-y-px",
    "disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  ),
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        success: "bg-foreground text-background hover:bg-foreground/85",
        foil: "border border-input bg-surface text-foreground hover:bg-surface-2",
        outline: "border border-input bg-surface text-foreground hover:bg-surface-2",
        secondary: "bg-secondary text-secondary-foreground hover:bg-surface-3",
        /* Zaznaczona opcja przełącznika (tryb, filtr): atrament, bez barwy. */
        selected: "border border-foreground bg-foreground text-background hover:bg-foreground/85",
        ghost: "text-muted-foreground hover:bg-surface-3 hover:text-foreground",
        link: "text-primary-ink underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-3.5",
        sm: "h-8 px-3 text-[13px]",
        lg: "h-10 px-5",
        icon: "h-9 w-9",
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
