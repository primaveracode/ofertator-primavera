/**
 * Klient Allegro REST API — WYWOŁYWANY WYŁĄCZNIE PO STRONIE SERWERA.
 * OAuth 2.0 Authorization Code Flow + automatyczne odświeżanie tokenu.
 *
 * Środowiska (przełączane zmienną ALLEGRO_ENV):
 *   production → auth: https://allegro.pl          api: https://api.allegro.pl
 *   sandbox    → auth: https://allegro.pl.allegrosandbox.pl
 *                api:  https://api.allegro.pl.allegrosandbox.pl
 */
import { randomUUID } from "node:crypto";

import { runWithConcurrency } from "@/lib/concurrency";
import {
  offerResultsFromTasks,
  readCommandProgress,
  readCommandTasks,
  readTasksTotalCount,
  type OfferTaskRecord,
} from "@/lib/publication-outcome";
import { getImageBackup, saveImageBackup } from "@/lib/image-backup-store";
import {
  planImageRestore,
  sameImageMultiset,
  sameImageOrder,
} from "@/lib/image-restore-plan";
import {
  getStockBackupPicks,
  saveStockBackups,
} from "@/lib/stock-backup-store";
import { withLock } from "@/lib/storage";
import { imageId } from "@/lib/ean-index";
import { splitCatalogLocked } from "@/lib/catalog-locked-images";
import { verifyGallery } from "@/lib/ean-photo-publish";
import {
  getAccountById,
  getAccountByIdFresh,
  getActiveAccount,
  listAccounts,
  updateAccountTokens,
  upsertAccount,
  type AllegroAccount,
} from "@/lib/token-store";
import type {
  AccountSettingOption,
  AllegroStatusResponse,
  CopyOfferFields,
  CopyOfferResultItem,
  CopyOverrides,
  CopyResolvedSettings,
  CopyTargetSettings,
  ListOffersResponse,
  OfferImagesInfo,
  OfferListItem,
  PublicationAction,
  PublicationErrorItem,
  PublicationRequestAction,
  PublicationResult,
  ResolvedSetting,
  RestoreImagesResult,
  StockBackupEntry,
} from "@/types";

const ALLEGRO_MEDIA_TYPE = "application/vnd.allegro.public.v1+json";
/**
 * Odśwież token 6 minut przed wygaśnięciem (audyt 10.11, L5). Trasy pobierają token RAZ
 * i pracują nim do 265 s (+ czekanie na polecenia) — przy marginesie 60 s token potrafił
 * wygasnąć w połowie paczki. Token żyje 12 h, więc wcześniejsze odświeżenie nic nie kosztuje.
 */
const EXPIRY_MARGIN_MS = 6 * 60_000;
/**
 * Limit czasu POST-a odświeżającego token (audyt 10.11, M7). Celowo hojny: refresh token jest
 * jednorazowy, więc porzucenie WOLNEJ, ale udanej odpowiedzi gubi nową parę tokenów. Blokada
 * odświeżania żyje dłużej niż ten limit — drugie żądanie nie użyje tego samego refresh tokenu.
 */
const TOKEN_REFRESH_TIMEOUT_MS = 20_000;
// Zapas ponad limit POST-a: po odpowiedzi Allegro idzie jeszcze zapis tokenów pod blokadą magazynu kont (do 8 s czekania).
const TOKEN_REFRESH_LOCK_TTL_MS = 45_000;
const TOKEN_REFRESH_LOCK_WAIT_MS = 12_000;
/**
 * Domyślny limit czasu JEDNEJ próby żądania do Allegro (audyt 10.11, M8). Bez limitu zawieszone
 * połączenie trzymało funkcję do `maxDuration` i raport całej paczki ginął.
 */
const DEFAULT_ALLEGRO_TIMEOUT_MS = 30_000;
/** Wgranie pliku zdjęcia trwa dłużej niż zwykłe zapytanie; 50 s mieści się pod `maxDuration = 60` trasy wgrywania. */
const UPLOAD_TIMEOUT_MS = 50_000;

export class AllegroError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 500, code = "allegro_error") {
    super(message);
    this.name = "AllegroError";
    this.status = status;
    this.code = code;
  }
}

export type AllegroEnv = "production" | "sandbox";

export interface AllegroConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  env: AllegroEnv;
  authBase: string;
  apiBase: string;
  /**
   * OSOBNA domena do wysyłania plików. Dokumentacja `POST /sale/images` mówi
   * wprost: „Remember to use dedicated domain for upload" —
   * upload.allegro.pl (produkcja) / upload.allegro.pl.allegrosandbox.pl (sandbox).
   */
  uploadBase: string;
}

export function getAllegroEnv(): AllegroEnv {
  return process.env.ALLEGRO_ENV === "production" ? "production" : "sandbox";
}

export function isAllegroConfigured(): boolean {
  return Boolean(
    process.env.ALLEGRO_CLIENT_ID &&
      process.env.ALLEGRO_CLIENT_SECRET &&
      process.env.ALLEGRO_REDIRECT_URI,
  );
}

/**
 * Adres atrapy API Allegro do testów (tylko sandbox). Musi być adresem lokalnym —
 * inaczej literówka w konfiguracji wysłałaby prawdziwe tokeny pod obcy adres.
 */
let warnedApiOverride: string | null = null;

function resolveSandboxApiOverride(): string | null {
  const raw = String(process.env.ALLEGRO_API_BASE_OVERRIDE ?? "").trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    console.warn("[allegro] ALLEGRO_API_BASE_OVERRIDE nie jest poprawnym adresem — pomijam.");
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!isLocal) {
    console.warn(
      `[allegro] ALLEGRO_API_BASE_OVERRIDE wskazuje na ${host}, a dozwolony jest wyłącznie adres lokalny — pomijam.`,
    );
    return null;
  }
  if (warnedApiOverride !== parsed.origin) {
    warnedApiOverride = parsed.origin;
    console.warn(`[allegro] UWAGA: API Allegro podstawione atrapą pod ${parsed.origin}.`);
  }
  return parsed.origin;
}

export function getAllegroConfig(): AllegroConfig {
  const clientId = process.env.ALLEGRO_CLIENT_ID;
  const clientSecret = process.env.ALLEGRO_CLIENT_SECRET;
  const redirectUri = process.env.ALLEGRO_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    throw new AllegroError(
      "Integracja Allegro nie jest skonfigurowana. Uzupełnij ALLEGRO_CLIENT_ID, ALLEGRO_CLIENT_SECRET i ALLEGRO_REDIRECT_URI w .env.local.",
      500,
      "not_configured",
    );
  }
  const env = getAllegroEnv();
  const authBase =
    env === "production"
      ? "https://allegro.pl"
      : "https://allegro.pl.allegrosandbox.pl";
  const apiBase =
    env === "production"
      ? "https://api.allegro.pl"
      : // 🔴 PODMIANA ADRESU API — WYŁĄCZNIE POZA PRODUKCJĄ.
        //
        // Bez tego ścieżki ZAPISUJĄCE (zakończenie oferty, zmiana stanu) nie dały
        // się przetestować w ogóle: adres był zaszyty na stałe, więc jedyną drogą
        // sprawdzenia „czy raport mówi prawdę" był przebieg na żywym koncie.
        // Dokładnie ta luka pozwoliła fałszywemu sukcesowi dojechać na produkcję.
        //
        // Warunek `env !== "production"` jest zamierzoną barierą fizyczną: nawet
        // gdyby zmienna wyciekła do ustawień produkcyjnych, ruch produkcyjny NIE
        // MA JAK zostać przekierowany — produkcja nigdy nie wchodzi w tę gałąź.
        resolveSandboxApiOverride() ??
        "https://api.allegro.pl.allegrosandbox.pl";
  const uploadBase =
    env === "production"
      ? "https://upload.allegro.pl"
      : // Ta sama atrapa co dla API (tylko sandbox + adres lokalny) — bez tego
        // wgrywania plików nie da się sprawdzić na atrapie (etap 4 zakładki 09).
        resolveSandboxApiOverride() ?? "https://upload.allegro.pl.allegrosandbox.pl";
  return {
    clientId,
    clientSecret,
    redirectUri,
    env,
    authBase,
    apiBase,
    uploadBase,
  };
}

function basicAuthHeader(cfg: AllegroConfig): string {
  return "Basic " + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
}

// ---- OAuth ------------------------------------------------------------------

/**
 * URL ekranu zgody Allegro. Uprawnienia (scope: odczyt/zapis ofert)
 * konfiguruje się w panelu Allegro Developer dla danej aplikacji,
 * dlatego nie przekazujemy parametru scope w tym żądaniu.
 */
export function buildAuthorizeUrl(state: string): string {
  const cfg = getAllegroConfig();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    state,
    // Wymuś ekran potwierdzenia/wyboru konta, by można było podpiąć różne konta
    // (bez tego Allegro po cichu autoryzuje aktualnie zalogowane konto).
    prompt: "confirm",
  });
  return `${cfg.authBase}/auth/oauth/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
}

function tokenExpiry(data: TokenResponse): number {
  return Date.now() + (data.expires_in ?? 0) * 1000;
}

/** Dekoduje payload tokenu JWT (bez weryfikacji podpisu — tylko do odczytu). */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = Buffer.from(
      part.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Wyznacza stabilny identyfikator i nazwę konta z tokenu dostępu Allegro.
 *
 * Pakiet P4b: identyfikator WYŁĄCZNIE z `sub` / `user_name` (stałe dla konta).
 * Wcześniej awaryjnie brany był `jti` (inny przy każdym tokenie) albo liczba
 * losowa — każde ponowne zalogowanie tego samego konta tworzyło wtedy NOWE konto
 * w magazynie (duplikat ze starym, martwym tokenem). Lepiej odmówić zapisu.
 */
function identifyAccount(accessToken: string): { id: string; label: string } {
  const p = decodeJwtPayload(accessToken) ?? {};
  const raw = p.sub || p.user_name;
  if (!raw) {
    throw new AllegroError(
      "Allegro zwróciło token bez identyfikatora konta (sub / user_name) — nie zapisano konta, żeby nie powstał duplikat. Spróbuj zalogować się ponownie.",
      502,
      "account_id_missing",
    );
  }
  const id = String(raw);
  const loginLike =
    typeof p.login === "string"
      ? p.login
      : typeof p.preferred_username === "string"
        ? p.preferred_username
        : null;
  const label = loginLike || `Konto ${id.slice(-6)}`;
  return { id, label };
}

/**
 * Pobiera czytelną nazwę konta (login lub nazwa firmy) z GET /me.
 * Wymaga uprawnienia allegro:api:profile:read — bez niego Allegro zwraca 403,
 * wtedy zwracamy null i zostaje etykieta domyślna (numeryczna).
 */
async function fetchAccountName(
  accessToken: string,
  apiBase: string,
): Promise<string | null> {
  try {
    const res = await fetch(`${apiBase}/me`, {
      cache: "no-store", // patrz komentarz przy `allegroFetchByToken`
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: ALLEGRO_MEDIA_TYPE,
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const login = typeof data?.login === "string" ? data.login.trim() : "";
    const company =
      typeof data?.company?.name === "string" ? data.company.name.trim() : "";
    return login || company || null;
  } catch {
    return null;
  }
}

/** Wymienia kod autoryzacji na tokeny i zapisuje je jako nowe (aktywne) konto. */
export async function exchangeCodeForTokens(code: string): Promise<void> {
  const cfg = getAllegroConfig();
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
  });
  const res = await fetch(`${cfg.authBase}/auth/oauth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: basicAuthHeader(cfg),
    },
    body: params.toString(),
  });
  if (!res.ok) {
    const detail = await safeError(res);
    throw new AllegroError(
      `Nie udało się wymienić kodu autoryzacji na token: ${detail}`,
      res.status,
      "token_exchange_failed",
    );
  }
  const data = (await res.json()) as TokenResponse;
  const { id, label } = identifyAccount(data.access_token);
  // Spróbuj pobrać czytelną nazwę konta (login / nazwa firmy) — best-effort.
  const fetchedName = await fetchAccountName(data.access_token, cfg.apiBase);
  const account: AllegroAccount = {
    id,
    label: fetchedName || label,
    env: cfg.env,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: tokenExpiry(data),
  };
  await upsertAccount(account);
}

/**
 * Odświeża tokeny konta. Cała operacja (ponowne sprawdzenie ważności → wymiana
 * w Allegro → zapis) biegnie pod blokadą per-konto, więc:
 *  - dwa równoległe żądania nie użyją dwukrotnie tego samego (rotowanego)
 *    refresh tokenu — drugie zobaczy już odświeżony token i nie zawoła Allegro,
 *  - świeżo zrotowany refresh token nie zostanie zgubiony przez wyścig zapisu.
 * Refresh token Allegro jest jednorazowy (rotacja), więc jego utrata =
 * invalid_grant aż do ponownego zalogowania konta.
 */
async function refreshActiveTokens(
  account: AllegroAccount,
  opts: {
    /**
     * Token, który Allegro właśnie odrzuciło (401). Mimo „ważnej" daty trzeba go wymienić —
     * bez tego odświeżenie nic nie robiło i 401 wracało aż do wygaśnięcia tokenu (audyt L4).
     */
    rejectedToken?: string;
  } = {},
): Promise<string> {
  const cfg = getAllegroConfig();
  const usable = (a: AllegroAccount) =>
    Date.now() < a.expiresAt - EXPIRY_MARGIN_MS && a.accessToken !== opts.rejectedToken;
  const work = async () => {
    // Double-check: równoległe żądanie mogło odświeżyć token, gdy czekaliśmy
    // na blokadę. Użyj najświeższego stanu z magazynu.
    // Z BAZY, nie z pamięci odczytu — refresh token jest jednorazowy (token-store.ts).
    const fresh = (await getAccountByIdFresh(account.id, cfg.env)) ?? account;
    if (usable(fresh)) {
      return fresh.accessToken;
    }

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: fresh.refreshToken,
      redirect_uri: cfg.redirectUri,
    });
    let res: Response;
    try {
      res = await fetch(`${cfg.authBase}/auth/oauth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: basicAuthHeader(cfg),
        },
        body: params.toString(),
        signal: AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS),
      });
    } catch (err) {
      console.error("[allegro] odświeżanie tokenu bez odpowiedzi", {
        accountId: fresh.id,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AllegroError(
        `Allegro nie odpowiedziało na odświeżenie sesji konta „${fresh.label}" — spróbuj ponownie za chwilę. Jeśli błąd wraca, zaloguj to konto ponownie.`,
        504,
        "refresh_timeout",
      );
    }
    if (!res.ok) {
      const detail = await safeError(res);
      throw new AllegroError(
        `Sesja Allegro konta „${fresh.label}" wygasła i nie udało się jej odświeżyć (${detail}). Zaloguj to konto ponownie.`,
        401,
        "refresh_failed",
      );
    }
    const data = (await res.json()) as TokenResponse;
    // Zabezpieczenie: nie nadpisuj ważnego refresh tokenu pustą wartością,
    // gdyby Allegro nie zwróciło kompletu pól.
    if (!data.access_token || !data.refresh_token) {
      throw new AllegroError(
        `Allegro nie zwróciło kompletu tokenów przy odświeżaniu konta „${fresh.label}". Zaloguj to konto ponownie.`,
        401,
        "refresh_failed",
      );
    }
    await updateAccountTokens(fresh.id, cfg.env, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: tokenExpiry(data),
    });
    return data.access_token;
  };
  try {
    // `strict`: po przekroczeniu czasu czekania NIE odświeżamy bez blokady — dwa żądania
    // z tym samym (jednorazowym) refresh tokenem kończyły się `invalid_grant` (audyt M7).
    return await withLock(`allegro-refresh:${cfg.env}:${account.id}`, work, {
      strict: true,
      ttlMs: TOKEN_REFRESH_LOCK_TTL_MS,
      waitMs: TOKEN_REFRESH_LOCK_WAIT_MS,
    });
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "lock_timeout") throw err;
    // Inne żądanie nadal odświeża ten token. Może właśnie skończyło — wtedy bierzemy jego wynik.
    const fresh = await getAccountByIdFresh(account.id, cfg.env);
    if (fresh && usable(fresh)) return fresh.accessToken;
    throw new AllegroError(
      `Sesja Allegro konta „${account.label}" jest właśnie odświeżana przez inne żądanie — spróbuj ponownie za chwilę.`,
      503,
      "refresh_busy",
    );
  }
}

/** Zwraca ważny access token aktywnego konta, odświeżając go w razie potrzeby. */
export async function getValidAccessToken(): Promise<string> {
  const cfg = getAllegroConfig();
  const account = await getActiveAccount(cfg.env);
  if (!account) {
    throw new AllegroError(
      "Nie połączono z Allegro. Zaloguj konto w Ustawieniach, aby zapisywać zmiany.",
      401,
      "not_connected",
    );
  }
  if (Date.now() >= account.expiresAt - EXPIRY_MARGIN_MS) {
    return refreshActiveTokens(account);
  }
  return account.accessToken;
}

export async function getConnectionStatus(): Promise<AllegroStatusResponse> {
  const env = getAllegroEnv();
  if (!isAllegroConfigured()) {
    return { configured: false, connected: false, env, accounts: [], activeId: null };
  }
  const accounts = await listAccounts(env);
  const active = accounts.find((a) => a.active) ?? null;
  return {
    configured: true,
    connected: Boolean(active),
    env,
    accounts,
    activeId: active?.id ?? null,
    activeLabel: active?.label,
  };
}

// ---- REST -------------------------------------------------------------------

/** Ile razy `allegroFetch` ponawia żądanie po 429 (limit zapytań Allegro). */
const MAX_ACTIVE_ACCOUNT_429_RETRIES = 3;

