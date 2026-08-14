/**
 * Wygaszanie zduplikowanych ofert — WARSTWA SERWEROWA, z zabezpieczeniami.
 *
 * 🔴 ZASADY, KTÓRYCH NIE WOLNO OBEJŚĆ (wymuszane TUTAJ, nie w UI):
 *  1. **Tryb próbny jest domyślny** — `dryRun !== false`. Brak pola, `null`,
 *     literówka → tryb próbny. Realne wygaszenie wymaga jawnego `dryRun: false`.
 *  2. **Klasyfikacja liczona PONOWNIE na serwerze.** Nie ufamy temu, co przyszło
 *     z przeglądarki: oferta jest pobierana i klasyfikowana od nowa. Oferta
 *     rozpoznana jako ZESTAW zostaje POMINIĘTA, dopóki żądanie nie nosi jawnej
 *     flagi `allowSetRemoval`.
 *  3. **Lista wyjątków** (`dedup-allowlist`) — oferta lub jej EAN na liście
 *     oznacza „nie tykać", niezależnie od tego, co zaznaczono w UI.
 *  4. **Kopia przed zmianą** — pełny zrzut oferty do magazynu.
 *  5. **Dziennik audytu** — każda decyzja ze znacznikiem czasu i uzasadnieniem.
 *  6. **Limit na przebieg** — `DEDUP_MAX_PER_RUN`. Przy przekroczeniu ODMAWIAMY
 *     z czytelnym komunikatem; nie obcinamy listy po cichu, bo „udało się 20 z 50"
 *     wyglądałoby jak sukces.
 *
 * Operacja to zawsze **END** (zakończenie publikacji) przez ISTNIEJĄCE
 * `changeOffersPublication`. END jest ODWRACALNY (`ACTIVATE`), a trwałego
 * usunięcia wystawionej oferty API Allegro nie oferuje w ogóle.
 * `hardEndOffers` (zerowanie stanu) jest tu świadomie NIEUŻYWANE.
 */
import {
  AllegroError,
  allegroFetchForAccount,
  changeOffersPublication,
  readAllegroError,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { detectSetSignals, normalizeEan } from "@/lib/dedup-detect";
import { DEDUP_FETCH_CONCURRENCY, offerToDedupInput } from "@/lib/dedup-fetch";
import {
  appendDedupAudit,
  getDedupAllowlist,
  saveDedupSnapshot,
} from "@/lib/dedup-store";
import type {
  DedupAuditEntry,
  DedupEndItemResult,
  DedupEndResponse,
  DuplicateOfferKind,
  SetSignal,
} from "@/types";

/**
 * Maksymalna liczba ofert wygaszanych w jednym przebiegu. Bariera przed
 * pomyłką na dużą skalę — 20 decyzji człowiek jest w stanie sprawdzić wzrokiem,
 * 500 już nie.
 */
export const DEDUP_MAX_PER_RUN = 20;

interface Reviewed {
  offerId: string;
  name?: string;
  ean?: string;
  kind: DuplicateOfferKind;
  setSignals: SetSignal[];
  /** `null` = oferta przechodzi; tekst = powód pominięcia. */
  blockedReason: string | null;
  /** Surowa oferta — do zrzutu przed zmianą. */
  raw?: unknown;
  /** Błąd pobrania (oferta w ogóle nie została oceniona). */
  fetchError?: string;
}

/** Pobiera i ocenia jedną ofertę: klasyfikacja + lista wyjątków. */
async function reviewOffer(opts: {
  accountId: string;
  offerId: string;
  allowSetRemoval: boolean;
  allowlistOfferIds: Set<string>;
  allowlistEans: Set<string>;
}): Promise<Reviewed> {
  const { accountId, offerId } = opts;

  if (opts.allowlistOfferIds.has(offerId)) {
    return {
      offerId,
      kind: "POJEDYNCZY_PRODUKT",
      setSignals: [],
      blockedReason: "Oferta jest na liście wyjątków — nigdy nie jest wygaszana.",
    };
  }

  let raw: unknown;
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET" },
    );
    if (!res.ok) {
      return {
        offerId,
        kind: "POJEDYNCZY_PRODUKT",
        setSignals: [],
        blockedReason: null,
        fetchError: await readAllegroError(res),
      };
    }
    raw = await res.json();
  } catch (err) {
    return {
      offerId,
      kind: "POJEDYNCZY_PRODUKT",
      setSignals: [],
      blockedReason: null,
      fetchError:
        err instanceof Error ? err.message : "Nie udało się pobrać oferty.",
    };
  }

  const input = offerToDedupInput(raw, {
    includeDescription: true,
    fallbackId: offerId,
  });
  const setSignals = detectSetSignals(input);
  const kind: DuplicateOfferKind = setSignals.some(
    (s) => s.kind !== "priceOutlier",
  )
    ? "ZESTAW"
    : "POJEDYNCZY_PRODUKT";
  const ean = normalizeEan(input.rawEan).ean ?? undefined;

  if (ean && opts.allowlistEans.has(ean)) {
    return {
      offerId,
      name: input.name,
      ean,
      kind,
      setSignals,
      blockedReason: `EAN ${ean} jest na liście wyjątków — oferta nie jest wygaszana.`,
      raw,
    };
  }

  if (kind === "ZESTAW" && !opts.allowSetRemoval) {
    return {
      offerId,
      name: input.name,
      ean,
      kind,
      setSignals,
      blockedReason:
        "Oferta rozpoznana jako ZESTAW/komplet — wygaszenie wymaga osobnego potwierdzenia. " +
        `Sygnały: ${setSignals.map((s) => s.label).join("; ")}.`,
      raw,
    };
  }

  return {
    offerId,
    name: input.name,
    ean,
    kind,
    setSignals,
    blockedReason: null,
    raw,
  };
}

