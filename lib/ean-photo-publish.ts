/**
 * „Zmiana zdjęć po EAN" — ETAP 4: publikacja. CZYSTA logika (bez sieci, bez
 * magazynu). Testy: `tests/ean-photo-publish.test.js`.
 *
 * Tu są decyzje, które nie potrzebują Allegro: zamiana znaczników nowych zdjęć
 * na adresy wgrane na KONKRETNE konto, pary „stare zdjęcie → nowe" do podmiany
 * w opisie, odcisk pól oferty (dowód „zmieniono tylko zdjęcia"), ocena, czy
 * cofnięcie jest bezpieczne, i podsumowanie operacji do historii.
 */
import { imageId } from "@/lib/ean-index";
import { newTokenIndex, type DescriptionAction } from "@/lib/ean-photo-plan";
import type { AllegroDescription, DescriptionItem } from "@/types";

/** Ofert w jednym żądaniu zapisu / cofnięcia (powyżej — odmowa całego żądania). */
export const APPLY_MAX_OFFERS = 10;
/** Od ilu ofert dialog wymaga wpisania liczby ofert. */
export const TYPED_CONFIRM_FROM = 25;
/**
 * Maks. rozmiar pliku wysyłanego do naszej trasy wgrywania. Funkcje Vercel
 * przyjmują ciało ≤ 4,5 MB; większe zdjęcie przeglądarka zmniejsza (JPEG,
 * dłuższy bok ≤ 2560 px — tyle i tak zostawia Allegro).
 */
export const UPLOAD_MAX_BYTES = 4_000_000;
export const UPLOAD_MAX_SIDE = 2560;

// ---- Adresy nowych zdjęć na koncie -------------------------------------------------

export type ResolveResult = { ok: true; images: string[] } | { ok: false; missing: number[] };

/**
 * Galeria do wysłania: znaczniki `new:N` zamienione na adresy wgrane na TO konto.
 * Brak adresu dla któregoś znacznika = odmowa (nigdy nie wysyłamy znacznika
 * ani nie pomijamy zdjęcia po cichu).
 */
export function resolveTarget(after: readonly string[], uploaded: readonly (string | null | undefined)[]): ResolveResult {
  const images: string[] = [];
  const missing: number[] = [];
  for (const e of after) {
    const n = newTokenIndex(e);
    if (n === null) {
      images.push(e);
      continue;
    }
    const url = uploaded[n];
    if (typeof url === "string" && url) images.push(url);
    else if (!missing.includes(n)) missing.push(n);
  }
  return missing.length > 0 ? { ok: false, missing } : { ok: true, images };
}

/** Adres zdjęcia, który wolno wpisać w galerię oferty (serwer zdjęć Allegro). */
export function isAllegroImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "allegroimg.com" || u.hostname.endsWith(".allegroimg.com"));
  } catch {
    return false;
  }
}

/** Równość galerii Z KOLEJNOŚCIĄ (pełne adresy). */
export function sameGallery(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Równość galerii jako zbiorów zdjęć (identyfikatory plików, krotności). */
export function sameGallerySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const key = (u: string) => imageId(u) ?? u;
  const x = a.map(key).sort();
  const y = b.map(key).sort();
  return x.every((v, i) => v === y[i]);
}

// ---- Weryfikacja galerii po zapisie -------------------------------------------------------

export interface GalleryVerdict {
  /**
   * `exact`    — te same zdjęcia w tej samej kolejności (po identyfikatorach plików),
   * `extra`    — nasze zdjęcia są, w naszej kolejności i z naszą miniaturą, ale Allegro
   *              DOŁOŻYŁO inne (12.10 na produkcji: wgrany plik był już w bazie Allegro),
   * `mismatch` — brakuje któregoś z naszych zdjęć, inna miniatura albo inna kolejność.
   */
  kind: "exact" | "extra" | "mismatch";
  /** W ofercie, a nie wysłaliśmy (adresy z odczytu). */
  extra: string[];
  /** Wysłaliśmy, a w ofercie ich nie ma (adresy z wysyłki). */
  missing: string[];
  mainOk: boolean;
  orderOk: boolean;
}

/**
 * Porównanie galerii WYSŁANEJ z ODCZYTANĄ po zapisie — po identyfikatorach
 * plików (`imageId`), nie po pełnych adresach: Allegro potrafi zwrócić ten sam
 * plik pod adresem z inną końcówką (nazwą), co dawało fałszywe „niepotwierdzone”.
 */