async function allegroFetch(
  pathOrUrl: string,
  init: RequestInit = {},
  attemptRefresh = true,
  retries429 = MAX_ACTIVE_ACCOUNT_429_RETRIES,
  /** Konkretne konto; bez niego — konto aktywne w chwili zapytania. */
  accountId?: string,
): Promise<Response> {
  const cfg = getAllegroConfig();
  const pinned = accountId ? await getAccountById(accountId, cfg.env) : null;
  if (accountId && !pinned) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = pinned ? await getValidTokenForAccount(pinned) : await getValidAccessToken();
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${cfg.apiBase}${pathOrUrl}`;

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", ALLEGRO_MEDIA_TYPE);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", ALLEGRO_MEDIA_TYPE);
  }

  // 🔴 `no-store` jako wartość domyślna: Next.js 14 zapamiętuje `fetch` wykonany
  // w trasach GET w swoim Data Cache (wpis z `revalidate` = rok, klucz z tokenem).
  // Zmierzone 2026-10-02: lista ofert do „Skanuj całe konto" przychodziła z pamięci
  // poprzedniego przebiegu, a Allegro nie dostawało zapytania (docs/PERFORMANCE_AUDIT.md §4).
  // Dane z Allegro zawsze muszą być świeże; wywołujący może jawnie podać inne `cache`.
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers,
    redirect: "manual",
    // Każda próba (także powtórka po 401/429) dostaje własny, świeży limit czasu (M8).
    signal: init.signal ?? AbortSignal.timeout(DEFAULT_ALLEGRO_TIMEOUT_MS),
  });

  // Token mógł zostać unieważniony — spróbuj odświeżyć raz i powtórzyć.
  if (res.status === 401 && attemptRefresh) {
    const account = pinned ?? (await getActiveAccount(cfg.env));
    if (account) {
      // `rejectedToken`: wymuś wymianę, choć data ważności jeszcze nie minęła (L4).
      await refreshActiveTokens(account, { rejectedToken: token });
      return allegroFetch(pathOrUrl, init, false, retries429, accountId);
    }
  }

  // Limit zapytań (429): ponawiamy z `Retry-After` albo wykładniczo (2, 4, 8 s) —
  // ten sam wzór co w `allegroFetchByToken`. Wcześniej 429 wracało od razu, a przy
  // sprawdzaniu statusu zapisu tytułu dawało fałszywe „błąd" (audyt A8).
  // 429 znaczy „nie przetworzono", więc powtórka jest bezpieczna także dla zapisu.
  if (res.status === 429 && retries429 > 0) {
    const attempt = MAX_ACTIVE_ACCOUNT_429_RETRIES - retries429;
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitS =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter, 30)
        : Math.min(2 * Math.pow(2, attempt), 30);
    await delay(waitS * 1000);
    return allegroFetch(pathOrUrl, init, attemptRefresh, retries429 - 1, accountId);
  }
  return res;
}

export interface AllegroOffer {
  id: string;
  name: string;
}

/** Pobiera ofertę (do podejrzenia / auto-pobrania aktualnego tytułu). */
export async function getOffer(offerId: string, accountId?: string): Promise<AllegroOffer> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "GET" },
    undefined,
    undefined,
    accountId,
  );
  if (!res.ok) {
    const detail = await safeError(res);
    throw new AllegroError(
      `Nie udało się pobrać oferty ${offerId}: ${detail}`,
      res.status,
      "get_offer_failed",
    );
  }
  const data = await res.json();
  return { id: String(data?.id ?? offerId), name: String(data?.name ?? "") };
}

export interface PatchResult {
  operationId: string | null;
  immediate: boolean; // true, gdy Allegro zwróciło 200 (zmiana od razu)
}

/**
 * Zmienia tytuł oferty (pole name) metodą PATCH — przesyłamy tylko to pole.
 * Operacja jest asynchroniczna: 202 Accepted + identyfikator operacji
 * (z nagłówka Location lub z ciała odpowiedzi).
 */
export async function patchOfferName(
  offerId: string,
  name: string,
  accountId?: string,
): Promise<PatchResult> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "PATCH", body: JSON.stringify({ name }) },
    undefined,
    undefined,
    accountId,
  );
  if (res.status === 202 || res.status === 200) {
    const operationId = await extractOperationId(res);
    return { operationId, immediate: res.status === 200 };
  }
  const detail = await safeError(res);
  throw new AllegroError(
    `Allegro odrzuciło zmianę oferty ${offerId}: ${detail}`,
    res.status,
    "patch_failed",
  );
}

async function extractOperationId(res: Response): Promise<string | null> {
  const location = res.headers.get("location");
  if (location) {
    const m = location.match(/operations\/([^/?#]+)/);
    if (m) return m[1];
  }
  try {
    const data = await res.clone().json();
    if (data?.id) return String(data.id);
    if (data?.operation?.id) return String(data.operation.id);
  } catch {
    // Brak ciała odpowiedzi — pomijamy.
  }
  return null;
}

export type OperationStatus = "IN_PROGRESS" | "SUCCESS" | "FAILED" | "UNKNOWN";

export interface OperationResult {
  status: OperationStatus;
  message?: string;
}

/** Sprawdza status asynchronicznej operacji edycji oferty. */
export async function getOperationStatus(
  offerId: string,
  operationId: string,
  accountId?: string,
): Promise<OperationResult> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}/operations/${encodeURIComponent(operationId)}`,
    { method: "GET" },
    undefined,
    undefined,
    accountId,
  );

  // 303 → operacja zakończona (Location wskazuje przetworzony zasób).
  if (res.status === 303) {
    return { status: "SUCCESS" };
  }
  // 202 → operacja nadal w toku (tak Allegro odpowiada, dopóki nie skończy). Wcześniej
  // wpadało to w „FAILED" i dawało fałszywy błąd zapisu tytułu (audyt 10.11, M1).
  if (res.status === 202) {
    return { status: "IN_PROGRESS" };
  }
  if (res.status === 200) {
    try {
      const data = await res.json();
      const raw = String(data?.status ?? "").toUpperCase();
      if (raw.includes("PROGRESS") || raw === "PENDING") {
        return { status: "IN_PROGRESS" };
      }
      if (raw.includes("SUCC") || raw === "OK" || raw === "DONE" || raw === "COMPLETED") {
        return { status: "SUCCESS" };
      }
      if (raw.includes("FAIL") || raw.includes("ERROR")) {
        return { status: "FAILED", message: describeErrors(data) };
      }
      return { status: "UNKNOWN" };
    } catch {
      return { status: "UNKNOWN" };
    }
  }
  if (res.status === 404) {
    return { status: "UNKNOWN", message: "Operacja nie znaleziona." };
  }
  // 🔴 Limit zapytań albo chwilowa awaria serwera przy SPRAWDZANIU statusu nic
  // nie mówi o samym zapisie — tytuł mógł się już zapisać. „FAILED" kazało
  // ponawiać zapis, czyli zapisywać drugi raz (audyt A8). Odpytujemy dalej.
  if (res.status === 429 || res.status >= 500) {
    return {
      status: "IN_PROGRESS",
      message: `Allegro chwilowo nie podało statusu operacji (HTTP ${res.status}).`,
    };
  }
  return { status: "FAILED", message: await safeError(res) };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Odpytuje status operacji aż do zakończenia lub wyczerpania prób. */
export async function waitForOperation(
  offerId: string,
  operationId: string,
  opts: { tries?: number; intervalMs?: number; accountId?: string } = {},
): Promise<OperationResult> {
  const tries = opts.tries ?? 8;
  const intervalMs = opts.intervalMs ?? 1200;
  let last: OperationResult = { status: "IN_PROGRESS" };
  for (let i = 0; i < tries; i++) {
    last = await getOperationStatus(offerId, operationId, opts.accountId);
    if (last.status !== "IN_PROGRESS") return last;
    await delay(intervalMs);
  }
  return last;
}

// ---- pomocnicze -------------------------------------------------------------

function describeErrors(data: unknown): string {
  const errors = (data as { errors?: unknown })?.errors;
  if (Array.isArray(errors) && errors.length) {
    return errors
      .map(
        (e) =>
          (e as { userMessage?: string; message?: string; code?: string })
            ?.userMessage ||
          (e as { message?: string })?.message ||
          (e as { code?: string })?.code,
      )
      .filter(Boolean)
      .join("; ");
  }
  return JSON.stringify(data);
}

async function safeError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    const fromErrors = describeErrors(data);
    if (fromErrors && fromErrors !== "{}") return fromErrors;
    return (
      (data as { error_description?: string })?.error_description ||
      (data as { error?: string })?.error ||
      (data as { message?: string })?.message ||
      JSON.stringify(data)
    );
  } catch {
    try {
      return (await res.text()) || res.statusText;
    } catch {
      return res.statusText;
    }
  }
}

/**
 * Wyciąga szczegóły błędów z odpowiedzi Allegro (tablica `errors`), zachowując
 * `path` (KTÓRE pole jest niepoprawne) i `code`. Kluczowe przy diagnozie
 * odrzuconego POST-a („Request contains invalid data") — `describeErrors`
 * spłaszcza błędy do jednej linii i gubi ścieżkę do pola.
 */
interface AllegroErrorDetail {
  code?: string;
  userMessage?: string;
  message?: string;
  path?: string;
  details?: string;
}

function extractAllegroErrors(data: unknown): AllegroErrorDetail[] {
  const errors = (data as { errors?: unknown })?.errors;
  if (!Array.isArray(errors)) return [];
  const str = (v: unknown) => (v == null || v === "" ? undefined : String(v));
  return errors.map((e) => {
    const err = (e ?? {}) as Record<string, unknown>;
    return {
      code: str(err.code),
      userMessage: str(err.userMessage),
      message: str(err.message),
      path: str(err.path),
      details: str(err.details),
    };
  });
}

/** Składa szczegóły błędów Allegro w czytelne linie (z nazwą pola, gdy znana). */
function formatAllegroErrors(details: AllegroErrorDetail[]): string[] {
  return details.map((d) => {
    const text =
      d.userMessage || d.message || d.details || d.code || "Błąd walidacji.";
    return d.path ? `${text} (pole: ${d.path})` : text;
  });
}

// ===================== KOPIOWANIE OFERT MIĘDZY KONTAMI =====================

/** Zwraca ważny token dla konkretnego konta (odświeża raz, gdy wygasł). */
async function getValidTokenForAccount(account: AllegroAccount): Promise<string> {
  if (Date.now() >= account.expiresAt - EXPIRY_MARGIN_MS) {
    return refreshActiveTokens(account);
  }
  return account.accessToken;
}

/** Ile razy wolno ponowić żądanie do Allegro (429 oraz 5xx przy GET). */
const MAX_ALLEGRO_RETRIES = 2;

/**
 * Zapytanie do API Allegro z tokenem konkretnego konta.
 *
 * `timeoutMs` (opcjonalne) — limit czasu JEDNEJ próby. Bez niego zawieszone
 * połączenie trzyma funkcję do `maxDuration`, a wtedy Vercel ucina żądanie
 * BEZ raportu — także po zmianach, które już poszły do Allegro. Każda próba
 * (także ponowienie po 429) dostaje własny, świeży limit.
 */
async function allegroFetchByToken(
  token: string,
  pathOrUrl: string,
  init: RequestInit = {},
  retries = MAX_ALLEGRO_RETRIES,
  timeoutMs?: number,
): Promise<Response> {
  const cfg = getAllegroConfig();
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `${cfg.apiBase}${pathOrUrl}`;
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", ALLEGRO_MEDIA_TYPE);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", ALLEGRO_MEDIA_TYPE);
  }
  const signal =
    timeoutMs && !init.signal ? AbortSignal.timeout(timeoutMs) : init.signal;
  // 🔴 `no-store` jako wartość domyślna: Next.js 14 zapamiętuje `fetch` wykonany
  // w trasach GET w swoim Data Cache (wpis z `revalidate` = rok, klucz z tokenem).
  // Zmierzone 2026-10-02: lista ofert do „Skanuj całe konto" przychodziła z pamięci
  // poprzedniego przebiegu, a Allegro nie dostawało zapytania (docs/PERFORMANCE_AUDIT.md §4).
  // Dane z Allegro zawsze muszą być świeże; wywołujący może jawnie podać inne `cache`.
  const res = await fetch(url, { cache: "no-store", ...init, headers, signal });

  // ---- Limit zapytań Allegro (429) --------------------------------------
  // `Retry-After` ma pierwszeństwo; gdy Allegro go nie poda, czekamy
  // WYKŁADNICZO (2 s, 4 s, 8 s) zamiast stale 2 s. Stała przerwa przy
  // wyczerpanym limicie tylko dokłada żądań do już przeciążonego okna.
  if (res.status === 429 && retries > 0) {
    const attempt = MAX_ALLEGRO_RETRIES - retries; // 0, 1, 2…
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitS =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter, 30)
        : Math.min(2 * Math.pow(2, attempt), 30);
    await delay(waitS * 1000);
    return allegroFetchByToken(token, pathOrUrl, init, retries - 1, timeoutMs);
  }

  // ---- Chwilowa awaria serwera (5xx) ------------------------------------
  // 🔴 Ponawiamy WYŁĄCZNIE odczyty (GET). Zapis (POST/PUT/PATCH) ponowiony po
  // 5xx mógłby wykonać operację drugi raz — Allegro mogło ją przyjąć i dopiero
  // potem stracić połączenie. Odczyt jest bezpieczny, a to właśnie od odczytu
  // zależy teraz słowo „potwierdzone", więc jego niezawodność ma znaczenie.
  //
  // Błędy 4xx (walidacja, brak uprawnień, 404) NIE są ponawiane nigdy —
  // powtórzenie ich nie zmienia wyniku, a tylko zużywa limit zapytań.
  const method = String(init.method ?? "GET").toUpperCase();
  if (res.status >= 500 && retries > 0 && method === "GET") {
    const attempt = MAX_ALLEGRO_RETRIES - retries;
    await delay(Math.min(1000 * Math.pow(2, attempt), 8000));
    return allegroFetchByToken(token, pathOrUrl, init, retries - 1, timeoutMs);
  }

  return res;
}

/** Przeładowuje obrazek (z publicznego URL) do przestrzeni konta docelowego. */
async function uploadImageByToken(
  token: string,
  sourceUrl: string,
): Promise<string | null> {
  try {
    const res = await allegroFetchByToken(token, "/sale/images", {
      method: "POST",
      body: JSON.stringify({ url: sourceUrl }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data?.location as string) || (data?.url as string) || null;
  } catch {
    return null;
  }
}

/**
 * USTAWIENIA KONTA, KTÓRE TRZEBA PODSTAWIĆ PRZY KOPIOWANIU.
 *
 * Cennik dostawy, polityka zwrotów, gwarancja i rękojmia **należą do konta**.
 * ID z konta źródłowego jest na koncie docelowym bezwartościowe, a bez cennika
 * dostawy (i zwykle rękojmi) Allegro NIE opublikuje oferty — dlatego brak
 * podstawienia kończy się szkicem, nie ofertą aktywną.
 */
type CopySettingKey =
  | "shippingRates"
  | "returnPolicies"
  | "warranties"
  | "impliedWarranties";

const COPY_SETTINGS: Record<
  CopySettingKey,
  { path: string; itemsKey: string; label: string }
> = {
  shippingRates: {
    path: "/sale/shipping-rates",
    itemsKey: "shippingRates",
    label: "cennik dostawy",
  },
  returnPolicies: {
    path: "/sale/return-policies",
    itemsKey: "returnPolicies",
    label: "polityka zwrotów",
  },
  warranties: {
    path: "/sale/warranties",
    itemsKey: "warranties",
    label: "gwarancja",
  },
  impliedWarranties: {
    path: "/sale/implied-warranties",
    itemsKey: "impliedWarranties",
    label: "rękojmia",
  },
};

const SETTINGS_PAGE = 100;
/** Sufit stron — zabezpieczenie przed zapętleniem, nie realny limit. */
const SETTINGS_MAX_PAGES = 20;

/**
 * Pobiera kolekcję ustawień konta jako pary {id, name}, **ze stronicowaniem**.
 *
 * Wcześniej pobierana była jedna, domyślna strona — przy koncie z kilkudziesięcioma
 * cennikami dopasowanie po nazwie chybiało, mimo że pozycja istniała (leżała na
 * dalszej stronie). Objaw był nie do odróżnienia od „nie ma takiej nazwy".
 */
/**
 * `failed` = listy NIE udało się pobrać w całości (odmowa, awaria, urwane
 * stronicowanie). Wcześniej taki przypadek wyglądał jak „konto nie ma cennika",
 * a niepełna lista mogła nawet podsunąć regułę „jedyne na koncie".
 */
async function fetchNamedCollection(
  token: string,
  path: string,
  itemsKey: string,
): Promise<{ items: AccountSettingOption[]; failed: boolean }> {
  const out: AccountSettingOption[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let failed = false;

  for (let page = 0; page < SETTINGS_MAX_PAGES; page++) {
    try {
      const sep = path.includes("?") ? "&" : "?";
      let res = await allegroFetchByToken(
        token,
        `${path}${sep}limit=${SETTINGS_PAGE}&offset=${offset}`,
        { method: "GET" },
      );
      // Nie każda kolekcja ustawień Allegro przyjmuje limit/offset. Gdy odrzuci
      // parametry, wracamy do gołej ścieżki (dotychczasowe zachowanie) i traktujemy
      // odpowiedź jako jedną, pełną stronę — lepiej mieć część niż nic.
      let paged = true;
      if (!res.ok && page === 0) {
        res = await allegroFetchByToken(token, path, { method: "GET" });
        paged = false;
      }
      if (!res.ok) {
        failed = true;
        break;
      }

      const data = await res.json().catch(() => null);
      if (!data) {
        failed = true;
        break;
      }
      const items: unknown[] = Array.isArray(
        (data as Record<string, unknown> | null)?.[itemsKey],
      )
        ? ((data as Record<string, unknown>)[itemsKey] as unknown[])
        : [];

      const before = out.length;
      for (const i of items) {
        const id = String((i as { id?: unknown })?.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name: String((i as { name?: unknown })?.name ?? "") });
      }

      // Koniec, gdy: brak stronicowania, niepełna strona albo strona nie wniosła
      // nic nowego (endpoint zignorował offset i oddaje wciąż to samo).
      if (!paged || items.length < SETTINGS_PAGE || out.length === before) break;
      offset += SETTINGS_PAGE;
    } catch {
      failed = true;
      break;
    }
  }
  return { items: out, failed };
}

/**
 * Nazwa do porównań: bez różnic wielkości liter, wielokrotnych spacji i formy
 * unikodowej. „Cennik podstawowy" i „cennik  podstawowy " to dla sprzedawcy ta
 * sama pozycja; wcześniej porównanie było dosłowne i takie pary rozjeżdżały się.
 */
function normalizeSettingName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Kolekcje ustawień pobrane RAZ na paczkę kopiowania (per konto).
 * Bez tego kopiowanie 200 ofert oznaczałoby 800+ zbędnych żądań o te same listy.
 */
interface SettingsCache {
  source: Partial<Record<CopySettingKey, { items: AccountSettingOption[]; failed: boolean }>>;
  target: Partial<Record<CopySettingKey, { items: AccountSettingOption[]; failed: boolean }>>;
}

async function getSettingCollection(
  cache: SettingsCache,
  side: "source" | "target",
  token: string,
  key: CopySettingKey,
): Promise<{ items: AccountSettingOption[]; failed: boolean }> {
  const bucket = cache[side];
  const cached = bucket[key];
  if (cached) return cached;
  const spec = COPY_SETTINGS[key];
  const got = await fetchNamedCollection(token, spec.path, spec.itemsKey);
  bucket[key] = got;
  return got;
}

/**
 * Ustala, które ustawienie konta DOCELOWEGO podstawić. Kolejność rozstrzygania:
 *
 *  1. **ID wymuszone przez użytkownika** — wygrywa zawsze (weryfikujemy tylko, że
 *     istnieje na koncie docelowym, żeby nie wysłać do Allegro śmiecia z przeglądarki).
 *     To jest obejście różnych nazw: przy nazwach „Cennik A" i „Wysyłka 2026"
 *     żaden automat nie odgadnie, że to odpowiedniki — człowiek wie.
 *  2. **Dopasowanie po nazwie** (znormalizowanej) — dotychczasowe zachowanie.
 *  3. **Jedyna pozycja na koncie** — gdy konto docelowe ma dokładnie jedno
 *     ustawienie tego typu, nie ma czego zgadywać.
 *  4. **Nie znaleziono** — pole zostanie pominięte, a komunikat mówi ILE jest
 *     opcji, żeby użytkownik wiedział, że wystarczy wskazać właściwą.
 *
 * Nigdy nie wybieramy „pierwszego z wielu" — inny cennik dostawy to inne koszty
 * na żywej ofercie, a taka pomyłka kosztuje pieniądze.
 */
async function resolveTargetSetting(args: {
  cache: SettingsCache;
  sourceToken: string;
  targetToken: string;
  key: CopySettingKey;
  sourceId?: string;
  forcedId?: string;
}): Promise<ResolvedSetting> {
  const spec = COPY_SETTINGS[args.key];
  const { items: targetItems, failed: targetFailed } = await getSettingCollection(
    args.cache,
    "target",
    args.targetToken,
    args.key,
  );

  // 1) wymuszone
  const forced = args.forcedId?.trim();
  if (forced) {
    const hit = targetItems.find((i) => i.id === forced);
    if (hit) return { id: hit.id, name: hit.name, how: "wymuszone" };
    return {
      how: "nie znaleziono",
      detail: targetFailed
        ? `nie udało się pobrać listy „${spec.label}" z konta docelowego — spróbuj ponownie za chwilę`
        : `wskazany ${spec.label} nie istnieje na koncie docelowym`,
    };
  }

  // Lista konta docelowego niepełna albo niedostępna — nie zgadujemy (reguła
  // „jedyne na koncie" na niepełnej liście mogłaby wybrać zły cennik).
  if (targetFailed) {
    return {
      how: "nie znaleziono",
      detail: `nie udało się pobrać listy „${spec.label}" z konta docelowego — spróbuj ponownie za chwilę albo wskaż pozycję ręcznie`,
    };
  }

  // 2) po nazwie
  if (args.sourceId) {
    const { items: sourceItems } = await getSettingCollection(
      args.cache,
      "source",
      args.sourceToken,
      args.key,
    );
    const srcName = sourceItems.find((i) => i.id === args.sourceId)?.name;
    if (srcName) {
      const wanted = normalizeSettingName(srcName);
      const hit = targetItems.find(
        (i) => normalizeSettingName(i.name) === wanted,
      );
      if (hit) return { id: hit.id, name: hit.name, how: "po nazwie" };
    }
  }

  // 3) jedyna pozycja na koncie docelowym
  if (targetItems.length === 1) {
    return {
      id: targetItems[0].id,
      name: targetItems[0].name,
      how: "jedyne na koncie",
    };
  }

  // 4) nie da się ustalić bez decyzji człowieka
  return {
    how: "nie znaleziono",
    detail: targetItems.length
      ? `konto docelowe ma ${targetItems.length} pozycji „${spec.label}" o innych nazwach — wskaż właściwą w ustawieniach kopiowania`
      : `konto docelowe nie ma ani jednej pozycji „${spec.label}"`,
  };
}

/**
 * Listy ustawień konta — do wyboru w UI. Awaria jednej kolekcji nie przewraca
 * pozostałych: zwracamy, co się udało, i dopisujemy ostrzeżenie.
 */
export async function listAccountCopySettings(
  accountId: string,
): Promise<CopyTargetSettings> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);
  const warnings: string[] = [];

  const load = async (key: CopySettingKey) => {
    const spec = COPY_SETTINGS[key];
    const { items, failed } = await fetchNamedCollection(token, spec.path, spec.itemsKey);
    if (failed) {
      warnings.push(
        `Nie udało się pobrać listy „${spec.label}" z konta docelowego${items.length ? " w całości" : ""} — spróbuj ponownie za chwilę.`,
      );
    } else if (items.length === 0) {
      warnings.push(`Konto docelowe nie ma ani jednej pozycji „${spec.label}".`);
    }
    return items;
  };

  const [shippingRates, returnPolicies, warranties, impliedWarranties] =
    await Promise.all([
      load("shippingRates"),
      load("returnPolicies"),
      load("warranties"),
      load("impliedWarranties"),
    ]);

  return {
    shippingRates,
    returnPolicies,
    warranties,
    impliedWarranties,
    warnings,
  };
}

