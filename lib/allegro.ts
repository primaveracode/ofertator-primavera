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
  getLatestImageBackup,
  saveImageBackup,
} from "@/lib/image-backup-store";
import {
  getLatestStockBackups,
  saveStockBackups,
} from "@/lib/stock-backup-store";
import { withLock } from "@/lib/storage";
import {
  getAccountById,
  getActiveAccount,
  listAccounts,
  updateAccountTokens,
  upsertAccount,
  type AllegroAccount,
} from "@/lib/token-store";
import type {
  AllegroStatusResponse,
  CopyOfferFields,
  CopyOfferResult,
  ListOffersResponse,
  OfferImagesInfo,
  OfferListItem,
  PublicationAction,
  PublicationErrorItem,
  PublicationRequestAction,
  PublicationResult,
  StockBackupEntry,
} from "@/types";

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
  const uploadBase =
    env === "production"
      ? "https://upload.allegro.pl"
      : "https://upload.allegro.pl.allegrosandbox.pl";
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

/**
 * Odświeża tokeny konta. Cała operacja (ponowne sprawdzenie ważności → wymiana
 * w Allegro → zapis) biegnie pod blokadą per-konto, więc:
 *  - dwa równoległe żądania nie użyją dwukrotnie tego samego (rotowanego)
 *    refresh tokenu — drugie zobaczy już odświeżony token i nie zawoła Allegro,
 *  - świeżo zrotowany refresh token nie zostanie zgubiony przez wyścig zapisu.
 * Refresh token Allegro jest jednorazowy (rotacja), więc jego utrata =
 * invalid_grant aż do ponownego zalogowania konta.
 */
