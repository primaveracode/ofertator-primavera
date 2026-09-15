import { NextRequest, NextResponse } from "next/server";

import { getConnectionStatus } from "@/lib/allegro";
import {
  forgetApplication,
  getBlock,
  getBlockSnapshot,
  listApplications,
  pruneOldSnapshots,
} from "@/lib/content-blocks-store";
import type { ApiErrorBody, BlockApplication, BlockSnapshot } from "@/types";

export const dynamic = "force-dynamic";

/**
 * /api/blocks/applications — ewidencja zastosowań bloku. TYLKO ODCZYT oferty
 * nie dotyka: ta trasa nie wysyła do Allegro ani jednego żądania.
 *
 * GET    ?blockId=…[&offerId=…]  — lista wpisów albo kopia opisu jednej oferty
 * DELETE ?blockId=…&offerId=…    — „zapomnij" wpis (patrz niżej)
 */

async function resolveAccountId(explicit: string | null): Promise<string | null> {
  const given = String(explicit ?? "").trim();
  if (given) return given;
  const status = await getConnectionStatus();
  return status.activeId ?? null;
}

export interface BlockApplicationsResponse {
  items: BlockApplication[];
  /** Kopia opisu wskazanej oferty (gdy podano `offerId`). */
  snapshot?: BlockSnapshot | null;
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const blockId = String(params.get("blockId") ?? "").trim();
  const offerId = String(params.get("offerId") ?? "").trim();
  const accountId = await resolveAccountId(params.get("accountId"));

  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wybrano konta Allegro.", code: "no_account" },
      { status: 400 },
    );
  }
  if (!blockId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano bloku." },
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

  // Sprzątanie kopii starszych niż 90 dni robimy przy okazji odczytu — nie ma
  // tu crona (middleware zwraca 401 bez sesji), a ten widok i tak jest jedynym
  // miejscem, z którego kopie są czytane.
  await pruneOldSnapshots(blockId);

  const items = await listApplications(blockId, accountId);
  if (!offerId) {
    return NextResponse.json<BlockApplicationsResponse>({ items });
  }

  return NextResponse.json<BlockApplicationsResponse>({
    items: items.filter((i) => i.offerId === offerId),
    snapshot: await getBlockSnapshot(blockId, offerId, accountId),
  });
}

/**
 * DELETE — usuwa WPIS Z EWIDENCJI, nie blok z oferty.
 *
 * Po co: wpis `ORPHANED` blokuje ponowne zastosowanie bloku do tej oferty
 * (bo „nie znaleźliśmy" nie znaczy „nie ma"). Gdy człowiek sprawdzi ofertę
 * i stwierdzi, że bloku tam faktycznie nie ma, tym żądaniem odblokowuje
 * sytuację. To ŚWIADOMA decyzja człowieka — automat sam tego nie robi.
 */
export async function DELETE(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const blockId = String(params.get("blockId") ?? "").trim();
  const offerId = String(params.get("offerId") ?? "").trim();
  const accountId = await resolveAccountId(params.get("accountId"));

  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wybrano konta Allegro.", code: "no_account" },
      { status: 400 },
    );
  }
  if (!blockId || !offerId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Wskaż blok i ofertę." },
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

  const removed = await forgetApplication(blockId, offerId, accountId);
  return NextResponse.json({ removed });
}
