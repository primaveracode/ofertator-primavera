/**
 * „Analiza zaśmieconych ofert" (04) — usuwanie zdjęcia, które jest też w OPISIE.
 * CZYSTA logika (bez sieci, bez magazynu). Testy: `tests/cleanup-description.test.js`.
 *
 * Reguła Allegro (logi 09.11, `docs/EAN_PHOTO_UPDATE.md` §4i): każde zdjęcie z opisu
 * jest też w galerii — zapis samej galerii bez takiego zdjęcia Allegro przyjmuje, ale
 * dokłada je z powrotem na koniec `images`. Dlatego w 04 zaznaczone zdjęcie, którego
 * plik jest w opisie, znika z galerii i z opisu JEDNYM zapisem (decyzja Oskara 10.11).
 * Tekst opisu zostaje; sekcja, w której zostało tylko to zdjęcie, znika.
 */
import { imageId } from "@/lib/ean-index";
import { applyDescriptionActions, type DescriptionEdit } from "@/lib/ean-photo-publish";
import type { AllegroDescription } from "@/types";

const fileKey = (u: string) => imageId(u) ?? u;

/**
 * Identyfikatory plików zaznaczonych zdjęć, które są też w opisie (po pliku, nie po
 * adresie — Allegro oddaje ten sam plik pod adresem z inną końcówką). Bez powtórzeń,
 * w kolejności zaznaczenia.
 */
export function selectedInDescription(
  selected: readonly string[],
  descriptionImages: readonly string[],
): string[] {
  const inDesc = new Set(descriptionImages.map(fileKey));
  const out: string[] = [];
  for (const u of selected) {
    const k = fileKey(u);
    if (inDesc.has(k) && !out.includes(k)) out.push(k);
  }
  return out;
}

export type DescriptionRemovalPlan =
  /** W opisie nie ma czego zmieniać — wystarczy zapis samej galerii. */
  | { kind: "none" }
  /** Nowy opis bez wskazanych zdjęć. */
  | { kind: "edit"; edit: DescriptionEdit }
  /** Opisu NIE zmieniamy (powód do raportu); Allegro zostawi te zdjęcia w galerii. */
  | { kind: "blocked"; reason: string };

/**
 * Plan zmiany opisu: usuń obrazy wskazanych plików. Opis, którego nie umiemy bezpiecznie
 * zapisać (`unsupported`), albo opis, który zostałby pusty, NIE jest zmieniany.
 */
export function planDescriptionRemoval(
  description: AllegroDescription | null,
  unsupported: string | undefined,
  fileIds: readonly string[],
): DescriptionRemovalPlan {
  if (fileIds.length === 0) return { kind: "none" };
  if (unsupported) return { kind: "blocked", reason: `opisu nie da się bezpiecznie zmienić (${unsupported})` };
  if (!description) return { kind: "blocked", reason: "opisu oferty nie udało się odczytać" };
  const edit = applyDescriptionActions(
    description,
    fileIds.map((oldId) => ({ oldId, newUrl: null })),
    null,
  );
  if (!edit || edit.removed.length === 0) return { kind: "none" };
  if (edit.next.sections.length === 0) {
    return { kind: "blocked", reason: "opis składa się wyłącznie z tych zdjęć — po ich usunięciu byłby pusty" };
  }
  return { kind: "edit", edit };
}

/** Odmiana „zdjęcie / zdjęcia / zdjęć" z liczbą. */
export function plPhotos(n: number): string {
  const d = n % 10;
  const h = n % 100;
  if (n === 1) return "1 zdjęcie";
  return `${n} ${d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? "zdjęcia" : "zdjęć"}`;
}

/** Komunikat, gdy opisu nie zmieniamy, a zaznaczone zdjęcia są w opisie. */
export function blockedDescriptionMessage(reason: string, count: number): string {
  return `W opisie oferty jest ${plPhotos(count)} z zaznaczenia, ale ${reason}. Allegro trzyma w galerii każde zdjęcie z opisu, więc ${count === 1 ? "to zdjęcie zostanie" : "te zdjęcia zostaną"} w ofercie — trzeba je zmienić w opisie ręcznie.`;
}
