import { NextRequest, NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import { normalizeDescriptionHtml } from "@/lib/allegro-description-html";
import {
  buildBlockSection,
  sectionFingerprint,
  validateBlockDraft,
} from "@/lib/content-blocks";
import {
  archiveBlock,
  countApplications,
  getBlock,
  listBlocks,
  newBlockId,
  saveBlock,
} from "@/lib/content-blocks-store";
import type {
  ApiErrorBody,
  BlockLibraryResponse,
  BlockSaveResponse,
  ContentBlock,
  ContentBlockDraft,
  ContentBlockWithCounts,
} from "@/types";

export const dynamic = "force-dynamic";

/**
 * /api/blocks/library — biblioteka bloków treści (CRUD).
 *
 * Trasa NICZEGO nie zmienia w Allegro: operuje wyłącznie na magazynie.
 * Zastosowanie bloku do ofert to osobne trasy (`apply` / `remove`) z własnym
 * trybem próbnym.
 *
 * 🔴 IZOLACJA KONT jest wymuszana w magazynie, przy ODCZYCIE — `getBlock`
 * i `listBlocks` filtrują po `accountId`, więc blok konta A nie pojawi się
 * w odpowiedzi dla konta B nawet przy podaniu jego identyfikatora wprost.
 */

async function resolveAccountId(explicit?: string | null): Promise<string | null> {
  const given = String(explicit ?? "").trim();
  if (given) return given;
  const status = await getConnectionStatus();
  return status.activeId ?? null;
}

const noAccount = () =>
  NextResponse.json<ApiErrorBody>(
    { error: "Nie wybrano konta Allegro.", code: "no_account" },
    { status: 400 },
  );

/** Dokłada liczniki zastosowań — UI pokazuje „aktywny w N ofertach". */
async function withCounts(
  block: ContentBlock,
): Promise<ContentBlockWithCounts> {
  const counts = await countApplications(
    block.id,
    block.accountId,
    block.fingerprint,
  );
  const expired = Boolean(
    block.expiresAt &&
      !Number.isNaN(Date.parse(block.expiresAt)) &&
      Date.parse(block.expiresAt) < Date.now() &&
      counts.active > 0,
  );
  return { ...block, counts, expired };
}

// ---- GET: lista bloków konta -------------------------------------------------

export async function GET(req: NextRequest) {
  const accountId = await resolveAccountId(
    req.nextUrl.searchParams.get("accountId"),
  );
  if (!accountId) return noAccount();

  const includeArchived =
    req.nextUrl.searchParams.get("includeArchived") === "true";

  try {
    const blocks = await listBlocks(accountId, { includeArchived });
    const withStats = await Promise.all(blocks.map(withCounts));
    return NextResponse.json<BlockLibraryResponse>({ blocks: withStats });
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się odczytać biblioteki bloków." },
      { status: 500 },
    );
  }
}

// ---- POST: utworzenie albo zmiana bloku --------------------------------------

