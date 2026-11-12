/**
 * „Zmiana zdjęć po EAN" — historia operacji (ETAP 4). Magazyn: Upstash / `.data/`.
 *
 *   ean-photo-ops        — lista operacji (skrót, najnowsze pierwsze, maks. 200)
 *   ean-photo-op.{id}    — pełny zapis jednej operacji (oferty, wyniki, kopie, cofnięcia)
 *
 * Ciężkie dane pod osobnym kluczem na operację — ta sama lekcja co przy
 * `dedup-snapshot:` i kopiach zdjęć (limit żądania Upstash ~1 MB).
 * Zapisy pod `withLock` (read-modify-write z kilku paczek naraz).
 */
import { countOpItems, type OpCounts, type PublishStatus, type UndoStatus } from "@/lib/ean-photo-publish";
import type { DescriptionRemoval, DescriptionReplacement } from "@/lib/ean-photo-publish";
import { readJson, withLock, writeJson } from "@/lib/storage";

const INDEX_KEY = "ean-photo-ops";
const MAX_OPS = 200;
const RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

export interface OpMeta {
  id: string;
  /** Notatka BOK (np. numer zgłoszenia, kto prosił). */
  note: string;
  ean: string | null;
  title: string;
  mode: string;
  /** Nazwy nowych plików (do historii — same pliki nie są przechowywane). */
  files: string[];
}

export interface OpItemDescription {
  status: "ok" | "pending" | "error";
  replaced: DescriptionReplacement[];
  /** Obrazy usunięte z opisu (od 09.11: nadmiarowe przy „Zastąp całą galerię”). */
  removed?: DescriptionRemoval[];
  message?: string;
  /**
   * Od 09.11 (galeria i opis jednym zapisem): znacznik kopii opisu sprzed zmiany
   * (`description-backup.{konto}.{oferta}`) i odcisk opisu „po pliku” po naszym
   * zapisie — „Cofnij” przywraca oba pola naraz i tylko wtedy, gdy opis jest nadal nasz.
   */
  backupTimestamp?: number;
  fingerprint?: string;
}

export interface OpItemUndo {
  status: UndoStatus;
  at: number;
  message: string;
}

export interface OpItem {
  accountId: string;
  accountLabel: string;
  offerId: string;
  title: string;
  status: PublishStatus;
  message: string;
  /** Galeria przed zmianą (z kopii). */
  before: string[];
  /** Galeria wysłana w PATCH-u. */
  target: string[];
  /** Galeria odczytana po zapisie (null — odczytu nie było). */
  actual: string[] | null;
  backupTimestamp: number | null;
  otherChanged?: string[];
  description?: OpItemDescription;
  undo?: OpItemUndo | null;
  at: number;
}

export interface OpRecord extends OpMeta {
  at: number;
  items: OpItem[];
}

export interface OpSummary extends OpMeta {
  at: number;
  counts: OpCounts;
  accounts: number;
}

const opKey = (id: string) => `ean-photo-op.${id}`;
const itemKey = (i: { accountId: string; offerId: string }) => `${i.accountId}:${i.offerId}`;

export function isValidOpId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9-]{6,64}$/i.test(id);
}

function summaryOf(rec: OpRecord): OpSummary {
  const { items, ...meta } = rec;
  return { ...meta, counts: countOpItems(items), accounts: new Set(items.map((i) => i.accountId)).size };
}

async function writeSummary(rec: OpRecord): Promise<void> {
  await withLock(INDEX_KEY, async () => {
    const now = Date.now();
    const data = (await readJson<{ ops: OpSummary[] }>(INDEX_KEY)) ?? { ops: [] };
    const others = (Array.isArray(data.ops) ? data.ops : []).filter((o) => o.id !== rec.id && now - o.at <= RETENTION_MS);
    await writeJson(INDEX_KEY, { ops: [summaryOf(rec), ...others].sort((a, b) => b.at - a.at).slice(0, MAX_OPS) });
  });
}

/** Dopisuje (albo nadpisuje) wyniki zapisu ofert w operacji; tworzy operację przy pierwszej paczce. */
export async function recordApplyResults(meta: OpMeta, items: OpItem[]): Promise<void> {
  if (items.length === 0) return;
  let saved: OpRecord | null = null;
  await withLock(opKey(meta.id), async () => {
    const rec: OpRecord = (await readJson<OpRecord>(opKey(meta.id))) ?? { ...meta, at: Date.now(), items: [] };
    const byKey = new Map(rec.items.map((i) => [itemKey(i), i]));
    for (const it of items) byKey.set(itemKey(it), it);
    rec.items = [...byKey.values()];
    await writeJson(opKey(meta.id), rec, RETENTION_MS / 1000);
    saved = rec;
  });
  if (saved) await writeSummary(saved);
}

/** Zapisuje wynik cofnięcia pozycji operacji. */
export async function recordUndo(opId: string, results: Array<{ accountId: string; offerId: string; undo: OpItemUndo }>): Promise<void> {
  if (results.length === 0) return;
  let saved: OpRecord | null = null;
  await withLock(opKey(opId), async () => {
    const rec = await readJson<OpRecord>(opKey(opId));
    if (!rec) return;
    const byKey = new Map(results.map((r) => [itemKey(r), r.undo]));
    rec.items = rec.items.map((i) => {
      const undo = byKey.get(itemKey(i));
      if (!undo) return i;
      // Udane cofnięcie zostaje w historii: ponowne „Cofnij” kończy się „pominięto”
      // („Już cofnięte”) i nie może skasować statusu „cofnięto” (audyt 10.11, L8).
      if (i.undo?.status === "ok" && undo.status === "skipped") return i;
      return { ...i, undo };
    });
    await writeJson(opKey(opId), rec, RETENTION_MS / 1000);
    saved = rec;
  });
  if (saved) await writeSummary(saved);
}

export async function getOp(id: string): Promise<OpRecord | null> {
  return readJson<OpRecord>(opKey(id));
}

export async function listOps(): Promise<OpSummary[]> {
  const data = await readJson<{ ops: OpSummary[] }>(INDEX_KEY);
  return Array.isArray(data?.ops) ? data.ops : [];
}
