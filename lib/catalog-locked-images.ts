/**
 * ZDJĘCIA Z KARTY PRODUKTU W GALERII OFERTY — czysta logika (bez sieci).
 *
 * Allegro wstawia zdjęcia karty produktu (`productSet[].product.images`) do
 * galerii oferty (`images`) i przywraca je na koniec galerii po każdym zapisie,
 * który ich nie zawiera (logi 3.11: oferty 18484251898 i 18484275989 — te same
 * pliki wracały w kolejnych próbach). Z poziomu oferty takiego zdjęcia nie da
 * się usunąć; próba tylko przestawia kolejność galerii. Rozpoznajemy je po
 * identyfikatorze pliku (`imageId`), bo adres w galerii i w karcie może się
 * różnić końcówką.
 */
import { imageId } from "@/lib/ean-index";

const fileKey = (u: string) => imageId(u) ?? u;

/** Identyfikatory plików zdjęć karty produktu. */
export function catalogImageKeys(catalogImages: readonly string[] | undefined): Set<string> {
  return new Set((catalogImages ?? []).map(fileKey));
}

/** Czy zdjęcie galerii jest zdjęciem karty produktu. */
export function isCatalogLocked(url: string, keys: ReadonlySet<string>): boolean {
  return keys.size > 0 && keys.has(fileKey(url));
}

/**
 * Dzieli zaznaczenie na zdjęcia z karty produktu (`locked` — nie wysyłamy ich
 * do usunięcia) i pozostałe (`free`). Kolejność z wejścia zostaje.
 */
export function splitCatalogLocked(
  urls: readonly string[],
  catalogImages: readonly string[] | undefined,
): { locked: string[]; free: string[] } {
  const keys = catalogImageKeys(catalogImages);
  const locked: string[] = [];
  const free: string[] = [];
  for (const u of urls) (isCatalogLocked(u, keys) ? locked : free).push(u);
  return { locked, free };
}

/** Komunikat do raportu o pominiętych zdjęciach z karty produktu. */
export function catalogLockedMessage(count: number): string {
  return count === 1
    ? "1 zaznaczone zdjęcie pochodzi z karty produktu — Allegro przywraca je po każdym zapisie, więc pominięto je (zmiana tylko w karcie produktu w katalogu Allegro)."
    : `${count} zaznaczone zdjęcia pochodzą z karty produktu — Allegro przywraca je po każdym zapisie, więc pominięto je (zmiana tylko w karcie produktu w katalogu Allegro).`;
}