/**
 * Przeładowuje obrazki osadzone w OPISIE oferty do konta docelowego.
 *
 * Opis bywa długi (kilkanaście zdjęć), a przy kopiowaniu masowym to się mnoży
 * przez liczbę ofert — dlatego uploady lecą równolegle. Podmieniamy URL-e
 * w miejscu, więc struktura i kolejność opisu pozostają nietknięte; gdy upload
 * konkretnego zdjęcia padnie, zostaje STARY adres z konta źródłowego
 * (zachowanie bez zmian) i sygnalizujemy to liczbą nieudanych.
 */
async function remapDescriptionImages(
  description: { sections?: Array<{ items?: Array<Record<string, unknown>> }> },
  targetToken: string,
): Promise<{ description: unknown; failed: number }> {
  if (!description?.sections) return { description, failed: 0 };

  const targets: Array<Record<string, unknown>> = [];
  for (const section of description.sections) {
    if (!Array.isArray(section?.items)) continue;
    for (const item of section.items) {
      if (item?.type === "IMAGE" && typeof item.url === "string") {
        targets.push(item);
      }
    }
  }
  if (targets.length === 0) return { description, failed: 0 };

  const uploaded = await runWithConcurrency(
    targets,
    COPY_IMAGE_CONCURRENCY,
    async (item) => uploadImageByToken(targetToken, String(item.url)),
  );

  let failed = 0;
  targets.forEach((item, i) => {
    const nu = uploaded[i];
    if (nu) item.url = nu;
    else failed++;
  });

  return { description, failed };
}

// Pola tylko-do-odczytu lub przypisane do konta (nie przenosimy 1:1).
const COPY_STRIP_FIELDS = [
  "id",
  "validation",
  "createdAt",
  "updatedAt",
  "publication",
  "stats",
  "stockSummary",
  "saleInfo",
  "fundraisingCampaign",
  "marketplaces",
  "sellingMode", // dodamy ponownie, gdy zaznaczono cenę
  "stock", // dodamy ponownie, gdy zaznaczono ilość
  "delivery", // dodamy po dopasowaniu cennika
  "afterSalesServices", // dodamy po dopasowaniu zwrotów/gwarancji
  "discounts", // cenniki rabatowe — przypisane do konta
  "additionalServices", // usługi dodatkowe — przypisane do konta
  "attachments", // załączniki/instrukcje — przypisane do konta
  "contact", // dane kontaktowe — przypisane do konta
  "messageToSellerSettings",
  "sizeTable", // tabela rozmiarów — przypisana do konta (referencja po ID)
  "compatibilityList", // lista dopasowań — referencja read-only
  "promotion", // opcje promowania (wyróżnienia) — przypisane do konta
  "external", // zewnętrzny identyfikator (SKU) — nie powielamy między kontami
  "b2b", // ustawienia B2B — przypisane do konta
  "warnings", // walidacja oferty źródłowej — read-only
  "aiCoCreatedContent", // metadane o treści współtworzonej przez AI — read-only
  "additionalMarketplaces", // wystawienie na inne rynki — konfiguracja per konto
];

/**
 * Redukuje `productSet` do postaci akceptowanej przez POST /sale/product-offers.
 * GET zwraca pełny obiekt produktu (nazwa, kategoria, parametry, obrazy z
 * katalogu Allegro), ale przy tworzeniu oferty powiązanej z ISTNIEJĄCYM
 * produktem serwer oczekuje wyłącznie referencji `product: { id }`. Odsyłanie
 * pełnego produktu kończy się błędem „Request contains invalid data" /
 * CATEGORY_MISMATCH. Gdy produkt nie ma `id` (spoza katalogu) — zostawiamy pełne
 * dane (best-effort).
 */
function sanitizeProductSetForCreate(productSet: unknown): unknown {
  if (!Array.isArray(productSet)) return productSet;
  return productSet.map((entry) => {
    const e = (entry ?? {}) as Record<string, unknown>;
    const product = e.product as Record<string, unknown> | undefined;
    if (product && product.id != null) {
      return { ...e, product: { id: String(product.id) } };
    }
    return e;
  });
}

/** Ile obrazów jednej oferty przeładowujemy równolegle. */
const COPY_IMAGE_CONCURRENCY = 4;

/** Ile ofert z paczki kopiujemy naraz (każda ma jeszcze własne 4 uploady zdjęć). */
const COPY_OFFER_CONCURRENCY = 3;

/**
 * Przeładowuje obrazy galerii na konto docelowe, ZACHOWUJĄC kolejność.
 * Kolejność ma znaczenie: pozycja 1 to miniatura oferty.
 */
async function reuploadGalleryImages(
  images: unknown[],
  targetToken: string,
): Promise<{ urls: string[]; total: number }> {
  const sourceUrls = images
    .map((img) => (typeof img === "string" ? img : (img as { url?: string })?.url))
    .filter((u): u is string => typeof u === "string" && u.length > 0);

  const uploaded = await runWithConcurrency(
    sourceUrls,
    COPY_IMAGE_CONCURRENCY,
    async (url) => uploadImageByToken(targetToken, url),
  );

  return {
    urls: uploaded.filter((u): u is string => typeof u === "string" && !!u),
    total: sourceUrls.length,
  };
}

/**
 * Czy wartość jest datą w PRZYSZŁOŚCI. Służy do decyzji, czy przenieść
 * `delivery.shipmentDate` — data przeszła wywraca walidację nowej oferty,
 * przyszła jest prawidłową cechą przedsprzedaży i warto ją zachować.
 */
function isFutureDate(value: unknown): boolean {
  if (typeof value !== "string" || !value) return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && t > Date.now();
}

/** Czy status publikacji zwrócony przez Allegro znaczy „oferta jest wystawiona". */
function isPublishedStatus(status: unknown): boolean {
  const s = String(status ?? "").toUpperCase();
  return s === "ACTIVE" || s === "ACTIVATING";
}

/** Wyciąga czytelne komunikaty walidacji oferty zwrócone przez Allegro. */
function collectValidationMessages(created: unknown): string[] {
  const errors = (created as { validation?: { errors?: unknown } })?.validation
    ?.errors;
  if (!Array.isArray(errors)) return [];
  const out: string[] = [];
  for (const e of errors) {
    const m =
      (e as { userMessage?: string })?.userMessage ||
      (e as { message?: string })?.message ||
      (e as { code?: string })?.code;
    if (m) out.push(String(m));
  }
  return out;
}

/**
 * Kopiuje JEDNĄ ofertę. Ustawienia konta docelowego (cennik dostawy, zwroty,
 * gwarancja, rękojmia) rozstrzyga `resolveTargetSetting` — korzystając z kolekcji
 * pobranych raz na całą paczkę, więc tu nie ma już żądań o listy ustawień.
 */
async function copyOneOffer(args: {
  offerId: string;
  sourceToken: string;
  targetToken: string;
  publish: boolean;
  fields: CopyOfferFields;
  overrides: CopyOverrides;
  cache: SettingsCache;
  dryRun: boolean;
}): Promise<{
  item: CopyOfferResultItem;
  /** Ustalone ustawienia — do zbiorczego raportu paczki. */
  resolved: CopyResolvedSettings;
  /** Nowa oferta wymaga jeszcze jawnej aktywacji (utworzona, ale nieaktywna). */
  needsActivation?: string;
}> {
  const copied: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];
  const resolved: CopyResolvedSettings = {};

  // 1) Pobierz ofertę źródłową
  const getRes = await allegroFetchByToken(
    args.sourceToken,
    `/sale/product-offers/${encodeURIComponent(args.offerId)}`,
    { method: "GET" },
  );
  if (!getRes.ok) {
    return {
      item: {
        offerId: args.offerId,
        ok: false,
        status: "error",
        copied,
        skipped,
        warnings,
        message: `Nie udało się pobrać oferty: ${await safeError(getRes)}`,
      },
      resolved,
    };
  }
  const offer = await getRes.json();
  const offerName =
    typeof offer?.name === "string" ? (offer.name as string) : undefined;

  // 2) Zbuduj payload (kopiuj i usuń pola nieprzenoszalne)
  const payload: Record<string, unknown> = JSON.parse(JSON.stringify(offer));
  for (const k of COPY_STRIP_FIELDS) delete payload[k];
  if (payload.productSet) {
    payload.productSet = sanitizeProductSetForCreate(payload.productSet);
  }
  copied.push("nazwa", "kategoria/produkt");

  if (args.fields.parameters) copied.push("parametry");
  else delete payload.parameters;

  // obrazy — przeładuj na konto docelowe. POST /sale/product-offers oczekuje
  // w `images` tablicy URL-i (STRINGÓW), nie obiektów { url }.
  if (args.fields.images && Array.isArray(offer.images) && offer.images.length && args.dryRun) {
    // 🔴 Tryb próbny NIC nie wgrywa na konto docelowe — wcześniej „sprawdzenie"
    // przeładowywało wszystkie zdjęcia, czyli robiło realną pracę na koncie.
    payload.images = (offer.images as unknown[]).map((img) =>
      typeof img === "string" ? img : (img as { url?: string })?.url,
    );
    copied.push(`obrazy (${offer.images.length} do wgrania)`);
  } else if (args.fields.images && Array.isArray(offer.images) && offer.images.length) {
    const { urls, total } = await reuploadGalleryImages(
      offer.images as unknown[],
      args.targetToken,
    );
    if (urls.length === 0) {
      // NIE wysyłamy `images: []` — Allegro wymaga co najmniej jednego zdjęcia,
      // więc pusta tablica to gwarantowana odmowa. Bez tego pola oferta ma
      // jeszcze szansę przejść na zdjęciach z karty produktu.
      delete payload.images;
      warnings.push(
        `Nie udało się przenieść ANI JEDNEGO z ${total} zdjęć — pole zdjęć pominięto.`,
      );
    } else {
      payload.images = urls;
      copied.push(`obrazy (${urls.length}/${total})`);
      if (urls.length < total) {
        warnings.push(`Nie przeniesiono ${total - urls.length} z ${total} zdjęć.`);
      }
    }
  } else {
    delete payload.images;
  }

  // opis — przeładuj obrazki osadzone w opisie
  if (args.fields.description && offer.description && args.dryRun) {
    payload.description = offer.description;
    const descImages = (offer.description?.sections ?? []).reduce(
      (n: number, sec: { items?: Array<{ type?: string }> }) =>
        n + (sec?.items ?? []).filter((it) => it?.type === "IMAGE").length,
      0,
    );
    copied.push(descImages > 0 ? `opis (${descImages} zdjęć do wgrania)` : "opis");
  } else if (args.fields.description && offer.description) {
    const remapped = await remapDescriptionImages(
      JSON.parse(JSON.stringify(offer.description)),
      args.targetToken,
    );
    payload.description = remapped.description;
    copied.push("opis");
    if (remapped.failed > 0) {
      // Bez tego ostrzeżenia w opisie zostawał po cichu adres z konta
      // źródłowego — zdjęcie widoczne, ale wiszące na cudzym koncie.
      warnings.push(
        `W opisie nie przeniesiono ${remapped.failed} zdjęć — zostały adresy z konta źródłowego.`,
      );
    }
  } else {
    delete payload.description;
  }

  if (args.fields.price && offer.sellingMode) {
    const sm = offer.sellingMode as Record<string, unknown>;
    payload.sellingMode = {
      ...(sm.format ? { format: sm.format } : {}),
      ...(sm.price ? { price: sm.price } : {}),
      ...(sm.startingPrice ? { startingPrice: sm.startingPrice } : {}),
      ...(sm.minimalPrice ? { minimalPrice: sm.minimalPrice } : {}),
    };
    copied.push("cena");
  }
  if (args.fields.quantity && offer.stock) {
    const st = offer.stock as Record<string, unknown>;
    payload.stock = {
      ...(st.available != null ? { available: st.available } : {}),
      ...(st.unit ? { unit: st.unit } : {}),
    };
    copied.push("ilość");
  }

  // ---- DOSTAWA -------------------------------------------------------------
  // Cennik dostawy należy do konta, więc podstawiamy ID z konta docelowego.
  // Bez tego pola Allegro nie ma jak opublikować oferty i powstaje szkic.
  if (args.fields.delivery) {
    const r = await resolveTargetSetting({
      cache: args.cache,
      sourceToken: args.sourceToken,
      targetToken: args.targetToken,
      key: "shippingRates",
      sourceId: offer.delivery?.shippingRates?.id
        ? String(offer.delivery.shippingRates.id)
        : undefined,
      forcedId: args.overrides.shippingRatesId,
    });
    resolved.shippingRates = r;

    if (r.id) {
      const src = (offer.delivery ?? {}) as Record<string, unknown>;
      const delivery: Record<string, unknown> = {
        ...src,
        shippingRates: { id: r.id },
      };
      // `shipmentDate` to KONKRETNA data wysyłki ze starej oferty (przedsprzedaż).
      // Datę z przeszłości Allegro odrzuci przy walidacji nowej oferty, więc ją
      // usuwamy; datę przyszłą przenosimy, bo to prawidłowa cecha oferty.
      if (!isFutureDate(delivery.shipmentDate)) delete delivery.shipmentDate;
      payload.delivery = delivery;
      copied.push(`dostawa (${r.how}: ${r.name ?? r.id})`);
    } else {
      delete payload.delivery;
      skipped.push(`dostawa — ${r.detail ?? "nie ustalono cennika"}`);
    }
  } else {
    delete payload.delivery;
  }

  // ---- ZWROTY / GWARANCJA / RĘKOJMIA --------------------------------------
  const after: Record<string, unknown> = {};
  if (args.fields.returns) {
    const r = await resolveTargetSetting({
      cache: args.cache,
      sourceToken: args.sourceToken,
      targetToken: args.targetToken,
      key: "returnPolicies",
      sourceId: offer.afterSalesServices?.returnPolicy?.id
        ? String(offer.afterSalesServices.returnPolicy.id)
        : undefined,
      forcedId: args.overrides.returnPolicyId,
    });
    resolved.returnPolicy = r;
    if (r.id) {
      after.returnPolicy = { id: r.id };
      copied.push(`zwroty (${r.how}: ${r.name ?? r.id})`);
    } else {
      skipped.push(`zwroty — ${r.detail ?? "nie ustalono polityki"}`);
    }
  }
  if (args.fields.warranty) {
    const r = await resolveTargetSetting({
      cache: args.cache,
      sourceToken: args.sourceToken,
      targetToken: args.targetToken,
      key: "warranties",
      sourceId: offer.afterSalesServices?.warranty?.id
        ? String(offer.afterSalesServices.warranty.id)
        : undefined,
      forcedId: args.overrides.warrantyId,
    });
    resolved.warranty = r;
    if (r.id) {
      after.warranty = { id: r.id };
      copied.push(`gwarancja (${r.how}: ${r.name ?? r.id})`);
    } else {
      skipped.push(`gwarancja — ${r.detail ?? "nie ustalono gwarancji"}`);
    }
  }
  // Rękojmia jest wymagana do publikacji (konta firmowe), a użytkownik rzadko
  // o niej myśli — dlatego ustalamy ją, gdy kopiujemy zwroty ALBO gwarancję,
  // albo gdy wskazano ją wprost.
  if (args.fields.returns || args.fields.warranty || args.overrides.impliedWarrantyId) {
    const r = await resolveTargetSetting({
      cache: args.cache,
      sourceToken: args.sourceToken,
      targetToken: args.targetToken,
      key: "impliedWarranties",
      sourceId: offer.afterSalesServices?.impliedWarranty?.id
        ? String(offer.afterSalesServices.impliedWarranty.id)
        : undefined,
      forcedId: args.overrides.impliedWarrantyId,
    });
    resolved.impliedWarranty = r;
    if (r.id) {
      after.impliedWarranty = { id: r.id };
      copied.push(`rękojmia (${r.how}: ${r.name ?? r.id})`);
    } else {
      skipped.push(`rękojmia — ${r.detail ?? "nie ustalono rękojmi"}`);
    }
  }
  if (Object.keys(after).length) payload.afterSalesServices = after;

  // 3) Status publikacji
  payload.publication = { status: args.publish ? "ACTIVE" : "INACTIVE" };

  // 4) Tryb próbny — pokazujemy, co POWSTAŁO BY, nie tworząc niczego.
  if (args.dryRun) {
    // Tryb próbny ma powiedzieć WPROST, dlaczego oferta nie wyjdzie aktywna —
    // to najczęstsze rozczarowanie przy kopiowaniu.
    const blockers: string[] = [];
    if (args.publish && !payload.delivery) {
      blockers.push(
        "brak cennika dostawy → oferta powstanie jako SZKIC (wskaż cennik konta docelowego)",
      );
    }
    if (args.publish && !(after as { impliedWarranty?: unknown }).impliedWarranty) {
      blockers.push("brak rękojmi → Allegro może odmówić publikacji");
    }
    if (args.publish) {
      // Aktywna oferta musi mieć co sprzedawać. Gdy nie kopiujemy ilości albo
      // stan źródłowy to 0, publikacja się nie uda — lepiej wiedzieć teraz.
      const available = Number(
        (payload.stock as { available?: unknown } | undefined)?.available ?? NaN,
      );
      if (!args.fields.quantity) {
        blockers.push(
          "nie kopiujesz ILOŚCI → nowa oferta nie ma stanu magazynowego i nie da się jej wystawić",
        );
      } else if (!Number.isFinite(available) || available <= 0) {
        blockers.push(
          "stan magazynowy oferty źródłowej to 0 → aktywna oferta wymaga dostępnej ilości",
        );
      }
    }
    return {
      item: {
        offerId: args.offerId,
        name: offerName,
        ok: true,
        status: "dry-run",
        copied,
        skipped,
        warnings: [...warnings, ...blockers],
        message: `POST /sale/product-offers → ${
          args.publish ? "ACTIVE" : "INACTIVE"
        }, pola: ${Object.keys(payload).join(", ")}`,
      },
      resolved,
    };
  }

  // 5) Utwórz ofertę na koncie docelowym
  // 🔴 Błąd serwera (5xx), zerwane połączenie albo brak odpowiedzi w limicie czasu
  // to STAN NIEZNANY, nie „błąd": Allegro mogło ofertę utworzyć, a wystawionej
  // oferty nie da się usunąć. Taki wynik nie trafia do „Ponów tylko nieudane"
  // (audyt 10.11, H1) — ponowienie w ciemno tworzyło duplikat.
  let createRes: Response;
  try {
    createRes = await allegroFetchByToken(
      args.targetToken,
      "/sale/product-offers",
      { method: "POST", body: JSON.stringify(payload) },
      MAX_ALLEGRO_RETRIES,
      COPY_CREATE_TIMEOUT_MS,
    );
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    console.error("[copyOffers] POST oferty bez jednoznacznej odpowiedzi", {
      sourceOfferId: args.offerId,
      error: why,
    });
    return {
      item: await uncertainCopyItem({
        offerId: args.offerId,
        name: offerName,
        targetToken: args.targetToken,
        copied,
        skipped,
        warnings,
        why: "brak odpowiedzi Allegro (zerwane połączenie albo limit czasu)",
      }),
      resolved,
    };
  }
  const created = await createRes.json().catch(() => ({}));

  if (createRes.status >= 500) {
    console.error("[copyOffers] POST oferty bez jednoznacznej odpowiedzi", {
      status: createRes.status,
      sourceOfferId: args.offerId,
    });
    return {
      item: await uncertainCopyItem({
        offerId: args.offerId,
        name: offerName,
        targetToken: args.targetToken,
        copied,
        skipped,
        warnings,
        why: `błąd serwera Allegro (HTTP ${createRes.status})`,
      }),
      resolved,
    };
  }

  if (!createRes.ok) {
    const details = extractAllegroErrors(created);
    const lines = formatAllegroErrors(details);
    console.error("[copyOffers] Allegro odrzuciło utworzenie oferty", {
      status: createRes.status,
      sourceOfferId: args.offerId,
      payloadKeys: Object.keys(payload),
      errors: details,
    });
    return {
      item: {
        offerId: args.offerId,
        name: offerName,
        ok: false,
        status: "error",
        copied,
        skipped,
        warnings: lines.length ? [...warnings, ...lines] : warnings,
        message: lines.length ? lines.join(" • ") : describeErrors(created),
      },
      resolved,
    };
  }

  const newOfferId = created?.id ? String(created.id) : undefined;
  const realStatus = String(created?.publication?.status ?? "").toUpperCase();
  const validation = collectValidationMessages(created);
  warnings.push(...validation);
  if (!realStatus) {
    warnings.push(
      "Allegro nie podało statusu nowej oferty — sprawdź ją w panelu, zanim uznasz kopię za aktywną.",
    );
  }

  // Czy trzeba dobić aktywacją? Tylko gdy prosiliśmy o publikację, oferta
  // powstała, NIE jest wystawiona i Allegro nie zgłosiło braków (przy brakach
  // aktywacja i tak odmówi, a komunikat walidacji jest znacznie bardziej pomocny).
  const needsActivation =
    args.publish && newOfferId && !isPublishedStatus(realStatus) && validation.length === 0
      ? newOfferId
      : undefined;

  return {
    item: {
      offerId: args.offerId,
      name: offerName,
      ok: true,
      newOfferId,
      // Raportujemy PRAWDZIWY status z Allegro, nie życzenie użytkownika —
      // brak statusu to „nieznany", nigdy domniemane „ACTIVE".
      status: realStatus || "UNKNOWN",
      copied,
      skipped,
      warnings,
      // Publiczny adres oferty istnieje tylko dla oferty wystawionej — dla
      // szkicu zwracał 404, więc linku wtedy nie dajemy.
      editUrl:
        newOfferId && isPublishedStatus(realStatus)
          ? `https://allegro.pl/oferta/${newOfferId}`
          : undefined,
    },
    resolved,
    needsActivation,
  };
}

