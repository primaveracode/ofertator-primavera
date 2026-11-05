"use client";

import * as React from "react";
import { X } from "lucide-react";

import { AccountFooter, AccountSwitcher } from "@/components/account-bar";
import { cn } from "@/lib/utils";

export interface RailTab {
  id: string;
  label: string;
  icon: React.ElementType;
}

export interface RailGroup {
  label: string;
  tabs: RailTab[];
}

/**
 * Boczna nawigacja — lewe ramię ramy „Framed sheet". Leży na tym samym tle
 * co górny pasek, bez linii między nimi; aktywne narzędzie to neutralna szara
 * pastylka (kolor marki zostaje dla danych i głównej akcji).
 *
 * Narzędzia są w grupach z nazwami w zwykłym zapisie — bez cyfr 01–09.
 * Jedna instancja obsługuje oba układy: od `lg` jest stałą kolumną 248 px,
 * poniżej szufladą wysuwaną z lewej, zamykaną Escape albo krzyżykiem.
 */
export function AppRail({
  groups,
  activeId,
  onSelect,
  open,
  onClose,
  badges = {},
}: {
  groups: RailGroup[];
  activeId: string;
  onSelect: (id: string) => void;
  open: boolean;
  onClose: () => void;
  /** Liczniki przy narzędziach (np. „Nowe duble” przy Duplikatach); 0 = brak. */
  badges?: Record<string, number>;
}) {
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
      {open && (
        <button
          type="button"
          // Kurtyna jest wyłącznie dla myszy: ukryta dla czytników ekranu
          // i wyjęta z kolejności Tab. Z klawiatury szufladę zamyka Escape.
          aria-hidden
          tabIndex={-1}
          onClick={onClose}
          className="fixed inset-0 z-40 cursor-default bg-black/40 lg:hidden"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[86%] max-w-[300px] flex-col overflow-y-auto bg-background",
          "transition-transform duration-200 ease-out",
          open ? "translate-x-0 shadow-panel" : "-translate-x-full",
          "lg:z-30 lg:w-[248px] lg:max-w-none lg:translate-x-0 lg:shadow-none",
        )}
      >
        {/* ---------- Znak i nazwa produktu ---------- */}
        <div className="flex h-12 shrink-0 items-center gap-2.5 px-5">
          <BrandMark />
          <p className="min-w-0 truncate text-[15px] font-semibold leading-5">
            Ofertator{" "}
            <span className="font-normal text-muted-foreground">Primavera</span>
          </p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij nawigację"
            className="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Na telefonie konto wybiera się w szufladzie (górny pasek jest wąski). */}
        <div className="px-3 pt-2 lg:hidden">
          <AccountSwitcher />
        </div>

        {/* ---------- Narzędzia ---------- */}
        <nav aria-label="Narzędzia" className="flex-1 px-3 pb-4 pt-3">
          {groups.map((group) => (
            <div key={group.label} className="pt-4 first:pt-1">
              <p className="px-2 pb-1.5 text-[12px] font-medium leading-4 text-muted-foreground">
                {group.label}
              </p>
              <ul className="space-y-0.5">
                {group.tabs.map(({ id, label, icon: Icon }) => {
                  const active = id === activeId;
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => onSelect(id)}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-[14px] transition-colors duration-150",
                          active
                            ? "bg-foreground/[0.07] font-medium text-foreground"
                            : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                        )}
                      >
                        <Icon
                          aria-hidden
                          className={cn(
                            "h-4 w-4 shrink-0",
                            active ? "text-foreground" : "text-muted-foreground",
                          )}
                          strokeWidth={1.75}
                        />
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        {(badges[id] ?? 0) > 0 && (
                          <span
                            className="num shrink-0 rounded-full bg-pill-warning-bg px-1.5 text-[12px] font-medium leading-5 text-pill-warning-ink"
                            title={`Nowe duble do przejrzenia: ${badges[id]}`}
                          >
                            {badges[id]}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <AccountFooter />
      </aside>
    </>
  );
}

/**
 * Znak produktu — rysunek z ikony aplikacji: kartka oferty z wyrastającym
 * listkiem (Primavera = wiosna) na pomarańczowym polu. Kolory z ikony.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 32 32"
      className={cn("h-7 w-7 shrink-0", className)}
    >
      <rect width="32" height="32" rx="7.5" fill="#F4611C" />
      <path
        d="M10.5 6.5h7.2L23 11.8V24a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 9 24V8a1.5 1.5 0 0 1 1.5-1.5Z"
        fill="#FFFFFF"
      />
      <path d="M17.7 6.5v4a1.3 1.3 0 0 0 1.3 1.3h4" fill="#FFD9C2" />
      <rect x="11.4" y="10" width="5" height="1.4" rx="0.7" fill="#FFC4A1" />
      <rect x="11.4" y="12.7" width="3.4" height="1.4" rx="0.7" fill="#FFC4A1" />
      <path d="M16 23.6v-5" stroke="#2FA35A" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M16 19.3c.2-2.5 1.9-4 4.4-4-.1 2.6-1.8 4.1-4.4 4Z" fill="#2FA35A" />
      <path d="M16 20.3c-.2-2.1-1.6-3.3-3.7-3.3.1 2.1 1.5 3.3 3.7 3.3Z" fill="#7FCB8E" />
    </svg>
  );
}
