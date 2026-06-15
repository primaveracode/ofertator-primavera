"use client";

import * as React from "react";
import { ChevronDown, RotateCcw, SlidersHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface AdvancedSettingsProps {
  systemPrompt: string;
  onChange: (value: string) => void;
  onReset: () => void;
}

export function AdvancedSettings({
  systemPrompt,
  onChange,
  onReset,
}: AdvancedSettingsProps) {
  const [open, setOpen] = React.useState(false);

  return (
    <div className="rounded-lg border bg-muted/30">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
          Ustawienia zaawansowane — system prompt (zasady SEO)
        </span>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="system-prompt">Instrukcja dla modelu</Label>
            <Button variant="ghost" size="sm" onClick={onReset}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              Przywróć domyślny
            </Button>
          </div>
          <Textarea
            id="system-prompt"
            value={systemPrompt}
            onChange={(e) => onChange(e.target.value)}
            rows={14}
            spellCheck={false}
            className="resize-y font-mono text-xs leading-relaxed"
          />
          <p className="text-xs text-muted-foreground">
            Zmiany zapisują się automatycznie w tej przeglądarce. Zasady SEO
            Allegro bywają aktualizowane — możesz tu dostosować instrukcję bez
            zmiany kodu.
          </p>
        </div>
      )}
    </div>
  );
}
