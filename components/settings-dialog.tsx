"use client";

import * as React from "react";
import {
  Check,
  CheckCircle2,
  Circle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  Wallet,
} from "lucide-react";
import type { KeyCheckResult } from "@/lib/anthropic-key-check";

import { AccountMark } from "@/components/account-mark";
import { useSettings } from "@/components/settings-provider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";

export function SettingsDialog() {
  const {
    models,
    model,
    setModel,
    anthropic,
    refreshAnthropic,
    saveAnthropicKey,
    clearAnthropicKey,
    allegro,
    selectAccount,
    removeAccount,
    renameAccount,
    authEnabled,
    logout,
  } = useSettings();

  const [keyInput, setKeyInput] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [savingKey, setSavingKey] = React.useState(false);
  const [checkingKey, setCheckingKey] = React.useState(false);
  const [keyCheck, setKeyCheck] = React.useState<KeyCheckResult | null>(null);

  /** „Sprawdź klucz” — darmowe zapytanie serwera do Anthropic (lib/anthropic-key-check.ts). */
  const handleCheckKey = async () => {
    setCheckingKey(true);
    setKeyCheck(null);
    try {
      const res = await fetch("/api/settings/anthropic-key/verify", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setKeyCheck(body as KeyCheckResult);
    } catch (err) {
      setKeyCheck({
        ok: false,
        status: null,
        source: anthropic?.source ?? "none",
        message: `Nie udało się sprawdzić klucza: ${err instanceof Error ? err.message : String(err)}`,
        models: [],
      });
    } finally {
      setCheckingKey(false);
    }
  };

  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editLabel, setEditLabel] = React.useState("");

  const handleSaveKey = async () => {
    if (!keyInput.trim()) return;
    setSavingKey(true);
    const ok = await saveAnthropicKey(keyInput.trim());
    setSavingKey(false);
    if (ok) {
      setKeyInput("");
      setShowKey(false);
    }
  };

  const startRename = (id: string, label: string) => {
    setEditingId(id);
    setEditLabel(label);
  };
  const commitRename = async () => {
    if (editingId && editLabel.trim()) {
      await renameAccount(editingId, editLabel.trim());
    }
    setEditingId(null);
    setEditLabel("");
  };

  const budget = anthropic?.budget;
  const usd = (amount: number) =>
    `${amount.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) void refreshAnthropic();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Ustawienia">
          <Settings />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ustawienia</DialogTitle>
          <DialogDescription>
            Klucz API, model oraz konta Allegro. Klucz i tokeny są
            przechowywane po stronie serwera.
          </DialogDescription>
        </DialogHeader>

        {/* --- Klucz Anthropic --- */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-muted-foreground" />
            <h3 className="text-[14px] font-semibold">Klucz Anthropic API</h3>
          </div>

          <div className="text-xs">
            {anthropic === null ? (
              <span className="text-muted-foreground">Sprawdzanie…</span>
            ) : anthropic.source === "stored" ? (
              <span className="flex flex-wrap items-center gap-2">
                <Badge variant="success">Klucz zapisany</Badge>
                <code className="text-muted-foreground">{anthropic.masked}</code>
              </span>
            ) : anthropic.source === "env" ? (
              <span className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">Klucz ustawiony na serwerze</Badge>
                <code className="text-muted-foreground">{anthropic.masked}</code>
              </span>
            ) : (
              <Badge variant="warning">Brak klucza — wpisz poniżej</Badge>
            )}
          </div>

          {anthropic?.configured && (
            <div className="space-y-1.5">
              <Button variant="outline" size="sm" onClick={() => void handleCheckKey()} disabled={checkingKey}>
                {checkingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                Sprawdź klucz
              </Button>
              {keyCheck && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    keyCheck.ok ? "border-success/40 bg-success/10 text-success-ink" : "border-destructive/40 bg-destructive/10 text-destructive-ink"
                  }`}
                  role="status"
                >
                  <p>{keyCheck.message}</p>
                  {keyCheck.models.some((m) => m.available !== null) && (
                    <p className="mt-1">
                      {keyCheck.models.map((m) => `${m.label}: ${m.available ? "dostępny" : "niedostępny"}`).join(" · ")}
                    </p>
                  )}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Bez kosztów: serwer pyta Anthropic o listę modeli tym kluczem, którego naprawdę używa. Klucz nie jest pokazywany.
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="api-key" className="sr-only">
              Klucz API
            </Label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input
                  id="api-key"
                  type={showKey ? "text" : "password"}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="sk-ant-..."
                  autoComplete="off"
                  spellCheck={false}
                  className="pr-9 font-mono text-xs"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveKey();
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showKey ? "Ukryj klucz" : "Pokaż klucz"}
                >
                  {showKey ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              <Button onClick={handleSaveKey} disabled={savingKey || !keyInput.trim()}>
                {savingKey ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  "Zapisz"
                )}
              </Button>
            </div>
            {anthropic?.source === "stored" && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={() => void clearAnthropicKey()}
              >
                <Trash2 className="mr-1 h-3.5 w-3.5" />
                Usuń zapisany klucz
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              Klucz wygenerujesz w console.anthropic.com. Zapisany klucz ma
              pierwszeństwo przed tym z pliku .env.local.
            </p>
          </div>
        </section>

        <Separator />

        {/* --- Dzienny limit AI (S-B) --- */}
        <section className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-muted-foreground" />
            <h3 className="text-[14px] font-semibold">Dzienny limit wydatków na AI</h3>
          </div>
          {anthropic === null ? (
            <p className="text-muted-foreground">Sprawdzanie…</p>
          ) : !budget ? (
            <p>Nie udało się odczytać limitu. Płatne zadania AI mogą być chwilowo wstrzymane.</p>
          ) : budget.limit === 0 ? (
            <p>Płatne zadania AI są wstrzymane (limit ustawiony na 0).</p>
          ) : (
            <>
              <p className="tabular-nums">
                Zostało <strong>{usd(budget.available)}</strong> z {usd(budget.limit)} na dziś. Wydano {usd(budget.settled)}
                {budget.held > 0 && <>, zarezerwowano {usd(budget.held)}</>}.
              </p>
              <p className="text-muted-foreground">
                Limit jest wspólny dla całego zespołu i odnawia się o północy. Rezerwacje to zadania w toku
                i wywołania, których kosztu Anthropic nie potwierdził.
              </p>
            </>
          )}
        </section>

        <Separator />

        {/* --- Model --- */}
        <section className="space-y-2">
          <Label htmlFor="settings-model">Model Anthropic</Label>
          <Select value={model} onValueChange={setModel}>
            <SelectTrigger id="settings-model">
              <SelectValue placeholder="Wybierz model" />
            </SelectTrigger>
            <SelectContent>
              {models.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Ten sam wybór działa też w panelu głównym.
          </p>
        </section>

        <Separator />

        {/* --- Konta Allegro --- */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold">Konta Allegro</h3>
            {allegro && (
              <Badge
                variant={allegro.env === "production" ? "default" : "secondary"}
              >
                {allegro.env === "production" ? "Produkcja" : "Sandbox"}
              </Badge>
            )}
          </div>

          {allegro === null ? (
            <p className="text-xs text-muted-foreground">Sprawdzanie…</p>
          ) : !allegro.configured ? (
            <p className="text-xs text-muted-foreground">
              Integracja nieaktywna. Uzupełnij dane aplikacji Allegro w pliku
              <code className="mx-1 rounded bg-surface-2 px-1.5 py-0.5 text-foreground">.env.local</code>
              (szczegóły w README).
            </p>
          ) : (
            <div className="space-y-2">
              {allegro.accounts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Brak zalogowanych kont. Kliknij „Zaloguj do Allegro" poniżej.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {allegro.accounts.map((acc, accIndex) => (
                    <li
                      key={acc.id}
                      className="flex items-center gap-2 rounded-md border px-2 py-1.5"
                    >
                      {editingId === acc.id ? (
                        <>
                          <Input
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            className="h-7 flex-1 text-sm"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void commitRename();
                              if (e.key === "Escape") setEditingId(null);
                            }}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => void commitRename()}
                            aria-label="Zapisz nazwę"
                          >
                            <Check className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => setEditingId(null)}
                            aria-label="Anuluj"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              !acc.active && void selectAccount(acc.id)
                            }
                            className="flex flex-1 items-center gap-2 text-left text-sm"
                            title={
                              acc.active ? "Konto aktywne" : "Ustaw jako aktywne"
                            }
                          >
                            {acc.active ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                            ) : (
                              <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />
                            )}
                            <AccountMark label={acc.label} index={accIndex} size="sm" />
                            <span className="truncate">{acc.label}</span>
                            {acc.active && (
                              <Badge variant="success" className="ml-auto">
                                aktywne
                              </Badge>
                            )}
                          </button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => startRename(acc.id, acc.label)}
                            aria-label="Zmień nazwę"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            onClick={() => void removeAccount(acc.id)}
                            aria-label="Wyloguj / usuń konto"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <Button asChild className="w-full" variant="outline">
                <a href="/api/allegro/auth">
                  <LogIn className="mr-1.5 h-4 w-4" />
                  Zaloguj do Allegro
                </a>
              </Button>
              <p className="text-xs text-muted-foreground">
                Aby dodać <strong>inne</strong> konto, najpierw wyloguj się z
                Allegro w przeglądarce (lub użyj okna prywatnego) — inaczej
                Allegro zaloguje ponownie to samo konto.
              </p>
            </div>
          )}
        </section>

        {authEnabled && (
          <>
            <Separator />
            <Button
              variant="outline"
              className="w-full"
              onClick={() => void logout()}
            >
              <LogOut className="mr-1.5 h-4 w-4" />
              Wyloguj się z aplikacji
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => {
                if (
                  window.confirm(
                    "Wylogować WSZYSTKIE urządzenia (także to)? Każda osoba z zespołu będzie musiała zalogować się ponownie. Użyj po zgubieniu laptopa albo gdy ktoś nie powinien już mieć dostępu (wtedy zmień też hasło).",
                  )
                ) {
                  void logout("all");
                }
              }}
            >
              Wyloguj wszystkie urządzenia
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