export function verifyGallery(sent: readonly string[], actual: readonly string[]): GalleryVerdict {
  const key = (u: string) => imageId(u) ?? u;
  const pool = new Map<string, number>();
  for (const u of actual) pool.set(key(u), (pool.get(key(u)) ?? 0) + 1);
  const missing: string[] = [];
  for (const u of sent) {
    const k = key(u);
    const n = pool.get(k) ?? 0;
    if (n > 0) pool.set(k, n - 1);
    else missing.push(u);
  }
  const want = new Map<string, number>();
  for (const u of sent) want.set(key(u), (want.get(key(u)) ?? 0) + 1);
  const extra: string[] = [];
  for (const u of actual) {
    const k = key(u);
    const n = want.get(k) ?? 0;
    if (n > 0) want.set(k, n - 1);
    else extra.push(u);
  }
  const sentKeys = sent.map(key);
  const ours = new Set(sentKeys);
  const actualOurs = actual.map(key).filter((k) => ours.has(k));
  // Kolejność naszych zdjęć: pierwsze wystąpienia w odczycie w tej samej kolejności co wysłane.
  const seen = new Set<string>();
  const firstOccur = actualOurs.filter((k) => (seen.has(k) ? false : (seen.add(k), true)));
  const sentUnique = sentKeys.filter((k, i) => sentKeys.indexOf(k) === i);
  const orderOk = missing.length === 0 && firstOccur.length === sentUnique.length && firstOccur.every((k, i) => k === sentUnique[i]);
  const mainOk = actual.length > 0 && sent.length > 0 && key(actual[0]) === key(sent[0]);
  const kind =
    missing.length === 0 && extra.length === 0 && orderOk && actual.length === sent.length
      ? "exact"
      : missing.length === 0 && orderOk && mainOk
        ? "extra"
        : "mismatch";
  return { kind, extra, missing, mainOk, orderOk };
}

// ---- Zdjęcia w opisie --------------------------------------------------------------------
//
// Allegro trzyma w galerii każde zdjęcie z OPISU (`lib/ean-photo-plan.ts`, `planDescription`),
// więc galeria i opis zmieniają się RAZEM, jednym zapisem. Plan opisu liczy przeglądarka
// (podgląd), a serwer stosuje go do ŚWIEŻO odczytanego opisu — po identyfikatorach plików.

/** Zmiana jednego pliku w opisie: nowy adres albo null (usunąć obraz z opisu). */
export interface DescriptionChangeInput {
  oldId: string;
  newUrl: string | null;
}

export type ResolveDescriptionResult = { ok: true; actions: DescriptionChangeInput[] } | { ok: false; missing: number[] };

/** Znaczniki `new:N` w planie opisu → adresy wgrane na TO konto (brak adresu = odmowa, nic nie zgadujemy). */
export function resolveDescriptionActions(
  actions: readonly DescriptionAction[],
  uploaded: readonly (string | null | undefined)[],
): ResolveDescriptionResult {
  const out: DescriptionChangeInput[] = [];
  const missing: number[] = [];
  for (const a of actions) {
    if (a.newToken === null) {
      out.push({ oldId: a.oldId, newUrl: null });
      continue;
    }
    const n = newTokenIndex(a.newToken);
    if (n === null && /^https:\/\//.test(a.newToken)) {
      // Zdjęcie, które ZOSTAJE w galerii (tryb „wybrane zdjęcia”, opis bez innych zdjęć) — adres już
      // jest na tym koncie; serwer i tak sprawdza, że to allegroimg i że jest w galerii docelowej.
      out.push({ oldId: a.oldId, newUrl: a.newToken });
      continue;
    }
    const url = n === null ? undefined : uploaded[n];
    if (typeof url === "string" && url) out.push({ oldId: a.oldId, newUrl: url });
    else if (n !== null && !missing.includes(n)) missing.push(n);
    else if (n === null) missing.push(-1);
  }
  return missing.length > 0 ? { ok: false, missing } : { ok: true, actions: out };
}

export interface DescriptionReplacement {
  /** Pozycja wśród zdjęć opisu PRZED zmianą, 1-indeksowana. */
  index: number;
  oldUrl: string;
  newUrl: string;
}

export interface DescriptionRemoval {
  /** Pozycja wśród zdjęć opisu PRZED zmianą, 1-indeksowana. */
  index: number;
  oldUrl: string;
}

