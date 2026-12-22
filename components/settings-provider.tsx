"use client";

import * as React from "react";
import { toast } from "sonner";

import { DEFAULT_MODEL_ID, STATIC_MODELS } from "@/config/models";
import type {
  AllegroStatusResponse,
  AnthropicKeyStatus,
  ModelOption,
} from "@/types";

interface SettingsContextValue {
  // model + lista modeli
  models: ModelOption[];
  model: string;
  setModel: (id: string) => void;
  // klucz Anthropic
  anthropic: AnthropicKeyStatus | null;
  refreshAnthropic: () => Promise<void>;
  saveAnthropicKey: (key: string) => Promise<boolean>;
  clearAnthropicKey: () => Promise<void>;
  // konta Allegro
  allegro: AllegroStatusResponse | null;
  refreshAllegro: () => Promise<void>;
  /** Operacje na kontach zwracają `true`, gdy serwer je przyjął (błąd pokazują same). */
  selectAccount: (id: string) => Promise<boolean>;
  removeAccount: (id: string) => Promise<boolean>;
  renameAccount: (id: string, label: string) => Promise<boolean>;
  // dostęp / sesja
  authEnabled: boolean;
  /** `"all"` — wylogowuje wszystkie urządzenia (unieważnia każdą sesję, także tę). */
  logout: (scope?: "all") => Promise<void>;
}

const SettingsContext = React.createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const ctx = React.useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettings musi być użyte wewnątrz <SettingsProvider>.");
  }
  return ctx;
}

