/**
 * Historia operacji zakładki 03 „Wyłączanie ofert” (audyt 10.12.2026, W3; luka znana od 19.11:
 * „03 ACTIVATE nie zostawia trwałego śladu”). Kto ma dostęp, ten widzi: kiedy, na którym koncie,
 * jaka akcja, ile ofert i z jakim wynikiem — także po zamknięciu karty.
 *
 * Zapis jest POMOCNICZY (zasada domu 6 i „best-effort”): nie rzuca, nie blokuje operacji,
 * a wynik (`saved`) trafia do odpowiedzi. Tryb próbny niczego nie zapisuje.
 *
 * Magazyn: indeks per konto (ostatnie `MAX_ENTRIES` podsumowań, jeden klucz) + szczegóły
 * operacji (wynik per oferta) w osobnym kluczu — indeks zostaje mały także przy 2000 ofert.
 */
import { readJson, withLock, writeJson } from "@/lib/storage";
import type { PublicationOfferResult, PublicationRequestAction, PublicationResult } from "@/types";

const MAX_ENTRIES = 100;
/** 180 dni — tyle trzymamy historię (TTL odnawiany przy każdym zapisie indeksu). */
const TTL_SECONDS = 180 * 24 * 3600;

export interface PublicationHistoryEntry {
  id: string;
  /** Czas zakończenia operacji (ms). */
  at: number;
  accountId: string;
  action: PublicationRequestAction;
  requested: number;
  success: number;
  failed: number;
  pending: number;
  /** Ile ofert odczyt kontrolny potwierdził / ile zaprzeczył zgłoszeniu Allegro. */
  confirmedByRead?: number;
  mismatched?: number;
}

export interface PublicationHistoryDetail extends PublicationHistoryEntry {
  offers: Pick<PublicationOfferResult, "offerId" | "status" | "message" | "endConfirmed">[];
}

const indexKey = (accountId: string) => `publication-history.${accountId}`;
const detailKey = (accountId: string, id: string) => `publication-history-op.${accountId}.${id}`;

/** Zapisuje operację. Nigdy nie rzuca; `saved:false` = historia niezapisana (operacja i tak wykonana). */
export async function recordPublicationOperation(
  accountId: string,
  result: PublicationResult & { verification?: { confirmed: number; mismatched: number } },
  now: number = Date.now(),
): Promise<{ saved: boolean; id?: string }> {
  if (result.dryRun) return { saved: false };
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const entry: PublicationHistoryEntry = {
    id,
    at: now,
    accountId,
    action: result.action,
    requested: result.requested,
    success: result.success,
    failed: result.failed,
    pending: result.pending,
    ...(result.verification
      ? { confirmedByRead: result.verification.confirmed, mismatched: result.verification.mismatched }
      : {}),
  };
  console.log(
    `[publication] konto=${accountId} akcja=${result.action} ofert=${result.requested} ` +
      `ok=${result.success} błędy=${result.failed} bez_potwierdzenia=${result.pending}` +
      (result.verification ? ` rozbieżne=${result.verification.mismatched}` : ""),
  );
  try {
    const detail: PublicationHistoryDetail = {
      ...entry,
      offers: (result.offers ?? []).map((o) => ({
        offerId: o.offerId,
        status: o.status,
        ...(o.message ? { message: o.message.slice(0, 300) } : {}),
        ...(o.endConfirmed !== undefined ? { endConfirmed: o.endConfirmed } : {}),
      })),
    };
    await writeJson(detailKey(accountId, id), detail, TTL_SECONDS);
    await withLock(indexKey(accountId), async () => {
      const list = (await readJson<PublicationHistoryEntry[]>(indexKey(accountId))) ?? [];
      const next = [entry, ...(Array.isArray(list) ? list : [])].slice(0, MAX_ENTRIES);
      await writeJson(indexKey(accountId), next, TTL_SECONDS);
    });
    return { saved: true, id };
  } catch (err) {
    console.error("[publication] historia niezapisana", err instanceof Error ? err.message : err);
    return { saved: false };
  }
}

/** Ostatnie operacje konta (najnowsze pierwsze). */
export async function listPublicationHistory(accountId: string): Promise<PublicationHistoryEntry[]> {
  const list = await readJson<PublicationHistoryEntry[]>(indexKey(accountId));
  return Array.isArray(list) ? list : [];
}

/** Szczegóły jednej operacji (wynik per oferta) albo `null`, gdy wygasła. */
export async function readPublicationOperation(
  accountId: string,
  id: string,
): Promise<PublicationHistoryDetail | null> {
  if (!/^[0-9a-z-]{1,40}$/.test(id)) return null;
  return readJson<PublicationHistoryDetail>(detailKey(accountId, id));
}
