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
  return fetch(url, { ...init, headers });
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
];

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
  copied.push("nazwa", "kategoria/produkt");

  if (opts.fields.parameters) copied.push("parametry");
  else delete payload.parameters;

  // obrazy — przeładuj na konto docelowe
  if (opts.fields.images && Array.isArray(offer.images) && offer.images.length) {
    const newImgs: Array<{ url: string }> = [];
    for (const img of offer.images) {
      const u = typeof img === "string" ? img : img?.url;
      if (!u) continue;
      const nu = await uploadImageByToken(targetToken, u);
      if (nu) newImgs.push({ url: nu });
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
    payload.sellingMode = offer.sellingMode;
    copied.push("cena");
  }
  if (opts.fields.quantity && offer.stock) {
    payload.stock = offer.stock;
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
    return {
      ok: false,
      copied,
      skipped,
      warnings,
      status: "error",
      message: describeErrors(created),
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
