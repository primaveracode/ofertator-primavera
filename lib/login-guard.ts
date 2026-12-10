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
 *
 * Limit WSPÓLNY (audyt bezpieczeństwa 08.12.2026, S2): limit per IP nie ma sufitu, gdy atak
 * idzie z wielu adresów (botnet, proxy, IPv6). Dlatego wszystkie próby z adresów niezablokowanych
 * liczy też jeden licznik `login-fail-global`: 50 prób w oknie 15 min → 429 dla KAŻDEGO do końca
 * okna. Świadomy koszt: w trakcie ataku nikt nowy się nie zaloguje (otwarte sesje działają dalej).
 * Licznik wspólny nie jest zerowany udanym logowaniem — 50 logowań zespołu w 15 min nie występuje.
 */
import { deleteKey, readJson, withLock, writeJsonMany } from "@/lib/storage";

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_SECONDS = 15 * 60;
/** Wspólny limit prób ze wszystkich adresów w oknie `LOGIN_WINDOW_SECONDS` (S2). */
export const LOGIN_GLOBAL_MAX_ATTEMPTS = 50;
const GLOBAL_KEY = "login-fail-global";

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
): Promise<{ blockedFor: number; count: number; global?: boolean }> {
  const key = keyFor(ip);
  return withLock(key, async () => {
    const rec = active(await readJson<FailRecord>(key), now) ?? { count: 0, first: now };
    const remaining = Math.max(1, Math.ceil((rec.first + LOGIN_WINDOW_SECONDS * 1000 - now) / 1000));
    if (rec.count >= LOGIN_MAX_FAILURES) return { blockedFor: remaining, count: rec.count };
    // Blokada wspólna zagnieżdżona ZAWSZE wewnątrz blokady per IP — stała kolejność, bez zakleszczeń.
    const globalBlockedFor = await registerGlobalAttempt(now);
    if (globalBlockedFor > 0) return { blockedFor: globalBlockedFor, count: rec.count, global: true };
    const next: FailRecord = { count: rec.count + 1, first: rec.first };
    await writeJsonMany([{ key, value: next }], remaining);
    return { blockedFor: 0, count: next.count };
  });
}

/** Wspólny licznik prób (S2); zwraca sekundy do odblokowania (0 = próba zliczona, można sprawdzić hasło). */
async function registerGlobalAttempt(now: number): Promise<number> {
  return withLock(GLOBAL_KEY, async () => {
    const rec = active(await readJson<FailRecord>(GLOBAL_KEY), now) ?? { count: 0, first: now };
    const remaining = Math.max(1, Math.ceil((rec.first + LOGIN_WINDOW_SECONDS * 1000 - now) / 1000));
    if (rec.count >= LOGIN_GLOBAL_MAX_ATTEMPTS) return remaining;
    const next: FailRecord = { count: rec.count + 1, first: rec.first };
    await writeJsonMany([{ key: GLOBAL_KEY, value: next }], remaining);
    if (next.count === LOGIN_GLOBAL_MAX_ATTEMPTS) {
      console.warn(`[login] WSPÓLNA blokada logowania: ${next.count} prób w ${LOGIN_WINDOW_SECONDS / 60} min z różnych adresów — możliwy atak`);
    }
    return 0;
  });
}

/** Udane logowanie: licznik do zera. */
export async function clearLoginFailures(ip: string): Promise<void> {
  await deleteKey(keyFor(ip));
}
