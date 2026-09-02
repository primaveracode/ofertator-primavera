import * as React from "react";

import { cn } from "@/lib/utils";

/** Obszar tekstowy — ta sama „wnęka" co `Input`, tylko wyższa. */
const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      className={cn(
        "flex min-h-[80px] w-full resize-y rounded-[10px] border border-hairline/70 bg-surface-2/60 px-3.5 py-2.5 text-sm leading-relaxed text-foreground",
        "shadow-[inset_0_1px_2px_hsl(var(--edge-shadow))]",
        "transition-[border-color,background-color,box-shadow] duration-200 ease-atelier",
        "placeholder:text-muted-foreground/85",
        "hover:border-hairline",
        "focus-visible:border-champagne/60 focus-visible:bg-surface-2",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      ref={ref}
      {...props}
    />
  );
});
Textarea.displayName = "Textarea";

export { Textarea };
