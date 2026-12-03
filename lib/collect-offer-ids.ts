/**
 * Zbiera ID WSZYSTKICH ofert z listy Allegro stronicowanej po `offset` (06 „Skanuj całe konto”).
 *
 * 🔴 Dlaczego kilka przejść (03.12.2026): `GET /sale/offers` bez stałego sortowania na żywym koncie
 * potrafi przesunąć listę między stronami — ta sama oferta przychodzi na dwóch stronach (audyt 04.11),
 * a wtedy INNA oferta nie przychodzi wcale. Oferta, której nie pobrano, nie trafi do skanu, więc jej
 * dubel nie pokaże się w raporcie i nie zostanie zamknięty. Dlatego: po przejściu porównujemy liczbę
 * RÓŻNYCH ID z `totalCount` i — gdy brakuje — przechodzimy listę jeszcze raz, sumując wyniki.
 * Czego nie uda się dobrać, mówimy wprost (`complete: false` + liczby), nigdy po cichu.
 *
 * CZYSTY moduł: sieć wstrzykiwana (`fetchPage`), testy: `tests/collect-offer-ids.test.js`.
 */

export interface OfferIdsPage {
  offers: Array<{ id?: string | null }>;
  totalCount: number;
}

export interface CollectOfferIdsResult {
  ids: string[];
  complete: boolean;
  /** Ile ofert podało Allegro (ostatnie `totalCount`). */
  total: number;
  /** Ile przejść listy wykonano. */
  passes: number;
  note?: string;
}

export interface CollectOfferIdsOptions {
  pageSize?: number;
  /** Pułap stron w JEDNYM przejściu. */
  maxPages?: number;
  /** Ile przejść najwyżej (pierwsze + dobieranie brakujących). */
  maxPasses?: number;
}

/**
 * `fetchPage(offset, limit)` rzuca przy błędzie (przerwanie `AbortError` przepuszczamy dalej).
 * Błąd w trakcie: zwracamy to, co zebrane, z `complete: false` — skan częściowy, ale nazwany wprost.
 */
export async function collectAllOfferIds(
  fetchPage: (offset: number, limit: number) => Promise<OfferIdsPage>,
  opts: CollectOfferIdsOptions = {},
): Promise<CollectOfferIdsResult> {
  const pageSize = opts.pageSize ?? 1000;
  const maxPages = opts.maxPages ?? 100;
  const maxPasses = Math.max(1, opts.maxPasses ?? 3);
  const ids: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  let passes = 0;

  for (let pass = 0; pass < maxPasses; pass++) {
    passes = pass + 1;
    let off = 0;
    let reachedEnd = false;
    for (let page = 0; page < maxPages; page++) {
      let r: OfferIdsPage;
      try {
        r = await fetchPage(off, pageSize);
      } catch (err) {
        if ((err as Error)?.name === "AbortError") throw err;
        return {
          ids,
          complete: false,
          total,
          passes,
          note:
            `Lista ofert urwała się na stronie ${page + 1}${pass > 0 ? ` (przejście ${pass + 1})` : ""}: ` +
            `${err instanceof Error ? err.message : "błąd pobierania"}. ` +
            `Skan obejmie ${ids.length}${total ? ` z ${total}` : ""} ofert — to NIE jest całe konto.`,
        };
      }
      total = Number.isFinite(r.totalCount) ? r.totalCount : total;
      for (const o of r.offers) {
        const id = o?.id ? String(o.id) : "";
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      off += r.offers.length;
      if (r.offers.length === 0 || off >= r.totalCount) {
        reachedEnd = true;
        break;
      }
    }
    if (!reachedEnd) {
      return {
        ids,
        complete: false,
        total,
        passes,
        note: `Konto ma więcej niż ${maxPages * pageSize} aktywnych ofert — skan obejmie ${ids.length}.`,
      };
    }
    // Komplet: tyle różnych ID, ile Allegro podało. Inaczej lista się przesuwała — kolejne przejście.
    if (seen.size >= total) return { ids, complete: true, total, passes };
  }
  const missing = total - seen.size;
  return {
    ids,
    complete: false,
    total,
    passes,
    note:
      `Allegro podało ${total} aktywnych ofert, a po ${passes} przejściach listy udało się pobrać ${seen.size} ` +
      `(brakuje ${missing} — lista zmieniała się w trakcie). Skan obejmie ${seen.size}; uruchom go ponownie później.`,
  };
}
