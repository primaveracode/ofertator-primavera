"use client";

import * as React from "react";
import { X } from "lucide-react";

import { AccountBar } from "@/components/account-bar";
import { Rule } from "@/components/ui/section";
import { cn } from "@/lib/utils";

export interface RailTab {
  id: string;
  ordinal: string;
  label: string;
  icon: React.ElementType;
}

/**
 * Szyna nawigacyjna — kręgosłup aplikacji.
 *
 * Zamiast rzędu pastylek u góry (który przy sześciu długich polskich nazwach
 * i tak się zawijał) jest pionowy SPIS TREŚCI: cyfra porządkowa, ikona,
 * pełna nazwa narzędzia. Pozycja aktywna nie jest wypełnioną pastylką, tylko
 * foliowym paskiem na krawędzi + poświatą i wygaszającym się tłem — czyta się
 * jak zakładka wsunięta w plik, nie jak wciśnięty guzik.
 *
 * Jedna instancja obsługuje oba układy: od `lg` jest przyklejoną kolumną,
 * poniżej — szufladą wysuwaną z lewej (`-translate-x-full` w stanie
 * zamkniętym). Dzięki temu nie ma dwóch kopii nawigacji do utrzymania.
 */
export function AppRail({
  tabs,
  activeId,
  onSelect,
  open,
  onClose,
}: {
  tabs: RailTab[];
  activeId: string;
  onSelect: (id: string) => void;
  open: boolean;
  onClose: () => void;
}) {
  // Escape zamyka szufladę na wąskich ekranach. Na szerokich szyna jest
  // stała, więc nasłuch jest podłączany tylko wtedy, gdy szuflada jest otwarta.
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <>
      {/* Przygaszenie płótna pod szufladą — tylko poniżej `lg`. */}
      {open && (
        <button
          type="button"
          // Kurtyna jest wyłącznie dla myszy: ukryta dla czytników ekranu
          // i wyjęta z kolejności Tab, bo miałaby tę samą etykietę co krzyżyk
          // w szynie. Z klawiatury szufladę zamyka Escape.
          aria-hidden
          tabIndex={-1}
          onClick={onClose}
          className="fixed inset-0 z-40 cursor-default bg-background/70 backdrop-blur-[3px] animate-in fade-in-0 lg:hidden"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[86%] max-w-[300px] flex-col overflow-y-auto",
          "border-r border-hairline/60 bg-surface/85 backdrop-blur-xl",
          "transition-transform duration-300 ease-atelier",
          open ? "translate-x-0" : "-translate-x-full",
          "lg:z-30 lg:w-[268px] lg:max-w-none lg:translate-x-0",
        )}
      >
        {/* ---------- Sygnatura marki ---------- */}
        <div className="flex items-center gap-3 px-6 pb-5 pt-6">
          <BrandMark />
          <div className="min-w-0 leading-tight">
            <p className="font-display text-[15px] font-semibold tracking-[-0.01em]">
              Ofertator <span className="foil">Primavera</span>
            </p>
            <p className="overline mt-1 text-[10px] text-muted-foreground">
              Pracownia ofert
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij nawigację"
            className="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-hairline/60 text-muted-foreground transition-colors hover:text-foreground lg:hidden"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="px-6">
          <Rule className="opacity-40" />
        </div>

        {/* ---------- Spis narzędzi ---------- */}
        <nav aria-label="Narzędzia" className="pt-5">
          <p className="overline px-6 pb-2.5 text-[10px] text-muted-foreground">
            Narzędzia
          </p>
          <ul>
            {tabs.map(({ id, ordinal, label, icon: Icon }) => {
              const active = id === activeId;
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => onSelect(id)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex w-full cursor-pointer items-center gap-3 py-2.5 pl-6 pr-4 text-left",
                      "transition-colors duration-200 ease-atelier",
                      active
                        ? "bg-gradient-to-r from-champagne/[0.12] via-champagne/[0.04] to-transparent"
                        : "hover:bg-surface-3/50",
                    )}
                  >
                    {/* Foliowy pasek pozycji aktywnej + poświata. */}
                    <span
                      aria-hidden
                      className={cn(
                        "absolute inset-y-1 left-0 w-[2px] rounded-r-full transition-all duration-200",
                        active
                          ? "bg-champagne shadow-[0_0_18px_2px_hsl(var(--champagne)/0.5)]"
                          : "bg-transparent",
                      )}
                    />
                    <span
                      className={cn(
                        "ordinal w-[17px] shrink-0 text-[11.5px] font-semibold transition-colors",
                        active
                          ? "text-champagne-ink"
                          : "text-muted-foreground group-hover:text-champagne-ink",
                      )}
                    >
                      {ordinal}
                    </span>
                    <Icon
                      className={cn(
                        "h-4 w-4 shrink-0 transition-colors",
                        active
                          ? "text-champagne-ink"
                          : "text-muted-foreground group-hover:text-foreground",
                      )}
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[13.5px] transition-colors",
                        active
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground group-hover:text-foreground",
                      )}
                    >
                      {label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* ---------- Konto Allegro (na dole szyny) ---------- */}
        <div className="mt-auto pt-6">
          <AccountBar />
        </div>
      </aside>
    </>
  );
}

/** Znak marki: foliowana płytka z monogramem „OP" w szeryfowej. */
function BrandMark() {
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px]",
        "bg-gradient-to-br from-champagne via-primary to-primary/70",
        "shadow-[inset_0_1px_0_hsl(0_0%_100%/0.35),0_6px_18px_-6px_hsl(var(--primary)/0.7)]",
        "ring-1 ring-inset ring-white/20",
      )}
    >
      <span className="ordinal text-[15px] font-semibold leading-none text-primary-foreground">
        OP
      </span>
    </span>
  );
}
