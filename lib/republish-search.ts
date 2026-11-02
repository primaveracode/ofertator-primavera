/**
 * „Oferty z wznawianiem" — WARSTWA SERWEROWA, TYLKO ODCZYT (z magazynu indeksu
 * i z listy ofert Allegro). Logika czysta: `lib/republish-offers.ts`.
 *
 * Dla każdego konta, niezależnie (błąd jednego konta nie przerywa pozostałych):
 *  1. wiersze indeksu z `rp === true` (magazyn, bez Allegro),
 *  2. `GET /sale/offers?limit=1` ze statusami indeksu — liczba ofert na koncie
 *     i zarazem sprawdzenie tokenu (wygasły token = błąd przy koncie),
 *  3. tytuł, status i liczba sztuk znalezionych ofert na żywo
 *     (`GET /sale/offers?offer.id=…`, po 50) — w budżecie czasu; czego nie zdąży,
 *     zostaje z indeksu i jest policzone w `notLive`.
 */
import { AllegroError, allegroFetchForAccount, getAllegroConfig, listOffersForAccount, readAllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { INDEXED_STATUSES } from "@/lib/ean-index";
import { readAccountRows, readIndexStates } from "@/lib/ean-index-store";
import {
  parseLiveOffer,
  scanRepublishRows,
  toRepublishOffer,
  type LiveOfferData,
  type RepublishAccountSummary,
  type RepublishOffer,
  type RepublishSearchResponse,
} from "@/lib/republish-offers";
import { listAccounts } from "@/lib/token-store";

/** Ile ID w jednym żądaniu listy (jak `fetchOfferCommerceStats` — adres nie może być za długi). */
const LIVE_BATCH = 50;
/** Ile żądań listy naraz na jedno konto. */
const LIVE_CONCURRENCY = 3;

function errorText(err: unknown): string {
  if (err instanceof AllegroError) {
    // `refresh_failed` ma już w treści „Zaloguj to konto ponownie".
    if (err.status === 401 && err.code !== "refresh_failed") {
      return `Allegro odrzuciło token konta — zaloguj konto ponownie. (${err.message})`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Dane na żywo dla wskazanych ofert; zwraca mapę i pierwszy błąd (bez rzucania). */
async function readLive(
  accountId: string,
  ids: string[],
  deadline: number,
): Promise<{ live: Map<string, LiveOfferData>; error?: string }> {
  const live = new Map<string, LiveOfferData>();
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += LIVE_BATCH) batches.push(ids.slice(i, i + LIVE_BATCH));
  let error: string | undefined;
  await runWithConcurrency(batches, LIVE_CONCURRENCY, async (batch) => {
    if (error || Date.now() > deadline) return;
    try {
      const params = new URLSearchParams();
      params.set("limit", String(batch.length));
      for (const id of batch) params.append("offer.id", id);
      const res = await allegroFetchForAccount(accountId, `/sale/offers?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        error = `Nie udało się odczytać ofert na żywo: ${await readAllegroError(res)}`;
        return;
      }
      const data = (await res.json()) as { offers?: unknown };
      for (const raw of Array.isArray(data?.offers) ? data.offers : []) {
        const parsed = parseLiveOffer(raw);
        if (parsed) live.set(parsed.id, parsed.data);
      }
    } catch (err) {
      error = errorText(err);
    }
  });
  return { live, error };
}

export async function searchRepublishOffers(budgetMs: number): Promise<RepublishSearchResponse> {
  const started = Date.now();
  const deadline = started + budgetMs;
  const accounts = await listAccounts(getAllegroConfig().env);
  const states = await readIndexStates(accounts.map((a) => a.id));

  const perAccount = await Promise.all(
    accounts.map(async (acc, i): Promise<{ summary: RepublishAccountSummary; offers: RepublishOffer[] }> => {
      const state = states[i];
      const summary: RepublishAccountSummary = {
        accountId: acc.id,
        label: acc.label,
        found: 0,
        indexed: 0,
        unchecked: 0,
        unknown: 0,
        indexBuilt: state.fullDoneAt !== null,
        listTotal: null,
        notLive: 0,
      };
      let scan;
      try {
        const rows = await readAccountRows(acc.id);
        summary.indexed = rows.size;
        scan = scanRepublishRows(rows.values());
      } catch (err) {
        summary.error = `Nie udało się odczytać indeksu: ${errorText(err)}`;
        return { summary, offers: [] };
      }
      summary.found = scan.matches.length;
      summary.unchecked = scan.unchecked;
      summary.unknown = scan.unknown;

      const errors: string[] = [];
      try {
        const page = await listOffersForAccount(acc.id, { statuses: [...INDEXED_STATUSES], limit: 1 });
        summary.listTotal = page.totalCount;
      } catch (err) {
        errors.push(errorText(err));
      }

      let live = new Map<string, LiveOfferData>();
      // Token nie działa — nie ma sensu pytać o oferty; pokazujemy dane z indeksu.
      if (errors.length === 0 && scan.matches.length > 0) {
        const r = await readLive(acc.id, scan.matches.map((m) => m.id), deadline);
        live = r.live;
        if (r.error) errors.push(r.error);
      }
      const offers = scan.matches.map((row) => toRepublishOffer(row, acc, live.get(row.id)));
      summary.notLive = offers.filter((o) => !o.live).length;
      if (errors.length > 0) summary.error = errors.join(" ");
      return { summary, offers };
    }),
  );

  const result: RepublishSearchResponse = {
    accounts: perAccount.map((p) => p.summary),
    offers: perAccount.flatMap((p) => p.offers),
    at: Date.now(),
  };
  console.log(
    "[republish] szukaj",
    JSON.stringify({
      ms: Date.now() - started,
      konta: result.accounts.map((a) => ({
        konto: a.label,
        znalezione: a.found,
        wIndeksie: a.indexed,
        niesprawdzone: a.unchecked,
        bezPola: a.unknown,
        naAllegro: a.listTotal,
        zIndeksu: a.notLive,
        blad: a.error,
      })),
    }),
  );
  return result;
}