async function refreshActiveTokens(account: AllegroAccount): Promise<string> {
  const cfg = getAllegroConfig();
  return withLock(`allegro-refresh:${cfg.env}:${account.id}`, async () => {
    // Double-check: równoległe żądanie mogło odświeżyć token, gdy czekaliśmy
    // na blokadę. Użyj najświeższego stanu z magazynu.
    const fresh = (await getAccountById(account.id, cfg.env)) ?? account;
    if (Date.now() < fresh.expiresAt - EXPIRY_MARGIN_MS) {
      return fresh.accessToken;
    }

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: fresh.refreshToken,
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
  });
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

/** Zapytanie do API Allegro z tokenem konkretnego konta. */
async function allegroFetchByToken(
  token: string,
  pathOrUrl: string,
  init: RequestInit = {},
  retries = 2,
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
  const res = await fetch(url, { ...init, headers });
  // Limit zapytań Allegro (429) — odczekaj wg Retry-After (maks. 30 s) i ponów.
  if (res.status === 429 && retries > 0) {
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitS =
      Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) : 2;
    await delay(waitS * 1000);
    return allegroFetchByToken(token, pathOrUrl, init, retries - 1);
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

/** Pobiera kolekcję ustawień konta jako pary {id, name} (cenniki, zwroty, gwarancje). */
async function fetchNamedCollection(
  token: string,
  path: string,
  itemsKey: string,
): Promise<Array<{ id: string; name: string }>> {
  try {
    const res = await allegroFetchByToken(token, path, { method: "GET" });
    if (!res.ok) return [];
    const data = await res.json();
    const items: unknown[] = Array.isArray(data?.[itemsKey]) ? data[itemsKey] : [];
    return items.map((i) => ({
      id: String((i as { id?: unknown })?.id ?? ""),
      name: String((i as { name?: unknown })?.name ?? ""),
    }));
  } catch {
    return [];
  }
}

/** Dopasowuje ustawienie po NAZWIE: id ze źródła → id odpowiednika na koncie docelowym. */
async function matchByName(
  sourceToken: string,
  targetToken: string,
  path: string,
  itemsKey: string,
  sourceId: string | undefined,
): Promise<string | null> {
  if (!sourceId) return null;
  const sourceItems = await fetchNamedCollection(sourceToken, path, itemsKey);
  const srcName = sourceItems.find((i) => i.id === sourceId)?.name;
  if (!srcName) return null;
  const targetItems = await fetchNamedCollection(targetToken, path, itemsKey);
  return targetItems.find((i) => i.name === srcName)?.id ?? null;
}

/** Przeładowuje obrazki osadzone w opisie oferty do konta docelowego. */
async function remapDescriptionImages(
  description: { sections?: Array<{ items?: Array<Record<string, unknown>> }> },
  targetToken: string,
): Promise<unknown> {
  if (!description?.sections) return description;
  for (const section of description.sections) {
    if (!Array.isArray(section?.items)) continue;
    for (const item of section.items) {
      if (item?.type === "IMAGE" && typeof item.url === "string") {
        const nu = await uploadImageByToken(targetToken, item.url);
        if (nu) item.url = nu;
      }
    }
  }
  return description;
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

/**
 * Kopiuje ofertę z konta źródłowego na docelowe. Treść (obrazy, opis, parametry,
 * cena, ilość) przenosi 1:1 (obrazy przez przeładowanie). Dostawę/zwroty/gwarancję
 * dopasowuje po nazwie do konta docelowego. Tworzy ofertę aktywną lub szkic.
 */
export async function copyOffer(opts: {
  offerId: string;
  sourceAccountId: string;
  targetAccountId: string;
  publish: boolean;
  fields: CopyOfferFields;
}): Promise<CopyOfferResult> {
  const cfg = getAllegroConfig();
  const source = await getAccountById(opts.sourceAccountId, cfg.env);
  const target = await getAccountById(opts.targetAccountId, cfg.env);
  const copied: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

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

  const sourceToken = await getValidTokenForAccount(source);
  const targetToken = await getValidTokenForAccount(target);

  // 1) Pobierz ofertę źródłową
  const getRes = await allegroFetchByToken(
    sourceToken,
    `/sale/product-offers/${encodeURIComponent(opts.offerId)}`,
    { method: "GET" },
  );
  if (!getRes.ok) {
    throw new AllegroError(
      `Nie udało się pobrać oferty ${opts.offerId}: ${await safeError(getRes)}`,
      getRes.status,
      "get_offer_failed",
    );
  }
  const offer = await getRes.json();

  // 2) Zbuduj payload (kopiuj i usuń pola nieprzenoszalne)
  const payload: Record<string, unknown> = JSON.parse(JSON.stringify(offer));
  for (const k of COPY_STRIP_FIELDS) delete payload[k];
  // productSet: zredukuj produkty katalogowe do referencji { id } (patrz wyżej).
  if (payload.productSet) {
    payload.productSet = sanitizeProductSetForCreate(payload.productSet);
  }
  copied.push("nazwa", "kategoria/produkt");

  if (opts.fields.parameters) copied.push("parametry");
  else delete payload.parameters;

  // obrazy — przeładuj na konto docelowe. POST /sale/product-offers oczekuje w
  // `images` tablicy URL-i (STRINGÓW), nie obiektów { url } — obiekt daje
  // JsonMappingException („Message is not readable", path images[0]).
  if (opts.fields.images && Array.isArray(offer.images) && offer.images.length) {
    const newImgs: string[] = [];
    for (const img of offer.images) {
      const u = typeof img === "string" ? img : img?.url;
      if (!u) continue;
      const nu = await uploadImageByToken(targetToken, u);
      if (nu) newImgs.push(nu);
    }
    payload.images = newImgs;
    copied.push(`obrazy (${newImgs.length}/${offer.images.length})`);
    if (newImgs.length < offer.images.length)
      warnings.push("Nie wszystkie obrazy udało się przenieść.");
  } else {
    delete payload.images;
  }

  // opis — przeładuj obrazki osadzone w opisie
  if (opts.fields.description && offer.description) {
    payload.description = await remapDescriptionImages(
      JSON.parse(JSON.stringify(offer.description)),
      targetToken,
    );
    copied.push("opis");
  } else {
    delete payload.description;
  }

  if (opts.fields.price && offer.sellingMode) {
    // Wyślij tylko pola wejściowe cennika (bez ewentualnych read-only z GET).
    const sm = offer.sellingMode as Record<string, unknown>;
    payload.sellingMode = {
      ...(sm.format ? { format: sm.format } : {}),
      ...(sm.price ? { price: sm.price } : {}),
      ...(sm.startingPrice ? { startingPrice: sm.startingPrice } : {}),
      ...(sm.minimalPrice ? { minimalPrice: sm.minimalPrice } : {}),
    };
    copied.push("cena");
  }
  if (opts.fields.quantity && offer.stock) {
    // Sam stan dostępny i jednostka — bez read-only (np. stock.sold).
    const st = offer.stock as Record<string, unknown>;
    payload.stock = {
      ...(st.available != null ? { available: st.available } : {}),
      ...(st.unit ? { unit: st.unit } : {}),
    };
    copied.push("ilość");
  }

  // dostawa — dopasuj cennik po nazwie
  if (opts.fields.delivery && offer.delivery?.shippingRates?.id) {
    const matchedId = await matchByName(
      sourceToken,
      targetToken,
      "/sale/shipping-rates",
      "shippingRates",
      offer.delivery.shippingRates.id,
    );
    if (matchedId) {
      payload.delivery = {
        ...offer.delivery,
        shippingRates: { id: matchedId },
      };
      copied.push("dostawa");
    } else {
      skipped.push(
        "dostawa — brak cennika o tej samej nazwie na koncie docelowym",
      );
    }
  }

  // zwroty + gwarancja — dopasuj po nazwie
  const after: Record<string, unknown> = {};
  if (opts.fields.returns && offer.afterSalesServices?.returnPolicy?.id) {
    const id = await matchByName(
      sourceToken,
      targetToken,
      "/sale/return-policies",
      "returnPolicies",
      offer.afterSalesServices.returnPolicy.id,
    );
    if (id) {
      after.returnPolicy = { id };
      copied.push("zwroty");
    } else {
      skipped.push("zwroty — brak polityki o tej samej nazwie na koncie docelowym");
    }
  }
  if (opts.fields.warranty && offer.afterSalesServices?.warranty?.id) {
    const id = await matchByName(
      sourceToken,
      targetToken,
      "/sale/warranties",
      "warranties",
      offer.afterSalesServices.warranty.id,
    );
    if (id) {
      after.warranty = { id };
      copied.push("gwarancja");
    } else {
      skipped.push("gwarancja — brak gwarancji o tej samej nazwie na koncie docelowym");
    }
  }
  // rękojmia — best-effort (często wymagana do publikacji), gdy kopiujemy zwroty/gwarancję
  if (
    (opts.fields.returns || opts.fields.warranty) &&
    offer.afterSalesServices?.impliedWarranty?.id
  ) {
    const id = await matchByName(
      sourceToken,
      targetToken,
      "/sale/implied-warranties",
      "impliedWarranties",
      offer.afterSalesServices.impliedWarranty.id,
    );
    if (id) after.impliedWarranty = { id };
  }
  if (Object.keys(after).length) payload.afterSalesServices = after;

  // 3) Status publikacji
  payload.publication = { status: opts.publish ? "ACTIVE" : "INACTIVE" };

  // 4) Utwórz ofertę na koncie docelowym
  const createRes = await allegroFetchByToken(targetToken, "/sale/product-offers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const created = await createRes.json().catch(() => ({}));

  if (!createRes.ok) {
    // Zachowaj ścieżki do pól (path) — bez tego „Request contains invalid data"
    // nie mówi, KTÓRE pole odrzucono. Pełny kontekst leci też do logów serwera.
    const details = extractAllegroErrors(created);
    const lines = formatAllegroErrors(details);
    console.error("[copyOffer] Allegro odrzuciło utworzenie oferty", {
      status: createRes.status,
      sourceOfferId: opts.offerId,
      targetAccount: target.id,
      payloadKeys: Object.keys(payload),
      productSetShape: Array.isArray(payload.productSet)
        ? (payload.productSet as unknown[]).map((e) =>
            Object.keys((e ?? {}) as Record<string, unknown>),
          )
        : null,
      errors: details,
    });
    return {
      ok: false,
      copied,
      skipped,
      warnings: lines.length ? [...warnings, ...lines] : warnings,
      status: "error",
      message: lines.length ? lines.join(" • ") : describeErrors(created),
    };
  }

  const newOfferId = created?.id ? String(created.id) : undefined;
  const status =
    created?.publication?.status ?? (opts.publish ? "ACTIVE" : "INACTIVE");
  const valErrors = created?.validation?.errors;
  if (Array.isArray(valErrors)) {
    for (const e of valErrors) {
      const m =
        (e as { userMessage?: string; message?: string; code?: string })
          ?.userMessage ||
        (e as { message?: string })?.message ||
        (e as { code?: string })?.code;
      if (m) warnings.push(String(m));
    }
  }

  return {
    ok: true,
    newOfferId,
    status,
    copied,
    skipped,
    warnings,
    editUrl: newOfferId ? `https://allegro.pl/oferta/${newOfferId}` : undefined,
  };
}

// ===================== ZDJĘCIA OFERT (analiza / czyszczenie) =====================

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

  const res = await allegroFetchByToken(
    token,
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new AllegroError(
      `Nie udało się pobrać oferty ${offerId}: ${await safeError(res)}`,
      res.status,
      "get_offer_failed",
    );
  }
  const offer = await res.json();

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
  removed: number;
  keptUrls: string[];
}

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
    return { offerId: info.offerId, removed: 0, keptUrls };
  }

  // Kopia PRZED modyfikacją — bez niej nie ma z czego przywracać.
  await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
  });

  await patchOfferImages(opts.accountId, opts.offerId, keptUrls);
  return { offerId: info.offerId, removed, keptUrls };
}

