/**
 * Przechowywanie kont Allegro PO STRONIE SERWERA (.data/allegro-accounts.json).
 *
 * Obsługuje WIELE kont jednocześnie — każde z własnym kompletem tokenów.
 * Jedno konto jest "aktywne" i to na nim działa aplikacja. Aktywne konto musi
 * pasować do bieżącego środowiska (production/sandbox).
 *
 * Implementacja plikowa — wystarczająca dla lokalnego narzędzia. Na produkcji
 * zastąp bezpiecznym magazynem sekretów (interfejs pozostaje ten sam).
 */
import { readJson, withLock, writeJson } from "@/lib/storage";

export interface AllegroAccount {
  id: string; // stabilny identyfikator (z tokenu JWT) — klucz konta
  label: string; // nazwa wyświetlana (edytowalna)
  env: string; // środowisko, dla którego ważne są tokeny
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms — kiedy wygasa access token
}

export interface AccountTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface AccountsStore {
  accounts: AllegroAccount[];
  activeId: string | null;
}

const STORE_KEY = "allegro-accounts";

async function readStore(): Promise<AccountsStore> {
  const data = await readJson<AccountsStore>(STORE_KEY);
  if (!data || !Array.isArray(data.accounts)) {
    return { accounts: [], activeId: null };
  }
  return { accounts: data.accounts, activeId: data.activeId ?? null };
}

async function writeStore(store: AccountsStore): Promise<void> {
  await writeJson(STORE_KEY, store);
}

/** Dodaje lub aktualizuje konto i ustawia je jako aktywne. */
export async function upsertAccount(account: AllegroAccount): Promise<void> {
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    const idx = store.accounts.findIndex(
      (a) => a.id === account.id && a.env === account.env,
    );
    if (idx >= 0) store.accounts[idx] = account;
    else store.accounts.push(account);
    store.activeId = account.id; // świeżo zalogowane konto staje się aktywne
    await writeStore(store);
  });
}

export async function updateAccountTokens(
  id: string,
  env: string,
  tokens: AccountTokens,
): Promise<void> {
  // Blokada serializuje odczyt-modyfikację-zapis: bez niej równoległy zapis
  // innego konta nadpisałby świeżo zrotowany refresh token tego konta starą
  // (już unieważnioną przez Allegro) wartością → invalid_grant przy następnym
  // użyciu.
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    const acc = store.accounts.find((a) => a.id === id && a.env === env);
    if (acc) {
      acc.accessToken = tokens.accessToken;
      acc.refreshToken = tokens.refreshToken;
      acc.expiresAt = tokens.expiresAt;
      await writeStore(store);
    }
  });
}

/** Zwraca aktywne konto dla danego środowiska (lub pierwsze pasujące). */
export async function getActiveAccount(
  env: string,
): Promise<AllegroAccount | null> {
  const store = await readStore();
  let acc =
    store.accounts.find((a) => a.id === store.activeId && a.env === env) ?? null;
  if (!acc) acc = store.accounts.find((a) => a.env === env) ?? null;
  return acc;
}

/** Zwraca konkretne konto po id (w danym środowisku) — do operacji między kontami. */
export async function getAccountById(
  id: string,
  env: string,
): Promise<AllegroAccount | null> {
  const store = await readStore();
  return store.accounts.find((a) => a.id === id && a.env === env) ?? null;
}

export interface AccountInfo {
  id: string;
  label: string;
  active: boolean;
}

/** Lista kont dla danego środowiska (bez tokenów). */
export async function listAccounts(env: string): Promise<AccountInfo[]> {
  const store = await readStore();
  const active = await getActiveAccount(env);
  return store.accounts
    .filter((a) => a.env === env)
    .map((a) => ({ id: a.id, label: a.label, active: active?.id === a.id }));
}

export async function setActiveAccount(id: string): Promise<void> {
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    if (store.accounts.some((a) => a.id === id)) {
      store.activeId = id;
      await writeStore(store);
    }
  });
}

export async function removeAccount(id: string): Promise<void> {
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    store.accounts = store.accounts.filter((a) => a.id !== id);
    if (store.activeId === id) store.activeId = store.accounts[0]?.id ?? null;
    await writeStore(store);
  });
}

export async function renameAccount(id: string, label: string): Promise<void> {
  await withLock(STORE_KEY, async () => {
    const store = await readStore();
    const acc = store.accounts.find((a) => a.id === id);
    if (acc) {
      acc.label = label;
      await writeStore(store);
    }
  });
}

export async function clearAllAccounts(): Promise<void> {
  await writeStore({ accounts: [], activeId: null });
}
