"use client";

import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Pole wyboru: 18 px, krawędź kontrolki, promień 4 px; zaznaczenie to płaskie
 * wypełnienie atramentem (kolor marki zostaje dla danych i głównej akcji).
 *
 * Rysunek podniesiony z 16 na 18 px — przy zaznaczaniu kilkudziesięciu
 * pozycji w raportach (zdjęcia, duplikaty) to odczuwalna różnica.
 * ŚWIADOMIE bez powiększania obszaru klikania pseudoelementem: w siatce
 * zdjęć checkboxy sąsiadują z przyciskiem „Podmień to zdjęcie", a niewidzialna
 * nakładka przechwytywałaby kliknięcia sąsiada.
 */
const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "peer h-[18px] w-[18px] shrink-0 cursor-pointer rounded border border-input bg-card",
      "transition-colors duration-150",
      "hover:border-foreground/50",
      "data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background",
      "disabled:cursor-not-allowed disabled:opacity-40",
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("flex items-center justify-center text-current")}
    >
      <Check className="h-3.5 w-3.5" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
