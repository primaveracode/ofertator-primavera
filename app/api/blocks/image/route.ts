import { NextRequest, NextResponse } from "next/server";

import {
  ALLEGRO_IMAGE_TYPES,
  AllegroError,
  getConnectionStatus,
  isAllegroImageType,
  uploadOfferImageBinary,
} from "@/lib/allegro";
import { buildBlockSection, sectionFingerprint } from "@/lib/content-blocks";
import {
  MAX_BLOCK_SOURCE_BYTES,
  countApplications,
  getBlock,
  saveBlock,
  saveBlockSource,
} from "@/lib/content-blocks-store";
import type {
  ApiErrorBody,
  BlockImageUploadResponse,
  ContentBlock,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/blocks/image  (multipart/form-data)
 *
 * Wgrywa zdjęcie bloku: zapisuje ORYGINAŁ w magazynie i wysyła plik do Allegro.
 *
 * DLACZEGO ORYGINAŁ ZOSTAJE U NAS: `POST /sale/images` zwraca `expiresAt`, które
 * znaczy dosłownie „skasujemy ten plik, jeśli nie użyjesz go w ofercie". Blok
 * potrafi leżeć w bibliotece tygodniami, zanim ktoś go zastosuje — bez kopii
 * pierwszy job trafiłby na adres, którego już nie ma. `ensureBlockImage`
 * (`lib/content-blocks-apply.ts`) wgrywa wtedy plik ponownie.
 *
 * Kolejność jest istotna: NAJPIERW zapis oryginału, POTEM wysyłka do Allegro.
 * Gdyby było odwrotnie, awaria magazynu zostawiłaby blok z adresem, którego nie
 * da się odtworzyć.
 *
 * Pola: accountId?, blockId, image (plik).
 */
export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Oczekiwano formularza multipart/form-data z plikiem zdjęcia." },
      { status: 400 },
    );
  }

  const blockId = String(form.get("blockId") ?? "").trim();
  const file = form.get("image");

  if (!blockId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano bloku." },
      { status: 400 },
    );
  }
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie przesłano pliku zdjęcia." },
      { status: 400 },
    );
  }
  if (!isAllegroImageType(file.type)) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Allegro przyjmuje tylko ${ALLEGRO_IMAGE_TYPES.join(", ")} — przesłano „${file.type || "nieznany typ"}".`,
        code: "image_unsupported_type",
      },
      { status: 400 },
    );
  }
  if (file.size > MAX_BLOCK_SOURCE_BYTES) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Plik waży ${(file.size / 1024).toFixed(0)} kB — limit to ${Math.round(MAX_BLOCK_SOURCE_BYTES / 1024)} kB. Oryginał musi zmieścić się w magazynie, żeby dało się go wgrać ponownie, gdy Allegro skasuje nieużywane zdjęcie. Zmniejsz plik (do opisu wystarczy szerokość ~800 px).`,
        code: "image_too_big",
      },
      { status: 400 },
    );
  }

  try {
    let accountId = String(form.get("accountId") ?? "").trim();
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? "";
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const block = await getBlock(blockId, accountId);
    if (!block) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie znaleziono bloku na tym koncie.", code: "no_block" },
        { status: 404 },
      );
    }

    const bytes = await file.arrayBuffer();

    // 1. Oryginał — zanim cokolwiek poleci do Allegro.
    await saveBlockSource({
      blockId,
      data: Buffer.from(bytes).toString("base64"),
      contentType: file.type,
      name: file.name,
      bytes: file.size,
      timestamp: Date.now(),
    });

    // 2. Wysyłka do Allegro (dedykowana domena uploadu — patrz `cfg.uploadBase`).
    const uploaded = await uploadOfferImageBinary({
      accountId,
      data: bytes,
      contentType: file.type,
    });

    // 3. Blok dostaje nowy adres i NOWY fingerprint.
    const next: ContentBlock = {
      ...block,
      imageUrl: uploaded.url,
      hasSource: true,
      sourceName: file.name,
      sourceType: file.type,
      sourceBytes: file.size,
      updatedAt: Date.now(),
      fingerprint: "",
    };
    next.fingerprint = sectionFingerprint(buildBlockSection(next));
    const saved = await saveBlock(next);

    const counts = await countApplications(blockId, accountId, saved.fingerprint);
    const warnings: string[] = [];
    if (counts.stale > 0) {
      warnings.push(
        `Zmiana zdjęcia rozjeżdża ten blok z ${counts.stale} ${counts.stale === 1 ? "ofertą, w której" : "ofertami, w których"} już wisi. Wycofanie starej wersji nadal zadziała (każde zastosowanie ma własną kotwicę), ale żeby ujednolicić sklep, wycofaj blok z tych ofert i dodaj go ponownie.`,
      );
    }

    return NextResponse.json<BlockImageUploadResponse>({
      block: {
        ...saved,
        counts,
        expired: false,
      },
      imageUrl: uploaded.url,
      bytes: file.size,
      expiresAt: uploaded.expiresAt,
      warnings,
    });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas wgrywania zdjęcia bloku." },
      { status: 500 },
    );
  }
}
