"use client";

import * as React from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Przełącznik motywu. Ikony nie są podmieniane, a PRZEKRĘCANE jedna w drugą
 * (obrót + skala) — dzięki temu przełączenie ma ciężar, a nie „mignięcie".
 *
 * Do momentu montażu obie ikony są wygaszone: `resolvedTheme` nie jest znane
 * po stronie serwera, a rysowanie domyślnej ikony dawałoby przeskok.
 */
export function ThemeToggle() {
  const { setTheme, resolvedTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => setMounted(true), []);

  const isDark = resolvedTheme === "dark";

  return (
    <Button
      variant="ghost"
      size="icon"
      // Etykieta musi być IDENTYCZNA na serwerze i w pierwszym renderze
      // klienta — `resolvedTheme` na serwerze nie istnieje, więc dopóki
      // komponent nie jest zamontowany, podajemy wersję neutralną. Bez tego
      // React zgłasza niezgodność hydracji.
      aria-label={
        !mounted
          ? "Przełącz motyw jasny/ciemny"
          : isDark
            ? "Włącz motyw jasny"
            : "Włącz motyw ciemny"
      }
      onClick={() => setTheme(isDark ? "light" : "dark")}
      className="relative"
    >
      <Sun
        className={cn(
          "absolute transition-[transform,opacity] duration-300 ease-atelier",
          mounted && isDark
            ? "rotate-0 scale-100 opacity-100"
            : "-rotate-90 scale-50 opacity-0",
        )}
      />
      <Moon
        className={cn(
          "absolute transition-[transform,opacity] duration-300 ease-atelier",
          mounted && !isDark
            ? "rotate-0 scale-100 opacity-100"
            : "rotate-90 scale-50 opacity-0",
        )}
      />
      <span className="sr-only">Przełącz motyw</span>
    </Button>
  );
}
