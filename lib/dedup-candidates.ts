/**
 * Kandydaci do skanu duplikatów z indeksu ofert 09 (D-32, 23.11.2026) — CZYSTA logika.
 *
 * Zamiast czytać z Allegro każdą ofertę konta, skan „Kandydaci z indeksu” czyta tylko oferty,
 * które w indeksie dzielą z inną aktywną ofertą EAN, kartę produktu albo sygnaturę. To NADZBIÓR
 * tego, co silnik `buildDedupReport` może połączyć w grupę — o tym, co jest dublem, i tak
 * rozstrzyga pełny odczyt ofert i porównanie par. Indeks bywa nieświeży (oferta wystawiona po
 * ostatniej synchronizacji go nie ma), dlatego pełny skan konta zostaje drugą opcją.
 *
 * Testy: `tests/dedup-candidates.test.js`.
 */
import { isLiveOffer, normalizeEan, signatureKey } from "@/lib/dedup-detect";

/** Wiersz indeksu potrzebny do wyboru kandydatów (podzbiór `EanIndexRow`). */
export interface CandidateRow {
  id: string;
  /** Status publikacji. */
  s: string;
  ean: string | null;
  /** Karta produktu Allegro. */
  pid: string | null;
  /** Sygnatura (external.id). */
  ext: string | null;
}

export interface DedupCandidates {
  /** ID ofert do skanu — posortowane rosnąco, każde raz. */
  offerIds: string[];
  /** Ile aktywnych ofert jest w indeksie konta. */
  liveOffers: number;
  /** Ile kubełków (EAN / karta / sygnatura) ma co najmniej 2 oferty. */
  buckets: number;
}

function add(map: Map<string, Set<string>>, key: string, id: string): void {
  const set = map.get(key);
  if (set) set.add(id);
  else map.set(key, new Set([id]));
}

/**
 * Oferty aktywne, które dzielą z inną aktywną ofertą: poprawny EAN (GTIN-14), kartę produktu
 * albo sygnaturę. Oferty nieaktywne (zakończone, szkice) nie są kandydatami ani partnerami.
 */
export function pickDedupCandidates(rows: readonly CandidateRow[]): DedupCandidates {
  const byKey = new Map<string, Set<string>>();
  const live = new Set<string>();
  for (const r of rows) {
    const id = String(r?.id ?? "").trim();
    if (!/^\d+$/.test(id) || !isLiveOffer(r.s) || live.has(id)) continue;
    live.add(id);
    const ean = normalizeEan(r.ean);
    if (ean.valid && ean.key && !/^0+$/.test(ean.key)) add(byKey, `e:${ean.key}`, id);
    const pid = String(r.pid ?? "").trim();
    if (pid) add(byKey, `p:${pid}`, id);
    const sig = signatureKey(r.ext);
    if (sig) add(byKey, `s:${sig}`, id);
  }
  const picked = new Set<string>();
  let buckets = 0;
  for (const ids of byKey.values()) {
    if (ids.size < 2) continue;
    buckets += 1;
    for (const id of ids) picked.add(id);
  }
  const offerIds = Array.from(picked).sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));
  return { offerIds, liveOffers: live.size, buckets };
}

/** Odpowiedź `POST /api/dedup/candidates`. */
export interface DedupCandidatesResponse {
  accountId: string;
  offerIds: string[];
  liveOffers: number;
  buckets: number;
  /** Indeks konta zbudowany w całości (bez tego lista kandydatów jest niepełna). */
  built: boolean;
  /** Ostatni krok synchronizacji indeksu (ms) — świeżość listy. */
  lastStepAt: number | null;
}
