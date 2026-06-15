"use client";

import { ShieldCheck } from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import { SettingsDialog } from "@/components/settings-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";

export function HeaderActions() {
  const { allegro } = useSettings();

  return (
    <div className="flex items-center gap-1.5">
      {allegro?.connected && allegro.activeLabel && (
        <Badge variant="secondary" className="hidden gap-1 sm:inline-flex">
          <ShieldCheck className="h-3 w-3 text-success" />
          <span className="max-w-[140px] truncate">{allegro.activeLabel}</span>
        </Badge>
      )}
      <SettingsDialog />
      <ThemeToggle />
    </div>
  );
}
