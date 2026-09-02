"use client";

import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Pole wyboru. Zaznaczenie to nie płaski kwadrat, a wypełnienie gradientem
 * z rozjaśnioną górną krawędzią — ta sama logika światła co w przyciskach.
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
      "peer h-[18px] w-[18px] shrink-0 cursor-pointer rounded-[5px] border border-hairline bg-surface-2",
      "shadow-[inset_0_1px_2px_hsl(var(--edge-shadow))] transition-all duration-200 ease-atelier",
      "hover:border-champagne/60",
      "data-[state=checked]:border-primary data-[state=checked]:bg-gradient-to-b data-[state=checked]:from-primary data-[state=checked]:to-primary/85 data-[state=checked]:text-primary-foreground",
      "data-[state=checked]:shadow-[inset_0_1px_0_hsl(0_0%_100%/0.25),0_2px_8px_-2px_hsl(var(--primary)/0.6)]",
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
