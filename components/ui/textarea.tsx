import * as React from "react";

import { cn } from "@/lib/utils";

/** Obszar tekstowy — ten sam wygląd co `Input`, tylko wyższy. */
const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      className={cn(
        "flex min-h-[80px] w-full resize-y rounded-md border border-input bg-card px-3 py-2 text-[14px] leading-[22px] text-foreground",
        "transition-colors duration-150",
        "placeholder:text-muted-foreground",
        "hover:border-foreground/30",
        "focus-visible:border-foreground/40",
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
