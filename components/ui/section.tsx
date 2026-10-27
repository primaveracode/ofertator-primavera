import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Zestaw układu Ofertatora 2.0 („Framed sheet") — elementy powtarzalne
 * w każdej zakładce. To WYŁĄCZNIE warstwa prezentacji: żaden z tych
 * komponentów nie trzyma stanu, nie woła API i nie decyduje o widoczności.
 *
 * Hierarchia na arkuszu: tytuł ekranu (h1, 22 px) → karty z tytułem (h2,
 * 16 px) → grupy w kartach (h3, 14 px). Bez cyfr porządkowych, nadlinii,
 * folii i kafli z ikonami — kolejność niosą położenie i słowa.
 */

/** Mała etykieta w zdaniu, szara (dawna nadlinia z wersalików). */
export function Overline({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("text-[12px] font-medium leading-4 text-muted-foreground", className)}
      {...props}
    />
  );
}

/**
 * Dawna cyfra porządkowa sekcji. Numeracja 01–09 nie jest już elementem
 * graficznym (o kolejności mówią położenie i nazwy) — komponent zostaje,
 * żeby stare wywołania się kompilowały, i nic nie rysuje.
 */
export function Ordinal(_props: { children: React.ReactNode; className?: string }) {
  return null;
}

/** Linia podziału 1 px w kolorze krawędzi. */
export function Rule({ className }: { className?: string }) {
  return <div aria-hidden className={cn("h-px w-full bg-border", className)} />;
}

/**
 * Wiersz tytułu ekranu — JEDYNY `h1` na ekranie. Rzeczownik (nazwa narzędzia),
 * pod nim jedno zdanie o tym, co narzędzie robi z ofertami; akcje po prawej
 * tylko wtedy, gdy są prawdziwe.
 *
 * `ordinal` i `overline` są przyjmowane ze względu na zgodność wywołań, ale nie
 * są rysowane (numeracja i nadlinia to ozdobniki, nie informacja).
 */
export function SectionHeader({
  title,
  description,
  actions,
  className,
}: {
  ordinal?: string;
  overline?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.01em] text-foreground">
          {title}
        </h1>
        {description && (
          <div className="max-w-[78ch] text-[14px] leading-[22px] text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>
      )}
    </header>
  );
}

/**
 * Grupa powiązanych ustawień wewnątrz karty — wnęka o krok tonu ciemniejsza
 * od karty, promień 8 px, bez obwódki. Tytuł grupy w zwykłym zapisie.
 */
export function SubPanel({
  title,
  icon: Icon,
  hint,
  children,
  className,
  contentClassName,
}: {
  title?: React.ReactNode;
  icon?: React.ElementType;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <section className={cn("rounded-lg bg-surface-2", className)}>
      {title && (
        <div className="flex items-center gap-2 px-4 pt-3">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />}
          <h3 className="text-[14px] font-semibold leading-5 text-foreground">{title}</h3>
          {hint && (
            <span className="ml-auto text-[12px] text-muted-foreground">{hint}</span>
          )}
        </div>
      )}
      <div className={cn("p-4", title && "pt-3", contentClassName)}>{children}</div>
    </section>
  );
}

const STAT_TONES = {
  default: "text-foreground",
  foil: "text-foreground",
  primary: "text-primary-ink",
  success: "text-success-ink",
  warning: "text-warning-ink",
  danger: "text-destructive-ink",
} as const;

/**
 * Liczba w podsumowaniu raportu: etykieta nad wartością, bez kafla i bez
 * ikony. Kolor tylko wtedy, gdy wartość coś znaczy (błędy, ostrzeżenia,
 * sukces) — liczby neutralne zostają w atramencie.
 */
export function Stat({
  label,
  value,
  hint,
  tone = "default",
  className,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: keyof typeof STAT_TONES;
  className?: string;
}) {
  // Zero to zero: bez koloru statusu (zielone „0 gotowych" czytało się jak sukces).
  const isZero = value === 0 || value === "0";
  return (
    <div className={cn("min-w-0 px-4 py-3", className)}>
      <p className="text-[13px] leading-5 text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-[24px] font-medium leading-8 [font-variant-numeric:tabular-nums]",
          STAT_TONES[isZero ? "default" : tone],
        )}
      >
        {value}
      </p>
      {hint && (
        <p className="mt-0.5 text-[12px] leading-4 text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/**
 * Pasek liczb: JEDEN kontener podzielony liniami 1 px na równe kolumny
 * (zamiast osobnych kafli). Liczba kolumn dobiera się do szerokości; linie
 * rysują krawędzie elementów przesunięte o 1 px pod krawędź kontenera, więc
 * na początku wiersza linia chowa się pod obwódką i nie dubluje jej.
 */
export function StatGrid({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "grid overflow-hidden rounded-lg border border-border bg-card [grid-template-columns:repeat(auto-fit,minmax(10rem,1fr))]",
        "[&>*]:-ml-px [&>*]:-mt-px [&>*]:border-l [&>*]:border-t [&>*]:border-border",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Przyklejony pasek akcji na dole karty — dla operacji masowych na
 * zaznaczonych pozycjach. Zostaje w kadrze przy długich listach.
 */
export function StickyActionBar({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "sticky bottom-0 z-20 -mx-6 mt-4 flex flex-wrap items-center gap-3 rounded-b-lg border-t border-border bg-card px-6 py-3",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Dawny znacznik kroku (cyfra w płytce). Kroki nie są już numerowane — tytuł
 * karty mówi, co się w niej robi. Zostaje dla zgodności wywołań; nic nie rysuje.
 */
export function StepMark(_props: { children: React.ReactNode }) {
  return null;
}

/**
 * Nagłówek karty — tytuł (h2) + opis, z miejscem na akcje po prawej.
 * Do użycia wewnątrz `CardHeader`. `step` jest przyjmowany dla zgodności
 * wywołań, ale nie jest rysowany.
 */
export function PanelHeader({
  title,
  description,
  actions,
  className,
}: {
  step?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <h2 className="text-[16px] font-semibold leading-6 text-foreground">{title}</h2>
        {description && (
          <div className="max-w-[78ch] text-[14px] leading-[22px] text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>
      )}
    </div>
  );
}
