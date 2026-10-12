import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getAllegroConfig, isAllegroImageType, uploadOfferImageBinary } from "@/lib/allegro";
import { UPLOAD_MAX_BYTES } from "@/lib/ean-photo-publish";
import { getAccountById } from "@/lib/token-store";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/ean-photos/upload?accountId=…&dryRun=false   (ciało = bajty zdjęcia, Content-Type image/*)
 *
 * „Zmiana zdjęć po EAN", etap 4: wgrywa JEDEN plik na JEDNO konto (domena
 * upload.allegro.pl) i oddaje jego adres. Plik jest wgrywany osobno na każde
 * konto — adres z konta A nie jest udokumentowany jako ważny na koncie B.
 * Allegro usuwa plik, którego nie użyto w ofercie, więc klient woła tę trasę
 * tuż przed zapisem ofert danego konta.
 *
 * Bez `dryRun=false` nic nie jest wgrywane (zasada domu nr 2).
 */
export async function POST(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get("accountId")?.trim() ?? "";
  const dryRun = req.nextUrl.searchParams.get("dryRun") !== "false";
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!accountId || !(await getAccountById(accountId, getAllegroConfig().env))) {
    return NextResponse.json<ApiErrorBody>({ error: "Nieznane konto.", code: "no_account" }, { status: 400 });
  }
  if (!isAllegroImageType(type)) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Allegro przyjmuje JPEG, PNG i WEBP — przesłano „${type || "nieznany typ"}”.`, code: "image_unsupported_type" },
      { status: 415 },
    );
  }
  const data = await req.arrayBuffer();
  if (data.byteLength === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Pusty plik.", code: "empty" }, { status: 400 });
  }
  if (data.byteLength > UPLOAD_MAX_BYTES) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Plik ma ${(data.byteLength / 1_000_000).toFixed(1)} MB — limit to ${UPLOAD_MAX_BYTES / 1_000_000} MB.`,
        code: "image_too_big",
      },
      { status: 413 },
    );
  }
  if (dryRun) return NextResponse.json({ dryRun: true, bytes: data.byteLength });
  try {
    const up = await uploadOfferImageBinary({ accountId, data, contentType: type });
    return NextResponse.json({ dryRun: false, url: up.url, expiresAt: up.expiresAt ?? null });
  } catch (err) {
    const status = err instanceof AllegroError ? err.status : 500;
    return NextResponse.json<ApiErrorBody>(
      { error: err instanceof Error ? err.message : String(err), code: err instanceof AllegroError ? err.code : "upload_failed" },
      { status: status >= 400 && status < 600 ? status : 500 },
    );
  }
}
