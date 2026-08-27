import { NextRequest, NextResponse } from "next/server";

import { AllegroError, listAccountCopySettings } from "@/lib/allegro";
import type { ApiErrorBody, CopyTargetSettings } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/allegro/copy-settings?accountId=…
 *
 * Zwraca ustawienia konta, które przy kopiowaniu trzeba podstawić z konta
 * DOCELOWEGO: cenniki dostawy, polityki zwrotów, gwarancje i rękojmie.
 *
 * Po co: te obiekty należą do konta, więc ID z konta źródłowego jest na
 * docelowym bezwartościowe. Dotychczas dopasowywaliśmy je wyłącznie po nazwie,
 * a przy różnych nazwach pole wypadało z oferty i Allegro tworzyło SZKIC
 * zamiast oferty aktywnej. Ta lista pozwala wskazać odpowiednik wprost.
 *
 * Trasa jest tylko do ODCZYTU — nic nie zmienia ani w Allegro, ani u nas.
 */
export async function GET(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get("accountId")?.trim();
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Podaj accountId konta docelowego." },
      { status: 400 },
    );
  }

  try {
    const settings = await listAccountCopySettings(accountId);
    return NextResponse.json<CopyTargetSettings>(settings);
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie udało się pobrać ustawień konta." },
      { status: 500 },
    );
  }
}
