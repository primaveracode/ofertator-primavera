"use client";

import * as React from "react";
import { KeyRound, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrandMark } from "@/components/app-rail";
import { safeNextPath } from "@/lib/auth";

/**
 * Brama hasła. Logika bez zmian: POST /api/login, obsługa parametru `next`
 * z twardym warunkiem, że musi być ścieżką lokalną (`/…`, ale nie `//…`),
 * komunikat błędu i blokada przycisku na czas żądania.
 *
 * Warstwa wizualna (Ofertator 2.0): ta sama rama co w aplikacji, a na niej
 * biały arkusz — z lewej formularz, z prawej spis narzędzi w tych samych
 * grupach co w nawigacji. Poniżej `md` zostaje sam formularz.
 */

const TOOL_GROUPS = [
  { label: "Treść ofert", tools: ["Optymalizacja tytułów", "Edycja opisów", "Dodatkowe akapity"] },
  { label: "Zdjęcia", tools: ["Analiza zaśmieconych ofert", "Poprawa miniatur", "Zmiana zdjęć po EAN"] },
  { label: "Oferty na kontach", tools: ["Kopiowanie ofert", "Wyłączanie ofert", "Duplikaty ofert", "Oferty z wznawianiem"] },
];

export default function LoginPage() {
  const [password, setPassword] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data?.error || "Nieprawidłowe hasło.");
        setLoading(false);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      // Tylko ścieżka w tej samej witrynie — bez otwartego przekierowania (P4a).
      window.location.href = safeNextPath(params.get("next"), window.location.origin);
    } catch {
      setError("Błąd połączenia. Spróbuj ponownie.");
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <div className="grid w-full max-w-[880px] overflow-hidden rounded-sheet border border-border bg-surface md:grid-cols-[1fr_1fr]">
        {/* ---------- Formularz ---------- */}
        <section className="px-6 py-8 sm:px-10 sm:py-10">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <p className="text-[15px] font-semibold">
              Ofertator <span className="font-normal text-muted-foreground">Primavera</span>
            </p>
          </div>

          <h1 className="mt-10 text-[22px] font-semibold leading-7 tracking-[-0.01em]">
            Zaloguj się
          </h1>
          <p className="mt-1 text-[14px] leading-[22px] text-muted-foreground">
            Narzędzie wewnętrzne sklepu. Podaj wspólne hasło dostępu.
          </p>

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="password">Hasło</Label>
                <div className="relative">
                  <KeyRound
                    aria-hidden
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setError(null);
                      setPassword(e.target.value);
                    }}
                    placeholder="Wpisz hasło"
                    autoFocus
                    autoComplete="current-password"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "login-error" : undefined}
                    className="h-10 pl-9"
                  />
                </div>
              </div>

              {error && (
                <p
                  id="login-error"
                  role="alert"
                  className="rounded-md bg-pill-negative-bg px-3 py-2 text-[13px] text-pill-negative-ink"
                >
                  {error}
                </p>
              )}

              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={loading || !password}
              >
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Zaloguj się
              </Button>
            </form>
        </section>

        {/* ---------- Spis narzędzi ---------- */}
        <section className="hidden bg-surface-2 px-10 py-10 md:block">
          <p className="text-[14px] font-semibold">Dziewięć narzędzi do ofert Allegro</p>
          <p className="mt-1 text-[14px] leading-[22px] text-muted-foreground">
            Masowa praca na ofertach wszystkich kont sklepu, w jednym miejscu.
          </p>
          <div className="mt-8 space-y-6">
            {TOOL_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="text-[12px] font-medium text-muted-foreground">{group.label}</p>
                <ul className="mt-2 space-y-1.5">
                  {group.tools.map((tool) => (
                    <li key={tool} className="text-[14px] leading-5 text-foreground">
                      {tool}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
