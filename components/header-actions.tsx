"use client";

import { ChangelogDialog } from "@/components/changelog-dialog";
import { SettingsDialog } from "@/components/settings-dialog";
import { ThemeToggle } from "@/components/theme-toggle";

/** Akcje globalne w prawym górnym rogu: aktualizacje, ustawienia, motyw. */
export function HeaderActions() {
  return (
    <div className="flex items-center gap-1">
      <ChangelogDialog />
      <SettingsDialog />
      <ThemeToggle />
    </div>
  );
}
