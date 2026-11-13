/**
 * PLAN PRZYWRÓCENIA ZDJĘĆ OFERTY — czysta logika (bez sieci, bez AI).
 *
 * Wylicza, jaka lista zdjęć ma trafić do Allegro, żeby cofnąć zmianę opisaną
 * kopią z `lib/image-backup-store.ts`. Dwa tryby, zależnie od `reason` kopii:
 *
 *  - `reinsert` (kopia po USUNIĘCIU zdjęć): do OBECNEJ galerii wracają zdjęcia,
 *    których w niej brakuje, każde na swoją dawną pozycję. Zdjęcia dodane po
 *    kopii ZOSTAJĄ. Przy samym usunięciu (bez innych zmian) wynik jest
 *    identyczny z listą z kopii — łącznie z kolejnością.
 *
 *  - `exact` (podmiana, stan sprzed przywrócenia, stare kopie bez `reason`):
 *    galeria wraca DOKŁADNIE do listy z kopii. Zdjęcia dodane po kopii
 *    zostaną zdjęte — plan zwraca je w `dropped`, a UI pokazuje je PRZED
 *    zapisem, bo to jest zmiana, której użytkownik mógł się nie spodziewać.
 */
import type { ImageBackupEntry } from "@/types";

export interface ImageRestorePlan {
  mode: "reinsert" | "exact";
  /** Lista, która poleci w PATCH-u. */
  target: string[];
  /** Zdjęcia, które wrócą (są w kopii, nie ma ich teraz). */
  restored: string[];
  /** Zdjęcia, które zostaną ZDJĘTE (są teraz, nie ma ich w kopii). */
  dropped: string[];
  /** Nic do zrobienia — obecna galeria jest już taka jak docelowa. */
  noop: boolean;
  /**
   * Zdjęcia obecne w galerii, których NIE MA w kopii — dodane albo PODMIENIONE po niej
   * (audyt 10.11, M4). W trybie `reinsert` zostają w galerii obok przywróconych, więc po
   * późniejszej podmianie oferta miałaby stare I nowe zdjęcie; UI musi to pokazać przed zapisem.
   */
  extra: string[];
  /** Obecna galeria jest DOKŁADNIE taka jak w kopii (te same zdjęcia w tej samej kolejności). */
  matchesBackup: boolean;
}

/** Równość list zdjęć Z KOLEJNOŚCIĄ. */
export function sameImageOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Równość list zdjęć jako wielozbiorów (kolejność pominięta). */
export function sameImageMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

export function planImageRestore(
  current: readonly string[],
  backup: Pick<ImageBackupEntry, "images" | "reason">,
): ImageRestorePlan {
  const now = new Set(current);
  const before = new Set(backup.images);

  if (backup.reason === "remove") {
    /*
     * Pozycję wyznaczają SĄSIEDZI z kopii, nie sam numer: brakujące zdjęcie
     * staje zaraz za najbliższym poprzednikiem z kopii obecnym w galerii
     * (a gdy go nie ma — przed najbliższym następnikiem). Sam numer pozycji
     * przestaje być wiarygodny, gdy po kopii ktoś dodał zdjęcie na początek.
     */
    const target = [...current];
    const restored: string[] = [];
    const inserted = new Set<string>();
    backup.images.forEach((url, index) => {
      if (now.has(url) || inserted.has(url)) return;
      let at = -1;
      for (let j = index - 1; j >= 0 && at < 0; j--) {
        const k = target.indexOf(backup.images[j]);
        if (k >= 0) at = k + 1;
      }
      for (let j = index + 1; j < backup.images.length && at < 0; j++) {
        const k = target.indexOf(backup.images[j]);
        if (k >= 0) at = k;
      }
      if (at < 0) at = Math.min(index, target.length);
      target.splice(at, 0, url);
      inserted.add(url);
      restored.push(url);
    });
    return {
      mode: "reinsert",
      target,
      restored,
      dropped: [],
      noop: restored.length === 0,
      extra: current.filter((u) => !before.has(u)),
      matchesBackup: sameImageOrder(current, backup.images),
    };
  }

  const target = [...backup.images];
  const dropped = current.filter((u) => !before.has(u));
  return {
    mode: "exact",
    target,
    restored: backup.images.filter((u) => !now.has(u)),
    dropped,
    noop: sameImageOrder(current, target),
    extra: dropped,
    matchesBackup: sameImageOrder(current, target),
  };
}
