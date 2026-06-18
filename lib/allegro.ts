/**
 * Klient Allegro REST API — WYWOŁYWANY WYŁĄCZNIE PO STRONIE SERWERA.
 * OAuth 2.0 Authorization Code Flow + automatyczne odświeżanie tokenu.
 *
 * Środowiska (przełączane zmienną ALLEGRO_ENV):
 *   production → auth: https://allegro.pl          api: https://api.allegro.pl
 *   sandbox    → auth: https://allegro.pl.allegrosandbox.pl
 *                api:  https://api.allegro.pl.allegrosandbox.pl
 */
import {
  getActiveAccount,
  listAccounts,
  updateAccountTokens,
  upsertAccount,
  type AllegroAccount,
} from "@/lib/token-store";
import type { AllegroStatusResponse } from "@/types";

const ALLEGRO_MEDIA_TYPE = "application/vnd.allegro.public.v1+json";
const EXPIRY_MARGIN_MS = 60_000; // odśwież token minutę przed wygaśnięciem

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
      : "https://api.allegro.pl.allegrosandbox.pl";
  return { clientId, clientSecret, redirectUri, env, authBase, apiBase };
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

/** Wyznacza stabilny identyfikator i nazwę konta z tokenu dostępu Allegro. */
function identifyAccount(accessToken: string): { id: string; label: string } {
  const p = decodeJwtPayload(accessToken) ?? {};
  const id = String(
    p.sub ||
      p.user_name ||
      p.jti ||
      `acc_${Math.random().toString(16).slice(2, 10)}`,
  );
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

async function refreshActiveTokens(account: AllegroAccount): Promise<string> {
  const cfg = getAllegroConfig();
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: account.refreshToken,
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
      `Sesja Allegro wygasła i nie udało się jej odświeżyć (${detail}). Zaloguj konto ponownie.`,
      401,
      "refresh_failed",
    );
  }
  const data = (await res.json()) as TokenResponse;
  await updateAccountTokens(account.id, cfg.env, {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: tokenExpiry(data),
  });
  return data.access_token;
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

async function allegroFetch(
  pathOrUrl: string,
  init: RequestInit = {},
  attemptRefresh = true,
): Promise<Response> {
  const cfg = getAllegroConfig();
  const token = await getValidAccessToken();
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${cfg.apiBase}${pathOrUrl}`;

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", ALLEGRO_MEDIA_TYPE);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", ALLEGRO_MEDIA_TYPE);
  }

  const res = await fetch(url, { ...init, headers, redirect: "manual" });

  // Token mógł zostać unieważniony — spróbuj odświeżyć raz i powtórzyć.
  if (res.status === 401 && attemptRefresh) {
    const account = await getActiveAccount(cfg.env);
    if (account) {
      await refreshActiveTokens(account);
      return allegroFetch(pathOrUrl, init, false);
    }
  }
  return res;
}

export interface AllegroOffer {
  id: string;
  name: string;
}

/** Pobiera ofertę (do podejrzenia / auto-pobrania aktualnego tytułu). */
export async function getOffer(offerId: string): Promise<AllegroOffer> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "GET" },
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
): Promise<PatchResult> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "PATCH", body: JSON.stringify({ name }) },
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
): Promise<OperationResult> {
  const res = await allegroFetch(
    `/sale/product-offers/${encodeURIComponent(offerId)}/operations/${encodeURIComponent(operationId)}`,
    { method: "GET" },
  );

  // 303 → operacja zakończona (Location wskazuje przetworzony zasób).
  if (res.status === 303) {
    return { status: "SUCCESS" };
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
  return { status: "FAILED", message: await safeError(res) };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Odpytuje status operacji aż do zakończenia lub wyczerpania prób. */
export async function waitForOperation(
  offerId: string,
  operationId: string,
  opts: { tries?: number; intervalMs?: number } = {},
): Promise<OperationResult> {
  const tries = opts.tries ?? 8;
  const intervalMs = opts.intervalMs ?? 1200;
  let last: OperationResult = { status: "IN_PROGRESS" };
  for (let i = 0; i < tries; i++) {
    last = await getOperationStatus(offerId, operationId);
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
