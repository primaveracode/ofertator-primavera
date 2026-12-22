import { NextRequest, NextResponse } from "next/server";

/**
 * Pełna polityka CSP dla stron HTML (pakiet S-B, audyt bezpieczeństwa 08.12.2026, S5).
 *
 * Domyślnie TYLKO raportuje: niczego nie blokuje, naruszenia trafiają do logów jako `[csp]`
 * (`/api/csp-report`). `CSP_MODE=enforce` włącza blokowanie — dopiero po czystych logach z pracy zespołu.
 * Jednorazowy `nonce` Next.js odczytuje z nagłówka ŻĄDANIA i dokłada do własnych skryptów.
 */
const IMAGES = "https://allegroimg.com https://*.allegroimg.com";
/** Model tła do 08/09 pobiera przeglądarka (`lib/thumbnail-segmentation.ts`); pliki leżą na subdomenach. */
const SEGMENTATION_MODEL = "https://huggingface.co https://*.huggingface.co https://*.hf.co";

export function contentSecurityPolicy(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval' = silnik ONNX w 08/09; 'unsafe-eval' potrzebuje tylko `next dev`.
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${IMAGES}`,
    `connect-src 'self' blob: ${IMAGES} ${SEGMENTATION_MODEL}${dev ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "report-uri /api/csp-report",
  ].join("; ");
}

export function pageResponse(req: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64");
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(req.headers);
  headers.set("Content-Security-Policy", policy);
  headers.set("x-nonce", nonce);
  const res = NextResponse.next({ request: { headers } });
  const enforce = process.env.CSP_MODE === "enforce";
  // Tylko JEDEN nagłówek CSP: Next przepisuje nagłówki odpowiedzi proxy do żądania, więc drugi, bez nonce,
  // zasłoniłby właściwy. W trybie raportu przed ramkami chroni `X-Frame-Options` (next.config.mjs).
  res.headers.set(enforce ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only", policy);
  return res;
}
