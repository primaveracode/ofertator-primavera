"use client";

import { ShieldCheck } from "lucide-react";

import { ChangelogDialog } from "@/components/changelog-dialog";
import { useSettings } from "@/components/settings-provider";
import { SettingsDialog } from "@/components/settings-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";

export function HeaderActions() {
  const { allegro } = useSettings();

  return (
    <div className="flex items-center gap-1.5">
      {allegro?.connected && allegro.activeLabel && (
        <Badge variant="foil" className="hidden gap-1.5 md:inline-flex">
          <ShieldCheck className="h-3 w-3" />
          <span className="max-w-[150px] truncate normal-case tracking-normal">
            {allegro.activeLabel}
          </span>
        </Badge>
      )}
      <ChangelogDialog />
      <SettingsDialog />
      <ThemeToggle />
    </div>
  );
}
