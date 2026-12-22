/**
 * Unieważnione sesje (audyt bezpieczeństwa 08.12.2026, S1).
 *
 * Wcześniej wylogowanie tylko kasowało ciasteczko w przeglądarce — skopiowany token
 * działał dalej do wygaśnięcia, a jedynym ratunkiem była zmiana `APP_PASSWORD`.
 * Teraz jeden mały klucz `auth-sessions` w magazynie trzyma:
 *  - `revoked` — identyfikatory wylogowanych sesji (sprzątane, gdy żaden token sesji nie może już być ważny),
 *  - `revokedBefore` — „Wyloguj wszystkie urządzenia”: tokeny wydane do tej sekundy są nieważne.
 *
 * Bramka czyta go przy każdym żądaniu, więc przy wspólnym magazynie (Upstash) odczyt jest
 * zapamiętany na 30 s na instancję: wylogowanie działa na innych instancjach najpóźniej po 30 s,
 * a koszt to najwyżej jedno polecenie Redis na instancję na 30 s. Zapis na tej samej instancji
 * od razu podmienia pamięć. W trybie plikowym bez pamięci (testy podmieniają pliki).
 *
 * Zabezpieczenie pomocnicze: błąd magazynu przy ODCZYCIE nie blokuje pracy (bramka przepuszcza
 * poprawnie podpisany token i loguje błąd) — przy padniętym magazynie aplikacja i tak nie działa.
 */
import {
  pruneRevocations,
  type RevocationState,
  SESSION_REVOCATION_SECONDS,
  type SessionInfo,
  isSessionRevoked,
} from "@/lib/auth";
import { readJson, usesSharedStore, withLock, writeJson } from "@/lib/storage";

const KEY = "auth-sessions";
const CACHE_MS = 30_000;

let cache: { at: number; state: RevocationState | null } | null = null;

async function readState(): Promise<RevocationState | null> {
  if (usesSharedStore() && cache && Date.now() - cache.at < CACHE_MS) return cache.state;
  const state = await readJson<RevocationState>(KEY);
  if (usesSharedStore()) cache = { at: Date.now(), state };
  return state;
}

async function update(change: (state: RevocationState, nowSec: number) => RevocationState): Promise<void> {
  await withLock(KEY, async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const next = change(pruneRevocations((await readJson<RevocationState>(KEY)) ?? {}, nowSec), nowSec);
    await writeJson(KEY, next);
    if (usesSharedStore()) cache = { at: Date.now(), state: next };
  }, { strict: true });
}

/** Czy sesja jest unieważniona. Błąd magazynu → `false` + wpis w logu (patrz nagłówek). */
export async function sessionRevoked(session: SessionInfo): Promise<boolean> {
  try {
    return isSessionRevoked(session, await readState());
  } catch (err) {
    console.error("[auth] nie udało się odczytać unieważnionych sesji — token przepuszczony", err);
    return false;
  }
}

/** Wylogowanie jednej sesji — wszystkich jej tokenów, także sprzed odnowienia i odnowionych. */
export async function revokeSession(session: SessionInfo): Promise<void> {
  await update((state, nowSec) => ({
    ...state,
    revoked: { ...state.revoked, [session.id]: nowSec + SESSION_REVOCATION_SECONDS },
  }));
}

/** „Wyloguj wszystkie urządzenia” — tokeny wydane do teraz (włącznie) są nieważne. */
export async function revokeAllSessions(): Promise<void> {
  await update((_state, nowSec) => ({ revokedBefore: nowSec, revoked: {} }));
}