export interface DescriptionEdit {
  next: AllegroDescription;
  replaced: DescriptionReplacement[];
  removed: DescriptionRemoval[];
}

/**
 * Nowy opis: obrazy wskazanych plików podmienione albo usunięte (sekcja, która
 * zostaje pusta, znika; tekst zostaje nietknięty). Gdyby opis stracił wszystkie
 * obrazy, pierwszy usuwany dostaje `fallbackUrl` (nowe zdjęcie główne) — ta sama
 * zasada co w podglądzie. `null` = w opisie nie ma czego zmieniać. Czysta funkcja.
 */
export function applyDescriptionActions(
  description: AllegroDescription | null,
  actions: readonly DescriptionChangeInput[],
  fallbackUrl: string | null,
): DescriptionEdit | null {
  if (!description || actions.length === 0) return null;
  const byId = new Map(actions.map((a) => [a.oldId, a.newUrl]));
  const key = (u: string) => imageId(u) ?? u;
  // Decyzja dla każdego obrazu opisu (w kolejności): undefined = bez zmian.
  const decisions: Array<string | null | undefined> = [];
  const images: string[] = [];
  for (const s of description.sections) {
    for (const it of s.items) {
      if (it.type !== "IMAGE") continue;
      images.push(it.url);
      decisions.push(byId.has(key(it.url)) ? byId.get(key(it.url)) ?? null : undefined);
    }
  }
  if (decisions.every((d) => d === undefined)) return null;
  if (images.length > 0 && !decisions.some((d) => d !== null) && fallbackUrl) decisions[0] = fallbackUrl;

  const replaced: DescriptionReplacement[] = [];
  const removed: DescriptionRemoval[] = [];
  let i = 0;
  const sections = description.sections
    .map((s) => ({
      items: s.items.flatMap((it): DescriptionItem[] => {
        if (it.type !== "IMAGE") return [it];
        const idx = i++;
        const d = decisions[idx];
        if (d === undefined) return [it];
        if (d === null) {
          removed.push({ index: idx + 1, oldUrl: it.url });
          return [];
        }
        replaced.push({ index: idx + 1, oldUrl: it.url, newUrl: d });
        return [{ type: "IMAGE", url: d }];
      }),
    }))
    .filter((s) => s.items.length > 0);
  return { next: { sections }, replaced, removed };
}

/**
 * Opis do porównania „po pliku”: adresy obrazów zamienione na kanoniczne
 * `…/original/{imageId}`. Allegro potrafi oddać ten sam plik z doklejoną nazwą
 * (12.10), więc porównanie adresów co do znaku dawałoby fałszywe „niepotwierdzone”.
 */
export function descriptionByFile(description: AllegroDescription | null): AllegroDescription | null {
  if (!description) return null;
  return {
    sections: description.sections.map((s) => ({
      items: s.items.map((it): DescriptionItem =>
        it.type === "IMAGE" ? { type: "IMAGE", url: `https://a.allegroimg.com/original/${imageId(it.url) ?? it.url}` } : it,
      ),
    })),
  };
}

// ---- „Zmieniono tylko zdjęcia" ------------------------------------------------------------

export interface OfferFingerprint {
  name: string;
  price: string;
  format: string;
  category: string;
  parameters: string;
  description: string;
}

export const FINGERPRINT_LABEL: Record<keyof OfferFingerprint, string> = {
  name: "tytuł",
  price: "cena",
  format: "format sprzedaży",
  category: "kategoria",
  parameters: "parametry",
  description: "opis",
};

/** Kanoniczny JSON (klucze posortowane) — do porównania pól niezależnie od kolejności kluczy. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * Odcisk pól, których zmiana zdjęć NIE MOŻE ruszyć. Stan magazynowy i status
 * celowo pominięte — zmieniają się same (sprzedaż), co dawałoby fałszywe alarmy.
 */
export function offerFingerprint(raw: unknown): OfferFingerprint {
  const o = (raw ?? {}) as {
    name?: unknown;
    sellingMode?: { format?: unknown; price?: { amount?: unknown; currency?: unknown } };
    category?: { id?: unknown };
    parameters?: unknown;
    description?: unknown;
  };
  const params = Array.isArray(o.parameters)
    ? [...(o.parameters as Array<{ id?: unknown }>)].sort((a, b) => String(a?.id ?? "").localeCompare(String(b?.id ?? "")))
    : [];
  return {
    name: String(o.name ?? ""),
    price: `${o.sellingMode?.price?.amount ?? ""} ${o.sellingMode?.price?.currency ?? ""}`.trim(),
    format: String(o.sellingMode?.format ?? ""),
    category: String(o.category?.id ?? ""),
    parameters: canonical(params),
    description: canonical(o.description ?? null),
  };
}