/** Limit czasu POST-a tworzącego ofertę. Po nim wynik to „stan nieznany", nie zawieszone żądanie. */
const COPY_CREATE_TIMEOUT_MS = 60_000;
/** Chwila przed odczytem kontrolnym — lista ofert Allegro pokazuje nową ofertę z opóźnieniem. */
const COPY_CONTROL_READ_DELAY_MS = 2_000;

/**
 * Odczyt kontrolny po niejednoznacznym POST-cie: oferty konta docelowego o TEJ SAMEJ
 * nazwie (`GET /sale/offers?name=`). Trafienie nie dowodzi, że to ta kopia (konto mogło
 * mieć taką ofertę wcześniej), a brak trafienia nie dowodzi, że oferta nie powstała
 * (lista bywa opóźniona) — dlatego wynik tylko podpowiada, czego szukać. `null` = odczyt
 * się nie udał.
 */
async function findTargetOffersByName(token: string, name: string): Promise<string[] | null> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  try {
    const params = new URLSearchParams({ name: name.trim(), limit: "50" });
    const res = await allegroFetchByToken(
      token,
      `/sale/offers?${params.toString()}`,
      { method: "GET" },
      // Jedna próba, krótki limit: odczyt jest podpowiedzią i nie może wydłużać paczki
      // pod limit czasu trasy (po niejednoznacznym POST-cie czas już uciekł).
      0,
      10_000,
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { offers?: unknown } | null;
    const offers: unknown[] = Array.isArray(data?.offers) ? data.offers : [];
    return offers
      .map((o) => o as { id?: unknown; name?: unknown })
      .filter((o) => String(o?.name ?? "").trim().toLowerCase() === wanted)
      .map((o) => String(o?.id ?? ""))
      .filter(Boolean);
  } catch {
    return null;
  }
}

/** Wynik „nie wiadomo, czy oferta powstała" (`status: "uncertain"`) z podpowiedzią z odczytu kontrolnego. */
async function uncertainCopyItem(args: {
  offerId: string;
  name?: string;
  targetToken: string;
  copied: string[];
  skipped: string[];
  warnings: string[];
  why: string;
}): Promise<CopyOfferResultItem> {
  await delay(COPY_CONTROL_READ_DELAY_MS);
  const found = args.name ? await findTargetOffersByName(args.targetToken, args.name) : null;
  const hint =
    found === null
      ? "Odczyt kontrolny konta docelowego się nie udał."
      : found.length > 0
        ? `Na koncie docelowym ${found.length === 1 ? "jest oferta" : "są oferty"} o tej samej nazwie: ${found.slice(0, 5).join(", ")}${found.length > 5 ? "…" : ""} — jeśli to ta kopia, NIE ponawiaj.`
        : "Odczyt kontrolny nie znalazł na koncie docelowym oferty o tej nazwie, ale Allegro pokazuje nowe oferty z opóźnieniem.";
  return {
    offerId: args.offerId,
    name: args.name,
    ok: false,
    status: "uncertain",
    copied: args.copied,
    skipped: args.skipped,
    warnings: args.warnings,
    possibleOfferIds: found && found.length > 0 ? found.slice(0, 5) : undefined,
    message: `NIE WIADOMO, czy oferta powstała — ${args.why}. ${hint} Sprawdź konto docelowe, zanim skopiujesz ją ponownie.`,
  };
}

/** Ile ofert wolno skopiować w JEDNYM żądaniu (klient dzieli na paczki). */
export const COPY_MAX_OFFERS_PER_REQUEST = 20;
/**
 * Zapas czasu ponad budżet kopiowania, który wolno zużyć na czekanie na
 * aktywację. Trasa ma budżet 265 s pod `maxDuration = 300`, więc 25 s mieści się
 * w różnicy z marginesem na odpowiedź.
 */
const ACTIVATION_GRACE_MS = 25_000;

/**
 * Ile wolno czekać na potwierdzenie aktywacji po kopiowaniu: to, co zostało
 * z budżetu trasy, plus zapas `ACTIVATION_GRACE_MS`; nie mniej niż 5 s i nie
 * więcej niż zwykłe 90 s. Bez budżetu (`Infinity`) — domyślne 90 s.
 */
export function activationPollBudgetMs(remainingMs: number): number | undefined {
  if (!Number.isFinite(remainingMs)) return undefined;
  return Math.min(90_000, Math.max(5_000, remainingMs + ACTIVATION_GRACE_MS));
}

/**
 * Kopiuje WIELE ofert z konta źródłowego na docelowe.
 *
 * Treść (obrazy, opis, parametry, cena, ilość) przenosi 1:1, obrazy przez
 * przeładowanie na konto docelowe. Ustawienia należące do konta — cennik
 * dostawy, zwroty, gwarancja, rękojmia — podstawia z konta DOCELOWEGO:
 * najpierw wskazane wprost przez użytkownika, potem po nazwie, a gdy konto ma
 * tylko jedną pozycję danego typu, to właśnie ją. Kolekcje ustawień pobiera
 * RAZ na całą paczkę.
 *
 * Gdy poproszono o publikację, a oferta powstała nieaktywna bez błędów
 * walidacji, dobija ją JEDNYM zbiorczym poleceniem aktywacji.
 */
export async function copyOffers(opts: {
  offerIds: string[];
  sourceAccountId: string;
  targetAccountId: string;
  publish: boolean;
  fields: CopyOfferFields;
  overrides?: CopyOverrides;
  dryRun: boolean;
  /** Po wyczerpaniu budżetu nie zaczynamy kolejnej oferty (patrz `maxDuration`). */
  timeBudgetMs?: number;
  /**
   * Wołane OD RAZU po utworzeniu każdej oferty (nie w trybie próbnym) — trasa zapisuje
   * wtedy dziennik kopii, zanim paczka się skończy (audyt H2). Nie może rzucać.
   */
  onCreated?: (created: { sourceOfferId: string; newOfferId: string }) => void;
}): Promise<{ results: CopyOfferResultItem[]; resolved: CopyResolvedSettings }> {
  const cfg = getAllegroConfig();
  const source = await getAccountById(opts.sourceAccountId, cfg.env);
  const target = await getAccountById(opts.targetAccountId, cfg.env);

  if (!source)
    throw new AllegroError("Nie znaleziono konta źródłowego.", 400, "no_source");
  if (!target)
    throw new AllegroError("Nie znaleziono konta docelowego.", 400, "no_target");
  if (source.id === target.id)
    throw new AllegroError(
      "Konto źródłowe i docelowe muszą być różne.",
      400,
      "same_account",
    );

  const ids = Array.from(
    new Set(opts.offerIds.map((i) => String(i ?? "").trim()).filter((i) => /^\d+$/.test(i))),
  );
  if (ids.length === 0) {
    throw new AllegroError("Brak poprawnych ID ofert.", 400, "no_offers");
  }

  const sourceToken = await getValidTokenForAccount(source);
  const targetToken = await getValidTokenForAccount(target);
  const cache: SettingsCache = { source: {}, target: {} };
  const overrides = opts.overrides ?? {};

  const results: CopyOfferResultItem[] = [];
  const resolvedSummary: CopyResolvedSettings = {};
  const toActivate: Array<{ sourceOfferId: string; newOfferId: string }> = [];

  const startedAt = Date.now();
  const budget = opts.timeBudgetMs ?? Number.POSITIVE_INFINITY;

  const copyOne = async (offerId: string): Promise<CopyOfferResultItem> => {
    if (Date.now() - startedAt > budget) {
      // Uczciwy raport częściowy zamiast żądania, które ginie w timeoucie.
      return {
        offerId,
        ok: false,
        status: "error",
        copied: [],
        skipped: [],
        warnings: [],
        message:
          "Nie podjęto próby kopiowania (limit czasu żądania) — ponów dla tych ofert.",
      };
    }

    try {
      const out = await copyOneOffer({
        offerId,
        sourceToken,
        targetToken,
        publish: opts.publish,
        fields: opts.fields,
        overrides,
        cache,
        dryRun: opts.dryRun,
      });
      // Podsumowanie paczki: pierwsze ustalenie każdego typu (przy wymuszeniu
      // jest identyczne dla wszystkich ofert, przy dopasowaniu po nazwie może
      // się różnić — wtedy prawdę niesie raport per oferta).
      for (const key of ["shippingRates", "returnPolicy", "warranty", "impliedWarranty"] as const) {
        if (!resolvedSummary[key] && out.resolved[key]) {
          resolvedSummary[key] = out.resolved[key];
        }
      }
      if (!opts.dryRun && out.item.newOfferId && opts.onCreated) {
        try {
          opts.onCreated({ sourceOfferId: offerId, newOfferId: out.item.newOfferId });
        } catch {
          // Dziennik jest pomocniczy — jego błąd nie może zgubić numeru nowej oferty.
        }
      }
      if (out.needsActivation) {
        toActivate.push({
          sourceOfferId: offerId,
          newOfferId: out.needsActivation,
        });
      }
      return out.item;
    } catch (err) {
      return {
        offerId,
        ok: false,
        status: "error",
        copied: [],
        skipped: [],
        warnings: [],
        message:
          err instanceof AllegroError
            ? err.message
            : "Nieoczekiwany błąd kopiowania tej oferty.",
      };
    }
  };

  /*
   * Pierwsza oferta idzie SAMA — wypełnia pamięć ustawień konta docelowego
   * (cenniki, zwroty, rękojmie), żeby kolejne nie pobierały tych samych list
   * równolegle. Reszta COPY_OFFER_CONCURRENCY naraz (wcześniej jedna po drugiej;
   * każda kopia to GET + upload zdjęć + POST, kilka sekund).
   */
  results.push(await copyOne(ids[0]));
  results.push(...(await runWithConcurrency(ids.slice(1), COPY_OFFER_CONCURRENCY, copyOne)));

  // Dobicie aktywacją — JEDNO zbiorcze polecenie dla wszystkich ofert, które
  // powstały nieaktywne, choć poproszono o publikację i nie ma błędów walidacji.
  if (!opts.dryRun && toActivate.length > 0) {
    /*
     * Czekanie na aktywację dostaje TYLKO to, co zostało z budżetu trasy
     * (+ zapas, który budżet zostawia pod `maxDuration`), zamiast stałych 90 s.
     * Kopiowanie bliskie końca budżetu + 90 s czekania przekraczało 300 s —
     * żądanie ginęło, a z nim numery JUŻ UTWORZONYCH ofert (pakiet P3b).
     */
    const pollBudgetMs = activationPollBudgetMs(budget - (Date.now() - startedAt));
    let outcome: BatchOutcome;
    try {
      outcome = await runOfferCommand(
        targetToken,
        toActivate.map((t) => t.newOfferId),
        "offer-publication-commands",
        (offers) => ({
          publication: { action: "ACTIVATE" },
          offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
        }),
        { pollBudgetMs },
      );
    } catch (err) {
      // 🔴 Wyjątek przy aktywacji NIE może zwrócić 500 — oferty są już
      // UTWORZONE, a ich numery zginęłyby z raportu (kolejne „Kopiuj" robiłoby
      // duplikaty). Zostają w raporcie jako nieaktywne, z numerem i ostrzeżeniem.
      const why = err instanceof Error ? err.message : String(err);
      for (const t of toActivate) {
        const item = results.find((r) => r.offerId === t.sourceOfferId);
        if (!item) continue;
        item.status = "INACTIVE";
        item.warnings.push(
          `Oferta ${t.newOfferId} UTWORZONA, ale aktywacja się nie powiodła (${why}) — aktywuj ją w zakładce „Wyłączanie ofert" albo w panelu Allegro.`,
        );
      }
      return { results, resolved: resolvedSummary };
    }
    const failedById = new Map(outcome.errors.map((e) => [e.offerId, e.message]));

    for (const t of toActivate) {
      const item = results.find((r) => r.offerId === t.sourceOfferId);
      if (!item) continue;
      const err = failedById.get(t.newOfferId);
      if (err && outcome.tasks.get(t.newOfferId)?.status !== "SUCCESS") {
        item.status = "INACTIVE";
        item.warnings.push(`Nie udało się aktywować oferty: ${err}`);
      } else if (outcome.tasks.get(t.newOfferId)?.status !== "SUCCESS") {
        // Allegro nie potwierdziło aktywacji TEJ oferty w budżecie czasu (wynik
        // per oferta z zadań, nie z sumy). Meldujemy stan słabszy —
        // niedoszacowanie użytkownik zweryfikuje, przeszacowanie by go oszukało.
        item.status = "ACTIVATING";
        item.warnings.push(
          "Aktywacja zlecona, ale Allegro jeszcze jej nie potwierdziło — sprawdź ofertę za chwilę.",
        );
      } else {
        item.status = "ACTIVE";
        item.editUrl = `https://allegro.pl/oferta/${t.newOfferId}`;
      }
    }
  }

  return { results, resolved: resolvedSummary };
}

// ===================== ZDJĘCIA OFERT (analiza / czyszczenie) =====================

/**
 * Limit czasu jednej próby odczytu/zapisu zdjęć oferty. Odczyt oferty trwa
 * zwykle poniżej sekundy; 25 s zostawia duży zapas, a jednocześnie gwarantuje,
 * że zawieszone połączenie nie zje całego `maxDuration` trasy.
 */
const IMAGE_IO_TIMEOUT_MS = 25_000;

/** Czytelny opis błędu sieci (fetch rzuca zamiast zwrócić odpowiedź). */
function describeNetworkError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    return `brak odpowiedzi Allegro w ${IMAGE_IO_TIMEOUT_MS / 1000} s`;
  }
  return "błąd połączenia z Allegro";
}

/**
 * Pobiera zdjęcia oferty, ROZDZIELAJĄC dwa różne źródła:
 *  - `images` — zdjęcia OFERTY; edytowalne przez PATCH /sale/product-offers/{id},
 *  - `productSet[].product.images` — zdjęcia z KATALOGU produktów Allegro;
 *    należą do produktu, nie do oferty, więc NIE da się ich usunąć z poziomu oferty.
 * Gdy oferta nie ma własnych zdjęć, korzysta wyłącznie z katalogowych i nie ma
 * czego czyścić — sygnalizujemy to flagą `usesCatalogImages`.
 */
