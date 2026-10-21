/**
 * Pomocnik logowania — bezpieczny dla środowiska Edge i Node (bramka `proxy.ts`).
 * Używa wyłącznie Web Crypto + TextEncoder, więc działa w obu runtime'ach.
 *
 * SESJA (pakiet P4a, 21.10): ciasteczko httpOnly niesie PODPISANY token
 * `v1.{ważnyDo}.{losowyId}.{podpis}`, podpis = HMAC-SHA256 kluczem wyprowadzonym
 * z `APP_PASSWORD`. Wcześniej ciasteczko było stałym skrótem SHA-256 hasła:
 * wyciek jednego ciasteczka działał bez końca (do zmiany hasła), a słabe hasło
 * dawało się z niego odzyskać offline. Teraz:
 *  - token wygasa po 30 dniach (data jest częścią podpisanej treści),
 *  - każdy token jest inny (losowy identyfikator),
 *  - zmiana hasła unieważnia wszystkie sesje (inny klucz podpisu),
 *  - z tokenu nie da się odzyskać hasła (HMAC, nie skrót samego hasła).
 * Stare ciasteczka (sam skrót) nie przejdą weryfikacji → jednorazowe wylogowanie.
 */
export const AUTH_COOKIE = "op_auth";

/** Ważność sesji: 30 dni (tyle co dawne ciasteczko). */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

const TOKEN_VERSION = "v1";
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

/** Nowy token sesji. `nowMs` tylko dla testów. */
export async function createSessionToken(password: string, nowMs: number = Date.now()): Promise<string> {
  const expires = Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS;
  const id = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `${TOKEN_VERSION}.${expires}.${id}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(password), enc.encode(payload)));
  return `${payload}.${toBase64Url(sig)}`;
}

/**
 * Czy token jest ważny: poprawny format, podpis zgodny (weryfikacja przez
 * `crypto.subtle.verify` — stałoczasowa) i data ważności w przyszłości.
 */
export async function verifySessionToken(
  token: string | undefined | null,
  password: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!token || token.length > 300) return false;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) return false;
  const [version, expiresRaw, id, sigRaw] = parts;
  if (!/^\d{1,12}$/.test(expiresRaw) || !id) return false;
  const sig = fromBase64Url(sigRaw);
  if (!sig || sig.length !== 32) return false;
  const ok = await crypto.subtle.verify(
    "HMAC",
    await signingKey(password),
    sig,
    enc.encode(`${version}.${expiresRaw}.${id}`),
  );
  if (!ok) return false;
  return Number(expiresRaw) > Math.floor(nowMs / 1000);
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
