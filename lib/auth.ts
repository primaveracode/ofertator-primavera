/**
 * Pomocnik logowania — bezpieczny dla środowiska Edge i Node (bramka `proxy.ts`).
 * Używa wyłącznie Web Crypto + TextEncoder, więc działa w obu runtime'ach.
 * Moduł CZYSTY (bez magazynu) — unieważnienia sesji trzyma `lib/session-revocation.ts`.
 *
 * SESJA (pakiet P4a, 21.10; pakiet S-A audytu bezpieczeństwa 08.12.2026): ciasteczko
 * httpOnly niesie PODPISANY token `v2.{wydany}.{ważnyDo}.{losowyId}.{podpis}`,
 * podpis = HMAC-SHA256 kluczem wyprowadzonym z `APP_PASSWORD`.
 *  - token wygasa po 7 dniach (data jest częścią podpisanej treści); bramka odnawia
 *    go po dobie używania, więc osoba pracująca codziennie nie jest wylogowywana,
 *  - data wydania pozwala „wylogować wszystkich” (unieważnić tokeny wydane wcześniej),
 *    losowy identyfikator SESJI (ten sam po odnowieniu, 22.12.2026) — zamknąć przy wylogowaniu
 *    wszystkie jej tokeny, także ciasteczko skopiowane przed odnowieniem,
 *  - zmiana hasła unieważnia wszystkie sesje (inny klucz podpisu),
 *  - z tokenu nie da się odzyskać hasła (HMAC, nie skrót samego hasła).
 * Tokeny `v1.{ważnyDo}.{id}.{podpis}` (30 dni, sprzed S-A) są nadal przyjmowane do wygaśnięcia —
 * bez wymuszonego wylogowania przy wdrożeniu; ich data wydania = ważnyDo − 30 dni.
 */
export const AUTH_COOKIE = "op_auth";

/** Ważność sesji: 7 dni (audyt bezpieczeństwa 08.12.2026, S1; wcześniej 30). */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
/** Po takim czasie od wydania bramka wydaje nowy token (sesja „przesuwna”). */
export const SESSION_RENEW_AFTER_SECONDS = 60 * 60 * 24;
/** Ważność tokenów `v1` — potrzebna do wyliczenia ich daty wydania. */
const LEGACY_V1_TTL_SECONDS = 60 * 60 * 24 * 30;
/**
 * Jak długo pamiętać wylogowaną sesję: najdłuższe życie jakiegokolwiek jej tokenu. Wylogowanie zna tylko
 * jeden token, a inny z tej samej sesji może wygasać później (odnowiony albo pierwotny `v1` na 30 dni).
 * Usuwając `v1`, zostaw zapas ponad 7 dni: inna instancja może odnowić token jeszcze ok. 30 s po wylogowaniu.
 */
export const SESSION_REVOCATION_SECONDS = Math.max(SESSION_TTL_SECONDS, LEGACY_V1_TTL_SECONDS);

const TOKEN_VERSION = "v2";
const enc = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function signingKey(password: string): Promise<CryptoKey> {
  // Klucz zależy od hasła: jego zmiana unieważnia wszystkie sesje.
  return crypto.subtle.importKey(
    "raw",
    enc.encode(`ofertator-primavera:session:${password}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function newSessionId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Token sesji: bez `id` nowa sesja (logowanie), z `id` odnowienie istniejącej (bramka). */
export async function createSessionToken(
  password: string,
  nowMs: number = Date.now(),
  id: string = newSessionId(),
): Promise<string> {
  const issued = Math.floor(nowMs / 1000);
  const expires = issued + SESSION_TTL_SECONDS;
  const payload = `${TOKEN_VERSION}.${issued}.${expires}.${id}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(password), enc.encode(payload)));
  return `${payload}.${toBase64Url(sig)}`;
}

/** Odczytana, ZWERYFIKOWANA sesja (czasy w sekundach). */
export interface SessionInfo {
  id: string;
  issuedAt: number;
  expiresAt: number;
}

/**
 * Sesja z tokenu albo `null`: poprawny format, podpis zgodny (weryfikacja przez
 * `crypto.subtle.verify` — stałoczasowa) i data ważności w przyszłości.
 * Unieważnień NIE sprawdza (to robi bramka z magazynem).
 */
export async function readSessionToken(
  token: string | undefined | null,
  password: string,
  nowMs: number = Date.now(),
): Promise<SessionInfo | null> {
  if (!token || token.length > 300) return null;
  const parts = token.split(".");
  let issuedRaw: string;
  let expiresRaw: string;
  let id: string;
  let sigRaw: string;
  if (parts.length === 5 && parts[0] === "v2") {
    [, issuedRaw, expiresRaw, id, sigRaw] = parts;
  } else if (parts.length === 4 && parts[0] === "v1") {
    [, expiresRaw, id, sigRaw] = parts;
    issuedRaw = "0";
  } else {
    return null;
  }
  if (!/^\d{1,12}$/.test(expiresRaw) || !/^\d{1,12}$/.test(issuedRaw) || !id) return null;
  const sig = fromBase64Url(sigRaw);
  if (!sig || sig.length !== 32) return null;
  const payload = parts.slice(0, -1).join(".");
  const ok = await crypto.subtle.verify("HMAC", await signingKey(password), sig, enc.encode(payload));
  if (!ok) return null;
  const expiresAt = Number(expiresRaw);
  if (expiresAt <= Math.floor(nowMs / 1000)) return null;
  const issuedAt = parts[0] === "v1" ? expiresAt - LEGACY_V1_TTL_SECONDS : Number(issuedRaw);
  return { id, issuedAt, expiresAt };
}

