import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Pole tekstowe: białe, krawędź kontrolki 1 px, promień 6 px, 36 px wysokości.
 * Podpowiedź (placeholder) w szarości o kontraście ≥ 4,5:1. Pierścień
 * skupienia dokłada globalna reguła `:focus-visible`.
 */
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-[14px] text-foreground",
          "transition-colors duration-150",
          "placeholder:text-muted-foreground",
          "hover:border-foreground/30",
          "focus-visible:border-foreground/40",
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
