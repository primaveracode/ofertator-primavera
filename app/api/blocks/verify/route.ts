import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { buildBlockSection, sectionFingerprint } from "@/lib/content-blocks";
import { anchorsFor } from "@/lib/content-blocks-apply";
import { classifyPendingBlock } from "@/lib/content-blocks-locate";
import { getBlock, listApplications, upsertApplications } from "@/lib/content-blocks-store";
import { runWithConcurrency } from "@/lib/concurrency";
import { getOfferDescription } from "@/lib/offer-description";
import type { ApiErrorBody, BlockApplication } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Ile ofert sprawdzamy w jednym żądaniu i ile naraz. */
const MAX_OFFERS_PER_REQUEST = 50;
const READ_CONCURRENCY = 5;
/** Budżet czasu pod `maxDuration` — oferty bez czasu zostają „niepotwierdzone". */
const TIME_BUDGET_MS = 100_000;

export interface BlockVerifyItem {
  offerId: string;
  /** Wynik sprawdzenia: blok jest w opisie / go nie ma / nie udało się odczytać. */
  outcome: "present" | "absent" | "manual" | "unknown";
  message: string;
}

/**
 * POST /api/blocks/verify — ponowne sprawdzenie wpisów „niepotwierdzone"
 * (`PENDING`) — WYŁĄCZNIE ODCZYT z Allegro, zero zapisów do oferty.
 *
 * Body: { accountId?, blockId, offerIds? } (bez `offerIds` — wszystkie `PENDING`).
 *
 * Wcześniej wpis `PENDING` był ślepą uliczką: blokował ponowne dodanie
 * („pominięte — już zastosowany"), a nie dało się go ani sprawdzić, ani usunąć.
 * Teraz po odczycie opisu:
 *  - sekcja bloku jest (odcisk z ewidencji albo aktualnej wersji bloku) → `APPLIED`,
 *  - jest wariant bloku (zdjęcie bloku / podobny tekst) → `MANUAL_REVIEW` (audyt 10.11, M5),
 *  - nie ma ani odcisku, ani wariantu → `REMOVED` (wpis zwolniony — blok można dodać ponownie),
 *  - odczyt się nie udał → wpis bez zmian.
 */
export async function POST(req: NextRequest) {
  let body: { accountId?: string; blockId?: string; offerIds?: string[] };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const blockId = String(body?.blockId ?? "").trim();
  if (!blockId) {
    return NextResponse.json<ApiErrorBody>({ error: "Nie wskazano bloku." }, { status: 400 });
  }

  try {
    let accountId = body.accountId;
    if (!accountId) accountId = (await getConnectionStatus()).activeId ?? undefined;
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

    const wanted = Array.isArray(body.offerIds)
      ? new Set(body.offerIds.map((s) => String(s).trim()))
      : null;
    const pending = (await listApplications(blockId, accountId)).filter(
      (a) => a.status === "PENDING" && (!wanted || wanted.has(a.offerId)),
    );
    if (pending.length > MAX_OFFERS_PER_REQUEST) {
      return NextResponse.json<ApiErrorBody>(
        {
          error: `Za dużo ofert do sprawdzenia naraz (${pending.length}, limit ${MAX_OFFERS_PER_REQUEST}) — wskaż je paczkami.`,
          code: "too_many_offers",
        },
        { status: 400 },
      );
    }

    const currentSection = buildBlockSection(block);
    const currentFingerprint = sectionFingerprint(currentSection);

    const deadline = Date.now() + TIME_BUDGET_MS;
    const updates: BlockApplication[] = [];
    const items: BlockVerifyItem[] = await runWithConcurrency(
      pending,
      READ_CONCURRENCY,
      async (app): Promise<BlockVerifyItem> => {
        if (Date.now() > deadline) {
          return { offerId: app.offerId, outcome: "unknown", message: "Nie podjęto próby (limit czasu) — sprawdź ponownie." };
        }
        try {
          const info = await getOfferDescription(accountId!, app.offerId);
          if (info.unsupported) {
            return { offerId: app.offerId, outcome: "unknown", message: info.unsupported };
          }
          const verdict = classifyPendingBlock({
            description: info.description,
            recordedFingerprint: app.sectionFingerprint,
            currentFingerprint,
            imageUrl: app.anchorImageUrl,
            contentHtml: app.anchorText,
          });
          if (verdict.kind === "present") {
            // Aktualna wersja bloku (np. po niepotwierdzonej aktualizacji D-12) → ewidencja dostaje jej odcisk.
            const isCurrent = verdict.fingerprint !== app.sectionFingerprint;
            updates.push({
              ...app,
              ...(isCurrent
                ? { sectionFingerprint: verdict.fingerprint, sectionIndex: verdict.index, ...anchorsFor(block, currentSection) }
                : {}),
              status: "APPLIED",
              lastError: undefined,
              appliedAt: app.appliedAt ?? Date.now(),
            });
            return { offerId: app.offerId, outcome: "present", message: "Blok jest w opisie — potwierdzone odczytem." };
          }
          if (verdict.kind === "variant") {
            // Wariant / starsza wersja bloku: NIE zwalniamy wpisu — ponowne dodanie zdublowałoby treść (audyt 10.11, M5).
            const where = verdict.indexes.map((i) => i + 1).join(", ");
            const note = `W opisie jest sekcja wyglądająca na zmienioną wersję bloku (nr ${where}) — przejrzyj ofertę ręcznie.`;
            updates.push({ ...app, status: "MANUAL_REVIEW", lastError: note });
            return { offerId: app.offerId, outcome: "manual", message: note };
          }
          updates.push({
            ...app,
            status: "REMOVED",
            removedAt: Date.now(),
            lastError: "Sprawdzono odczytem: bloku nie ma w opisie — wpis zwolniony, blok można dodać ponownie.",
          });
          return { offerId: app.offerId, outcome: "absent", message: "Bloku nie ma w opisie — wpis zwolniony." };
        } catch (err) {
          return {
            offerId: app.offerId,
            outcome: "unknown",
            message: err instanceof AllegroError ? err.message : "Nie udało się odczytać oferty.",
          };
        }
      },
    );
    await upsertApplications(blockId, updates);
    return NextResponse.json({ items });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>({ error: err.message, code: err.code }, { status: err.status });
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas sprawdzania zastosowań." },
      { status: 500 },
    );
  }
}
