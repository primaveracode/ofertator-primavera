"use client";

import * as React from "react";

import { normalizeDescriptionHtml } from "@/lib/allegro-description-html";
import { cn } from "@/lib/utils";
import type { AllegroDescription } from "@/types";

/**
 * Podgląd opisu w układzie Allegro: sekcje, a w nich zdjęcia i sformatowany
 * tekst obok siebie — tak, jak kupujący zobaczy to na stronie oferty.
 *
 * Treść przechodzi przez `normalizeDescriptionHtml` WYŁĄCZNIE na potrzeby
 * wyświetlenia. To nie jest kosmetyka: opis przychodzi z zewnątrz (Allegro,
 * model), a normalizacja usuwa wszystko poza wąskim podzbiorem znaczników —
 * bez skryptów, atrybutów i obrazów w treści. Wersja zapisywana do Allegro
 * powstaje osobno i nie zależy od tego, co tu renderujemy.
 */

const PROSE_CLASSES = cn(
  "text-sm leading-relaxed",
  "[&_h1]:mb-2 [&_h1]:font-display [&_h1]:text-base [&_h1]:font-semibold",
  "[&_h2]:mb-1.5 [&_h2]:font-display [&_h2]:text-sm [&_h2]:font-semibold",
  "[&_p]:mb-2 [&_p:last-child]:mb-0",
  "[&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5",
  "[&_li]:mb-0.5",
);

export function DescriptionPreview({
  description,
  className,
  emptyLabel = "Brak opisu.",
}: {
  description: AllegroDescription | null;
  className?: string;
  emptyLabel?: string;
}) {
  if (!description || description.sections.length === 0) {
    return (
      <p className="rounded-[10px] border border-dashed border-hairline/70 p-5 text-center text-xs text-muted-foreground">
        {emptyLabel}
      </p>
    );
  }

  return (
    <div
      className={cn(
        "space-y-3 rounded-[12px] border border-hairline/60 bg-surface-2/50 p-4",
        className,
      )}
    >
      {description.sections.map((section, si) => (
        <div
          key={si}
          className={cn(
            "grid items-start gap-3",
            section.items.length > 1 ? "sm:grid-cols-2" : "grid-cols-1",
          )}
        >
          {section.items.map((item, ii) =>
            item.type === "IMAGE" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={ii}
                src={item.url}
                alt=""
                className="max-h-48 w-full rounded-[8px] border border-hairline/50 object-contain"
                loading="lazy"
              />
            ) : (
              <div
                key={ii}
                className={PROSE_CLASSES}
                dangerouslySetInnerHTML={{
                  __html: normalizeDescriptionHtml(item.content).html,
                }}
              />
            ),
          )}
        </div>
      ))}
    </div>
  );
}
