"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * Powiadomienia w tym samym szkle co panele — z włosową krawędzią i cieniem
 * „atelier", żeby nie wyglądały jak wtrącenie z innej biblioteki.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "dark" } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast: [
            "group toast",
            "group-[.toaster]:rounded-[12px] group-[.toaster]:border-hairline/70",
            "group-[.toaster]:bg-surface/95 group-[.toaster]:text-foreground",
            "group-[.toaster]:shadow-panel group-[.toaster]:backdrop-blur-xl",
            "group-[.toaster]:text-[13px]",
          ].join(" "),
          title: "group-[.toast]:font-medium",
          description: "group-[.toast]:text-muted-foreground",
          actionButton:
            "group-[.toast]:rounded-[8px] group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:rounded-[8px] group-[.toast]:bg-surface-3 group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
