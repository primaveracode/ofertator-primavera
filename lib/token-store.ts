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
import { readJson, usesSharedStore, withLock, writeJson } from "@/lib/storage";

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
  cached = { store, at: Date.now() };
}

/*
 * PAMIĘĆ ODCZYTU (14.10) — tylko przy Upstash.
 *
 * Każde zapytanie do Allegro zaczynało się od odczytu CAŁEJ listy kont z bazy
 * (`getAccountById`), więc skan 60 tys. ofert to setki tysięcy operacji Upstash —
 * to one przebiły darmowy limit 500 tys./mies. Teraz instancja serwera pamięta
 * listę przez READ_CACHE_MS.
 *
 * 🔴 Dlaczego to bezpieczne dla tokenów: z pamięci korzystają WYŁĄCZNIE odczyty.
 * Wszystkie zapisy (`upsertAccount`, `updateAccountTokens`, …) czytają bazę na
 * świeżo pod blokadą, a odświeżanie tokenu (`refreshActiveTokens`) używa
 * `getAccountByIdFresh` — zrotowany refresh token nigdy nie pochodzi z pamięci.
 * Token z pamięci jest używany tylko, gdy do jego wygaśnięcia zostało więcej niż
 * margines odświeżania — a wtedy nikt go jeszcze nie odświeżał.
 */
const READ_CACHE_MS = 30_000;
let cached: { store: AccountsStore; at: number } | null = null;

async function readStoreCached(): Promise<AccountsStore> {
  if (!usesSharedStore()) return readStore();
  if (cached && Date.now() - cached.at < READ_CACHE_MS) return cached.store;
  const store = await readStore();
  cached = { store, at: Date.now() };
  return store;
}

/** Kopia konta — wywołujący nie może przez przypadek zmienić obiektu w pamięci. */
function copyOf(acc: AllegroAccount | undefined | null): AllegroAccount | null {
  return acc ? { ...acc } : null;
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
  const store = await readStoreCached();
  let acc =
    store.accounts.find((a) => a.id === store.activeId && a.env === env) ?? null;
  if (!acc) acc = store.accounts.find((a) => a.env === env) ?? null;
  return copyOf(acc);
}

/** Zwraca konkretne konto po id (w danym środowisku) — do operacji między kontami. */
export async function getAccountById(
  id: string,
  env: string,
): Promise<AllegroAccount | null> {
  const store = await readStoreCached();
  return copyOf(store.accounts.find((a) => a.id === id && a.env === env));
}

/**
 * Konto prosto z bazy, z pominięciem pamięci odczytu. WYŁĄCZNIE dla ścieżki
 * odświeżania tokenu: refresh token jest jednorazowy, a jego nieaktualna kopia
 * dałaby `invalid_grant` aż do ponownego zalogowania konta.
 */
export async function getAccountByIdFresh(
  id: string,
  env: string,
): Promise<AllegroAccount | null> {
  const store = await readStore();
  return copyOf(store.accounts.find((a) => a.id === id && a.env === env));
}

export interface AccountInfo {
  id: string;
  label: string;
  active: boolean;
}

/** Lista kont dla danego środowiska (bez tokenów). */
export async function listAccounts(env: string): Promise<AccountInfo[]> {
  const store = await readStoreCached();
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
