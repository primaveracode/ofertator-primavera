/**
 * Stan zakładki, który PRZEŻYWA jej odmontowanie — na czas sesji w karcie
 * przeglądarki (do przeładowania strony). Bez sieci, bez localStorage.
 *
 * Po co: `components/main-tabs.tsx` odmontowuje nieaktywne zakładki, więc wyjście
 * z „Duplikatów" kasowało wyniki skanu — przy dużym koncie kilka minut pracy
 * (docs/PERFORMANCE_AUDIT.md, W7). Co gorsza, rozpoczęty skan i tak biegł dalej
 * w tle, ale jego wyniki trafiały do stanu, którego już nie było.
 *
 * `useSessionState(key, initial)` ma API jak `React.useState`, ale wartość leży
 * w module, nie w komponencie: zapis działa także wtedy, gdy komponent jest
 * odmontowany (skan dokończony w tle), a ponowne zamontowanie widzi najnowszą
 * wartość. Odczyt przez `useSyncExternalStore`, więc render jest spójny.
 *
 * ⚠️ Aktualizacja funkcyjna (`set(prev => …)`) liczy się OD RAZU na bieżącej
 * wartości z magazynu (nie w kolejce Reacta) — dla zwykłych setterów zachowanie
 * jest takie samo, bo i tak bazują na najnowszym stanie.
 */
import * as React from "react";

const values = new Map<string, unknown>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const l of Array.from(listeners)) l();
}

function ensure<T>(key: string, initial: T | (() => T)): void {
  if (!values.has(key)) {
    values.set(key, typeof initial === "function" ? (initial as () => T)() : initial);
  }
}

export function useSessionState<T>(
  key: string,
  initial: T | (() => T),
): [T, React.Dispatch<React.SetStateAction<T>>] {
  ensure(key, initial);
  const value = React.useSyncExternalStore(
    subscribe,
    () => values.get(key) as T,
    () => values.get(key) as T,
  );
  const set = React.useCallback<React.Dispatch<React.SetStateAction<T>>>(
    (action) => {
      const prev = values.get(key) as T;
      const next =
        typeof action === "function" ? (action as (p: T) => T)(prev) : action;
      if (Object.is(prev, next)) return;
      values.set(key, next);
      emit();
    },
    [key],
  );
  return [value, set];
}

/**
 * Odpowiednik `React.useRef`, którego `current` przeżywa odmontowanie — np.
 * `AbortController` skanu, żeby „Przerwij" działało po powrocie do zakładki.
 */
export function useSessionRef<T>(key: string, initial: T): { current: T } {
  const refKey = `${key}#ref`;
  ensure(refKey, () => ({ current: initial }));
  return values.get(refKey) as { current: T };
}

/** Tylko do testów i diagnostyki: liczba zapamiętanych wartości. */
export function sessionStateSize(): number {
  return values.size;
}
