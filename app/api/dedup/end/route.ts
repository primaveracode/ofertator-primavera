import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { DEDUP_MAX_PER_RUN, endDuplicateOffers } from "@/lib/dedup-apply";
import type { ApiErrorBody, DedupEndRequest } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/dedup/end
 * Kończy publikację (END) wskazanych ofert-duplikatów.
 *
 * 🔴 `dryRun` jest DOMYŚLNY: `body.dryRun !== false`. Brak pola, `null` czy
 * literówka w nazwie → tryb próbny. Realne wygaszenie wymaga jawnego
 * `dryRun: false` — tak samo jak w `/api/cleanup/remove` i `/api/descriptions/apply`.
 *
 * Wszystkie pozostałe zabezpieczenia (ponowna klasyfikacja zestawu na serwerze,
 * lista wyjątków, kopia przed zmianą, dziennik audytu, limit na przebieg)
 * siedzą w `lib/dedup-apply.ts` i nie da się ich pominąć z przeglądarki.
 */
export async function POST(req: NextRequest) {
  let body: DedupEndRequest;
  try {
    body = (await req.json()) as DedupEndRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerIds = Array.isArray(body?.offerIds) ? body.offerIds : [];
  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID ofert do wygaszenia." },
      { status: 400 },
    );
  }

  // Limit sprawdzamy TUTAJ, przed ustalaniem konta: walidacja, która nie wymaga
  // żadnego zapytania, powinna odrzucać żądanie najwcześniej. Ta sama stała jest
  // egzekwowana ponownie w `endDuplicateOffers` — to ona jest wiążąca, tutaj
  // chodzi o czytelny, tani komunikat.
  const uniqueIds = new Set(offerIds.map((s) => String(s).trim()).filter(Boolean));
  if (uniqueIds.size > DEDUP_MAX_PER_RUN) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Limit bezpieczeństwa: maksymalnie ${DEDUP_MAX_PER_RUN} ofert na jedno kliknięcie (wskazano ${uniqueIds.size}). Zaznacz mniej ofert i zamknij resztę kolejnym kliknięciem.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  // Tryb próbny domyślnie — patrz komentarz nad funkcją.
  const dryRun = body.dryRun !== false;
  // D-32: zgoda na zamknięcie niepewnych (dawniej „zestawów”) — stara nazwa pola nadal działa.
  const allowUnsure = body.allowUnsure === true || body.allowSetRemoval === true;

  try {
    let accountId = body.accountId;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const result = await endDuplicateOffers({
      accountId,
      offerIds,
      dryRun,
      allowSetRemoval: allowUnsure,
      allowUnsure,
      // Przesłanka duplikatu sprawdzana PONOWNIE na serwerze: przeglądarka mówi,
      // do której grupy przypisała ofertę, a serwer czyta EAN z Allegro i
      // porównuje. Niezgodność = raport nieaktualny = nie kończymy oferty.
      expectedEans:
        body.expectedEans && typeof body.expectedEans === "object"
          ? body.expectedEans
          : undefined,
      scannedOfferCount:
        typeof body.scannedOfferCount === "number" ? body.scannedOfferCount : undefined,
      runOfferCount: typeof body.runOfferCount === "number" ? body.runOfferCount : undefined,
      acknowledgeLargeShare: body.acknowledgeLargeShare === true,
      groupMembers: sanitizeGroupMembers(body.groupMembers),
      extraSetWords: Array.isArray(body.extraSetWords)
        ? body.extraSetWords
            .map((w: unknown) => String(w ?? "").trim())
            .filter((w: string) => w.length > 0 && w.length <= 40)
            .slice(0, 50)
        : undefined,
      acknowledgeWholeGroup: body.acknowledgeWholeGroup === true,
      // Zgoda tylko dla ofert pokazanych w ostrzeżeniu dialogu (audyt 07.12, D1); pułap jak lista END.
      acknowledgedWholeIds: Array.isArray(body.acknowledgedWholeIds)
        ? body.acknowledgedWholeIds
            .map((v: unknown) => String(v ?? "").trim())
            .filter((v: string) => /^[1-9]\d*$/.test(v))
            .slice(0, 1000)
        : undefined,
      // W6: osobna zgoda „zamknij też zestawy” — tylko dla zestawów pokazanych w oknie zamykania.
      acknowledgedSetIds: Array.isArray(body.acknowledgedSetIds)
        ? body.acknowledgedSetIds
            .map((v: unknown) => String(v ?? "").trim())
            .filter((v: string) => /^[1-9]\d*$/.test(v))
            .slice(0, 1000)
        : undefined,
      // Ustawienia raportu — serwer porównuje pary tak samo jak raport (zakres jak suwak w UI).
      titleSimilarityThreshold:
        typeof body.titleSimilarityThreshold === "number" &&
        Number.isFinite(body.titleSimilarityThreshold) &&
        body.titleSimilarityThreshold >= 0.5 &&
        body.titleSimilarityThreshold <= 1
          ? body.titleSimilarityThreshold
          : undefined,
      scanDescription: typeof body.scanDescription === "boolean" ? body.scanDescription : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas wygaszania ofert." },
      { status: 500 },
    );
  }
}

/** Mapa „EAN grupy → ID ofert" z przeglądarki: tylko cyfry, bez śmieci. */
function sanitizeGroupMembers(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [ean, members] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(members)) continue;
    const ids = members.map((m) => String(m).trim()).filter((m) => /^[1-9]\d*$/.test(m));
    if (ids.length > 0) out[String(ean)] = ids;
  }
  return out;
}
