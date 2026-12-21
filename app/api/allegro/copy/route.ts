import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  COPY_MAX_OFFERS_PER_REQUEST,
  copyOffers,
} from "@/lib/allegro";
import { createCopyJournalWriter } from "@/lib/copy-journal";
import { verifyCopyResults } from "@/lib/copy-verify";
import { extractIdsFromPastedText } from "@/lib/parse-offer-ids";
import type {
  ApiErrorBody,
  CopyOfferFields,
  CopyOfferRequest,
  CopyOfferResponse,
} from "@/types";

export const dynamic = "force-dynamic";
/**
 * 300 s (pułap platformy). Kopiowanie jednej oferty to GET + przeładowanie
 * zdjęć (galeria i opis) + POST, więc paczka kilkunastu ofert nie zmieści się
 * w 120 s. Klient dzieli pracę na paczki i pokazuje postęp.
 */
export const maxDuration = 300;

/**
 * Budżet czasu z zapasem pod `maxDuration`. Po jego wyczerpaniu nie zaczynamy
 * kolejnej oferty i zwracamy uczciwy raport częściowy — inaczej żądanie ginie
 * w timeoucie i nie wiadomo, które oferty powstały.
 */
const TIME_BUDGET_MS = 265_000;

/**
 * Odczyt kontrolny nowych ofert (audyt 10.12, W8) dostaje najwyżej 15 s i musi się
 * zacząć przed 280. sekundą żądania: pojedynczy odczyt ma limit 15 s, więc całość
 * kończy się przed `maxDuration`. Gdy kopiowanie zjadło czas — oferty zostają
 * „bez potwierdzenia”, nigdy „aktywne” na słowo.
 */
const VERIFY_MAX_MS = 15_000;
const VERIFY_DEADLINE_MS = 280_000;

const DEFAULT_FIELDS: CopyOfferFields = {
  images: false,
  description: false,
  parameters: false,
  delivery: false,
  returns: false,
  warranty: false,
  price: false,
  quantity: false,
};

/**
 * POST /api/allegro/copy
 *
 * Kopiuje WIELE ofert z jednego konta Allegro na drugie (wybrane pola).
 *
 * ZABEZPIECZENIA:
 *  1. `dryRun` jest DOMYŚLNY — realne tworzenie ofert wymaga jawnego
 *     `dryRun: false`. Przy kopiowaniu masowym to istotne: nadprogramowej
 *     oferty nie da się z Allegro usunąć, można ją tylko zakończyć.
 *  2. Pułap ofert na żądanie (odmowa całego żądania, nie ciche obcięcie).
 *  3. Budżet czasu — raport częściowy zamiast timeoutu.
 *  4. Błąd jednej oferty nie zatrzymuje pozostałych.
 */
export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  let body: CopyOfferRequest;
  try {
    body = (await req.json()) as CopyOfferRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const sourceAccountId = (body?.sourceAccountId ?? "").toString();
  const targetAccountId = (body?.targetAccountId ?? "").toString();

  // Akceptujemy tablicę ID; dla wygody także jeden sklejony tekst (wklejka).
  const rawIds = Array.isArray(body?.offerIds)
    ? body.offerIds
    : typeof body?.offerIds === "string"
      ? extractIdsFromPastedText(body.offerIds).ids
      : [];
  const offerIds = Array.from(
    new Set(
      rawIds.map((i) => String(i ?? "").trim()).filter((i) => /^\d+$/.test(i)),
    ),
  );

  if (offerIds.length === 0 || !sourceAccountId || !targetAccountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Podaj ID ofert oraz konto źródłowe i docelowe." },
      { status: 400 },
    );
  }
  if (sourceAccountId === targetAccountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Konto źródłowe i docelowe muszą być różne." },
      { status: 400 },
    );
  }
  if (offerIds.length > COPY_MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Zbyt wiele ofert w jednym żądaniu (${offerIds.length}). Maksimum to ${COPY_MAX_OFFERS_PER_REQUEST} — podziel kopiowanie na mniejsze paczki.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  // Domyślnie tryb próbny: tworzymy oferty tylko na wyraźne `dryRun: false`.
  const dryRun = body?.dryRun !== false;

  // Dziennik utworzonych ofert — źródło „ofertator” w checkerze dubli. Pomocniczy
  // (nie blokuje kopiowania), ale zapisywany PO KAŻDEJ utworzonej ofercie: żądanie
  // ucięte na limicie czasu nie zostawia utworzonych ofert bez śladu (audyt H2).
  const journalWriter = createCopyJournalWriter({ sourceAccountId, targetAccountId });

  try {
    const { results, resolved } = await copyOffers({
      offerIds,
      sourceAccountId,
      targetAccountId,
      // Tylko jawne `true` publikuje kopię (audyt 10.12, W7: `Boolean("false")` = true aktywowało ofertę).
      publish: body?.publish === true,
      fields: { ...DEFAULT_FIELDS, ...(body?.fields ?? {}) },
      overrides: body?.overrides ?? {},
      dryRun,
      timeBudgetMs: TIME_BUDGET_MS,
      onCreated: ({ sourceOfferId, newOfferId }) => journalWriter.add(newOfferId, sourceOfferId),
    });
    const journal = await journalWriter.finish();
    if (dryRun) {
      return NextResponse.json<CopyOfferResponse>({ results, dryRun, resolved, journal });
    }
    // Status kopii = odczyt nowej oferty z konta docelowego, nie odpowiedź POST-a / zadania (W8).
    const verifyBudget = Math.min(VERIFY_MAX_MS, VERIFY_DEADLINE_MS - (Date.now() - startedAt));
    const checked = await verifyCopyResults(targetAccountId, results, verifyBudget);
    if (checked.verification.mismatched > 0 || checked.verification.unread > 0) {
      console.warn("[copy] odczyt kontrolny nowych ofert", { targetAccountId, ...checked.verification });
    }
    return NextResponse.json<CopyOfferResponse>({
      results: checked.results,
      dryRun,
      resolved,
      journal,
      verification: checked.verification,
    });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas kopiowania ofert." },
      { status: 500 },
    );
  }
}