export async function getOfferImages(
  accountId: string,
  offerId: string,
): Promise<OfferImagesInfo> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);

  // Kształt oferty czytamy defensywnie niżej — tak jak wcześniej `res.json()`.
  let offer: any;
  try {
    const res = await allegroFetchByToken(
      token,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET" },
      undefined,
      IMAGE_IO_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new AllegroError(
        `Nie udało się pobrać oferty ${offerId}: ${await safeError(res)}`,
        res.status,
        "get_offer_failed",
      );
    }
    offer = await res.json();
  } catch (err) {
    if (err instanceof AllegroError) throw err;
    throw new AllegroError(
      `Nie udało się pobrać oferty ${offerId}: ${describeNetworkError(err)}.`,
      504,
      "get_offer_timeout",
    );
  }

  const toUrl = (img: unknown): string | null => {
    if (typeof img === "string") return img;
    const u = (img as { url?: unknown })?.url;
    return typeof u === "string" ? u : null;
  };

  const images: string[] = Array.isArray(offer?.images)
    ? offer.images.map(toUrl).filter((u: string | null): u is string => !!u)
    : [];

  // Zdjęcia produktu z katalogu (mogą siedzieć w kilku wpisach productSet).
  const catalogImages: string[] = [];
  if (Array.isArray(offer?.productSet)) {
    for (const entry of offer.productSet) {
      const prodImgs = (entry as { product?: { images?: unknown } })?.product
        ?.images;
      if (Array.isArray(prodImgs)) {
        for (const img of prodImgs) {
          const u = toUrl(img);
          if (u) catalogImages.push(u);
        }
      }
    }
  }

  // Zdjęcia wstawione w treść opisu — inne pole, inna ścieżka edycji.
  const descriptionImages: string[] = [];
  const sections = (offer?.description as { sections?: unknown })?.sections;
  if (Array.isArray(sections)) {
    for (const section of sections) {
      const items = (section as { items?: unknown })?.items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const it = item as { type?: unknown; url?: unknown };
        if (String(it?.type ?? "").toUpperCase() === "IMAGE") {
          const u = toUrl(it);
          if (u) descriptionImages.push(u);
        }
      }
    }
  }

  return {
    offerId: String(offer?.id ?? offerId),
    name: String(offer?.name ?? ""),
    status: String(offer?.publication?.status ?? ""),
    images,
    catalogImages,
    usesCatalogImages: images.length === 0 && catalogImages.length > 0,
    descriptionImages,
  };
}

export interface UpdateOfferImagesResult {
  offerId: string;
  /** Ile zdjęć UBYŁO wg odczytu PO zapisie (a nie ile zamierzaliśmy usunąć). */
  removed: number;
  keptUrls: string[];
  /** Czy Allegro potwierdziło zmianę odczytem oferty po zapisie. */
  confirmed: boolean;
  /** Zaznaczone zdjęcia, które PO zapisie nadal są w ofercie. */
  stillPresent: string[];
  /** Zaznaczone zdjęcia, których w ofercie nie było już PRZED zapisem. */
  notFound: string[];
  /** Zaznaczone zdjęcia, których po zapisie w ofercie NIE MA (wg odczytu). */
  removedUrls: string[];
  /** Znacznik kopii zapisanej przed zmianą; brak = zapisu nie było. */
  backupTimestamp?: number;
  /** Uwaga do raportu: brak potwierdzenia albo potwierdzenie mimo błędu. */
  note?: string;
  /** Galeria odczytana PO zapisie (do odświeżenia siatki w UI); brak = odczyt się nie udał. */
  actualImages?: string[];
  /** Sukces, ale Allegro dołożyło zdjęcia, których nie wysłaliśmy (zwykle z karty produktu). */
  warning?: string;
  /**
   * Zaznaczone zdjęcie WRÓCIŁO do galerii po zapisie — Allegro je przywraca
   * (zwykle zdjęcie z karty produktu). Ponawianie nic nie da.
   */
  retryUseless?: boolean;
  /** Zaznaczone zdjęcia z karty produktu — pominięte (Allegro i tak je przywraca). */
  catalogLocked: string[];
}

/**
 * Wynik zapisu listy zdjęć razem z weryfikacją.
 *
 * `patchStatus` trzymamy do diagnostyki: Allegro potrafi przyjąć PATCH kodem
 * **202 Accepted**, co znaczy „przyjęte do przetworzenia", a nie „zapisane".
 * Bez tej liczby w logach nie da się odróżnić zapisu odrzuconego później przez
 * walidację od zapisu, który po prostu nie objął pola `images`.
 */
export interface ImagesPatchOutcome {
  /** Ostatni kod HTTP PATCH-a; 0 = brak odpowiedzi (limit czasu, zerwane połączenie). */
  patchStatus: number;
  confirmed: boolean;
  /** Zdjęcia oferty odczytane PO zapisie; `null` = odczyt się nie udał. */
  actualImages: string[] | null;
  /** Przy potwierdzeniu: czy Allegro zachowało też KOLEJNOŚĆ. */
  orderMatches?: boolean;
  note?: string;
}

/** Odstęp przed powtórnym odczytem, gdy pierwszy nie potwierdził zmiany. */
const VERIFY_IMAGES_RETRY_MS = 2500;

/**
 * Ile razy wysłać ten sam zapis listy zdjęć, zanim uznamy go za niepotwierdzony.
 * Zapis jest idempotentny (lista docelowa, nie różnica), więc powtórka nie może
 * zdublować ani przestawić zdjęć.
 */
const MAX_PATCH_ATTEMPTS = 2;


/**
 * Usuwa wskazane zdjęcia z oferty przez PATCH /sale/product-offers/{id}.
 *
 * Allegro stosuje dla tablic zasadę „wszystko albo nic": przesyłamy PEŁNĄ listę
 * zdjęć, które mają ZOSTAĆ (w niezmienionej kolejności) — brakujące są usuwane.
 * Istniejące URL-e allegroimg.com można reużyć, więc nie potrzeba POST /sale/images.
 *
 * ZABEZPIECZENIA (wymuszane tutaj, nie tylko w UI):
 *  1. oferta musi zachować co najmniej jedno zdjęcie,
 *  2. pierwszego zdjęcia (miniatury) nie usuwamy bez `allowThumbnailRemoval`,
 *  3. przed zmianą zapisujemy kopię oryginalnej listy URL-i.
 */
export async function removeOfferImages(opts: {
  accountId: string;
  offerId: string;
  removeUrls: string[];
  allowThumbnailRemoval: boolean;
}): Promise<UpdateOfferImagesResult> {
  const info = await getOfferImages(opts.accountId, opts.offerId);

  if (info.usesCatalogImages) {
    throw new AllegroError(
      "Oferta korzysta ze zdjęć z katalogu produktów — nie można ich usunąć z poziomu oferty.",
      400,
      "catalog_images",
    );
  }
  if (info.images.length === 0) {
    throw new AllegroError(
      "Oferta nie ma własnych zdjęć do usunięcia.",
      400,
      "no_images",
    );
  }

  const toRemove = new Set(opts.removeUrls);
  // Zaznaczenie z UI bywa nieaktualne (np. drugie kliknięcie po udanym
  // usunięciu). Takich adresów nie ma w ofercie — raportujemy je wprost,
  // zamiast milczeć, że „część zaznaczenia" nic nie zrobiła.
  const notFound = [...toRemove].filter((u) => !info.images.includes(u));
  // Zdjęcia z karty produktu Allegro przywraca na koniec galerii po każdym
  // zapisie (logi 3.11) — nie wysyłamy ich do usunięcia, raportujemy osobno.
  // Inaczej zapis tylko przestawiałby kolejność galerii.
  const { locked: catalogLocked } = splitCatalogLocked(
    [...toRemove].filter((u) => info.images.includes(u)),
    info.catalogImages,
  );
  for (const u of catalogLocked) toRemove.delete(u);
  const thumbnail = info.images[0];
  if (toRemove.has(thumbnail) && !opts.allowThumbnailRemoval) {
    throw new AllegroError(
      "Pierwsze zdjęcie (miniatura) wymaga osobnego potwierdzenia — pominięto ofertę.",
      400,
      "thumbnail_protected",
    );
  }

  const keptUrls = info.images.filter((u) => !toRemove.has(u));
  if (keptUrls.length === 0) {
    throw new AllegroError(
      "Wszystkie zdjęcia oznaczono do usunięcia — wymagana ręczna weryfikacja. Oferta musi zachować co najmniej jedno zdjęcie.",
      400,
      "would_remove_all",
    );
  }
  const removed = info.images.length - keptUrls.length;
  if (removed === 0) {
    // Nic do zapisu — i celowo BEZ kopii: kopia stanu „po usunięciu"
    // przykryłaby tę sprzed usunięcia i „Przywróć" nie miałoby czego cofać.
    return {
      offerId: info.offerId,
      removed: 0,
      keptUrls,
      confirmed: true,
      stillPresent: [],
      notFound,
      removedUrls: [],
      catalogLocked,
    };
  }

  // Kopia PRZED modyfikacją — bez niej nie ma z czego przywracać. Nieudany
  // zapis kopii rzuca wyjątkiem i zatrzymuje usuwanie tej oferty.
  const backupTimestamp = await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
    reason: "remove",
  });

  const outcome = await patchOfferImages(opts.accountId, opts.offerId, keptUrls, info.images);

  /*
   * Liczbę usuniętych zdjęć raportujemy z ODCZYTU PO ZAPISIE (ile ZAZNACZONYCH
   * faktycznie zniknęło), a nie z własnego zamiaru ani z różnicy długości
   * galerii. Porównujemy po identyfikatorze pliku (`imageId`) — Allegro potrafi
   * oddać ten sam plik pod adresem z inną końcówką. Gdy odczytu nie było, nie
   * zgadujemy „udało się" — oferta idzie do raportu jako niepotwierdzona.
   */
  const after = outcome.actualImages;
  const fileKey = (u: string) => imageId(u) ?? u;
  const afterKeys = after === null ? null : new Set(after.map(fileKey));
  const selectedPresent = [...toRemove].filter((u) => info.images.includes(u));
  const stillPresent =
    afterKeys === null ? [] : selectedPresent.filter((u) => afterKeys.has(fileKey(u)));
  const removedUrls =
    afterKeys === null ? [] : selectedPresent.filter((u) => !afterKeys.has(fileKey(u)));

  /*
   * Allegro DOKŁADA do galerii stare zdjęcie (zwykle z karty produktu) na koniec
   * — ten sam mechanizm co przy podmianie (15.10) i w zakładce 09. Ocena jak
   * tam (`verifyGallery`): wszystkie zachowane zdjęcia są, w naszej kolejności,
   * a żadne zaznaczone nie wróciło → sukces z ostrzeżeniem. Zaznaczone zdjęcie,
   * które wróciło, to „niepotwierdzone" z informacją, że ponawianie nic nie da.
   */
  let confirmed = outcome.confirmed;
  let warning: string | undefined;
  let retryUseless = false;
  if (!confirmed && after) {
    const verdict = verifyGallery(keptUrls, after);
    console.error("[cleanup] usuwanie: galeria po zapisie inna niż wysłana", {
      offerId: info.offerId,
      ocena: verdict.kind,
      wrocilo: stillPresent,
      przed: info.images,
      wyslano: keptUrls,
      poZapisie: after,
      karta: info.catalogImages,
    });
    // Zapis PRZETWORZONY (galeria już nie jest taka jak przed nim), a zaznaczone
    // zdjęcie i tak jest — Allegro je przywraca. Gdy galeria jest dokładnie taka
    // jak przed zapisem, Allegro zapisu nie wykonało i ponowienie ma sens.
    const processed =
      after.length !== info.images.length ||
      after.some((u, i) => fileKey(u) !== fileKey(info.images[i]));
    if (stillPresent.length > 0) {
      retryUseless = processed && verdict.kind !== "mismatch";
    } else if (verdict.kind === "exact" || verdict.kind === "extra") {
      confirmed = true;
      if (verdict.kind === "extra") {
        warning = `Allegro dołożyło do galerii ${verdict.extra.length} zdj., których nie wysłaliśmy — zwykle to zdjęcie z karty produktu, którego z poziomu oferty nie da się usunąć.`;
      }
    }
  }

  return {
    offerId: info.offerId,
    removed: removedUrls.length,
    keptUrls,
    confirmed,
    stillPresent,
    notFound,
    removedUrls,
    backupTimestamp,
    note: outcome.note,
    actualImages: after ?? undefined,
    warning,
    retryUseless: retryUseless || undefined,
    catalogLocked,
  };
}

/**
 * Wysyła PATCH z listą zdjęć oferty (tablica URL-i — stringów). Nie wysyłamy
 * żadnych innych pól, żeby nie ruszać reszty oferty.
 */
export async function patchOfferImages(
  accountId: string,
  offerId: string,
  images: string[],
  /**
   * Galeria SPRZED zapisu (opcjonalnie). Gdy odczyt po zapisie różni się i od
   * wysłanej listy, i od stanu sprzed — Allegro zapis już PRZETWORZYŁO, tylko po
   * swojemu (np. zostawiło zdjęcie z karty produktu). Czekanie 2,5 s i drugi
   * zapis niczego wtedy nie zmieniają (logi 12–13.10: zawsze `prob: 2` bez
   * zmiany), a kosztowały ~5 s na ofertę — przerywamy od razu. Wynik nadal jest
   * „niepotwierdzony"; zmienia się tylko czas.
   */
  before?: string[],
): Promise<ImagesPatchOutcome> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);

  /*
   * ZAPIS + ODCZYT POTWIERDZAJĄCY.
   *
   * Wcześniej „sukces" znaczył tylko tyle, że Allegro nie zwróciło kodu błędu —
   * ta sama pułapka, którą naprawiono w Duplikatach (sekcja 9 w CLAUDE.md):
   * awaria udawała wynik, a użytkownik dostawał komunikat o usunięciu zdjęć,
   * które w ofercie zostawały.
   *
   * Przebieg jednej próby: PATCH → odczyt od razu (zapis synchroniczny, HTTP 200,
   * potwierdza się natychmiast i nie kosztuje zwłoki) → gdy się nie zgadza,
   * odczekaj i przeczytaj raz jeszcze (HTTP 202 bywa przetwarzany asynchronicznie).
   *
   * Druga próba wysyła TEN SAM zapis ponownie. Jest to bezpieczne, bo przesyłamy
   * LISTĘ DOCELOWĄ, a nie różnicę: powtórka albo dokłada brakujący zapis, albo
   * jest pustą operacją. Dzięki temu zdjęcie ma realną szansę zniknąć, zamiast
   * tylko trafić do raportu jako niepotwierdzone.
   */
  /*
   * BŁĄD 5xx ALBO BRAK ODPOWIEDZI (limit czasu, zerwane połączenie) nie
   * rozstrzyga niczego: Allegro mogło zapis wykonać i dopiero potem stracić
   * połączenie. Wcześniej taki przypadek szedł prosto do raportu jako „błąd",
   * bez odczytu — zdjęcie mogło zniknąć, a raport mówił, że nie.
   * Teraz o wyniku decyduje ODCZYT oferty; powtórka zapisu jest bezpieczna,
   * bo wysyłamy listę docelową, nie różnicę.
   *
   * Odmowa 4xx (walidacja, brak uprawnień, 429 po wyczerpaniu ponowień)
   * jest rozstrzygająca — Allegro zapisu nie przyjęło — i przerywa od razu.
   */
  let patchStatus = 0;
  let actual: string[] | null = null;
  let confirmed = false;
  let lastFailure: { status: number; detail: string } | null = null;
  let attempts = 0;

  for (let attempt = 1; attempt <= MAX_PATCH_ATTEMPTS; attempt++) {
    attempts = attempt;
    let res: Response | null = null;
    try {
      res = await allegroFetchByToken(
        token,
        `/sale/product-offers/${encodeURIComponent(offerId)}`,
        { method: "PATCH", body: JSON.stringify({ images }) },
        undefined,
        IMAGE_IO_TIMEOUT_MS,
      );
    } catch (err) {
      lastFailure = { status: 0, detail: describeNetworkError(err) };
    }

    if (res) {
      patchStatus = res.status;
      if (res.status === 200 || res.status === 202) {
        lastFailure = null;
      } else if (res.status >= 500) {
        lastFailure = { status: res.status, detail: await safeError(res) };
      } else {
        const detail = await safeError(res);
        throw new AllegroError(
          `Allegro odrzuciło zmianę zdjęć oferty ${offerId}: ${detail}`,
          res.status,
          "patch_images_failed",
        );
      }
    }

    actual = await readOfferImageUrls(accountId, offerId);
    confirmed = actual !== null && sameImageMultiset(actual, images);
    if (confirmed) break;

    // Nieudany ODCZYT rzadko naprawia się powtórzeniem, a kosztuje czas
    // (ta sama zasada co w `verifyEnded` w lib/dedup-apply.ts).
    if (actual === null) break;

    // Zapis przetworzony, ale inaczej niż wysłany — powtórka nic nie da.
    // „Przetworzony" = galeria nie jest już DOKŁADNIE taka jak przed zapisem
    // (także sama zmiana kolejności: usunięte zdjęcie, które wróciło na koniec).
    if (!lastFailure && before && !sameImageOrder(actual, before)) break;

    if (!lastFailure) {
      // Zapis przyjęty, ale jeszcze niewidoczny (HTTP 202 bywa asynchroniczny).
      await delay(VERIFY_IMAGES_RETRY_MS);
      actual = await readOfferImageUrls(accountId, offerId);
      confirmed = actual !== null && sameImageMultiset(actual, images);
      if (confirmed) break;
      if (actual === null) break;
    }
  }

  const failureText = lastFailure
    ? lastFailure.status
      ? `HTTP ${lastFailure.status}: ${lastFailure.detail}`
      : lastFailure.detail
    : "";

  // Allegro zgłosiło błąd, a odczyt pokazuje, że zmiany NIE MA — to jest
  // rozstrzygnięta odmowa, nie „niepotwierdzone".
  // „Bez zmian" wolno powiedzieć tylko po porównaniu z galerią SPRZED zapisu (audyt 10.11, L3):
  // błąd + galeria inna niż przed zapisem = zmiana weszła częściowo → „niepotwierdzone", nie odmowa.
  const unchanged = actual !== null && before ? sameImageOrder(actual, before) : null;
  if (!confirmed && lastFailure && actual !== null && unchanged !== false) {
    console.error("[cleanup] PATCH images odrzucony (błąd + odczyt bez zmiany)", {
      offerId,
      blad: failureText,
      prob: MAX_PATCH_ATTEMPTS,
      porownanoZPrzed: unchanged === true,
    });
    throw new AllegroError(
      unchanged
        ? `Allegro nie zapisało zmiany zdjęć oferty ${offerId} (${failureText}). Odczyt oferty potwierdza, że zdjęcia są bez zmian.`
        : `Allegro nie zapisało zmiany zdjęć oferty ${offerId} (${failureText}). Odczyt oferty nie pokazuje wysłanego zestawu (jest ${actual.length}, wysłano ${images.length}) — sprawdź ofertę przed ponowieniem.`,
      lastFailure.status || 504,
      "patch_images_failed",
    );
  }

  const orderMatches =
    confirmed && actual !== null ? sameImageOrder(actual, images) : undefined;

  let note: string | undefined;
  if (!confirmed) {
    note =
      actual === null
        ? lastFailure
          ? `Allegro zgłosiło problem (${failureText}), a odczytu oferty nie udało się wykonać — stan zdjęć jest NIEZNANY. Wczytaj ofertę ponownie przed ponowieniem.`
          : "Nie udało się odczytać oferty po zapisie, więc zmiana jest niepotwierdzona."
        : lastFailure
          ? `Allegro zgłosiło problem (${failureText}), a galeria oferty zmieniła się inaczej, niż wysłano (jest ${actual.length} zdjęć, wysłano ${images.length}) — zmiana NIEPOTWIERDZONA. Wczytaj ofertę ponownie przed ponowieniem.`
          : `Allegro przyjęło zmianę (HTTP ${patchStatus}), ale po dwóch próbach oferta ma ${actual.length} zdjęć zamiast ${images.length}.`;
  } else if (lastFailure) {
    note = `Allegro zgłosiło problem (${failureText}), ale odczyt oferty potwierdza zapis.`;
  } else if (orderMatches === false) {
    note =
      "Zdjęcia zapisane, ale Allegro ustawiło je w innej kolejności niż wysłana.";
  }

  const outcome: ImagesPatchOutcome = {
    patchStatus,
    confirmed,
    actualImages: actual,
    orderMatches,
    note,
  };

  if (!confirmed || lastFailure || orderMatches === false) {
    // Log diagnostyczny — po nim widać w `vercel logs`, czy Allegro odpowiada
    // 202 (przetwarzanie asynchroniczne), czy 200 i mimo to nie zapisuje pola.
    console.error(
      confirmed
        ? "[cleanup] PATCH images potwierdzony z zastrzeżeniem"
        : "[cleanup] PATCH images bez potwierdzenia",
      {
        offerId,
        patchStatus,
        blad: failureText || undefined,
        prob: attempts,
        wyslano: images.length,
        poZapisie: actual === null ? "brak odczytu" : actual.length,
        kolejnosc: orderMatches,
      },
    );
  }

  return outcome;
}

