/**
 * Limit nieudanych prób logowania (pakiet P4a, 21.10).
 *
 * Wcześniej `/api/login` przyjmował dowolnie wiele prób, więc wspólne hasło
 * dało się zgadywać bez ograniczeń. Teraz: 10 nieudanych prób z jednego adresu
 * IP w oknie 15 minut → 429 do końca okna. Udane logowanie czyści licznik.
 *
 * Licznik leży w magazynie (`login-fail.{ip}`), z czasem życia równym oknu
 * (w trybie plikowym TTL nie działa — okno liczymy wtedy z pola `first`).
 * Zapis pod blokadą per IP, żeby równoległe próby nie gubiły zliczeń.
 */
import { deleteKey, readJson, withLock, writeJsonMany } from "@/lib/storage";

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

interface FailRecord {
  count: number;
  /** Początek okna (ms). */
  first: number;
}

const keyFor = (ip: string) => `login-fail.${ip.replace(/[^0-9a-fA-F:.]/g, "_").slice(0, 64) || "nieznany"}`;

/** Adres klienta z nagłówków platformy (Vercel: pierwszy wpis `x-forwarded-for`). */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return headers.get("x-real-ip")?.trim() || "nieznany";
}

function active(rec: FailRecord | null, now: number): FailRecord | null {
  if (!rec || typeof rec.count !== "number" || typeof rec.first !== "number") return null;
  return now - rec.first < LOGIN_WINDOW_SECONDS * 1000 ? rec : null;
}

/** Ile sekund do odblokowania (0 = można próbować). */
export async function loginBlockedFor(ip: string, now: number = Date.now()): Promise<number> {
  const rec = active(await readJson<FailRecord>(keyFor(ip)), now);
  if (!rec || rec.count < LOGIN_MAX_FAILURES) return 0;
  return Math.max(1, Math.ceil((rec.first + LOGIN_WINDOW_SECONDS * 1000 - now) / 1000));
}

/** Zapisuje nieudaną próbę; zwraca liczbę prób w bieżącym oknie. */
export async function recordLoginFailure(ip: string, now: number = Date.now()): Promise<number> {
  const key = keyFor(ip);
  return withLock(key, async () => {
    const rec = active(await readJson<FailRecord>(key), now) ?? { count: 0, first: now };
    const next: FailRecord = { count: rec.count + 1, first: rec.first };
    const remaining = Math.max(1, Math.ceil((next.first + LOGIN_WINDOW_SECONDS * 1000 - now) / 1000));
    await writeJsonMany([{ key, value: next }], remaining);
    return next.count;
  });
}

/**
 * Jedna próba logowania: sprawdzenie blokady i zliczenie próby W JEDNEJ sekcji
 * krytycznej (audyt 10.11, M13). Wcześniej blokadę czytało się przed zliczeniem,
 * więc równoległe żądania mijały limit — każde widziało licznik sprzed pozostałych.
 * Próbę liczymy z góry; udane logowanie i tak zeruje licznik (`clearLoginFailures`).
 */
export async function registerLoginAttempt(
  ip: string,
  now: number = Date.now(),
): Promise<{ blockedFor: number; count: number }> {
  const key = keyFor(ip);
  return withLock(key, async () => {
    const rec = active(await readJson<FailRecord>(key), now) ?? { count: 0, first: now };
    const remaining = Math.max(1, Math.ceil((rec.first + LOGIN_WINDOW_SECONDS * 1000 - now) / 1000));
    if (rec.count >= LOGIN_MAX_FAILURES) return { blockedFor: remaining, count: rec.count };
    const next: FailRecord = { count: rec.count + 1, first: rec.first };
    await writeJsonMany([{ key, value: next }], remaining);
    return { blockedFor: 0, count: next.count };
  });
}

/** Udane logowanie: licznik do zera. */
export async function clearLoginFailures(ip: string): Promise<void> {
  await deleteKey(keyFor(ip));
}