const LS_MODEL = "op_model";

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [models, setModels] = React.useState<ModelOption[]>(STATIC_MODELS);
  const [model, setModelState] = React.useState(DEFAULT_MODEL_ID);
  const [anthropic, setAnthropic] = React.useState<AnthropicKeyStatus | null>(
    null,
  );
  const [allegro, setAllegro] = React.useState<AllegroStatusResponse | null>(
    null,
  );
  const [authEnabled, setAuthEnabled] = React.useState(false);
  const hydrated = React.useRef(false);

  const setModel = React.useCallback((id: string) => {
    setModelState(id);
    if (hydrated.current) localStorage.setItem(LS_MODEL, id);
  }, []);

  const loadModels = React.useCallback(async () => {
    try {
      const res = await fetch("/api/models");
      const data = (await res.json()) as { models: ModelOption[] };
      if (Array.isArray(data.models) && data.models.length > 0) {
        setModels(data.models);
      }
    } catch {
      // zostaje lista statyczna
    }
  }, []);

  const refreshAnthropic = React.useCallback(async () => {
    try {
      const res = await fetch("/api/settings/anthropic-key");
      if (!res.ok) throw new Error("status_unavailable");
      setAnthropic((await res.json()) as AnthropicKeyStatus);
    } catch {
      // Awaria odczytu nie może udawać „brak klucza”, gdy stan był już znany.
      setAnthropic((prev) => ({ ...(prev ?? { configured: false, source: "none" as const }), budget: null }));
    }
  }, []);

  const refreshAllegro = React.useCallback(async () => {
    try {
      const res = await fetch("/api/allegro/status");
      setAllegro((await res.json()) as AllegroStatusResponse);
    } catch {
      setAllegro({
        configured: false,
        connected: false,
        env: "sandbox",
        accounts: [],
        activeId: null,
      });
    }
  }, []);

  const refreshAuth = React.useCallback(async () => {
    try {
      const res = await fetch("/api/auth/status");
      const data = (await res.json()) as { enabled?: boolean };
      setAuthEnabled(Boolean(data.enabled));
    } catch {
      setAuthEnabled(false);
    }
  }, []);

  const logout = React.useCallback(async (scope?: "all") => {
    let failed = false;
    try {
      const res = await fetch("/api/logout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(scope === "all" ? { scope: "all" } : {}),
      });
      // 401 = sesja już nieważna (np. „wyloguj wszystkie” z innego urządzenia) — to też wylogowanie.
      failed = !res.ok && res.status !== 401;
    } catch {
      failed = true;
    }
    // Ciasteczko i tak znika, ale brak unieważnienia trzeba powiedzieć wprost — nie udajemy sukcesu.
    if (failed) {
      window.alert(
        scope === "all"
          ? "Nie udało się potwierdzić wylogowania wszystkich urządzeń. Zaloguj się ponownie i spróbuj jeszcze raz."
          : "Nie udało się potwierdzić unieważnienia sesji na serwerze (ta przeglądarka jest wylogowana).",
      );
    }
    window.location.href = "/login";
  }, []);

  const saveAnthropicKey = React.useCallback(
    async (key: string): Promise<boolean> => {
      try {
        const res = await fetch("/api/settings/anthropic-key", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ apiKey: key }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data?.error || "Nie udało się zapisać klucza.");
          return false;
        }
        setAnthropic(data as AnthropicKeyStatus);
        toast.success("Zapisano klucz API.");
        void loadModels(); // teraz można pobrać modele dynamicznie
        return true;
      } catch {
        toast.error("Błąd zapisu klucza API.");
        return false;
      }
    },
    [loadModels],
  );

  const clearAnthropicKey = React.useCallback(async () => {
    try {
      const res = await fetch("/api/settings/anthropic-key", {
        method: "DELETE",
      });
      const data = await res.json().catch(() => null);
      // Bez tego odmowa serwera wyglądała jak sukces („Usunięto”) i psuła stan klucza (audyt 10.11, L24).
      if (!res.ok || !data) {
        toast.error((data as { error?: string } | null)?.error || "Nie udało się usunąć klucza.");
        return;
      }
      setAnthropic(data as AnthropicKeyStatus);
      toast.success("Usunięto zapisany klucz.");
    } catch {
      toast.error("Błąd usuwania klucza.");
    }
  }, []);

  const accountAction = React.useCallback(
    async (action: "select" | "remove" | "rename", id: string, label?: string): Promise<boolean> => {
      // Wynik mówi wywołującemu, czy operacja się udała (audyt 10.11, L28) —
      // np. „Sprzątaj” w 06 nie startuje skanu po nieudanym przełączeniu konta.
      try {
        const res = await fetch("/api/allegro/accounts", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, id, label }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data?.error || "Błąd operacji na koncie.");
          return false;
        }
        setAllegro(data as AllegroStatusResponse);
        return true;
      } catch {
        toast.error("Błąd operacji na koncie.");
        return false;
      }
    },
    [],
  );

  const selectAccount = React.useCallback(
    (id: string) => accountAction("select", id),
    [accountAction],
  );
  const removeAccount = React.useCallback(
    (id: string) => accountAction("remove", id),
    [accountAction],
  );
  const renameAccount = React.useCallback(
    (id: string, label: string) => accountAction("rename", id, label),
    [accountAction],
  );

  React.useEffect(() => {
    const savedModel = localStorage.getItem(LS_MODEL);
    if (savedModel) setModelState(savedModel);
    hydrated.current = true;

    void loadModels();
    void refreshAnthropic();
    void refreshAllegro();
    void refreshAuth();

    // obsługa powrotu z autoryzacji Allegro (?allegro=connected|error)
    const params = new URLSearchParams(window.location.search);
    const result = params.get("allegro");
    if (result === "connected") {
      toast.success("Połączono z Allegro.");
      void refreshAllegro();
    } else if (result === "error") {
      toast.error(
        `Błąd połączenia z Allegro: ${params.get("message") || "spróbuj ponownie"}`,
      );
    }
    if (result) {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [loadModels, refreshAnthropic, refreshAllegro, refreshAuth]);

  const value: SettingsContextValue = {
    models,
    model,
    setModel,
    anthropic,
    refreshAnthropic,
    saveAnthropicKey,
    clearAnthropicKey,
    allegro,
    refreshAllegro,
    selectAccount,
    removeAccount,
    renameAccount,
    authEnabled,
    logout,
  };

  return (
    <SettingsContext.Provider value={value}>
      {children}
    </SettingsContext.Provider>
  );
}