/**
 * Wysyła PATCH z listą zdjęć oferty (tablica URL-i — stringów). Nie wysyłamy
 * żadnych innych pól, żeby nie ruszać reszty oferty.
 */
export async function patchOfferImages(
  accountId: string,
  offerId: string,
  images: string[],
): Promise<void> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);

  const res = await allegroFetchByToken(
    token,
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "PATCH", body: JSON.stringify({ images }) },
  );
  if (res.status === 200 || res.status === 202) return;

  const detail = await safeError(res);
  throw new AllegroError(
    `Allegro odrzuciło zmianę zdjęć oferty ${offerId}: ${detail}`,
    res.status,
    "patch_images_failed",
  );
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
  const images = info.images.map((url, i) =>
    i === opts.position - 1 ? opts.newUrl : url,
  );

  // Kopia PRZED modyfikacją — bez niej nie ma z czego cofnąć.
  await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
  });

  await patchOfferImages(opts.accountId, opts.offerId, images);
  return {
    offerId: info.offerId,
    position: opts.position,
    oldUrl,
    newUrl: opts.newUrl,
    images,
  };
}

/** Przywraca zdjęcia oferty z zapisanej kopii. */
export async function restoreOfferImages(
  accountId: string,
  offerId: string,
): Promise<{ offerId: string; restored: number }> {
  const backup = await getLatestImageBackup(offerId, accountId);
  if (!backup || backup.images.length === 0) {
    throw new AllegroError(
      `Brak zapisanej kopii zdjęć dla oferty ${offerId}.`,
      404,
      "no_backup",
    );
  }
  await patchOfferImages(accountId, offerId, backup.images);
  return { offerId, restored: backup.images.length };
}

