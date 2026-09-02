import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Zestaw layoutowy „Atelier Noir" — elementy powtarzalne w każdej zakładce.
 *
 * Cała hierarchia aplikacji stoi na jednym wzorze: CYFRA PORZĄDKOWA (szeryfowa,
 * foliowana) + NADLINIA (mikrokapitaliki) + TYTUŁ (Fraunces) + NIĆ FOLIOWA.
 * Ten sam rytm wraca w szynie nawigacji i w nagłówku sekcji, dzięki czemu
 * użytkownik zawsze wie, w którym z sześciu narzędzi stoi.
 *
 * To WYŁĄCZNIE warstwa prezentacji — żaden z tych komponentów nie trzyma
 * stanu, nie woła API i nie decyduje o widoczności czegokolwiek.
 */

/** Nadlinia: mikrokapitaliki w szampanie. Zawsze NAD tytułem. */
export function Overline({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("overline text-champagne-ink", className)}
      {...props}
    />
  );
}

/** Cyfra porządkowa sekcji — szeryfowa, w folii, wyrównana optycznie do tytułu. */
export function Ordinal({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "ordinal foil select-none text-[2.75rem] font-semibold leading-[0.8]",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Nić foliowa — pozioma linia zamykająca nagłówek. */
export function Rule({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("foil-line h-px w-full opacity-60", className)}
    />
  );
}

/**
 * Nagłówek sekcji / zakładki. Zastępuje układ „CardHeader + CardTitle",
 * który wyglądał identycznie jak w każdej aplikacji na tym zestawie
 * komponentów.
 */
export function SectionHeader({
  ordinal,
  overline,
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
    <header className={cn("space-y-5", className)}>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-4">
        {ordinal && <Ordinal className="mt-1 hidden sm:block">{ordinal}</Ordinal>}
        <div className="min-w-0 flex-1 space-y-2.5">
          {overline && <Overline>{overline}</Overline>}
          <h2 className="font-display text-[1.65rem] font-semibold leading-[1.1] tracking-[-0.025em] text-foreground sm:text-[1.9rem]">
            {title}
          </h2>
          {description && (
            <div className="max-w-[74ch] text-[13.5px] leading-relaxed text-muted-foreground">
              {description}
            </div>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      <Rule />
    </header>
  );
}

/**
 * Blok wpuszczony — grupa powiązanych ustawień wewnątrz panelu. Zastępuje
 * dawne `rounded-lg border bg-muted/30`, które na ciemnym płótnie było
 * po prostu szarym prostokątem.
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
    <section
      className={cn(
        "inset-surface overflow-hidden rounded-[12px]",
        className,
      )}
    >
      {title && (
        <div className="flex items-center gap-2 border-b border-hairline/40 px-4 py-2.5">
          {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-champagne-ink" />}
          <h3 className="overline text-champagne-ink">{title}</h3>
          {hint && (
            <span className="ml-auto text-[11px] text-muted-foreground">
              {hint}
            </span>
          )}
        </div>
      )}
      <div className={cn("p-4", contentClassName)}>{children}</div>
    </section>
  );
}

const STAT_TONES = {
  default: "text-foreground",
  foil: "text-champagne-ink",
  primary: "text-primary-ink",
  success: "text-success-ink",
  warning: "text-warning-ink",
  danger: "text-destructive-ink",
} as const;

/**
 * Kafel liczbowy do podsumowań raportów. Liczba jest szeryfowa i duża —
 * podsumowanie ma się czytać z jednego spojrzenia, zanim użytkownik zejdzie
 * do listy pozycji.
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
  return (
    <div
      className={cn(
        "inset-surface rounded-[12px] px-4 py-3",
        className,
      )}
    >
      <p className="overline text-muted-foreground">{label}</p>
      <p
        className={cn(
          "ordinal mt-2 text-[1.7rem] font-semibold leading-none",
          STAT_TONES[tone],
        )}
      >
        {value}
      </p>
      {hint && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Siatka kafli liczbowych — sama dobiera liczbę kolumn do szerokości. */
export function StatGrid({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr))]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Przyklejony pasek akcji na dole panelu — dla operacji masowych na
 * zaznaczonych pozycjach. Zostaje w kadrze przy długich listach.
 */
export function StickyActionBar({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "sticky bottom-0 z-20 -mx-6 mt-4 flex flex-wrap items-center gap-3 border-t border-hairline/60 bg-surface/92 px-6 py-3.5 backdrop-blur-xl",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Znacznik kroku — szeryfowa cyfra w foliowanej płytce. Zastępuje numerację
 * wpisaną w treść tytułu („1. Wklej oferty"), dzięki czemu numer jest
 * elementem GRAFICZNYM, a tytuł zostaje samym tytułem.
 */
export function StepMark({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]",
        "border border-champagne/35 bg-champagne/10",
        "shadow-[inset_0_1px_0_hsl(var(--edge-light))]",
      )}
    >
      <span className="ordinal text-[13px] font-semibold leading-none text-champagne-ink">
        {children}
      </span>
    </span>
  );
}

/**
 * Nagłówek panelu (kroku) — znacznik kroku + tytuł + opis, z miejscem na
 * akcje po prawej. Do użycia wewnątrz `CardHeader`.
 */
export function PanelHeader({
  step,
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
        "flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3.5">
        {step && <StepMark>{step}</StepMark>}
        <div className="min-w-0 space-y-2">
          <h3 className="font-display text-[1.15rem] font-semibold leading-tight tracking-[-0.02em] text-foreground">
            {title}
          </h3>
          {description && (
            <div className="max-w-[74ch] text-[13px] leading-relaxed text-muted-foreground">
              {description}
            </div>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}