/** Odczyt samej listy zdjęć oferty; `null`, gdy odczyt się nie powiódł. */
async function readOfferImageUrls(
  accountId: string,
  offerId: string,
): Promise<string[] | null> {
  try {
    const info = await getOfferImages(accountId, offerId);
    return info.images;
  } catch {
    return null;
  }
}

// ---- PODMIANA ZDJĘCIA (wgranie pliku z dysku) -------------------------------

/**
 * Formaty przyjmowane przez `POST /sale/images` w wariancie binarnym
 * (potwierdzone w specyfikacji OpenAPI Allegro: requestBody OfferImageUploadRequest).
 */
export const ALLEGRO_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type AllegroImageType = (typeof ALLEGRO_IMAGE_TYPES)[number];

export function isAllegroImageType(value: string): value is AllegroImageType {
  return (ALLEGRO_IMAGE_TYPES as readonly string[]).includes(value);
}

export interface UploadedImage {
  url: string;
  /**
   * Kiedy Allegro USUNIE wgrany plik, jeśli nie zostanie użyty w ofercie
   * („We will remove it unless you use it in your offer"). Dlatego wgranie
   * i PATCH oferty robimy w jednym przebiegu, bez przerwy na potwierdzanie.
   */
  expiresAt?: string;
}

/**
 * Wgrywa plik zdjęcia na serwery Allegro i zwraca jego docelowy adres.
 *
 * WAŻNE: leci na OSOBNĄ domenę (`uploadBase`), nie na api.allegro.pl — tak
 * wymaga dokumentacja. Zwrócony adres jest tymczasowy do momentu użycia go
 * w ofercie.
 */
export async function uploadOfferImageBinary(opts: {
  accountId: string;
  data: ArrayBuffer;
  contentType: AllegroImageType;
}): Promise<UploadedImage> {
  const cfg = getAllegroConfig();
  const res = await allegroFetchForAccount(
    opts.accountId,
    `${cfg.uploadBase}/sale/images`,
    {
      method: "POST",
      headers: { "Content-Type": opts.contentType },
      body: opts.data,
    },
    UPLOAD_TIMEOUT_MS,
  );

  if (res.status === 201 || res.status === 200) {
    const data = await res.json().catch(() => ({}));
    const url =
      typeof data?.location === "string"
        ? data.location
        : typeof data?.url === "string"
          ? data.url
          : "";
    if (!url) {
      throw new AllegroError(
        "Allegro przyjęło plik, ale nie zwróciło jego adresu.",
        502,
        "upload_no_location",
      );
    }
    return {
      url,
      expiresAt: typeof data?.expiresAt === "string" ? data.expiresAt : undefined,
    };
  }

  // Kody z dokumentacji tłumaczymy na komunikaty, z których da się coś wywnioskować.
  if (res.status === 413) {
    throw new AllegroError(
      "Plik jest za duży dla Allegro (odpowiedź 413). Zmniejsz zdjęcie i spróbuj ponownie.",
      413,
      "image_too_big",
    );
  }
  if (res.status === 415) {
    throw new AllegroError(
      "Allegro nie przyjmuje tego formatu pliku. Dozwolone: JPEG, PNG, WEBP.",
      415,
      "image_unsupported_type",
    );
  }
  if (res.status === 422) {
    throw new AllegroError(
      `Serwer zdjęć Allegro odrzucił plik: ${await readAllegroError(res)}`,
      422,
      "image_rejected",
    );
  }
  throw new AllegroError(
    `Nie udało się wgrać zdjęcia do Allegro: ${await readAllegroError(res)}`,
    res.status,
    "upload_failed",
  );
}

export interface ReplaceImageOutcome {
  offerId: string;
  position: number;
  oldUrl: string;
  newUrl: string;
  /** Pełna nowa lista zdjęć oferty (to, co poszło w PATCH-u). */
  images: string[];
  /** Znacznik kopii zapisanej przed podmianą. */
  backupTimestamp: number;
  /** Galeria odczytana z Allegro PO zapisie (może mieć zdjęcia, których nie wysłaliśmy). */
  actualImages?: string[];
  /** Zapis przyjęty, ale Allegro ułożyło galerię po swojemu — opis dla użytkownika. */
  warning?: string;
}

/**
 * Podmienia JEDNO zdjęcie oferty na wskazanej pozycji (1 = miniatura).
 *
 * Liczba i kolejność zdjęć zostają bez zmian — zmienia się wyłącznie jeden
 * adres na liście. Zabezpieczenia są takie same jak przy usuwaniu:
 *  1. oferta ze zdjęciami z katalogu produktów jest pomijana,
 *  2. podmiana MINIATURY wymaga osobnego potwierdzenia (widać ją na listach ofert),
 *  3. przed zmianą zapisujemy kopię starej listy — jest z czego cofnąć.
 */
export async function replaceOfferImage(opts: {
  accountId: string;
  offerId: string;
  position: number;
  newUrl: string;
  allowThumbnailReplacement: boolean;
  /** Adres, który MA stać pod `position`; inny = galeria zmieniła się od wczytania. */
  expectedUrl?: string;
}): Promise<ReplaceImageOutcome> {
  const info = await getOfferImages(opts.accountId, opts.offerId);

  if (info.usesCatalogImages) {
    throw new AllegroError(
      "Oferta korzysta ze zdjęć z katalogu produktów — nie można ich podmienić z poziomu oferty.",
      400,
      "catalog_images",
    );
  }
  if (info.images.length === 0) {
    throw new AllegroError(
      "Oferta nie ma własnych zdjęć do podmiany.",
      400,
      "no_images",
    );
  }
  if (!Number.isInteger(opts.position) || opts.position < 1) {
    throw new AllegroError("Nieprawidłowa pozycja zdjęcia.", 400, "bad_position");
  }
  if (opts.position > info.images.length) {
    throw new AllegroError(
      `Oferta ma ${info.images.length} zdjęć, więc pozycja ${opts.position} nie istnieje.`,
      400,
      "bad_position",
    );
  }
  if (opts.position === 1 && !opts.allowThumbnailReplacement) {
    throw new AllegroError(
      "Podmiana pierwszego zdjęcia (miniatury) wymaga osobnego potwierdzenia — pominięto ofertę.",
      400,
      "thumbnail_protected",
    );
  }

  const oldUrl = info.images[opts.position - 1];
  if (opts.expectedUrl && oldUrl !== opts.expectedUrl) {
    throw new AllegroError(
      `Pod pozycją ${opts.position} jest teraz inne zdjęcie niż wskazane — galeria oferty zmieniła się od wczytania. Wczytaj zdjęcia ponownie.`,
      409,
      "stale_position",
    );
  }
  const images = info.images.map((url, i) =>
    i === opts.position - 1 ? opts.newUrl : url,
  );

  // Kopia PRZED modyfikacją — bez niej nie ma z czego cofnąć.
  const backupTimestamp = await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
    reason: "replace",
  });

  const outcome = await patchOfferImages(opts.accountId, opts.offerId, images, info.images);

  /*
   * 14.10 (produkcja, 9 podmian z rzędu): Allegro przyjmuje nowe zdjęcie i stawia
   * je na właściwym miejscu, ale w galerii zostaje JEDNO zdjęcie więcej, niż
   * wysłaliśmy (wysłano N, po zapisie N+1). Ten sam mechanizm co w zakładce 09
   * (13.10): Allegro zostawia poprzednie zdjęcie na końcu galerii — najpewniej
   * zdjęcie z karty produktu, którego z poziomu oferty nie da się usunąć.
   * Wcześniej każda taka podmiana kończyła się błędem „niepotwierdzone” mimo
   * udanej zmiany. Ocena jak w zakładce 09 (`verifyGallery`, po identyfikatorze
   * pliku): nasze zdjęcia są, w naszej kolejności, miniatura się zgadza →
   * sukces z ostrzeżeniem. Inaczej — nadal błąd.
   */
  let actualImages: string[] | undefined;
  let warning: string | undefined;
  if (!outcome.confirmed && outcome.actualImages) {
    const verdict = verifyGallery(images, outcome.actualImages);
    console.error("[cleanup] podmiana: galeria po zapisie inna niż wysłana", {
      offerId: info.offerId,
      ocena: verdict.kind,
      przed: info.images,
      wyslano: images,
      poZapisie: outcome.actualImages,
    });
    if (verdict.kind === "exact" || verdict.kind === "extra") {
      actualImages = outcome.actualImages;
      const oldId = imageId(oldUrl) ?? oldUrl;
      const oldKept = verdict.extra.some((u) => (imageId(u) ?? u) === oldId);
      if (verdict.kind === "extra") {
        warning = oldKept
          ? `Nowe zdjęcie jest na pozycji ${opts.position}, ale Allegro zostawiło też poprzednie zdjęcie na końcu galerii — zwykle to zdjęcie z karty produktu, którego z poziomu oferty nie da się usunąć.`
          : `Nowe zdjęcie jest na pozycji ${opts.position}, ale Allegro dołożyło do galerii ${verdict.extra.length} zdjęć, których nie wysłaliśmy.`;
      }
    }
  }
  // Zapis potwierdzony z zastrzeżeniem (Allegro zgłosiło problem albo ułożyło zdjęcia w innej
  // kolejności) — nota z `patchOfferImages` nie może ginąć po drodze (audyt 10.11, L37).
  if (outcome.confirmed && outcome.note) warning = outcome.note;
  if (!outcome.confirmed && !actualImages) {
    const accepted = outcome.patchStatus === 200 || outcome.patchStatus === 202;
    throw new AllegroError(
      accepted || !outcome.note
        ? `Allegro przyjęło podmianę zdjęcia w ofercie ${info.offerId} (HTTP ${outcome.patchStatus}), ale odczyt po zapisie tego nie potwierdził. SPRAWDŹ ofertę przed ponowieniem — powtórka wgra plik drugi raz.`
        : `Podmiana zdjęcia w ofercie ${info.offerId} niepotwierdzona: ${outcome.note} SPRAWDŹ ofertę przed ponowieniem — powtórka wgra plik drugi raz.`,
      502,
      "patch_unconfirmed",
    );
  }
  return {
    offerId: info.offerId,
    position: opts.position,
    oldUrl,
    newUrl: opts.newUrl,
    images,
    backupTimestamp,
    actualImages,
    warning,
  };
}

/** „1 zdjęcie / 2 zdjęcia / 5 zdjęć" — do komunikatów przywracania. */
function plPhotos(n: number): string {
  if (n === 1) return "1 zdjęcie";
  const d = n % 10;
  const h = n % 100;
  return `${n} ${d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? "zdjęcia" : "zdjęć"}`;
}

/**
 * Przywraca zdjęcia oferty z zapisanej kopii (albo — przy `dryRun` — tylko
 * pokazuje, co by się stało).
 *
 * Kolejność kroków:
 *  1. kopia: wskazana znacznikiem czasu albo najnowsza przywracalna,
 *  2. ŚWIEŻY odczyt galerii z Allegro,
 *  3. plan (`lib/image-restore-plan.ts`): po usunięciu — usunięte zdjęcia
 *     wracają na swoje pozycje, reszta galerii zostaje; po podmianie i dla
 *     starych kopii — galeria wraca dokładnie do listy z kopii,
 *  4. tryb próbny kończy się tutaj — nic nie jest zapisywane,
 *  5. KOPIA STANU SPRZED PRZYWRÓCENIA (`before-restore`) — samo przywrócenie
 *     też da się cofnąć; wcześniej nadpisywało galerię bez śladu,
 *  6. PATCH z odczytem potwierdzającym (`patchOfferImages`),
 *  7. gdy Allegro ODRZUCI adresy z kopii (4xx) — np. plik odpięty od oferty
 *     wygasł po stronie Allegro — jedna próba ponownego wgrania brakujących
 *     zdjęć z ich publicznych adresów i zapis z nowymi adresami na tych samych
 *     pozycjach. ⚠️ Nie sprawdzone na żywym Allegro (atrapa w testach).
 */
export async function restoreOfferImagesFromBackup(opts: {
  accountId: string;
  offerId: string;
  backupTimestamp?: number;
  dryRun: boolean;
  /**
   * Pełne przywrócenie: galeria wraca DOKŁADNIE do listy z kopii, także przy kopii po
   * usunięciu (audyt 10.11, M4). Wybór użytkownika, gdy w galerii są zdjęcia spoza kopii.
   */
  exact?: boolean;
}): Promise<RestoreImagesResult> {
  const backup = await getImageBackup(
    opts.offerId,
    opts.accountId,
    opts.backupTimestamp,
  );
  if (!backup || backup.images.length === 0) {
    throw new AllegroError(
      typeof opts.backupTimestamp === "number"
        ? `Nie znaleziono wskazanej kopii zdjęć oferty ${opts.offerId} (mogła wypaść z magazynu).`
        : `Brak zapisanej kopii zdjęć dla oferty ${opts.offerId}.`,
      404,
      "no_backup",
    );
  }

  const info = await getOfferImages(opts.accountId, opts.offerId);
  const plan = planImageRestore(
    info.images,
    opts.exact ? { images: backup.images, reason: undefined } : backup,
  );
  const base: RestoreImagesResult = {
    offerId: info.offerId,
    status: "dry-run",
    name: info.name || backup.name,
    backupTimestamp: backup.timestamp,
    backupReason: backup.reason,
    currentImages: info.images,
    targetImages: plan.target,
    restoredUrls: plan.restored,
    droppedUrls: plan.dropped,
    extraUrls: plan.mode === "reinsert" && plan.extra.length > 0 ? plan.extra : undefined,
    matchesBackup: plan.matchesBackup,
    exact: opts.exact ? true : undefined,
  };

  if (plan.noop) {
    return {
      ...base,
      status: "skipped",
      // „Jak w kopii" wolno powiedzieć tylko przy zgodności co do kolejności (M4).
      message: plan.matchesBackup
        ? "Galeria jest już taka jak w kopii — nie ma czego przywracać."
        : "W galerii są już wszystkie zdjęcia z kopii, ale galeria różni się od niej (inna kolejność albo zdjęcia spoza kopii) — w tym trybie nie ma czego przywracać.",
    };
  }
  if (opts.dryRun) {
    return {
      ...base,
      status: "dry-run",
      message:
        plan.mode === "reinsert"
          ? `${plan.restored.length === 1 ? "Wróci" : "Wrócą"} ${plPhotos(plan.restored.length)} na dawne pozycje; pozostałe zdjęcia zostają.` +
            (plan.extra.length > 0
              ? ` W galerii zostanie też ${plPhotos(plan.extra.length)} spoza kopii.`
              : "")
          : `Galeria wróci dokładnie do stanu z kopii (${plPhotos(plan.target.length)}).`,
    };
  }

  // Kopia stanu sprzed przywrócenia — bez niej przywrócenie byłoby nieodwracalne.
  await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
    reason: "before-restore",
  });

  let target = plan.target;
  const reuploaded: { from: string; to: string }[] = [];
  let outcome: ImagesPatchOutcome;
  try {
    outcome = await patchOfferImages(opts.accountId, opts.offerId, target);
  } catch (err) {
    const rejectedByAllegro =
      err instanceof AllegroError &&
      err.code === "patch_images_failed" &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 429;
    if (!rejectedByAllegro || plan.restored.length === 0) throw err;

    // Allegro nie przyjęło starych adresów — wgrywamy te zdjęcia ponownie.
    const cfg = getAllegroConfig();
    const account = await getAccountById(opts.accountId, cfg.env);
    if (!account) throw err;
    const token = await getValidTokenForAccount(account);
    const failed: string[] = [];
    for (const url of plan.restored) {
      const fresh = await uploadImageByToken(token, url);
      if (fresh) reuploaded.push({ from: url, to: fresh });
      else failed.push(url);
    }
    if (failed.length > 0) {
      throw new AllegroError(
        `${(err as AllegroError).message} Ponowne wgranie zdjęć z kopii też się nie udało (${failed.length} z ${plan.restored.length}) — pliku nie da się już pobrać spod adresu z kopii: ${failed.join(", ")}. Galeria bez zmian.`,
        (err as AllegroError).status,
        "restore_images_unavailable",
      );
    }
    const swap = new Map(reuploaded.map((r) => [r.from, r.to]));
    target = target.map((u) => swap.get(u) ?? u);
    outcome = await patchOfferImages(opts.accountId, opts.offerId, target);
  }

  const result: RestoreImagesResult = {
    ...base,
    targetImages: target,
    reuploaded: reuploaded.length > 0 ? reuploaded : undefined,
  };
  /*
   * Ocena po identyfikatorze pliku (`verifyGallery`), a nie dosłowne porównanie
   * adresów: Allegro dokłada stare zdjęcie z karty produktu na koniec galerii
   * albo oddaje plik pod adresem z inną końcówką — przywrócenie się udało,
   * a raport mówił „niepotwierdzone" (audyt B, 19.10).
   */
  let leftWarning = "";
  if (!outcome.confirmed && outcome.actualImages) {
    const verdict = verifyGallery(target, outcome.actualImages);
    console.error("[cleanup] przywracanie: galeria po zapisie inna niż wysłana", {
      offerId: info.offerId,
      ocena: verdict.kind,
      wyslano: target,
      poZapisie: outcome.actualImages,
    });
    if (verdict.kind === "exact" || verdict.kind === "extra") {
      result.targetImages = outcome.actualImages;
      outcome = { ...outcome, confirmed: true };
      if (verdict.kind === "extra") {
        leftWarning = `Allegro zostawiło w galerii ${plPhotos(verdict.extra.length)} spoza kopii (zwykle zdjęcie z karty produktu, którego z oferty nie da się usunąć).`;
      }
    }
  }
  if (!outcome.confirmed) {
    return {
      ...result,
      status: "pending",
      message: `Allegro nie potwierdziło przywrócenia. ${outcome.note ?? ""} Kopia NIE została utracona — sprawdź ofertę i ponów.`.trim(),
    };
  }
  const extra = [
    reuploaded.length > 0
      ? `Wgrano ponownie: ${plPhotos(reuploaded.length)} (nowy adres — stary Allegro odrzuciło).`
      : "",
    leftWarning,
    outcome.note ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...result,
    status: "ok",
    message:
      `Przywrócono ${plPhotos(plan.restored.length)} — potwierdzone odczytem z Allegro.` +
      (plan.dropped.length > 0
        ? ` Zdjęto dodane po kopii: ${plPhotos(plan.dropped.length)}.`
        : "") +
      (extra ? ` ${extra}` : ""),
  };
}

// ===================== WYŁĄCZANIE / WZNAWIANIE OFERT =====================

const PUBLICATION_BATCH = 1000; // limit ofert na jedno polecenie publikacji
/** Ile poleceń (paczek po 1000) wysyłamy i śledzimy naraz. */
const COMMAND_PUT_CONCURRENCY = 4;

