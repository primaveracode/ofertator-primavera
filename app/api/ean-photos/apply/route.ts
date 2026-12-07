import { NextRequest, NextResponse } from "next/server";

import { applyOfferPhotosBatch, type ApplyItemInput } from "@/lib/ean-photo-apply";
import { isValidOpId, recordApplyResults, type OpMeta } from "@/lib/ean-photo-history";
import { APPLY_MAX_OFFERS } from "@/lib/ean-photo-publish";
import { THUMBNAIL_OP_MODE } from "@/lib/thumbnail-publish";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Budżet czasu pod `maxDuration` — oferty, do których nie zdążymy, wracają jako „nie podjęto próby".
 * Audyt 07.12 (M3): to czas na START oferty, a jedna oferta (PATCH z opisem 60 s, odczyty, kopie) bywa
 * dłuższa niż 150 s. Przy 250 s funkcja mogła zginąć w trakcie — potwierdzone zapisy bez wpisu w historii
 * („Cofnij” ich nie widział). Start tylko przy co najmniej ~170 s zapasu do 300 s.
 */
const TIME_BUDGET_MS = 130_000;

const strArr = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;

/**
 * POST /api/ean-photos/apply  { op: {id, note, ean, title, mode, files}, dryRun, items: [...] }
 *
 * „Zmiana zdjęć po EAN", etap 4: zapis galerii w ofertach (≤ 10 na żądanie,
 * powyżej — odmowa całego żądania). `dryRun !== false` = nic nie zapisujemy.
 * Wyniki prawdziwego zapisu trafiają do historii operacji (z kopią do „Cofnij").
 */
export async function POST(req: NextRequest) {
  let body: { op?: Record<string, unknown>; dryRun?: unknown; items?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json<ApiErrorBody>({ error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." }, { status: 400 });
  }
  const dryRun = body?.dryRun !== false;
  const op = body?.op ?? {};
  if (!isValidOpId(op.id)) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak identyfikatora operacji.", code: "bad_op" }, { status: 400 });
  }
  const meta: OpMeta = {
    id: op.id,
    note: String(op.note ?? "").slice(0, 500),
    ean: typeof op.ean === "string" ? op.ean : null,
    title: String(op.title ?? "").slice(0, 300),
    mode: String(op.mode ?? ""),
    files: (strArr(op.files) ?? []).slice(0, 20).map((f) => f.slice(0, 200)),
  };
  const raw = Array.isArray(body?.items) ? (body.items as Array<Record<string, unknown>>) : [];
  const items: ApplyItemInput[] = [];
  for (const r of raw) {
    const expected = strArr(r?.expected);
    const target = strArr(r?.target);
    if (typeof r?.accountId !== "string" || typeof r?.offerId !== "string" || !expected || !target) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nieprawidłowa pozycja (konto, oferta, galerie).", code: "bad_item" },
        { status: 400 },
      );
    }
    // Zmiana zdjęć w opisie: nowy adres albo null (usunąć obraz z opisu — „Zastąp całą galerię”, 09.11).
    const description = Array.isArray(r.description)
      ? (r.description as Array<Record<string, unknown>>)
          .filter((d) => typeof d?.oldId === "string" && (typeof d?.newUrl === "string" || d?.newUrl === null))
          .map((d) => ({ oldId: String(d.oldId), newUrl: typeof d.newUrl === "string" ? d.newUrl : null }))
      : undefined;
    items.push({ accountId: r.accountId, offerId: r.offerId, expected, target, description });
  }
  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>({ error: "Brak ofert do zapisu.", code: "no_offers" }, { status: 400 });
  }
  // Audyt 07.12 (M12): ta sama oferta dwa razy w jednym żądaniu — drugi zapis nadpisałby wpis pierwszego
  // w historii. Interfejs tego nie wysyła; odmowa CAŁOŚCI, nic nie zapisano.
  const seenItems = new Set<string>();
  for (const it of items) {
    const k = `${it.accountId}:${it.offerId}`;
    if (seenItems.has(k)) {
      return NextResponse.json<ApiErrorBody>(
        { error: `Oferta ${it.offerId} występuje w żądaniu dwa razy — nic nie zapisano.`, code: "duplicate_offer" },
        { status: 400 },
      );
    }
    seenItems.add(k);
  }
  if (items.length > APPLY_MAX_OFFERS) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Za dużo ofert naraz (${items.length}, limit ${APPLY_MAX_OFFERS}).`, code: "too_many_offers" },
      { status: 400 },
    );
  }
  // Zapis z zakładki 08 nie rusza zestawów (decyzja użytkownika 04.11) — 09 zmienia zdjęcia celowo, więc bez blokady.
  const results = await applyOfferPhotosBatch(items, {
    dryRun,
    deadline: Date.now() + TIME_BUDGET_MS,
    keepMultipacks: meta.mode === THUMBNAIL_OP_MODE,
  });
  if (!dryRun) {
    try {
      await recordApplyResults(
        meta,
        results.map((r) => {
          const it: Partial<typeof r> = { ...r };
          delete it.dryRun;
          return it as Omit<typeof r, "dryRun">;
        }),
      );
    } catch (err) {
      // Zmiany już są w Allegro — brak wpisu w historii nie może udawać, że ich nie ma.
      console.error("[ean-photos] nie udało się zapisać historii", {
        op: meta.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return NextResponse.json({
        dryRun,
        results,
        historyError: "Zmiany zapisano w Allegro, ale nie udało się zapisać historii operacji (kopie zdjęć są w zakładce 04).",
      });
    }
  }
  return NextResponse.json({ dryRun, results });
}
