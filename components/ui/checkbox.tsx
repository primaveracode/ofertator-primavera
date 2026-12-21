"use client";

import * as React from "react";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

type CheckedState = boolean | "indeterminate";

interface CheckboxProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "checked" | "defaultChecked" | "type" | "role" | "value"> {
  checked: boolean;
  onCheckedChange?: (checked: CheckedState) => void;
}

/**
 * Pole wyboru: 18 px, krawędź kontrolki, promień 4 px; zaznaczenie to płaskie
 * wypełnienie atramentem (kolor marki zostaje dla danych i głównej akcji).
 *
 * Rysunek podniesiony z 16 na 18 px — przy zaznaczaniu kilkudziesięciu
 * pozycji w raportach (zdjęcia, duplikaty) to odczuwalna różnica.
 * ŚWIADOMIE bez powiększania obszaru klikania pseudoelementem: w siatce
 * zdjęć checkboxy sąsiadują z przyciskiem „Podmień to zdjęcie", a niewidzialna
 * nakładka przechwytywałaby kliknięcia sąsiada.
 *
 * Zwykły przycisk `role="checkbox"` zamiast Radix Checkbox (17.12.2026): ten sam HTML, klawiatura
 * i dostępność, ale bez ukrytego pola formularza i pomiaru stylu przy każdym montowaniu — przy
 * kilkuset polach w raporcie to było 11–24 % czasu powrotu do narzędzia. Zawsze sterowane (`checked`).
 */
const Checkbox = React.forwardRef<HTMLButtonElement, CheckboxProps>(
  ({ className, checked, onCheckedChange, onClick, onKeyDown, disabled, ...props }, ref) => {
    const state = checked ? "checked" : "unchecked";
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        data-state={state}
        data-disabled={disabled ? "" : undefined}
        disabled={disabled}
        value="on"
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
        onKeyDown={(event) => {
          onKeyDown?.(event);
          // Wzorzec WAI-ARIA: pole wyboru przełącza spacja, nie Enter.
          if (!event.defaultPrevented && event.key === "Enter") event.preventDefault();
        }}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented) onCheckedChange?.(!checked);
        }}
      >
        {checked && (
          <span
            data-state={state}
            data-disabled={disabled ? "" : undefined}
            className="flex items-center justify-center text-current"
            style={{ pointerEvents: "none" }}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
        )}
      </button>
    );
  },
);
Checkbox.displayName = "Checkbox";

export { Checkbox };
