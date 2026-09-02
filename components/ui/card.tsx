import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Panel „Atelier Noir" — podstawowa powierzchnia aplikacji.
 *
 * Nie jest „kartą z obwódką". Składa się z czterech warstw, które razem dają
 * wrażenie fizycznej płytki matowego szkła leżącej na płótnie:
 *   1. `glass`      — przezierne tło + rozmycie tego, co pod panelem
 *      (dlatego mgławica z płótna przebija przez zawartość i panele nie są
 *      martwymi prostokątami),
 *   2. `edge-light` — światło na GÓRNEJ krawędzi: jedyny reflex w systemie,
 *   3. `shadow-panel` — twardy styk + głęboka poświata pod spodem,
 *   4. nić foliowa u góry (`before`) — sygnatura marki, wcięta z obu stron
 *      i wygaszona na końcach, żeby nie kolidowała z zaokrągleniem narożnika.
 *
 * Świadomie BEZ `overflow-hidden`: panele zawierają przyklejone paski akcji
 * (`position: sticky`), a przycięcie zawartości odcięłoby je od krawędzi okna.
 */
const Card = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "relative rounded-panel border border-hairline/60 bg-surface/80 text-card-foreground",
      "glass edge-light shadow-panel",
      "before:pointer-events-none before:absolute before:inset-x-6 before:top-0 before:h-px before:content-['']",
      "before:bg-[linear-gradient(90deg,transparent,hsl(var(--champagne)/0.55),hsl(var(--primary)/0.5),transparent)]",
      className,
    )}
    {...props}
  />
));
Card.displayName = "Card";

const CardHeader = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("flex flex-col space-y-2 px-6 pb-4 pt-5", className)}
    {...props}
  />
));
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "font-display text-[1.2rem] font-semibold leading-[1.15] tracking-[-0.02em] text-foreground",
      className,
    )}
    {...props}
  />
));
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    // max-w w „ch" trzyma długość wiersza w czytelnym zakresie 65–75 znaków
    // niezależnie od szerokości panelu.
    className={cn(
      "max-w-[74ch] text-[13px] leading-relaxed text-muted-foreground",
      className,
    )}
    {...props}
  />
));
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("px-6 pb-6 pt-0", className)} {...props} />
));
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "flex items-center gap-2 rounded-b-panel border-t border-hairline/50 bg-surface-2/40 px-6 py-4",
      className,
    )}
    {...props}
  />
));
CardFooter.displayName = "CardFooter";

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
};