// ===================== WYŁĄCZANIE / WZNAWIANIE OFERT =====================

const PUBLICATION_BATCH = 1000; // limit ofert na jedno polecenie publikacji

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
    };
  });

  return {
    offers,
    count: typeof data?.count === "number" ? data.count : offers.length,
    totalCount:
      typeof data?.totalCount === "number" ? data.totalCount : offers.length,
  };
}

interface CommandCounts {
  total: number;
  success: number;
  failed: number;
  done: boolean;
}

type CommandResource =
  | "offer-publication-commands"
  | "offer-quantity-change-commands";

/** Odpytuje status polecenia grupowego aż do zakończenia lub wyczerpania czasu. */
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
    const res = await allegroFetchByToken(token, `/sale/${resource}/${commandId}`, {
      method: "GET",
    });
    if (res.ok) {
      const data = await res.json();
      const tc = (data?.taskCount ?? {}) as {
        total?: unknown;
        success?: unknown;
        failed?: unknown;
      };
      const total = Number(tc.total ?? 0);
      const success = Number(tc.success ?? 0);
      const failed = Number(tc.failed ?? 0);
      const done =
        Boolean(data?.completedAt) || (total > 0 && success + failed >= total);
      last = { total, success, failed, done };
      if (done) return last;
    }
    await delay(intervalMs);
  }
  return last;
}

