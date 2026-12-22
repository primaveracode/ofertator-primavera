import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const MAX_BODY = 16_000;
const REPEAT_MS = 10 * 60_000;
const MAX_REMEMBERED = 200;
const seen = new Map<string, number>();

/** Tylko pochodzenie adresu: pełny URL może nieść dane z zapytania. `inline`, `eval` itp. bez zmian. */
function source(value: unknown): string {
  const text = String(value ?? "").slice(0, 2000);
  try {
    const url = new URL(text);
    return url.origin === "null" ? url.protocol : url.origin;
  } catch {
    return text.replace(/[^\w-]/g, "").slice(0, 40) || "brak";
  }
}

/**
 * POST /api/csp-report — naruszenia polityki CSP zgłaszane przez przeglądarkę (pakiet S-B).
 * Wymaga sesji jak każda trasa. To samo naruszenie wpisujemy do logu raz na 10 minut.
 */
export async function POST(req: NextRequest) {
  const text = await req.text().catch(() => "");
  if (text.length <= MAX_BODY) {
    try {
      const report = (JSON.parse(text) as Record<string, Record<string, unknown> | undefined>)["csp-report"];
      if (report && typeof report === "object") {
        const entry = {
          dyrektywa: String(report["effective-directive"] ?? report["violated-directive"] ?? "").replace(/[^\w -]/g, "").slice(0, 60),
          zablokowane: source(report["blocked-uri"]),
          plik: source(report["source-file"]),
          linia: Number(report["line-number"]) || 0,
        };
        const key = JSON.stringify(entry);
        const now = Date.now();
        if (now - (seen.get(key) ?? 0) > REPEAT_MS) {
          if (seen.size >= MAX_REMEMBERED) seen.clear();
          seen.set(key, now);
          console.warn("[csp] naruszenie polityki", entry);
        }
      }
    } catch {
      // Zepsute zgłoszenie niczego nie wnosi.
    }
  }
  return new NextResponse(null, { status: 204 });
}
