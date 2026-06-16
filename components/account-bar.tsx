"use client";

import { LogIn, ShieldCheck } from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Pasek wyboru aktywnego konta Allegro — widoczny u góry, gdy integracja
 * Allegro jest skonfigurowana. Pozwala szybko przełączać konto, na którym
 * pracujemy, oraz zalogować kolejne. Cała aplikacja działa na koncie aktywnym.
 */
export function AccountBar() {
  const { allegro, selectAccount } = useSettings();

  // Pokazujemy pasek tylko, gdy integracja Allegro jest skonfigurowana.
  if (!allegro || !allegro.configured) return null;

  const hasAccounts = allegro.accounts.length > 0;

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 py-3">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <ShieldCheck
            className={
              allegro.connected
                ? "h-4 w-4 text-success"
                : "h-4 w-4 text-muted-foreground"
            }
          />
          Konto Allegro
        </span>

        {hasAccounts ? (
          <Select
            value={allegro.activeId ?? undefined}
            onValueChange={(id) => void selectAccount(id)}
          >
            <SelectTrigger className="h-9 w-64">
              <SelectValue placeholder="Wybierz konto" />
            </SelectTrigger>
            <SelectContent>
              {allegro.accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-sm text-muted-foreground">
            brak połączonych kont
          </span>
        )}

        <Button
          asChild
          variant={hasAccounts ? "outline" : "default"}
          size="sm"
          className="ml-auto"
        >
          <a href="/api/allegro/auth">
            <LogIn className="mr-1.5 h-4 w-4" />
            {hasAccounts ? "Zaloguj kolejne konto" : "Zaloguj do Allegro"}
          </a>
        </Button>

        <Badge variant={allegro.env === "production" ? "default" : "secondary"}>
          {allegro.env === "production" ? "PRODUKCJA" : "SANDBOX"}
        </Badge>
      </CardContent>
    </Card>
  );
}