/** Zbiera błędy per oferta z zadań polecenia (stronicowane). */
async function fetchCommandTaskErrors(
  token: string,
  resource: CommandResource,
  commandId: string,
): Promise<PublicationErrorItem[]> {
  const errors: PublicationErrorItem[] = [];
  let offset = 0;
  for (let page = 0; page < 100; page++) {
    const res = await allegroFetchByToken(
      token,
      `/sale/${resource}/${commandId}/tasks?limit=1000&offset=${offset}`,
      { method: "GET" },
    );
    if (!res.ok) break;
    const data = await res.json();
    const tasks: unknown[] = Array.isArray(data?.tasks) ? data.tasks : [];
    for (const t of tasks) {
      const task = t as {
        offer?: { id?: unknown };
        status?: unknown;
        message?: unknown;
        errors?: Array<{ message?: unknown; userMessage?: unknown; code?: unknown }>;
      };
      const status = String(task?.status ?? "").toUpperCase();
      if (status.includes("FAIL") || status.includes("ERROR")) {
        const detail =
          (Array.isArray(task?.errors)
            ? task.errors
                .map((e) => String(e?.userMessage ?? e?.message ?? e?.code ?? ""))
                .filter(Boolean)
                .join("; ")
            : "") ||
          String(task?.message ?? "") ||
          `Status: ${status}`;
        errors.push({ offerId: String(task?.offer?.id ?? ""), message: detail });
      }
    }
    const total = Number(data?.totalCount ?? tasks.length);
    offset += tasks.length;
    if (tasks.length === 0 || offset >= total) break;
  }
  return errors;
}

interface BatchOutcome {
  success: number;
  failed: number;
  pending: number;
  errors: PublicationErrorItem[];
}

/**
 * Wspólny silnik poleceń grupowych Allegro (publikacja / zmiana stanu): dzieli ID
 * na paczki po 1000, per paczka generuje commandId (UUID) i wysyła PUT z ciałem
 * z `buildBody`, a w ramach budżetu czasu odpytuje o status i zbiera błędy per
 * oferta. PUT-y idą zawsze (są szybkie); po wyczerpaniu budżetu resztę zgłaszamy
 * jako „w toku".
 */
async function runOfferCommand(
  token: string,
  ids: string[],
  resource: CommandResource,
  buildBody: (offers: { id: string }[]) => Record<string, unknown>,
): Promise<BatchOutcome> {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += PUBLICATION_BATCH) {
    batches.push(ids.slice(i, i + PUBLICATION_BATCH));
  }

  let success = 0;
  let failed = 0;
  let pending = 0;
  const errors: PublicationErrorItem[] = [];
  const startedAt = Date.now();
  const POLL_BUDGET_MS = 90_000;

  for (const batch of batches) {
    const commandId = randomUUID();
    const putRes = await allegroFetchByToken(
      token,
      `/sale/${resource}/${commandId}`,
      {
        method: "PUT",
        body: JSON.stringify(buildBody(batch.map((id) => ({ id })))),
      },
    );
    if (!putRes.ok) {
      const msg = await safeError(putRes);
      failed += batch.length;
      for (const id of batch) errors.push({ offerId: id, message: msg });
      continue;
    }

    const remaining = POLL_BUDGET_MS - (Date.now() - startedAt);
    if (remaining <= 0) {
      pending += batch.length;
      continue;
    }
    const counts = await waitForCommand(token, resource, commandId, {
      maxMs: Math.min(30_000, remaining),
    });
    success += counts.success;
    failed += counts.failed;
    if (counts.failed > 0) {
      errors.push(...(await fetchCommandTaskErrors(token, resource, commandId)));
    }
    if (!counts.done) {
      pending += batch.length - counts.success - counts.failed;
    }
  }

  return { success, failed, pending, errors };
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

