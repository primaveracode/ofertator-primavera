/**
 * Pomocnik logowania — bezpieczny dla środowiska Edge (middleware) i Node.
 * Używa wyłącznie Web Crypto + TextEncoder, więc działa w obu runtime'ach.
 *
 * Sesję trzymamy w ciasteczku httpOnly o wartości = skrót SHA-256 hasła
 * (nie przechowujemy samego hasła). Middleware liczy ten sam skrót i porównuje.
 */
export const AUTH_COOKIE = "op_auth";

export async function hashToken(secret: string): Promise<string> {
  const data = new TextEncoder().encode(`ofertator-primavera:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