/** Czy token jest ważny (podpis + data) — bez sprawdzania unieważnień. */
export async function verifySessionToken(
  token: string | undefined | null,
  password: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  return (await readSessionToken(token, password, nowMs)) !== null;
}

/** Czy bramka ma już wydać nowy token (sesja używana dłużej niż doba). */
export function sessionNeedsRenewal(session: SessionInfo, nowMs: number = Date.now()): boolean {
  return Math.floor(nowMs / 1000) - session.issuedAt >= SESSION_RENEW_AFTER_SECONDS;
}

/** Atrybuty ciasteczka sesji — jedno miejsce dla logowania i odnawiania w bramce. */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

// ---- Unieważnienia (stan trzyma lib/session-revocation.ts) -------------------

/** Unieważnienia: tokeny wydane do `revokedBefore` włącznie + identyfikatory wylogowanych sesji. */
export interface RevocationState {
  /** „Wyloguj wszystkich”: sekunda, do której (włącznie) wydane tokeny są nieważne. */
  revokedBefore?: number;
  /** Wylogowane sesje: identyfikator → sekunda, po której wpis można sprzątnąć. */
  revoked?: Record<string, number>;
}

export function isSessionRevoked(session: SessionInfo, state: RevocationState | null | undefined): boolean {
  if (!state) return false;
  if (typeof state.revokedBefore === "number" && session.issuedAt <= state.revokedBefore) return true;
  return Boolean(state.revoked && Object.prototype.hasOwnProperty.call(state.revoked, session.id));
}

/** Usuwa wpisy sesji, których wszystkie tokeny i tak już wygasły. */
export function pruneRevocations(state: RevocationState, nowSec: number): RevocationState {
  const revoked: Record<string, number> = {};
  for (const [id, exp] of Object.entries(state.revoked ?? {})) {
    if (typeof exp === "number" && exp > nowSec) revoked[id] = exp;
  }
  return { ...(typeof state.revokedBefore === "number" ? { revokedBefore: state.revokedBefore } : {}), revoked };
}

// ---- Tryb bramki i zapisy z cudzych stron ------------------------------------

/**
 * Jak bramka ma działać bez względu na żądanie (audyt bezpieczeństwa 08.12.2026, S3):
 *  - `password` — jest `APP_PASSWORD`, logowanie wymagane,
 *  - `open` — brak hasła lokalnie (`next dev`, testy) albo jawne `APP_AUTH_DISABLED=1` poza Vercelem,
 *  - `misconfigured` — brak hasła na Vercelu (produkcja, podgląd) albo w buildzie produkcyjnym
 *    bez `APP_AUTH_DISABLED=1` → bramka odmawia 503 zamiast otwierać aplikację (wcześniej: otwarta).
 */
export type AuthMode = "password" | "open" | "misconfigured";

export function authMode(env: Record<string, string | undefined>): AuthMode {
  if (env.APP_PASSWORD) return "password";
  if (env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview") return "misconfigured";
  if (env.NODE_ENV === "production" && env.APP_AUTH_DISABLED !== "1") return "misconfigured";
  return "open";
}

/**
 * Czy żądanie to zapis wysłany z CUDZEJ strony (CSRF; audyt bezpieczeństwa 08.12.2026, S4).
 * Odczyty (GET/HEAD/OPTIONS) przechodzą — nawigacja z linku musi działać.
 * Przeglądarka dokłada `Sec-Fetch-Site` i `Origin` do każdego POST/PUT/PATCH/DELETE;
 * brak obu = klient spoza przeglądarki (curl, cron), który i tak nie ma cudzego ciasteczka.
 */
export function isCrossSiteWrite(method: string, headers: Headers, host: string | null): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
  const site = headers.get("sec-fetch-site")?.toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;
  const origin = headers.get("origin");
  if (origin === null) return false;
  if (origin === "null") return true;
  try {
    return !host || new URL(origin).host.toLowerCase() !== host.toLowerCase();
  } catch {
    return true;
  }
}

/**
 * Porównanie hasła w czasie niezależnym od miejsca pierwszej różnicy
 * (porównujemy skróty SHA-256, więc długość też nie wycieka).
 */
export async function passwordMatches(provided: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Bezpieczny cel przekierowania po zalogowaniu (`?next=`): tylko ścieżka
 * w tej samej witrynie. Odrzuca `//host`, `/\host`, `\`, adresy bezwzględne
 * i schematy (`javascript:`) — inaczej strona logowania byłaby otwartym
 * przekierowaniem (pakiet P4a).
 */
export function safeNextPath(next: string | null | undefined, origin: string): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  try {
    const url = new URL(next, origin);
    if (url.origin !== new URL(origin).origin) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
