"use client";

import * as React from "react";
import { AlertTriangle, Sparkles } from "lucide-react";

import {
  CHANGELOG,
  formatChangelogDate,
  unseenCount,
  type ChangelogEntry,
} from "@/config/changelog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/** Identyfikator ostatnio obejrzanego wpisu — wygoda per przeglądarka, nic więcej. */
const SEEN_KEY = "op_changelog_seen";

function readSeen(): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

function writeSeen(id: string) {
  try {
    window.localStorage.setItem(SEEN_KEY, id);
  } catch {
    // Prywatne okno / zablokowany magazyn — kropka pokaże się ponownie, nic więcej.
  }
}

/** „1 nowa zmiana”, „3 nowe zmiany”, „5 nowych zmian”. */
function plNewChanges(n: number): string {
  if (n === 1) return "1 nowa zmiana";
  const lastTwo = n % 100;
  const last = n % 10;
  const few = last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14);
  return few ? `${n} nowe zmiany` : `${n} nowych zmian`;
}

/** Wpisy pogrupowane po dacie, w kolejności z `CHANGELOG` (najnowsze na górze). */
function groupByDate(entries: ChangelogEntry[]) {
  const groups: Array<{ date: string; entries: Array<ChangelogEntry & { index: number }> }> = [];
  entries.forEach((entry, index) => {
    const last = groups[groups.length - 1];
    if (last && last.date === entry.date) last.entries.push({ ...entry, index });
    else groups.push({ date: entry.date, entries: [{ ...entry, index }] });
  });
  return groups;
}

/**
 * „Co nowego” — historia zmian dla wszystkich osób korzystających z aplikacji.
 * Przycisk z napisem „AKTUALIZACJE” (prośba użytkownika 22.10: sama ikonka nie
 * mówiła zespołowi, że tam są nowości; wersaliki potwierdzone ponownie 27.10
 * po przejściu na 2.0 — tylko CSS, nazwa dostępna zostaje zwykłym słowem).
 * Licznik przy napisie = wpisy nowsze niż przy
 * ostatnim otwarciu okna (w tej przeglądarce), w kolorze marki — to kolejka
 * do przeczytania.
 */
export function ChangelogDialog() {
  // Stan „nowe” znamy dopiero po montażu (localStorage nie istnieje na serwerze);
  // do tego czasu nic nie oznaczamy, żeby nie było niezgodności hydracji.
  const [unseen, setUnseen] = React.useState(0);
  const [highlight, setHighlight] = React.useState(0);
  const groups = React.useMemo(() => groupByDate(CHANGELOG), []);

  React.useEffect(() => {
    setUnseen(unseenCount(CHANGELOG, readSeen()));
  }, []);

  const handleOpenChange = (open: boolean) => {
    if (!open || CHANGELOG.length === 0) return;
    // Pieczątki „nowe” zostają do zamknięcia okna; kropka gaśnie od razu.
    setHighlight(unseen);
    setUnseen(0);
    writeSeen(CHANGELOG[0].id);
  };

  return (
    <Dialog onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={unseen > 0 ? `Aktualizacje — ${plNewChanges(unseen)}` : "Aktualizacje"}
          title="Aktualizacje — co nowego w aplikacji"
          className="gap-1.5 px-2 sm:px-2.5"
        >
          <Sparkles />
          {/* Na telefonie sam napis zjadałby nazwę bieżącej zakładki w nagłówku. */}
          <span className="hidden uppercase tracking-[0.04em] sm:inline">Aktualizacje</span>
          {unseen > 0 && (
            <span
              aria-hidden
              className="num min-w-[18px] rounded-full bg-primary px-1.5 text-center text-[11px] font-semibold leading-[18px] text-primary-foreground"
            >
              {unseen > 9 ? "9+" : unseen}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Co nowego</DialogTitle>
          <DialogDescription>
            Historia zmian w aplikacji, od najnowszych. Po aktualizacji warto przeładować
            stronę (F5).
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-6">
          {groups.map((group) => (
            <section key={group.date} className="space-y-3">
              <h3 className="text-[13px] font-semibold text-muted-foreground">
                {formatChangelogDate(group.date)}
              </h3>
              {group.entries.map((entry) => (
                <article
                  key={entry.id}
                  className="space-y-2 rounded-lg bg-surface-2 p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="whitespace-normal text-left">
                      {entry.area}
                    </Badge>
                    {entry.index < highlight && <Badge>Nowe</Badge>}
                  </div>
                  <h4 className="text-[15px] font-semibold leading-[22px] text-foreground">
                    {entry.title}
                  </h4>
                  <ul className="list-disc space-y-1 pl-5 text-[14px] leading-[22px] text-foreground marker:text-muted-foreground">
                    {entry.items.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                  {entry.note && (
                    <p className="flex gap-2 rounded-md bg-pill-warning-bg p-2.5 text-[13px] leading-5 text-pill-warning-ink shadow-[inset_0_0_0_1px_hsl(var(--pill-warning-edge))]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{entry.note}</span>
                    </p>
                  )}
                </article>
              ))}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
