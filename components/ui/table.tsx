import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Tabela w duchu „gęste dane, efektowna oprawa".
 *
 * Nagłówki to mikrokapitaliki w szampanie (jak żywa pagina w magazynie),
 * wiersze rozdzielają WŁOSOWE linie zamiast pełnych obwódek, a wiersz
 * zaznaczony dostaje przygaszone tło orchidei — nie plamę koloru.
 *
 * `sticky` na nagłówku działa tylko wtedy, gdy tabela stoi w kontenerze
 * z własnym przewijaniem; w pozostałych miejscach zachowuje się jak zwykły
 * nagłówek, więc jest bezpieczny globalnie.
 *
 * `border-separate` jest potrzebne, żeby włosowe linie na komórkach nie
 * zlewały się w podwójne krawędzie przy przyklejonym nagłówku.
 */
const Table = React.forwardRef<
  HTMLTableElement,
  React.HTMLAttributes<HTMLTableElement>
>(({ className, ...props }, ref) => (
  <div className="relative w-full overflow-auto">
    <table
      ref={ref}
      className={cn(
        "w-full caption-bottom border-separate border-spacing-0 text-[13px]",
        className,
      )}
      {...props}
    />
  </div>
));
Table.displayName = "Table";

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead ref={ref} className={cn("[&_tr]:border-0", className)} {...props} />
));
TableHeader.displayName = "TableHeader";

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tbody ref={ref} className={cn(className)} {...props} />
));
TableBody.displayName = "TableBody";

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn(
      "bg-surface-2/50 font-medium [&_td]:border-t [&_td]:border-hairline/60",
      className,
    )}
    {...props}
  />
));
TableFooter.displayName = "TableFooter";

const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement>
>(({ className, ...props }, ref) => (
  <tr
    ref={ref}
    className={cn(
      "group/row transition-colors duration-150",
      "hover:bg-surface-3/50 data-[state=selected]:bg-primary/[0.09]",
      className,
    )}
    {...props}
  />
));
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cn(
      "sticky top-0 z-10 h-9 whitespace-nowrap border-b border-hairline/70 bg-surface-2/85 px-3 text-left align-middle backdrop-blur-sm",
      "text-[10.5px] font-semibold uppercase tracking-[0.12em] text-champagne-ink",
      "[&:has([role=checkbox])]:pr-0",
      className,
    )}
    {...props}
  />
));
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn(
      "border-b border-hairline/35 px-3 py-2.5 align-middle",
      "[&:has([role=checkbox])]:pr-0",
      className,
    )}
    {...props}
  />
));
TableCell.displayName = "TableCell";

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption
    ref={ref}
    className={cn("mt-4 text-xs text-muted-foreground", className)}
    {...props}
  />
));
TableCaption.displayName = "TableCaption";

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};