/**
 * Wygasza (END) wskazane oferty — po ponownej weryfikacji każdej z nich.
 *
 * Kolejność jest istotna: NAJPIERW oceniamy wszystkie oferty, POTEM wysyłamy
 * jedno zbiorcze polecenie do Allegro. Dzięki temu ani jedna oferta nie zostaje
 * wygaszona, jeśli walidacja odrzuci coś w połowie listy, a Allegro dostaje
 * jedno polecenie zamiast dwudziestu (i jedno odpytywanie o status).
 */
export async function endDuplicateOffers(opts: {
  accountId: string;
  offerIds: string[];
  dryRun: boolean;
  allowSetRemoval: boolean;
}): Promise<DedupEndResponse> {
  const ids = Array.from(
    new Set(
      opts.offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s)),
    ),
  );
  if (ids.length === 0) {
    throw new AllegroError("Brak prawidłowych ID ofert.", 400, "no_offers");
  }
  if (ids.length > DEDUP_MAX_PER_RUN) {
    throw new AllegroError(
      `Limit bezpieczeństwa: maksymalnie ${DEDUP_MAX_PER_RUN} ofert na jedno uruchomienie (wskazano ${ids.length}). ` +
        "Podziel listę na mniejsze porcje — łatwiej je sprawdzić przed zatwierdzeniem.",
      400,
      "too_many_offers",
    );
  }

  const allowlist = await getDedupAllowlist();
  const allowlistOfferIds = new Set(allowlist.offerIds);
  const allowlistEans = new Set(allowlist.eans);

  const reviewed = await runWithConcurrency(
    ids,
    DEDUP_FETCH_CONCURRENCY,
    (offerId) =>
      reviewOffer({
        accountId: opts.accountId,
        offerId,
        allowSetRemoval: opts.allowSetRemoval,
        allowlistOfferIds,
        allowlistEans,
      }),
  );

  const results: DedupEndItemResult[] = [];
  const audit: DedupAuditEntry[] = [];
  const approved: Reviewed[] = [];
  const now = Date.now();

  for (const r of reviewed) {
    if (r.fetchError) {
      results.push({
        offerId: r.offerId,
        name: r.name,
        status: "error",
        message: `Nie udało się pobrać oferty do weryfikacji: ${r.fetchError}`,
        kind: r.kind,
        setSignals: r.setSignals,
      });
      continue;
    }
    if (r.blockedReason) {
      results.push({
        offerId: r.offerId,
        name: r.name,
        status: "skipped",
        message: r.blockedReason,
        kind: r.kind,
        setSignals: r.setSignals,
      });
      audit.push({
        timestamp: now,
        accountId: opts.accountId,
        offerId: r.offerId,
        name: r.name,
        ean: r.ean,
        kind: r.kind,
        decision: "SKIPPED",
        reason: r.blockedReason,
        result: "none",
        hasSnapshot: false,
      });
      continue;
    }
    approved.push(r);
  }

  // --- Tryb próbny: pokazujemy, co POLECIAŁOBY, i kończymy ------------------
  if (opts.dryRun) {
    for (const r of approved) {
      results.push({
        offerId: r.offerId,
        name: r.name,
        status: "dry-run",
        message:
          "TRYB PRÓBNY — nic nie zostało wysłane. Po zatwierdzeniu oferta zostanie ZAKOŃCZONA (END). " +
          "Zakończenie jest odwracalne: ofertę można przywrócić (ACTIVATE).",
        kind: r.kind,
        setSignals: r.setSignals,
      });
      audit.push({
        timestamp: now,
        accountId: opts.accountId,
        offerId: r.offerId,
        name: r.name,
        ean: r.ean,
        kind: r.kind,
        decision: "DRY_RUN",
        reason: "Tryb próbny — oferta przeszła weryfikację, nic nie wysłano.",
        result: "none",
        hasSnapshot: false,
      });
    }
    await appendDedupAudit(audit);
    return summarize(results, true);
  }

  // --- Kopie PRZED zmianą ---------------------------------------------------
  const snapshotOk = new Map<string, boolean>();
  for (const r of approved) {
    snapshotOk.set(
      r.offerId,
      await saveDedupSnapshot(opts.accountId, r.offerId, r.raw),
    );
  }

  if (approved.length === 0) {
    await appendDedupAudit(audit);
    return summarize(results, false);
  }

  // --- JEDNO zbiorcze polecenie END ----------------------------------------
  const publication = await changeOffersPublication(
    opts.accountId,
    approved.map((r) => r.offerId),
    "END",
  );

  const perOfferErrors = new Map<string, string>();
  const generalErrors: string[] = [];
  for (const e of publication.errors) {
    if (e.offerId) perOfferErrors.set(e.offerId, e.message);
    else generalErrors.push(e.message);
  }

  for (const r of approved) {
    const error = perOfferErrors.get(r.offerId);
    const status: DedupEndItemResult["status"] = error ? "error" : "ok";
    const snapshotNote = snapshotOk.get(r.offerId)
      ? ""
      : " ⚠️ Nie udało się zapisać kopii oferty przed zmianą.";
    results.push({
      offerId: r.offerId,
      name: r.name,
      status,
      message: error
        ? `${error}${snapshotNote}`
        : `Oferta zakończona (END). Można ją przywrócić.${snapshotNote}`,
      kind: r.kind,
      setSignals: r.setSignals,
    });
    audit.push({
      timestamp: now,
      accountId: opts.accountId,
      offerId: r.offerId,
      name: r.name,
      ean: r.ean,
      kind: r.kind,
      decision: "END",
      reason: "Wskazana ręcznie jako duplikat; przeszła ponowną weryfikację na serwerze.",
      result: error ? "error" : "ok",
      message: error,
      hasSnapshot: Boolean(snapshotOk.get(r.offerId)),
    });
  }

  await appendDedupAudit(audit);
  const summary = summarize(results, false);
  if (generalErrors.length > 0) {
    summary.message = [summary.message, ...generalErrors].filter(Boolean).join(" • ");
  }
  return summary;
}

function summarize(
  results: DedupEndItemResult[],
  dryRun: boolean,
): DedupEndResponse {
  const ended = results.filter((r) => r.status === "ok").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "error").length;
  const parts: string[] = [];
  if (dryRun) {
    parts.push(
      `Tryb próbny: ${results.filter((r) => r.status === "dry-run").length} do wygaszenia`,
    );
  } else if (ended > 0) {
    parts.push(`Zakończono ${ended}`);
  }
  if (skipped > 0) parts.push(`pominięto ${skipped}`);
  if (failed > 0) parts.push(`błędy ${failed}`);
  return {
    results,
    dryRun,
    requested: results.length,
    ended,
    skipped,
    failed,
    message: parts.length > 0 ? `${parts.join(", ")}.` : undefined,
  };
}
