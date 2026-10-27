import { cn } from "@/lib/utils";

/**
 * Monogram konta Allegro (TagoMago → „TM", DrogeriaPrymulka → „DP").
 *
 * Każde konto ma STAŁĄ, bladą barwę — to tożsamość, nie dane: zespół od razu
 * widzi, na którym koncie pracuje, także w wynikach zbiorczych z kilku kont.
 * Barwy są rozłożone co najmniej o 60° na kole barw i omijają pomarańcz marki
 * oraz fiolety; kolejne konta biorą kolejne barwy z listy.
 */
const HUES = [205, 145, 45, 345, 175, 20, 110, 310];

export function accountHue(index: number): number {
  return HUES[((index % HUES.length) + HUES.length) % HUES.length];
}

/** Dwie litery z nazwy konta: początki słów albo wielkie litery w środku nazwy. */
export function accountInitials(label: string): string {
  const parts = label
    .replace(/([a-ząćęłńóśźż])([A-ZĄĆĘŁŃÓŚŹŻ])/g, "$1 $2")
    .split(/[^0-9A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function AccountMark({
  label,
  index,
  size = "md",
  className,
}: {
  label: string;
  /** Pozycja konta na liście kont — wyznacza barwę. */
  index: number;
  size?: "sm" | "md";
  className?: string;
}) {
  const hue = accountHue(index);
  return (
    <span
      aria-hidden
      style={{ ["--acc-h" as string]: hue }}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center rounded-md font-semibold",
        "bg-[hsl(var(--acc-h)_55%_90%)] text-[hsl(var(--acc-h)_55%_24%)]",
        "dark:bg-[hsl(var(--acc-h)_28%_20%)] dark:text-[hsl(var(--acc-h)_60%_78%)]",
        size === "sm" ? "h-5 w-5 text-[10px]" : "h-6 w-6 text-[11px]",
        className,
      )}
    >
      {accountInitials(label)}
    </span>
  );
}
