import { NextRequest, NextResponse } from "next/server";

import { AllegroError, listOffersForAccount } from "@/lib/allegro";
// Zakaz NIVEA (analysisExclusionFor) + zestawy (04.11) — lib/thumbnail-multipack.ts
import { thumbnailExclusionFor } from "@/lib/thumbnail-multipack";
import type { ApiErrorBody, ThumbnailListResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/thumbnails/list?accountId=&offset=&limit=
 * Strona AKTYWNYCH ofert konta z miniaturą (`primaryImage`) i kategorią —
 * wejście darmowego sita pikseli. Tylko odczyt.
 *
 * `accountId` jest WYMAGANE: skan obejmuje wiele kont, a `activeId` jest
 * jeden i wspólny dla całej aplikacji — domyślne konto byłoby tu pułapką.
 * Oferty NIVEA wracają z polem `excluded` (zasada domu nr 11) — klient ich
 * nie sprawdza, ale widzi je w raporcie.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const accountId = sp.get("accountId")?.trim();
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano konta Allegro.", code: "no_account" },
      { status: 400 },
    );
  }
  const limit = Math.min(Math.max(Number(sp.get("limit") ?? 1000) || 1000, 1), 1000);
  const offset = Math.max(Number(sp.get("offset") ?? 0) || 0, 0);

  try {
    const data = await listOffersForAccount(accountId, {
      statuses: ["ACTIVE"],
      limit,
      offset,
    });
    const body: ThumbnailListResponse = {
      offers: data.offers.map((o) => {
        const exclusion = thumbnailExclusionFor(o.name);
        return {
          id: o.id,
          name: o.name,
          thumbnail: o.thumbnail,
          categoryId: o.categoryId,
          ...(exclusion ? { excluded: exclusion.reason } : {}),
        };
      }),
      count: data.count,
      totalCount: data.totalCount,
    };
    return NextResponse.json(body);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas pobierania listy ofert." },
      { status: 500 },
    );
  }
}
