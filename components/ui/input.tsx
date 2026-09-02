import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Pole tekstowe jako WNĘKA, nie ramka.
 *
 * Tło o ton ciemniejsze od panelu plus cień wpuszczony do środka dają
 * wrażenie wgłębienia w powierzchni — pole samo mówi „tu się wpisuje", bez
 * potrzeby rysowania grubej obwódki. Przy skupieniu krawędź zapala się
 * szampanem, a pierścień skupienia dokłada globalna reguła `:focus-visible`.
 */
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-10 w-full rounded-[10px] border border-hairline/70 bg-surface-2/60 px-3 py-1 text-sm text-foreground",
          "shadow-[inset_0_1px_2px_hsl(var(--edge-shadow))]",
          "transition-[border-color,background-color,box-shadow] duration-200 ease-atelier",
          "placeholder:text-muted-foreground/85",
          "hover:border-hairline",
          "focus-visible:border-champagne/60 focus-visible:bg-surface-2",
          "file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
          "disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Input.displayName = "Input";

export { Input };