/** Pobiera listę ofert konta (do modala „Wybierz z listy"). */
export async function listOffersForAccount(
  accountId: string,
  opts: {
    phrase?: string;
    statuses?: string[];
    limit?: number;
    offset?: number;
  } = {},
): Promise<ListOffersResponse> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);

  const params = new URLSearchParams();
  params.set("limit", String(Math.min(Math.max(opts.limit ?? 100, 1), 1000)));
  params.set("offset", String(Math.max(opts.offset ?? 0, 0)));
  if (opts.phrase?.trim()) params.set("name", opts.phrase.trim());
  for (const s of opts.statuses ?? []) {
    if (s) params.append("publication.status", s);
  }

  const res = await allegroFetchByToken(
    token,
    `/sale/offers?${params.toString()}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new AllegroError(
      `Nie udało się pobrać listy ofert: ${await safeError(res)}`,
      res.status,
      "list_offers_failed",
    );
  }
  const data = await res.json();
  const raw: unknown[] = Array.isArray(data?.offers) ? data.offers : [];
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const str = (v: unknown): string | undefined => {
    const text = String(v ?? "").trim();
    return text ? text : undefined;
  };
  const offers: OfferListItem[] = raw.map((o) => {
    const off = o as {
      id?: unknown;
      name?: unknown;
      publication?: { status?: unknown; startedAt?: unknown };
      sellingMode?: { price?: { amount?: unknown; currency?: unknown } };
      stock?: { available?: unknown; sold?: unknown };
      stats?: { watchersCount?: unknown; visitsCount?: unknown };
      external?: { id?: unknown };
      primaryImage?: { url?: unknown };
      category?: { id?: unknown };
    };
    const amount = off?.sellingMode?.price?.amount;
    const currency = off?.sellingMode?.price?.currency;
    return {
      id: String(off?.id ?? ""),
      name: String(off?.name ?? ""),
      status: String(off?.publication?.status ?? ""),
      price: amount != null ? String(amount) : undefined,
      currency: currency != null ? String(currency) : undefined,
      stockAvailable:
        typeof off?.stock?.available === "number"
          ? off.stock.available
          : undefined,
      // Poniżej pola DOKŁADANE dla zakładki „Duplikaty ofert" (kontekst do
      // ręcznej oceny). Wszystkie opcjonalne — istniejące zakładki ich nie
      // czytają, więc dopisek nie zmienia ich zachowania.
      // ⚠️ `stock.sold` to sprzedaż z OSTATNICH 30 DNI (tak podaje Allegro),
      // nie z całego życia oferty — stąd nazwa pola.
      sold30d: num(off?.stock?.sold),
      startedAt: str(off?.publication?.startedAt),
      watchersCount: num(off?.stats?.watchersCount),
      visitsCount: num(off?.stats?.visitsCount),
      externalId: str(off?.external?.id),
      thumbnail: str(off?.primaryImage?.url),
      // Dokładane dla „Poprawy miniatur" (zasady Erotyki zależą od kategorii).
      categoryId: str(off?.category?.id),
    };
  });

  return {
    offers,
    count: typeof data?.count === "number" ? data.count : offers.length,
    totalCount:
      typeof data?.totalCount === "number" ? data.totalCount : offers.length,
  };
}

/** Limit czasu jednego odpytania o polecenie grupowe / jego zadania (H3). */
const COMMAND_POLL_TIMEOUT_MS = 15_000;

interface CommandCounts {
  total: number;
  success: number;
  failed: number;
  done: boolean;
}

type CommandResource =
  | "offer-publication-commands"
  | "offer-quantity-change-commands";

/**
 * Odpytuje status polecenia grupowego aż do rozliczenia albo wyczerpania czasu.
 *
 * 🔴 `completedAt` NIE JEST dowodem wykonania. Allegro potrafi odpowiedzieć ze
 * znacznikiem zakończenia, nie rozpisawszy ani jednego zadania — a stary warunek
 * `Boolean(data?.completedAt) || …` uznawał to za koniec pracy. Cała paczka
 * znikała wtedy z rozliczenia (0 sukcesów, 0 błędów, 0 „w toku"), a podsumowanie
 * meldowało `ok: true`. Sprawdzone na atrapie: dwie oferty pozostały ACTIVE,
 * a wynik brzmiał `{"ok":true,"success":0,"failed":0,"errors":[]}`.
 * Rozliczenie wymaga teraz ROZPISANYCH ZADAŃ (`readCommandProgress.settled`).
 */
async function waitForCommand(
  token: string,
  resource: CommandResource,
  commandId: string,
  opts: { maxMs?: number; intervalMs?: number } = {},
): Promise<CommandCounts> {
  const intervalMs = opts.intervalMs ?? 1500;
  const deadline = Date.now() + (opts.maxMs ?? 30_000);
  let last: CommandCounts = { total: 0, success: 0, failed: 0, done: false };
  while (Date.now() < deadline) {
    let res: Response;
    try {
      res = await allegroFetchByToken(
        token,
        `/sale/${resource}/${commandId}`,
        { method: "GET" },
        undefined,
        COMMAND_POLL_TIMEOUT_MS,
      );
    } catch {
      // Brak odpowiedzi przy ODPYTYWANIU nic nie mówi o samym poleceniu (PUT już przyjęty) —
      // pytamy dalej do końca budżetu, zamiast wywracać całą operację (audyt 10.11, H3).
      await delay(intervalMs);
      continue;
    }
    if (res.ok) {
      const progress = readCommandProgress(await res.json());
      last = {
        total: progress.total,
        success: progress.success,
        failed: progress.failed,
        done: progress.settled,
      };
      if (progress.settled) return last;
      // Allegro twierdzi, że skończyło, ale nie ma zadań — dalsze czekanie nic
      // nie wniesie, a milczeć o tym nie wolno.
      if (progress.completedAt && !progress.hasTaskCount) {
        console.error(
          `[allegro] polecenie ${resource}/${commandId}: completedAt bez rozpisanych zadań — NIE uznaję za wykonane.`,
        );
        return last;
      }
    }
    await delay(intervalMs);
  }
  return last;
}

/**
 * Pobiera WSZYSTKIE zadania polecenia (stronicowane) — nie tylko te nieudane.
 *
 * 🔴 Poprzednia wersja (`fetchCommandTaskErrors`) czytała ten endpoint WYŁĄCZNIE
 * gdy zbiorczy licznik `failed > 0` i zbierała z niego wyłącznie błędy. Skutek:
 * informacja „ta konkretna oferta została zakończona" nie istniała nigdzie w
 * aplikacji — był tylko licznik, a wszystko dalej było wnioskowaniem z sumy.
 * To jest przyczyna źródłowa fałszywych raportów (H3 w `ANALIZA-DUPLIKATY.md`).
 *
 * Drugi naprawiony błąd: nieudany odczyt kończył się `break` bez śladu, więc
 * raport mówił „błędy 1" i nie podawał ani jednego powodu. Teraz brak odczytu
 * jest zwracany jako `readFailed` i nigdy nie udaje kompletnej listy.
 */
interface CommandTasksResult {
  tasks: OfferTaskRecord[];
  /** `true` = nie udało się odczytać wszystkich zadań; lista jest NIEPEŁNA. */
  readFailed: boolean;
  readError?: string;
}

async function fetchCommandTasks(
  token: string,
  resource: CommandResource,
  commandId: string,
): Promise<CommandTasksResult> {
  const tasks: OfferTaskRecord[] = [];
  let offset = 0;
  for (let page = 0; page < 100; page++) {
    let res: Response;
    try {
      res = await allegroFetchByToken(
        token,
        `/sale/${resource}/${commandId}/tasks?limit=1000&offset=${offset}`,
        { method: "GET" },
        undefined,
        COMMAND_POLL_TIMEOUT_MS,
      );
    } catch (err) {
      // Wyjątek sieci = lista NIEPEŁNA, nie wywrotka całej operacji (H3).
      return {
        tasks,
        readFailed: true,
        readError: `brak odpowiedzi Allegro (${err instanceof Error ? err.message : String(err)})`,
      };
    }
    if (!res.ok) {
      return { tasks, readFailed: true, readError: await safeError(res) };
    }
    const data = await res.json();
    const page_ = readCommandTasks(data);
    tasks.push(...page_);
    const rawTasks = Array.isArray((data as { tasks?: unknown })?.tasks)
      ? ((data as { tasks: unknown[] }).tasks as unknown[]).length
      : 0;
    const total = readTasksTotalCount(data) ?? rawTasks;
    offset += rawTasks;
    if (rawTasks === 0 || offset >= total) break;
  }
  return { tasks, readFailed: false };
}

interface BatchOutcome {
  success: number;
  failed: number;
  pending: number;
  errors: PublicationErrorItem[];
  /**
   * Wynik PER OFERTA prosto z zadań Allegro. To jedyne miejsce, w którym
   * aplikacja wie, co stało się z konkretną ofertą — reszta kodu operowała
   * wyłącznie sumami i dlatego potrafiła zmyślić sukces.
   */
  tasks: Map<string, OfferTaskRecord>;
}

/**
 * Wspólny silnik poleceń grupowych Allegro (publikacja / zmiana stanu): dzieli ID
 * na paczki po 1000, per paczka generuje commandId (UUID) i wysyła PUT z ciałem
 * z `buildBody`, a w ramach budżetu czasu odpytuje o status i zbiera błędy per
 * oferta. PUT-y idą zawsze (są szybkie); po wyczerpaniu budżetu resztę zgłaszamy
 * jako „w toku".
 *
 * `pollBudgetMs` (domyślnie 90 s) skraca czekanie, gdy wywołujący ma mniej
 * czasu do `maxDuration` trasy (aktywacja po kopiowaniu — pakiet P3b).
 */
async function runOfferCommand(
  token: string,
  ids: string[],
  resource: CommandResource,
  buildBody: (offers: { id: string }[]) => Record<string, unknown>,
  opts?: { pollBudgetMs?: number },
): Promise<BatchOutcome> {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += PUBLICATION_BATCH) {
    batches.push(ids.slice(i, i + PUBLICATION_BATCH));
  }

  let success = 0;
  let failed = 0;
  let pending = 0;
  const errors: PublicationErrorItem[] = [];
  const tasks = new Map<string, OfferTaskRecord>();
  const startedAt = Date.now();
  const POLL_BUDGET_MS = opts?.pollBudgetMs ?? 90_000;

  /*
   * Paczki idą RÓWNOLEGLE (wcześniej: PUT → czekanie do 30 s → zadania → dopiero
   * następna paczka, więc 2000 ofert czekało dwa razy). Najpierw wysyłamy
   * wszystkie polecenia (PUT jest szybki), potem czekamy na nie naraz — wspólny
   * budżet POLL_BUDGET_MS nie zmienia się. Rozliczenie per oferta bez zmian.
   */
  const sent = await runWithConcurrency(batches, COMMAND_PUT_CONCURRENCY, async (batch) => {
    const commandId = randomUUID();
    let putRes: Response;
    try {
      putRes = await allegroFetchByToken(
        token,
        `/sale/${resource}/${commandId}`,
        {
          method: "PUT",
          body: JSON.stringify(buildBody(batch.map((id) => ({ id })))),
        },
      );
    } catch {
      // Brak odpowiedzi: polecenie MOGŁO dojść — stan nieznany, rozstrzygnie odczyt.
      return { batch, commandId, putError: "brak odpowiedzi Allegro", unknown: true };
    }
    if (!putRes.ok) {
      return { batch, commandId, putError: await safeError(putRes), unknown: putRes.status >= 500 };
    }
    return { batch, commandId, putError: null as string | null, unknown: false };
  });

  for (const { batch, putError, unknown } of sent) {
    if (putError === null) continue;
    if (unknown) {
      /*
       * 🔴 5xx / zerwane połączenie na PUT NIE jest odmową: Allegro mogło
       * polecenie przyjąć i dopiero potem paść. Sztuczne zadanie FAIL wygrywało
       * w tablicy decyzji z odczytem „zakończona" (audyt B 06) — teraz BRAK
       * zadania (stan nieznany) i o wyniku decyduje odczyt kontrolny.
       */
      pending += batch.length;
      for (const id of batch) {
        errors.push({ offerId: id, message: `Stan nieznany (${putError}) — rozstrzygnie odczyt oferty.` });
      }
      continue;
    }
    failed += batch.length;
    for (const id of batch) {
      errors.push({ offerId: id, message: putError });
      tasks.set(id, { offerId: id, status: "FAIL", message: putError });
    }
  }

  const accepted = sent.filter((x) => x.putError === null);
  const settledBatches = await runWithConcurrency(accepted, COMMAND_PUT_CONCURRENCY, async ({ batch, commandId }) => {
    const remaining = POLL_BUDGET_MS - (Date.now() - startedAt);
    if (remaining <= 0) return { batch, taskResult: null as CommandTasksResult | null };
    try {
      await waitForCommand(token, resource, commandId, {
        maxMs: Math.min(30_000, remaining),
      });
      // 🔴 ZADANIA CZYTAMY ZAWSZE, nie tylko przy błędach. To one — a nie liczniki
      // zbiorcze — mówią, co stało się z KONKRETNĄ ofertą. Koszt: jedno żądanie
      // na paczkę (paczka to do 1000 ofert), czyli pomijalny.
      return { batch, taskResult: await fetchCommandTasks(token, resource, commandId) };
    } catch (err) {
      // 🔴 PUT został PRZYJĘTY — wyjątek przy odpytywaniu nie może skończyć operacji błędem
      // (HARD_END padał po wyzerowaniu stanów i END nie szedł; RESTORE_STOCK gubił raport
      // wszystkich grup). Paczka = „w toku", o wyniku decyduje odczyt ofert (audyt 10.11, H3).
      console.error("[allegro] odpytywanie polecenia przerwane wyjątkiem", {
        resource,
        commandId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { batch, taskResult: null as CommandTasksResult | null };
    }
  });

  for (const { batch, taskResult } of settledBatches) {
    if (!taskResult) {
      pending += batch.length;
      continue;
    }
    for (const task of taskResult.tasks) {
      if (!tasks.has(task.offerId)) tasks.set(task.offerId, task);
    }

    for (const id of batch) {
      const task = tasks.get(id);
      if (task?.status === "SUCCESS") {
        success++;
      } else if (task?.status === "FAIL") {
        failed++;
        errors.push({
          offerId: id,
          message: task.message || "Allegro odrzuciło operację dla tej oferty.",
        });
      } else {
        // Brak zadania, zadanie w toku albo status, którego nie rozumiemy.
        // Każdy z tych przypadków znaczy „NIE WIEM" — i nigdy „gotowe".
        pending++;
      }
    }

    if (taskResult.readFailed) {
      // Lista zadań jest NIEPEŁNA. Bez tego komunikatu raport mówił „błędy N"
      // i nie podawał ani jednego powodu (sprawdzone na atrapie).
      errors.push({
        offerId: "",
        message:
          `Nie udało się odczytać wyników operacji per oferta${
            taskResult.readError ? ` (${taskResult.readError})` : ""
          } — części ofert NIE POTWIERDZAM.`,
      });
    }
  }

  return { success, failed, pending, errors, tasks };
}

/** Waliduje konto i ID; zwraca token oraz odsiane (unikalne, cyfrowe) ID. */
async function prepareOfferIds(
  accountId: string,
  offerIds: string[],
): Promise<{ token: string; ids: string[] }> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const ids = Array.from(
    new Set(
      offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s)),
    ),
  );
  if (ids.length === 0) {
    throw new AllegroError("Brak prawidłowych ID ofert.", 400, "no_offers");
  }
  const token = await getValidTokenForAccount(account);
  return { token, ids };
}

// ---- Kopia stanów magazynowych (przed „twardym wyłączeniem") ----------------

/*
 * Odczyt stanów idzie lekkim endpointem `/parts` (wyższy limit zapytań). Przy 6
 * naraz 2000 ofert nie mieściło się w 30-sekundowym budżecie i część kopii
 * przepadała; 16 naraz mieści.
 */
const STOCK_READ_CONCURRENCY = 16;
/**
 * Budżet czasu na odczyt stanów PRZED zerowaniem.
 *
 * Kopia nie może opóźnić właściwej operacji tak, żeby trasa padła na limicie
 * czasu — użytkownik oczekuje, że wyłączanie zadziała. Po wyczerpaniu budżetu
 * przestajemy czytać i idziemy dalej, raportując, dla ilu ofert kopii nie ma.
 */
const STOCK_BACKUP_BUDGET_MS = 30_000;

/**
 * Czyta bieżący stan magazynowy jednej oferty.
 *
 * Najpierw `GET /sale/product-offers/{id}/parts?include=stock` — jedyny endpoint
 * Allegro przeznaczony do czytania samego stanu: odpowiada szybciej i ma WYŻSZY
 * limit zapytań niż pełny GET oferty. Gdy zawiedzie, sięgamy po pełną ofertę:
 * kopia stanu jest zbyt ważna, żeby z niej zrezygnować z powodu jednego
 * nieudanego wariantu żądania.
 */
async function readOfferStock(
  token: string,
  offerId: string,
): Promise<number | null> {
  const encoded = encodeURIComponent(offerId);
  const readAvailable = async (path: string): Promise<number | null> => {
    const res = await allegroFetchByToken(token, path, { method: "GET" });
    if (!res.ok) return null;
    const data = await res.json();
    const available = Number((data as { stock?: { available?: unknown } })?.stock?.available);
    return Number.isFinite(available) ? available : null;
  };

  const fromParts = await readAvailable(
    `/sale/product-offers/${encoded}/parts?include=stock`,
  );
  if (fromParts !== null) return fromParts;
  return readAvailable(`/sale/product-offers/${encoded}`);
}

/**
 * Zapisuje stany magazynowe ofert przed ich wyzerowaniem.
 *
 * 🔴 Best-effort z założenia: ani nieudany odczyt, ani nieudany zapis nie rzuca
 * wyjątkiem i NIE przerywa wyłączania. Zwracamy liczby, żeby UI mogło
 * powiedzieć wprost, dla ilu ofert nie da się później przywrócić ilości.
 */
async function backupOffersStock(
  token: string,
  accountId: string,
  ids: string[],
): Promise<{ saved: number; missing: number }> {
  const deadline = Date.now() + STOCK_BACKUP_BUDGET_MS;
  const timestamp = Date.now();

  const read = await runWithConcurrency(
    ids,
    STOCK_READ_CONCURRENCY,
    async (offerId): Promise<StockBackupEntry | null> => {
      if (Date.now() > deadline) return null; // budżet czasu wyczerpany
      try {
        const available = await readOfferStock(token, offerId);
        if (available === null) return null;
        return { offerId, accountId, available, timestamp };
      } catch {
        return null;
      }
    },
  );

  const entries = read.filter((e): e is StockBackupEntry => e !== null);
  const written = await saveStockBackups(entries);
  const saved = written ? entries.length : 0;
  return { saved, missing: ids.length - saved };
}

/**
 * Składa BatchOutcome w odpowiedź API.
 *
 * 🔴 `ok` wymaga teraz POTWIERDZENIA KAŻDEJ oferty (`success === requested`).
 * Stary warunek `failed === 0 && pending === 0` przepuszczał przypadek, w którym
 * Allegro nie powiedziało o ofertach NIC: zero błędów, zero „w toku", zero
 * sukcesów — i wynik `ok: true` bez ani jednego komunikatu. Brak informacji nie
 * jest sukcesem.
 */
function summarizeOutcome(
  action: PublicationRequestAction,
  ids: string[],
  o: BatchOutcome,
): PublicationResult {
  const requested = ids.length;
  const errors = [...o.errors];
  if (o.pending > 0) {
    errors.push({
      offerId: "",
      message:
        `${o.pending} ofert BEZ POTWIERDZENIA — Allegro nie zgłosiło dla nich wyniku. ` +
        "Sprawdź ich stan za chwilę; nie traktuj ich jako wykonanych.",
    });
  }
  const unaccounted = requested - o.success - o.failed - o.pending;
  if (unaccounted > 0) {
    errors.push({
      offerId: "",
      message: `${unaccounted} ofert nie zostało w ogóle rozliczonych przez Allegro — stan nieznany.`,
    });
  }
  const ok = o.success === requested;
  return {
    ok,
    action,
    requested,
    success: o.success,
    failed: o.failed,
    pending: o.pending + Math.max(0, unaccounted),
    errors,
    offers: offerResultsFromTasks(ids, o.tasks, o.errors),
    message: ok
      ? undefined
      : `Potwierdzone: ${o.success}/${requested}, błędy ${o.failed}${
          o.pending + Math.max(0, unaccounted)
            ? `, bez potwierdzenia ${o.pending + Math.max(0, unaccounted)}`
            : ""
        }.`,
  };
}

/**
 * Kończy (END) lub przywraca (ACTIVATE) publikację wielu ofert i zwraca
 * DODATKOWO wynik per oferta prosto z zadań polecenia.
 *
 * Ta wersja istnieje, bo `PublicationResult` niesie wyłącznie liczby, a moduł
 * duplikatów musi wiedzieć, co Allegro powiedziało o KONKRETNEJ ofercie —
 * inaczej nie da się odróżnić „Allegro zgłosiło sukces, a oferta żyje"
 * (rozbieżność) od „polecenie jeszcze się przetwarza".
 */
export async function changeOffersPublicationDetailed(
  accountId: string,
  offerIds: string[],
  action: PublicationAction,
): Promise<{ result: PublicationResult; tasks: Map<string, OfferTaskRecord> }> {
  const { token, ids } = await prepareOfferIds(accountId, offerIds);
  const outcome = await runOfferCommand(
    token,
    ids,
    "offer-publication-commands",
    (offers) => ({
      publication: { action },
      offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
    }),
  );
  return { result: summarizeOutcome(action, ids, outcome), tasks: outcome.tasks };
}

/** Kończy (END) lub przywraca (ACTIVATE) publikację wielu ofert. */
export async function changeOffersPublication(
  accountId: string,
  offerIds: string[],
  action: PublicationAction,
): Promise<PublicationResult> {
  const { result } = await changeOffersPublicationDetailed(accountId, offerIds, action);
  return result;
}

/**
 * TWARDE WYŁĄCZENIE — najsilniejsza bariera dostępna w API Allegro (które NIE
 * pozwala trwale usunąć wystawionej oferty). Najpierw zeruje stan magazynowy
 * (FIXED 0) — to gwarantuje brak sprzedaży i zwykle samo kończy ofertę — a potem
 * dobija statusem END. Dzięki temu nawet po przypadkowym wznowieniu oferta nie ma
 * czego sprzedać; realny powrót do sprzedaży wymaga świadomego uzupełnienia stanu.
 * Wynik raportujemy po etapie zerowania stanu (kluczowym dla bariery).
 */
export async function hardEndOffers(
  accountId: string,
  offerIds: string[],
): Promise<PublicationResult> {
  const { token, ids } = await prepareOfferIds(accountId, offerIds);

  // 0) KOPIA STANÓW przed zerowaniem — bez niej `FIXED 0` jest nieodwracalne,
  //    bo Allegro nie przechowuje historii ilości. Krok jest best-effort:
  //    nie rzuca, nie przerywa i nie ma prawa zablokować wyłączenia. Gdy się nie
  //    uda, wyłączenie i tak idzie dalej, a wynik nosi `stockBackup.missing > 0`.
  const stockBackup = await backupOffersStock(token, accountId, ids);

  // 1) Wyzeruj stan (kluczowe) — działa na aktywnych ofertach i je wyczerpuje.
  const zeroed = await runOfferCommand(
    token,
    ids,
    "offer-quantity-change-commands",
    (offers) => ({
      modification: { changeType: "FIXED", value: 0 },
      offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
    }),
  );

  // 2) Dobij statusem END (pewność zakończenia). Best-effort: jeśli oferta już
  //    zakończyła się po wyzerowaniu, polecenie może nic nie zmienić — i to OK.
  //    Wynik END NIE jest jednak ignorowany (audyt 19.10, pakiet P3b): oferty,
  //    których zakończenia Allegro nie potwierdziło, liczymy i pokazujemy osobno.
  let endTasks: Map<string, OfferTaskRecord> = new Map();
  try {
    const ended = await runOfferCommand(token, ids, "offer-publication-commands", (offers) => ({
      publication: { action: "END" },
      offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
    }));
    endTasks = ended.tasks;
  } catch {
    // Wyjątek END nie może przykryć wyniku zerowania — wszystkie END = niepotwierdzone.
  }

  const result = summarizeOutcome("HARD_END", ids, zeroed);
  const offers = (result.offers ?? []).map((o) => ({
    ...o,
    endConfirmed: endTasks.get(o.offerId)?.status === "SUCCESS",
  }));
  const endUnconfirmed = offers.filter((o) => !o.endConfirmed).length;
  return { ...result, offers, endUnconfirmed, stockBackup };
}

/**
 * PRZYWRACA stany magazynowe z kopii zapisanej przed „twardym wyłączeniem".
 *
 * Odwrotność zerowania — jedyna droga powrotu, bo Allegro nie pamięta, ile
 * sztuk oferta miała przed `FIXED 0`.
 *
 * Oferty grupujemy po ZAPISANEJ ILOŚCI, ponieważ jedno polecenie
 * `offer-quantity-change-commands` niesie JEDNĄ wartość `modification.value`
 * dla wszystkich ofert w paczce. Trzy różne stany = trzy polecenia.
 *
 * Oferta bez kopii NIE jest zgadywana — trafia do błędów z jasnym komunikatem.
 * Zgadnięcie ilości byłoby gorsze od braku akcji: przywróciłoby sprzedaż
 * towaru, którego może nie być na stanie.
 *
 * Uwaga: to przywraca WYŁĄCZNIE ilości. Publikację wznawia się osobno akcją
 * ACTIVATE („Przywróć oferty") — dwa niezależne kroki, tak jak dwa kroki
 * składały się na wyłączenie.
 */
/** Wspólny budżet czasu przywracania stanów (pod `maxDuration = 300` trasy). */
const RESTORE_STOCK_BUDGET_MS = 240_000;
/** Ile grup „ta sama ilość" wysyłamy naraz. */
const RESTORE_GROUP_CONCURRENCY = 4;

export async function restoreOfferQuantities(
  accountId: string,
  offerIds: string[],
): Promise<PublicationResult> {
  const { token, ids } = await prepareOfferIds(accountId, offerIds);
  // Najnowsza kopia oferty (K2: zero zapisane po przywróceniu = wyprzedane, też się liczy).
  const picks = await getStockBackupPicks(ids, accountId);
  const saved = new Map(Array.from(picks, ([id, p]) => [id, p.available]));

  const errors: PublicationErrorItem[] = [];
  const allTasks = new Map<string, OfferTaskRecord>();
  /** Odmowa po naszej stronie — w raporcie per oferta ma być błędem, nie „bez potwierdzenia”. */
  const failLocally = (id: string, message: string) => {
    errors.push({ offerId: id, message });
    allTasks.set(id, { offerId: id, status: "FAIL", message });
  };
  const groups = new Map<number, string[]>();
  for (const id of ids) {
    const available = saved.get(id);
    if (available === undefined) {
      failLocally(
        id,
        "Brak zapisanej kopii stanu magazynowego — nie ma z czego przywrócić ilości. Uzupełnij stan ręcznie w Allegro.",
      );
      continue;
    }
    const list = groups.get(available);
    if (list) list.push(id);
    else groups.set(available, [id]);
  }

  let success = 0;
  let failed = errors.length;
  let pending = 0;
  /*
   * Grupy (po jednej na ilość) lecą RESTORE_GROUP_CONCURRENCY naraz, ze WSPÓLNYM
   * budżetem czasu. Wcześniej szły po kolei bez limitu — setki różnych stanów
   * nie mieściły się w `maxDuration`, a ucięte żądanie nie zwracało raportu.
   * Grupy, na które zabrakło czasu, raportujemy jako „nie podjęto próby".
   */
  const deadline = Date.now() + RESTORE_STOCK_BUDGET_MS;
  await runWithConcurrency(
    Array.from(groups.entries()),
    RESTORE_GROUP_CONCURRENCY,
    async ([available, groupIds]) => {
      if (Date.now() > deadline) {
        failed += groupIds.length;
        for (const id of groupIds) {
          failLocally(id, "Nie podjęto próby (limit czasu żądania) — ponów przywracanie dla tej oferty.");
        }
        return;
      }
      const outcome = await runOfferCommand(
        token,
        groupIds,
        "offer-quantity-change-commands",
        (offers) => ({
          modification: { changeType: "FIXED", value: available },
          offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
        }),
      );
      success += outcome.success;
      failed += outcome.failed;
      pending += outcome.pending;
      errors.push(...outcome.errors);
      for (const [id, task] of outcome.tasks) allTasks.set(id, task);
    },
  );

  const result = summarizeOutcome("RESTORE_STOCK", ids, {
    success,
    failed,
    pending,
    errors,
    tasks: allTasks,
  });
  // Ilość i data kopii przy każdej ofercie — odczyt kontrolny porówna z nią stan,
  // a trasa po potwierdzeniu zapisze znacznik „przywrócono” (K2).
  return {
    ...result,
    offers: (result.offers ?? []).map((o) => {
      const p = picks.get(o.offerId);
      return p ? { ...o, expectedStock: p.available, backupAt: p.timestamp } : o;
    }),
  };
}

// ===================== PRYMITYWY DLA MODUŁÓW DODATKOWYCH =====================
// Cienka, publiczna warstwa nad wewnętrznym klientem, żeby nowe moduły (np.
// masowa edycja opisów) korzystały z JEDNEJ integracji Allegro — tych samych
// tokenów, odświeżania i ponawiania przy 429 — bez duplikowania klienta.

/**
 * STATYSTYKI HANDLOWE OFERTY — sprzedaż, wizyty, obserwujący, data publikacji.
 *
 * 🔴 DLACZEGO OSOBNE ŻĄDANIE: `GET /sale/product-offers/{id}` (pełna oferta)
 * **NIE zwraca** `stock.sold`, `stats.*` ani `publication.startedAt` — zwraca
 * `stock.available`, `publication.status` i `external.id`, ale nie dane
 * handlowe. Potwierdzone na realnym koncie 2026-09-16: w raporcie duplikatów
 * wychodziło „sprzedaż 30 dni: —, od: —", a „stan" i „sygn." miały wartości.
 * To rozstrzyga otwarte pytanie ❓ 4 z `docs/dedup/CONTEXT.md` 2.2.
 *
 * Te dane niesie natomiast **lista ofert** (`GET /sale/offers`), i to jeden raz
 * dla wielu ofert — więc dociągamy je stamtąd, paczkami po `offer.id`.
 *
 * ⚠️ Funkcja jest **best-effort i NIGDY nie rzuca**. Statystyki są kontekstem do
 * ręcznej decyzji, nie warunkiem działania: gdyby Allegro odmówiło albo nie
 * obsłużyło filtra `offer.id`, raport duplikatów ma się policzyć tak jak dotąd,
 * tylko bez tych kolumn. Blokowanie całego skanu z powodu brakującej statystyki
 * byłoby gorsze niż jej brak.
 */
export interface OfferCommerceStats {
  /** Sprzedane sztuki (`stock.sold`). */
  sold?: number;
  /** Wizyty na stronie oferty. */
  visitsCount?: number;
  /** Obserwujący ofertę. */
  watchersCount?: number;
  /** Faktyczna data publikacji — wiek oferty. */
  startedAt?: string;
  /** Sygnatura sprzedawcy. */
  externalId?: string;
}

/**
 * Ile ID wchodzi w jedno żądanie listy. Zachowawczo: `offer.id` powtarza się
 * w adresie, a zbyt długi adres URL to odmowa po stronie serwera, nie błąd
 * walidacji, który dałoby się czytelnie pokazać.
 */
const STATS_BATCH = 50;

export async function fetchOfferCommerceStats(
  accountId: string,
  offerIds: string[],
): Promise<{ stats: Map<string, OfferCommerceStats>; warning?: string }> {
  const ids = Array.from(
    new Set(offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s))),
  );
  const stats = new Map<string, OfferCommerceStats>();
  if (ids.length === 0) return { stats };

  let failed = 0;
  let lastError = "";

  for (let i = 0; i < ids.length; i += STATS_BATCH) {
    const batch = ids.slice(i, i + STATS_BATCH);
    try {
      const params = new URLSearchParams();
      params.set("limit", String(batch.length));
      for (const id of batch) params.append("offer.id", id);
      const res = await allegroFetchForAccount(
        accountId,
        `/sale/offers?${params.toString()}`,
        { method: "GET", cache: "no-store" },
      );
      if (!res.ok) {
        failed += batch.length;
        lastError = await safeError(res);
        continue;
      }
      const data = await res.json();
      const rows: unknown[] = Array.isArray((data as { offers?: unknown })?.offers)
        ? (data as { offers: unknown[] }).offers
        : [];
      for (const row of rows) {
        const off = row as {
          id?: unknown;
          publication?: { startedAt?: unknown };
          stock?: { sold?: unknown };
          stats?: { watchersCount?: unknown; visitsCount?: unknown };
          external?: { id?: unknown };
        };
        const id = String(off?.id ?? "").trim();
        if (!id) continue;
        const num = (v: unknown) =>
          typeof v === "number" && Number.isFinite(v) ? v : undefined;
        const str = (v: unknown) => {
          const t = String(v ?? "").trim();
          return t ? t : undefined;
        };
        stats.set(id, {
          sold: num(off?.stock?.sold),
          visitsCount: num(off?.stats?.visitsCount),
          watchersCount: num(off?.stats?.watchersCount),
          startedAt: str(off?.publication?.startedAt),
          externalId: str(off?.external?.id),
        });
      }
    } catch (err) {
      failed += batch.length;
      lastError = err instanceof Error ? err.message : "błąd pobierania statystyk";
    }
  }

  const missing = ids.length - stats.size;
  if (failed > 0 || missing > 0) {
    return {
      stats,
      warning:
        `Nie udało się pobrać danych sprzedażowych dla ${missing} z ${ids.length} ofert` +
        `${lastError ? ` (${lastError})` : ""}. Reszta raportu jest kompletna.`,
    };
  }
  return { stats };
}

/** Żądanie do API Allegro tokenem WSKAZANEGO konta (z odświeżeniem w razie potrzeby). */
export async function allegroFetchForAccount(
  accountId: string,
  pathOrUrl: string,
  init: RequestInit = {},
  /** Limit czasu jednej próby; własny `init.signal` wywołującego ma pierwszeństwo (M8). */
  timeoutMs: number = DEFAULT_ALLEGRO_TIMEOUT_MS,
): Promise<Response> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);
  return allegroFetchByToken(token, pathOrUrl, init, undefined, timeoutMs);
}

/**
 * Czytelny opis błędu z odpowiedzi Allegro — z nazwą pola (`path`), gdy Allegro
 * ją podało. Przy walidacji opisu to jedyna informacja, KTÓRA sekcja jest zła.
 */
export async function readAllegroError(res: Response): Promise<string> {
  try {
    const data = await res.clone().json();
    const lines = formatAllegroErrors(extractAllegroErrors(data));
    if (lines.length) return lines.join(" • ");
  } catch {
    // Brak JSON-a — zostaje ogólna ścieżka poniżej.
  }
  return safeError(res);
}

/** Ile zapisów wznawiania leci naraz (`setOffersRepublish`). */
const REPUBLISH_PATCH_CONCURRENCY = 6;
/** Limit czasu jednej próby zapisu / odczytu wznawiania. */
const REPUBLISH_REQUEST_TIMEOUT_MS = 15_000;

/**
 * WŁĄCZA / WYŁĄCZA WZNAWIANIE ALLEGRO (`publication.republish`) ofert — 06 Duplikaty wyłącza
 * je przed zakończeniem dubla (END), żeby Allegro go nie wznowiło.
 *
 * `PATCH /sale/product-offers/{id}` z samym `{ publication: { republish } }`. „Zrobione” tylko
 * wtedy, gdy wartość widać w ofercie: w ciele odpowiedzi 200 albo w odczycie kontrolnym (202,
 * 5xx, zerwane połączenie — stan nieznany rozstrzyga odczyt). Best-effort: NIGDY nie rzuca;
 * czego nie zdąży w `budgetMs` → `notTried`.
 */
export async function setOffersRepublish(
  accountId: string,
  offerIds: string[],
  value: boolean,
  budgetMs: number,
): Promise<{ done: string[]; failed: Array<{ offerId: string; message: string }>; notTried: string[] }> {
  const ids = Array.from(new Set(offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s))));
  const done: string[] = [];
  const failed: Array<{ offerId: string; message: string }> = [];
  const notTried: string[] = [];
  if (ids.length === 0) return { done, failed, notTried };

  let token: string;
  try {
    const account = await getAccountById(accountId, getAllegroConfig().env);
    if (!account) throw new Error("Nie znaleziono konta.");
    token = await getValidTokenForAccount(account);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { done, failed: ids.map((offerId) => ({ offerId, message })), notTried };
  }

  const deadline = Date.now() + Math.max(0, budgetMs);
  const readRepublish = (data: unknown): boolean | undefined => {
    const v = (data as { publication?: { republish?: unknown } } | null)?.publication?.republish;
    return typeof v === "boolean" ? v : undefined;
  };
  const confirmByRead = async (offerId: string): Promise<boolean> => {
    try {
      const res = await allegroFetchByToken(
        token,
        `/sale/product-offers/${encodeURIComponent(offerId)}`,
        { method: "GET", cache: "no-store" },
        undefined,
        REPUBLISH_REQUEST_TIMEOUT_MS,
      );
      if (!res.ok) return false;
      return readRepublish(await res.json()) === value;
    } catch {
      return false;
    }
  };

  await runWithConcurrency(ids, REPUBLISH_PATCH_CONCURRENCY, async (offerId) => {
    if (Date.now() > deadline) {
      notTried.push(offerId);
      return;
    }
    try {
      let res: Response;
      try {
        res = await allegroFetchByToken(
          token,
          `/sale/product-offers/${encodeURIComponent(offerId)}`,
          { method: "PATCH", body: JSON.stringify({ publication: { republish: value } }) },
          undefined,
          REPUBLISH_REQUEST_TIMEOUT_MS,
        );
      } catch {
        // Brak odpowiedzi: zapis MÓGŁ dojść — rozstrzyga odczyt.
        if (await confirmByRead(offerId)) done.push(offerId);
        else failed.push({ offerId, message: "Brak odpowiedzi Allegro, a odczyt nie potwierdził zmiany wznawiania." });
        return;
      }
      if (res.status === 200) {
        let fromBody: boolean | undefined;
        try {
          fromBody = readRepublish(await res.json());
        } catch {
          fromBody = undefined;
        }
        if (fromBody === value || (await confirmByRead(offerId))) done.push(offerId);
        else failed.push({ offerId, message: "Allegro przyjęło zapis, ale odczyt nie potwierdził zmiany wznawiania." });
        return;
      }
      if (res.status === 202 || res.status >= 500) {
        if (res.status === 202) await delay(1000);
        if (await confirmByRead(offerId)) done.push(offerId);
        else {
          failed.push({
            offerId,
            message:
              res.status === 202
                ? "Zapis przyjęty do realizacji, odczyt jeszcze nie pokazuje zmiany wznawiania — niepotwierdzone."
                : `Stan nieznany (HTTP ${res.status}), a odczyt nie potwierdził zmiany wznawiania.`,
          });
        }
        return;
      }
      failed.push({ offerId, message: await readAllegroError(res) });
    } catch (err) {
      failed.push({ offerId, message: err instanceof Error ? err.message : String(err) });
    }
  });

  return { done, failed, notTried };
}