const STOCK_READ_CONCURRENCY = 6;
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

/** Składa BatchOutcome w odpowiedź API (dokłada „w toku" jako uwagę). */
function summarizeOutcome(
  action: PublicationRequestAction,
  requested: number,
  o: BatchOutcome,
): PublicationResult {
  const errors = [...o.errors];
  if (o.pending > 0) {
    errors.push({
      offerId: "",
      message: `${o.pending} ofert wciąż w toku — sprawdź ich status za chwilę.`,
    });
  }
  const ok = o.failed === 0 && o.pending === 0;
  return {
    ok,
    action,
    requested,
    success: o.success,
    failed: o.failed,
    errors,
    message: ok
      ? undefined
      : `Zakończono z problemami: sukces ${o.success}/${requested}, błędy ${o.failed}${
          o.pending ? `, w toku ${o.pending}` : ""
        }.`,
  };
}

/** Kończy (END) lub przywraca (ACTIVATE) publikację wielu ofert. */
export async function changeOffersPublication(
  accountId: string,
  offerIds: string[],
  action: PublicationAction,
): Promise<PublicationResult> {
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
  return summarizeOutcome(action, ids.length, outcome);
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
  await runOfferCommand(token, ids, "offer-publication-commands", (offers) => ({
    publication: { action: "END" },
    offerCriteria: [{ type: "CONTAINS_OFFERS", offers }],
  }));

  const result = summarizeOutcome("HARD_END", ids.length, zeroed);
  return { ...result, stockBackup };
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
export async function restoreOfferQuantities(
  accountId: string,
  offerIds: string[],
): Promise<PublicationResult> {
  const { token, ids } = await prepareOfferIds(accountId, offerIds);
  const saved = await getLatestStockBackups(ids, accountId);

  const errors: PublicationErrorItem[] = [];
  const groups = new Map<number, string[]>();
  for (const id of ids) {
    const available = saved.get(id);
    if (available === undefined) {
      errors.push({
        offerId: id,
        message:
          "Brak zapisanej kopii stanu magazynowego — nie ma z czego przywrócić ilości. Uzupełnij stan ręcznie w Allegro.",
      });
      continue;
    }
    const list = groups.get(available);
    if (list) list.push(id);
    else groups.set(available, [id]);
  }

  let success = 0;
  let failed = errors.length;
  let pending = 0;
  for (const [available, groupIds] of groups) {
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
  }

  return summarizeOutcome("RESTORE_STOCK", ids.length, {
    success,
    failed,
    pending,
    errors,
  });
}

// ===================== PRYMITYWY DLA MODUŁÓW DODATKOWYCH =====================
// Cienka, publiczna warstwa nad wewnętrznym klientem, żeby nowe moduły (np.
// masowa edycja opisów) korzystały z JEDNEJ integracji Allegro — tych samych
// tokenów, odświeżania i ponawiania przy 429 — bez duplikowania klienta.

/** Żądanie do API Allegro tokenem WSKAZANEGO konta (z odświeżeniem w razie potrzeby). */
export async function allegroFetchForAccount(
  accountId: string,
  pathOrUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  const cfg = getAllegroConfig();
  const account = await getAccountById(accountId, cfg.env);
  if (!account) {
    throw new AllegroError("Nie znaleziono konta.", 400, "no_account");
  }
  const token = await getValidTokenForAccount(account);
  return allegroFetchByToken(token, pathOrUrl, init);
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