/** Pola, które różnią się między odciskami (etykiety po polsku), z pominięciem `ignore`. */
export function changedFields(
  before: OfferFingerprint,
  after: OfferFingerprint,
  ignore: readonly (keyof OfferFingerprint)[] = [],
): string[] {
  return (Object.keys(FINGERPRINT_LABEL) as (keyof OfferFingerprint)[])
    .filter((k) => !ignore.includes(k) && before[k] !== after[k])
    .map((k) => FINGERPRINT_LABEL[k]);
}

// ---- Statusy ------------------------------------------------------------------------------------

/**
 * Wynik zapisu jednej oferty:
 *  - `ok`       — Allegro POTWIERDZIŁO odczytem nową galerię (zbiór i kolejność),
 *  - `pending`  — zapis poszedł, ale odczyt nie potwierdził (zbiór albo kolejność),
 *  - `stale`    — galeria zmieniła się od podglądu, NIC nie zapisano,
 *  - `error`    — Allegro odmówiło albo błąd przed zapisem,
 *  - `skipped`  — nie podjęto próby (przerwano, limit czasu, nieudane wgranie pliku),
 *  - `dry-run`  — tryb próbny.
 */
export type PublishStatus = "ok" | "pending" | "stale" | "error" | "skipped" | "dry-run";

export const PUBLISH_STATUS_LABEL: Record<PublishStatus, string> = {
  ok: "zmieniono",
  pending: "niepotwierdzone",
  stale: "galeria się zmieniła",
  error: "błąd",
  skipped: "nie podjęto próby",
  "dry-run": "próba",
};

export type UndoStatus = "ok" | "pending" | "stale" | "error" | "skipped" | "dry-run";

export const UNDO_STATUS_LABEL: Record<UndoStatus, string> = {
  ok: "cofnięto",
  pending: "cofnięcie niepotwierdzone",
  stale: "nie cofnięto — galeria zmieniona później",
  error: "błąd cofania",
  skipped: "nie cofnięto",
  "dry-run": "próba cofnięcia",
};

/**
 * Czy cofnięcie jest bezpieczne. Przywracamy galerię DOKŁADNIE do kopii, więc
 * gdyby ktoś po publikacji zmienił zdjęcia, cofnięcie skasowałoby jego pracę —
 * wtedy odmawiamy (decyzję podejmuje człowiek, np. w zakładce 04).
 */
export function undoCheck(
  current: readonly string[],
  published: readonly string[],
  before: readonly string[],
): "ok" | "already" | "changed" {
  if (sameGallerySet(current, before) && sameGallery(current, before)) return "already";
  if (sameGallerySet(current, published)) return "ok";
  return "changed";
}

// ---- Historia --------------------------------------------------------------------------------------

export interface OpCounts {
  total: number;
  ok: number;
  pending: number;
  failed: number;
  undone: number;
}

export function countOpItems(items: readonly { status: PublishStatus; undo?: { status: UndoStatus } | null }[]): OpCounts {
  const c: OpCounts = { total: items.length, ok: 0, pending: 0, failed: 0, undone: 0 };
  for (const it of items) {
    if (it.undo?.status === "ok") c.undone++;
    if (it.status === "ok") c.ok++;
    else if (it.status === "pending") c.pending++;
    else c.failed++;
  }
  return c;
}

/** Czy pozycję historii można cofnąć: zapis poszedł (ok/niepotwierdzone), jest kopia, nie cofnięto. */
export function canUndo(item: { status: PublishStatus; backupTimestamp?: number | null; undo?: { status: UndoStatus } | null }): boolean {
  return (item.status === "ok" || item.status === "pending") && typeof item.backupTimestamp === "number" && item.undo?.status !== "ok";
}

/** Wymiary po zmniejszeniu do `maxSide` (bez powiększania). */
export function fitSide(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longer = Math.max(width, height);
  if (longer <= maxSide || longer <= 0) return { width, height };
  const k = maxSide / longer;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}
