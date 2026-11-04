/**
 * Duplikaty — która oferta w grupie ZOSTAJE (decyzja D-30, 04.11; zastępuje kolejność z D-28).
 *
 * Kryteria porównywane KOLEJNO: pierwsze, które rozróżnia oferty, rozstrzyga.
 * Zmiana kolejności = zmiana tej listy (testy: `tests/dedup-suggest.test.js`).
 *
 *  - `sold30d`       sprzedane sztuki — Allegro podaje tylko z ostatnich 30 dni (`stock.sold`),
 *  - `watchersCount` obserwujący,
 *  - `promoted`      aktywny pakiet promowania (wyróżnienie itp.; Allegro Ads tu nie widać),
 *  - `visitsCount`   wizyty,
 *  - `createdAt`     starsza oferta (wcześniejsza data utworzenia).
 */
export type KeeperCriterion = "sold30d" | "watchersCount" | "promoted" | "visitsCount" | "createdAt";

export const KEEPER_CRITERIA: readonly KeeperCriterion[] = [
  "sold30d",
  "watchersCount",
  "promoted",
  "visitsCount",
  "createdAt",
];
