import { NextRequest, NextResponse } from "next/server";

import { getConnectionStatus, isAllegroConfigured } from "@/lib/allegro";
import { deleteAccountIndex } from "@/lib/ean-index-store";
import {
  removeAccount,
  renameAccount,
  setActiveAccount,
} from "@/lib/token-store";
import type { ApiErrorBody } from "@/types";

export const dynamic = "force-dynamic";

/**
 * POST /api/allegro/accounts
 * Akcje na kontach Allegro: { action: "select" | "remove" | "rename", id, label? }.
 * Zwraca zaktualizowany status połączenia.
 */
export async function POST(req: NextRequest) {
  if (!isAllegroConfigured()) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Integracja Allegro nie jest skonfigurowana." },
      { status: 400 },
    );
  }

  let body: { action?: string; id?: string; label?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const { action, id, label } = body;
  if (!id) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ID konta." },
      { status: 400 },
    );
  }

  switch (action) {
    case "select":
      await setActiveAccount(id);
      break;
    case "remove":
      await removeAccount(id);
      // Indeks EAN usuniętego konta tylko zajmował miejsce i trafiał do wyszukiwania
      // (pakiet P5). Sprzątanie nie może zablokować usunięcia konta.
      try {
        const n = await deleteAccountIndex(id);
        console.log(`[ean-index] usunięto indeks konta ${id}: ${n} kluczy`);
      } catch (err) {
        console.error(`[ean-index] nie udało się usunąć indeksu konta ${id}`, err);
      }
      break;
    case "rename":
      if (!label || !label.trim()) {
        return NextResponse.json<ApiErrorBody>(
          { error: "Podaj nazwę konta." },
          { status: 400 },
        );
      }
      await renameAccount(id, label.trim());
      break;
    default:
      return NextResponse.json<ApiErrorBody>(
        { error: "Nieznana akcja." },
        { status: 400 },
      );
  }

  return NextResponse.json(await getConnectionStatus());
}
