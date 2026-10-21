"use client";

import * as React from "react";
import { KeyRound, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Overline, Rule } from "@/components/ui/section";
import { safeNextPath } from "@/lib/auth";

/**
 * Brama hasła. Logika bez zmian: POST /api/login, obsługa parametru `next`
 * z twardym warunkiem, że musi być ścieżką lokalną (`/…`, ale nie `//…`),
 * komunikat błędu i blokada przycisku na czas żądania.
 *
 * Warstwa wizualna: rozkładówka jak w magazynie — z lewej okładka pracowni
 * ze spisem dziewięciu narzędzi, z prawej sam formularz. Poniżej `lg` zostaje
 * wyłącznie formularz, żeby na telefonie nie przewijać okładki do pola hasła.
 */

const TOOLS = [
  "Optymalizacja tytułów",
  "Kopiowanie ofert",
  "Wyłączanie ofert",
  "Analiza zaśmieconych ofert",
  "Edycja opisów",
  "Duplikaty ofert",
  "Dodatkowe akapity",
  "Poprawa miniatur",
  "Zmiana zdjęć po EAN",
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
    <div className="relative min-h-screen overflow-hidden bg-background">
      <div
        className="mesh pointer-events-none fixed inset-0"
        aria-hidden
      />
      <div
        className="grain pointer-events-none fixed inset-0 z-[1]"
        aria-hidden
      />

      <div className="relative z-[2] grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
        {/* ---------- Okładka pracowni ---------- */}
        <section className="hidden flex-col justify-between border-r border-hairline/50 px-12 py-14 lg:flex xl:px-20">
          <div className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-gradient-to-br from-champagne via-primary to-primary/70 shadow-[inset_0_1px_0_hsl(0_0%_100%/0.35),0_8px_24px_-8px_hsl(var(--primary)/0.7)] ring-1 ring-inset ring-white/20"
            >
              <span className="ordinal text-base font-semibold leading-none text-primary-foreground">
                OP
              </span>
            </span>
            <Overline className="text-[10px]">Pracownia ofert</Overline>
          </div>

          <div className="max-w-[26ch]">
            <h1 className="font-display text-[3.4rem] font-semibold leading-[0.98] tracking-[-0.035em] xl:text-[4rem]">
              Ofertator
              <br />
              <span className="foil">Primavera</span>
            </h1>
            <p className="mt-6 max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
              Dziewięć narzędzi do masowej pracy na ofertach Allegro — tytuły,
              zdjęcia, opisy, publikacja, duplikaty, dodatkowe akapity,
              miniatury i zdjęcia po EAN na wszystkich kontach. Jedno miejsce.
            </p>
          </div>

          <div>
            <Rule className="mb-5 opacity-40" />
            <ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
              {TOOLS.map((tool, i) => (
                <li key={tool} className="flex items-baseline gap-2.5">
                  <span className="ordinal shrink-0 text-[11px] font-semibold text-champagne-ink">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="text-[12.5px] text-muted-foreground">
                    {tool}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ---------- Formularz ---------- */}
        <section className="flex items-center justify-center px-5 py-14 sm:px-10">
          <div className="w-full max-w-[22rem]">
            <div className="mb-8 lg:hidden">
              <span
                aria-hidden
                className="mb-5 flex h-12 w-12 items-center justify-center rounded-[15px] bg-gradient-to-br from-champagne via-primary to-primary/70 shadow-[inset_0_1px_0_hsl(0_0%_100%/0.35),0_8px_24px_-8px_hsl(var(--primary)/0.7)] ring-1 ring-inset ring-white/20"
              >
                <span className="ordinal text-lg font-semibold leading-none text-primary-foreground">
                  OP
                </span>
              </span>
              <h1 className="font-display text-[2rem] font-semibold leading-tight tracking-[-0.03em]">
                Ofertator <span className="foil">Primavera</span>
              </h1>
            </div>

            <Overline className="mb-3">Dostęp</Overline>
            <h2 className="font-display text-[1.6rem] font-semibold leading-tight tracking-[-0.025em]">
              Hasło do pracowni
            </h2>
            <p className="mt-2.5 text-[13px] leading-relaxed text-muted-foreground">
              Narzędzie wewnętrzne. Podaj wspólne hasło dostępu, aby przejść
              dalej.
            </p>

            <form onSubmit={handleSubmit} className="mt-7 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="password">Hasło</Label>
                <div className="relative">
                  <KeyRound
                    aria-hidden
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="password"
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
                    className="h-11 pl-10"
                  />
                </div>
              </div>

              {error && (
                <p
                  id="login-error"
                  role="alert"
                  className="rounded-[10px] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-destructive-ink"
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
          </div>
        </section>
      </div>
    </div>
  );
}