export async function POST(req: NextRequest) {
  let draft: ContentBlockDraft;
  try {
    draft = (await req.json()) as ContentBlockDraft;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const accountId = await resolveAccountId(draft?.accountId);
  if (!accountId) return noAccount();

  // Blok może jeszcze nie mieć zdjęcia w Allegro — plik wgrywa się osobną
  // trasą. Adresu wymagamy dopiero przed zastosowaniem do ofert.
  const problems = validateBlockDraft(draft);
  if (problems.length > 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: problems.slice(0, 3).join(" • "), code: "invalid_block" },
      { status: 400 },
    );
  }

  try {
    const now = Date.now();
    const existing = draft.id ? await getBlock(draft.id, accountId) : null;
    if (draft.id && !existing) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie znaleziono bloku na tym koncie.", code: "no_block" },
        { status: 404 },
      );
    }

    const expiresAt = String(draft.expiresAt ?? "").trim();
    const block: ContentBlock = {
      id: existing?.id ?? newBlockId(),
      accountId,
      name: String(draft.name).trim(),
      type: draft.type,
      // Adresu zdjęcia NIE bierzemy z przeglądarki — ustawia go wyłącznie trasa
      // uploadu, po faktycznym wgraniu pliku do Allegro.
      imageUrl: existing?.imageUrl,
      hasSource: existing?.hasSource ?? false,
      sourceName: existing?.sourceName,
      sourceType: existing?.sourceType,
      sourceBytes: existing?.sourceBytes,
      // 🔴 W MAGAZYNIE LĄDUJE TREŚĆ ZNORMALIZOWANA, nie surowe wejście.
      // `validateBlockDraft` sprawdza wersję znormalizowaną, więc samo
      // przejście walidacji NIE znaczy, że wejście było czyste: `<script>`
      // czy `<a href>` zostają odrzucone dopiero przez normalizację. Zapis
      // surowej treści oznaczałby, że w bazie (i w podglądzie na żywo, który
      // renderuje ją jako HTML) siedzi niedozwolony HTML — mimo że do Allegro
      // poleciałaby wersja czysta. Sanityzujemy więc PRZY ZAPISIE, tak jak
      // robi to edytor wizualny opisów przy każdej zmianie.
      contentHtml: normalizeDescriptionHtml(String(draft.contentHtml ?? "")).html,
      defaultPosition: draft.defaultPosition,
      expiresAt: expiresAt || undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      archivedAt: existing?.archivedAt,
      fingerprint: "",
    };
    block.fingerprint = sectionFingerprint(buildBlockSection(block));

    // Ostrzeżenie o rozjeździe: blok wisi już w ofertach z INNĄ treścią.
    const warnings: string[] = [];
    if (existing) {
      const counts = await countApplications(existing.id, accountId, block.fingerprint);
      if (counts.stale > 0) {
        warnings.push(
          `Ten blok jest aktywny w ${counts.stale} ${counts.stale === 1 ? "ofercie" : "ofertach"} z POPRZEDNIĄ treścią. Ten blok zmieniono po dodaniu do ofert — zaktualizuj go w tych ofertach („Zastosowania” → „Zaktualizuj w ofertach”); do tego czasu nie da się go stosować do nowych ofert, inaczej w sklepie wisiałyby dwie różne wersje.`,
        );
      }
    }

    const saved = await saveBlock(block);
    return NextResponse.json<BlockSaveResponse>({
      block: await withCounts(saved),
      warnings,
    });
  } catch (err) {
    return NextResponse.json<ApiErrorBody>(
      {
        error:
          err instanceof Error ? err.message : "Nie udało się zapisać bloku.",
      },
      { status: 400 },
    );
  }
}

// ---- DELETE: archiwizacja ----------------------------------------------------

/**
 * Blok ARCHIWIZUJEMY, nigdy nie kasujemy. Ewidencja zastosowań musi przeżyć —
 * bez niej nie da się wycofać bloku z ofert, w których już wisi.
 */
export async function DELETE(req: NextRequest) {
  const blockId = String(req.nextUrl.searchParams.get("blockId") ?? "").trim();
  const accountId = await resolveAccountId(
    req.nextUrl.searchParams.get("accountId"),
  );
  if (!accountId) return noAccount();
  if (!blockId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano bloku do archiwizacji." },
      { status: 400 },
    );
  }

  const counts = await countApplications(blockId, accountId);
  if (counts.active > 0 || counts.unresolved > 0) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Blok jest jeszcze w ${counts.active + counts.unresolved} ${counts.active + counts.unresolved === 1 ? "ofercie" : "ofertach"} — najpierw go wycofaj („Wycofaj wszędzie"), potem archiwizuj.`,
        code: "block_in_use",
      },
      { status: 400 },
    );
  }

  const archived = await archiveBlock(blockId, accountId);
  if (!archived) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie znaleziono bloku na tym koncie.", code: "no_block" },
      { status: 404 },
    );
  }
  return NextResponse.json<BlockSaveResponse>({
    block: await withCounts(archived),
    warnings: [],
  });
}
