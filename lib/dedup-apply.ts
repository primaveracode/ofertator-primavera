/**
 * Wygaszanie zduplikowanych ofert — WARSTWA SERWEROWA, z zabezpieczeniami.
 *
 * 🔴 ZASADA NADRZĘDNA (wymuszana TUTAJ, nie w UI):
 *    Status „zamknięta" (`CLOSE_CONFIRMED`) wolno zapisać i pokazać WYŁĄCZNIE
 *    po ponownym odczytaniu stanu oferty z API i potwierdzeniu, że nie jest
 *    aktywna. Odpowiedź 2xx na polecenie NIE JEST dowodem zamknięcia.
 *    Brak potwierdzenia = stan niepotwierdzony, nigdy „zamknięte".
 *
 * Pozostałe zasady, których nie wolno obejść:
 *  1. **Tryb próbny jest domyślny** — `dryRun !== false`. Brak pola, `null`,
 *     literówka → tryb próbny. Realne wygaszenie wymaga jawnego `dryRun: false`.
 *  2. **Klasyfikacja liczona PONOWNIE na serwerze.** Nie ufamy temu, co przyszło
 *     z przeglądarki: oferta jest pobierana i oceniana od nowa.
 *  3. **Lista wyjątków** (`dedup-allowlist`) — oferta lub jej EAN na liście
 *     oznacza „nie tykać", niezależnie od tego, co zaznaczono w UI.
 *  4. **Kopia przed zmianą** — pełny zrzut oferty do magazynu.
 *  5. **Dziennik audytu** — każda próba ze znacznikiem czasu, uzasadnieniem
 *     ORAZ wynikiem odczytu kontrolnego.
 *  6. **Limit na przebieg** (`DEDUP_MAX_PER_RUN`) i **limit udziału w koncie** —
 *     przy przekroczeniu ODMAWIAMY całego żądania; nie obcinamy listy po cichu.
 *
 * Operacja to zawsze **END** (zakończenie publikacji) przez ISTNIEJĄCE
 * `changeOffersPublicationDetailed`. END jest ODWRACALNY (`ACTIVATE`), a trwałego
 * usunięcia wystawionej oferty API Allegro nie oferuje w ogóle.
 * `hardEndOffers` (zerowanie stanu) jest tu świadomie NIEUŻYWANE.
 */
import {
  AllegroError,
  allegroFetchForAccount,
  changeOffersPublicationDetailed,
  readAllegroError,
  setOffersRepublish,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { tryLock } from "@/lib/storage";
import {
  compareOffers,
  DEFAULT_DEDUP_CONFIG,
  detectSetSignals,
  normalizeEan,
  signatureKey,
  type DedupConfig,
} from "@/lib/dedup-detect";
import { readPairVerdictsChecked, type StoredPairVerdict } from "@/lib/dedup-ai-server";
import { DEDUP_FETCH_CONCURRENCY, offerToDedupInput } from "@/lib/dedup-fetch";
import {
  appendDedupAudit,
  getDedupAllowlist,
  saveDedupSnapshot,
} from "@/lib/dedup-store";
import {
  classifyCloseOutcome,
  classifyReverification,
  countCloseStates,
  describeCloseCounts,
  isPublishedStatus,
  type CloseVerification,
  type OfferCloseState,
  type OfferTaskRecord,
} from "@/lib/publication-outcome";
import type {
  DedupRestoreItemResult,
  DedupRestoreResponse,
  DedupAuditEntry,
  DedupEndItemResult,
  DedupEndResponse,
  DedupOfferInput,
  DedupSkipCode,
  DuplicateOfferKind,
  SetSignal,
} from "@/types";

/**
 * Maksymalna liczba ofert w JEDNYM żądaniu zamknięcia (i przywrócenia).
 *
 * D-29 (29.10, prośba użytkownika „wyłącz paczkowanie”): jedno kliknięcie =
 * jedno żądanie = jedno polecenie END do Allegro i jeden raport. Wcześniej 20
 * i paczki z przeglądarki (D-28). 200 mieści się w `maxDuration = 300` trasy
 * z zapasem: ocena ofert ≤ `REVIEW_BUDGET_MS`, polecenie ≤ ~35 s, odczyt
 * kontrolny ≤ `VERIFY_TIME_BUDGET_MS`. Powyżej limitu odmowa CAŁEGO żądania
 * (zasada domu nr 4) — przeglądarka wysyła najwyżej tyle i mówi o tym wprost.
 */
export const DEDUP_MAX_PER_RUN = 200;

/**
 * Udział zaznaczonych ofert w przeskanowanym koncie, powyżej którego przebieg
 * jest WSTRZYMYWANY do osobnego potwierdzenia.
 *
 * To zabezpieczenie nie przed człowiekiem, tylko przed **awarią algorytmu
 * wykrywania**: gdyby normalizacja EAN-u albo grupowanie się zepsuły, raport
 * pokazałby pół konta jako duplikaty. Limit `DEDUP_MAX_PER_RUN` tego nie łapie,
 * bo na małym koncie 20 ofert to może być większość asortymentu.
 */
export const DEDUP_MAX_ACCOUNT_SHARE = 0.2;
/**
 * Próg udziału włącza się dopiero od TYLU przeskanowanych ofert.
 *
 * 🔴 Wartość jest wysoka celowo. Normalnym sposobem pracy jest skan kilkunastu
 * wklejonych ID i zamknięcie kilku z nich — przy niskim progu (5) taki przebieg
 * ZAWSZE przekraczałby 20 % i wymagałby dodatkowego klikania. Ostrzeżenie, które
 * zapala się za każdym razem, przestaje być ostrzeżeniem: użytkownik uczy się
 * klikać je odruchowo i przestaje czytać, co wyklucza cały sens tej bariery.
 *
 * Przy mniejszych skanach chroni flat `DEDUP_MAX_PER_RUN` (limit na żądanie), a udział
 * zaczyna coś znaczyć dopiero przy skanie na skalę konta.
 */
export const DEDUP_SHARE_GUARD_MIN_OFFERS = 50;

/**
 * Formaty sprzedaży, których NIE WOLNO kończyć bez decyzji człowieka.
 *
 * `GET /sale/product-offers/{id}` nie zwraca liczby licytujących, więc przy
 * aukcji nie da się sprawdzić, czy ktoś już licytuje — a zakończenie aukcji
 * z ofertami kupujących to inna sprawa niż zdjęcie duplikatu „kup teraz".
 * Zgodnie z zasadą „w razie wątpliwości nie zamykaj" pomijamy je wszystkie.
 */
const BLOCKED_SELLING_FORMATS = new Set(["AUCTION", "ADVERTISEMENT"]);

/**
 * Jaką decyzję zapisać w dzienniku dla danego stanu.
 *
 * `END` znaczy „polecenie zakończenia OBJĘŁO tę ofertę" — i tylko tyle.
 * Oferta odrzucona przez bramkę nigdy nie trafiła do polecenia, więc jej
 * decyzją jest `SKIPPED`, choćby przebieg był jak najbardziej realny.
 */
function auditDecision(state: OfferCloseState): DedupAuditEntry["decision"] {
  if (state === "DETECTED") return "DRY_RUN";
  if (state === "SKIPPED_BLOCKED" || state === "SKIPPED_UNCERTAIN") return "SKIPPED";
  return "END";
}

interface Reviewed {
  offerId: string;
  name?: string;
  ean?: string;
  kind: DuplicateOfferKind;
  setSignals: SetSignal[];
  /** Stan publikacji ODCZYTANY PRZED operacją — punkt odniesienia. */
  statusBefore?: string;
  /** `null` = oferta przechodzi; inaczej stan pominięcia + powód (i jego rodzaj, D-33). */
  blocked: { state: OfferCloseState; reason: string; code: DedupSkipCode } | null;
  /** Surowa oferta — do zrzutu przed zmianą. */
  raw?: unknown;
  /** Błąd pobrania (oferta w ogóle nie została oceniona). */
  fetchError?: string;
  /** Dane oferty do porównania z ofertą, która zostaje (D-32). */
  input?: DedupOfferInput;
  /** Czy Allegro ma włączone wznawianie tej oferty (`publication.republish`). */
  republish?: boolean;
  /** Przesłanka dubla — dopisywana do wyniku (np. „ten sam produkt co 123 — reguły”). */
  premise?: string;
}

/**
 * Pobiera i ocenia jedną ofertę PRZED operacją.
 *
 * 🔴 Kolejność bramek ma znaczenie i jest celowa:
 *  1. lista wyjątków — najtańsza, nie wymaga żadnego żądania;
 *  2. odczyt oferty — bez niego nie wiemy o niej NIC;
 *  3. **stan publikacji** — oferta już zakończona nie jest „zamykana przez nas".
 *     Bez tej bramki powtórny przebieg meldował „Zakończono 1" dla oferty, której
 *     nie tknął (sprawdzone na atrapie: `ended:1`, status `ok`, PUT wysłany);
 *  4. format sprzedaży — aukcji nie ruszamy;
 *  5. **zgodność z grupą raportu** — EAN (albo, dla ofert bez EAN-u, karta produktu /
 *     sygnatura, D-32) musi się zgadzać z kluczem grupy z przeglądarki;
 *  6. przesłanka dubla i zestaw — od D-32 (23.11.2026) w `runEndDuplicates`: porównanie
 *     ze świeżo odczytaną, aktywną ofertą, która zostaje.
 */
async function reviewOffer(opts: {
  accountId: string;
  offerId: string;
  allowlistOfferIds: Set<string>;
  allowlistEans: Set<string>;
  /** Klucz GTIN grupy, do której przeglądarka przypisała tę ofertę. */
  expectedEan?: string;
  /** Ustawienia wykrywania z raportu (słowa zestawu, opisy) — `dedupConfigFor`. */
  config: DedupConfig;
}): Promise<Reviewed> {
  const { accountId, offerId } = opts;
  const base = {
    offerId,
    kind: "POJEDYNCZY_PRODUKT" as DuplicateOfferKind,
    setSignals: [] as SetSignal[],
  };

  if (opts.allowlistOfferIds.has(offerId)) {
    return {
      ...base,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason: "Oferta jest na liście wyjątków — nigdy nie jest wygaszana.",
        code: "allowlist",
      },
    };
  }

  let raw: unknown;
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      // `no-store`: odczyt kontrolny NIE MOŻE przyjść z pamięci podręcznej.
      // Poprawność nie może zależeć od `dynamic = "force-dynamic"` w sąsiednim pliku.
      { method: "GET", cache: "no-store" },
    );
    if (!res.ok) {
      return { ...base, blocked: null, fetchError: await readAllegroError(res) };
    }
    raw = await res.json();
  } catch (err) {
    return {
      ...base,
      blocked: null,
      fetchError: err instanceof Error ? err.message : "Nie udało się pobrać oferty.",
    };
  }

  const input = offerToDedupInput(raw, { includeDescription: true, fallbackId: offerId });
  // Te same ustawienia zestawu co w raporcie w przeglądarce (słowa, opisy) — wcześniej serwer znał
  // tylko słownik domyślny, więc oferta uznana w UI za zestaw mogła przejść.
  const setSignals = detectSetSignals(input, opts.config.set);
  const kind: DuplicateOfferKind = setSignals.some((s) => s.kind !== "priceOutlier")
    ? "ZESTAW"
    : "POJEDYNCZY_PRODUKT";
  const normalized = normalizeEan(input.rawEan);
  const ean = normalized.ean ?? undefined;
  const statusBefore = String(
    (raw as { publication?: { status?: unknown } })?.publication?.status ?? "",
  ).toUpperCase();
  const format = String(
    (raw as { sellingMode?: { format?: unknown } })?.sellingMode?.format ?? "",
  ).toUpperCase();

  const withData = { ...base, name: input.name, ean, kind, setSignals, statusBefore, raw };

  // --- 3. Stan publikacji PRZED operacją ------------------------------------
  if (!statusBefore) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_UNCERTAIN",
        reason:
          "Allegro nie podało statusu publikacji tej oferty — nie wiem, czy jest aktywna. " +
          "Nie kończę oferty, o której nie mam pewności.",
        code: "no_status",
      },
    };
  }
  if (!isPublishedStatus(statusBefore)) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason: `Oferta NIE JEST aktywna (status ${statusBefore}) — nie ma czego kończyć. Pomijam, żeby nie zgłosić cudzej roboty jako swojej.`,
        code: "not_active",
      },
    };
  }

  // --- 4. Format sprzedaży ---------------------------------------------------
  if (BLOCKED_SELLING_FORMATS.has(format)) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason: `Oferta w formacie ${format} — nie da się z tego endpointu sprawdzić, czy trwa licytacja lub transakcja. Zakończ ją ręcznie, świadomie.`,
        code: "format",
      },
    };
  }

  // --- 5. Zgodność z grupą raportu -------------------------------------------
  // D-32: klucz grupy to EAN (GTIN-14) albo — dla ofert bez EAN-u — `p:{karta produktu}` /
  // `s:{sygnatura}`. Oferta musi nadal pasować do klucza, pod którym widział ją raport.
  // Sama zgodność klucza NIE jest przesłanką dubla — tę sprawdza porównanie z ofertą,
  // która zostaje (`runEndDuplicates`, D-32).
  const expected = opts.expectedEan;
  const stale = (what: string): Reviewed => ({
    ...withData,
    blocked: {
      state: "SKIPPED_UNCERTAIN",
      reason: `${what} Raport jest nieaktualny albo oferta się zmieniła — przeskanuj ponownie.`,
      code: "stale",
    },
  });
  if (expected && (expected.startsWith("p:") || expected.startsWith("s:"))) {
    if (normalized.valid) return stale(`Oferta ma teraz EAN ${normalized.ean}, a raport widział ją bez EAN-u.`);
    const now = expected.startsWith("p:") ? `p:${input.productId ?? ""}` : `s:${signatureKey(input.externalId) ?? ""}`;
    if (now !== expected) {
      return stale(
        expected.startsWith("p:")
          ? "Karta produktu oferty NIE ZGADZA SIĘ z grupą wskazaną w raporcie."
          : "Sygnatura oferty NIE ZGADZA SIĘ z grupą wskazaną w raporcie.",
      );
    }
  } else if (normalized.valid && normalized.key) {
    if (expected && expected !== normalized.key) {
      return stale(`EAN oferty (${normalized.ean}) NIE ZGADZA SIĘ z grupą wskazaną w raporcie.`);
    }
  } else if (!expected) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_UNCERTAIN",
        reason: `Nie potwierdzam, że to duplikat: ${normalized.reason ?? "oferta nie ma poprawnego EAN-u"}, a żądanie nie wskazuje jej grupy.`,
        code: "no_group",
      },
    };
  }
  // Porównanie po KLUCZU GTIN (0590… = 590…), nie po surowych cyfrach z listy.
  if (normalized.key && opts.allowlistEans.has(normalized.key)) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason: `EAN ${ean} jest na liście wyjątków — oferta nie jest wygaszana.`,
        code: "allowlist",
      },
    };
  }

  // --- 6. Zestaw: od D-32 rozstrzyga porównanie z ofertą, która zostaje ---------------------
  // Zestaw obok pojedynczego produktu to INNY produkt (twarda różnica) — nie przejdzie.
  // Dwa takie same zestawy to dubel — przejdzie bez dodatkowej zgody. Zestaw bez oferty
  // zostającej (cała grupa / cały produkt) wymaga OSOBNEJ zgody „zamknij też zestawy”
  // (`acknowledgedSetIds`; W6, audyt funkcji 10.12, decyzja A 18.12.2026) — zgoda na niepewne już nie wystarcza.
  const republish = (raw as { publication?: { republish?: unknown } })?.publication?.republish;
  return { ...withData, input, republish: republish === true, blocked: null };
}

// ===================== ODCZYT KONTROLNY =====================

/**
 * Przerwy przed kolejnymi odczytami kontrolnymi po wysłaniu END (pierwszy od
 * razu). Polecenia publikacji Allegro są asynchroniczne — dawniej 3 próby co 2 s
 * (~4 s) bywały za krótkie i oferta zostawała „w toku”, choć za chwilę się
 * kończyła. Teraz ~18 s na serwerze; dalej dosprawdza przeglądarka (D-29).
 */
const VERIFY_DELAYS_MS = [0, 2000, 3000, 5000, 8000];
/**
 * Budżet czasu na weryfikację, pod `maxDuration = 300` trasy `/api/dedup/end`.
 * Ocena ofert (≤ 90 s) + polecenie (≤ ~35 s) + odczyty (≤ 90 s) mieszczą się
 * w ~215 s, co zostawia zapas na zwrócenie raportu.
 */
const VERIFY_TIME_BUDGET_MS = 90_000;
/** Budżet na ocenę ofert PRZED poleceniem — czego nie zdążymy, nie wysyłamy. */
const REVIEW_BUDGET_MS = 90_000;
/** Twardy sufit całej operacji (od startu), pod `maxDuration = 300`. */
const REQUEST_DEADLINE_MS = 250_000;
/**
 * Czas życia blokady „trwa kończenie ofert na tym koncie" (audyt 10.11, H7). Nieco ponad
 * `maxDuration = 300` trasy: gdyby funkcja zginęła bez zwolnienia blokady, ta wygaśnie sama.
 */
const END_LOCK_TTL_MS = 310_000;

/** Ile kopii ofert zapisujemy naraz (przy 200 ofertach zapis po kolei trwał za długo). */
const SNAPSHOT_CONCURRENCY = 10;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Budżet wyłączania wznawiania PRZED poleceniem END (mieści się w zapasie `maxDuration`:
 * ocena ≤ 90 s + to ≤ 25 s + END ≤ ~35 s + odczyt kontrolny ≤ reszta do `REQUEST_DEADLINE_MS`).
 */
const REPUBLISH_BUDGET_MS = 25_000;
/** Ponowna próba wyłączenia wznawiania po END (tylko oferty, którym nie wyszło przed END). */
const REPUBLISH_RETRY_BUDGET_MS = 15_000;
/** Przywracanie (audyt 07.12, D15): po tylu ms nie czytamy kolejnych ofert przed ACTIVATE. */
const RESTORE_READ_BUDGET_MS = 120_000;
/** Przywracanie: po tylu ms od startu nie robimy powtórki odczytu potwierdzającego. */
const RESTORE_REQUEST_BUDGET_MS = 230_000;

/** Czyta PRAWDZIWY `publication.status` jednej oferty. Nigdy nie rzuca. */
async function readPublicationStatus(
  accountId: string,
  offerId: string,
): Promise<CloseVerification> {
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET", cache: "no-store" },
    );
    if (!res.ok) return { ended: null, error: await readAllegroError(res) };
    const data = (await res.json()) as { publication?: { status?: unknown } };
    const status = String(data?.publication?.status ?? "").toUpperCase();
    if (!status) return { ended: null, error: "oferta bez statusu publikacji" };
    return { ended: !isPublishedStatus(status), status };
  } catch (err) {
    return {
      ended: null,
      error: err instanceof Error ? err.message : "błąd odczytu oferty",
    };
  }
}

interface SurvivorRead {
  verification: CloseVerification;
  /** Dane oferty do porównania (tylko przy udanym odczycie). */
  input?: DedupOfferInput;
}

/** Odczyt oferty, która ZOSTAJE: status publikacji + dane do porównania (D-32). Nigdy nie rzuca. */
async function readSurvivor(accountId: string, offerId: string): Promise<SurvivorRead> {
  try {
    const res = await allegroFetchForAccount(
      accountId,
      `/sale/product-offers/${encodeURIComponent(offerId)}`,
      { method: "GET", cache: "no-store" },
    );
    if (!res.ok) return { verification: { ended: null, error: await readAllegroError(res) } };
    const raw = await res.json();
    const status = String((raw as { publication?: { status?: unknown } })?.publication?.status ?? "").toUpperCase();
    if (!status) return { verification: { ended: null, error: "oferta bez statusu publikacji" } };
    return {
      verification: { ended: !isPublishedStatus(status), status },
      input: offerToDedupInput(raw, { includeDescription: true, fallbackId: offerId }),
    };
  } catch (err) {
    return { verification: { ended: null, error: err instanceof Error ? err.message : "błąd odczytu oferty" } };
  }
}

/**
 * Konfiguracja porównania — TE SAME ustawienia, przy których powstał raport w przeglądarce:
 * słowa zestawu, próg podobieństwa tytułów, szukanie w opisach (03.12.2026: wcześniej tylko słowa,
 * więc po zmianie suwaka albo wyłączeniu „opisów” serwer oceniał pary inaczej niż raport i pomijał
 * pewne duble jako „niepewne”). Brak pola = wartość domyślna.
 */
export function dedupConfigFor(opts: {
  extraSetWords?: string[];
  titleSimilarityThreshold?: number;
  scanDescription?: boolean;
}): DedupConfig {
  const extra = opts.extraSetWords ?? [];
  if (extra.length === 0 && opts.titleSimilarityThreshold === undefined && opts.scanDescription === undefined) {
    return DEFAULT_DEDUP_CONFIG;
  }
  return {
    ...DEFAULT_DEDUP_CONFIG,
    titleSimilarityThreshold: opts.titleSimilarityThreshold ?? DEFAULT_DEDUP_CONFIG.titleSimilarityThreshold,
    set: {
      ...DEFAULT_DEDUP_CONFIG.set,
      setWords: [...DEFAULT_DEDUP_CONFIG.set.setWords, ...extra],
      scanDescription: opts.scanDescription ?? DEFAULT_DEDUP_CONFIG.set.scanDescription,
    },
  };
}

/**
 * Czyta stan ofert PO wysłaniu polecenia END.
 *
 * Polecenia publikacji Allegro są asynchroniczne, więc ofertę, która nadal
 * wygląda na wystawioną, dopytujemy jeszcze kilka razy — inaczej zgłaszalibyśmy
 * „niepotwierdzone" dla operacji, która właśnie się kończy. Po ostatniej próbie
 * mówimy, co widzimy, i **nie zgadujemy**.
 */
async function verifyEnded(
  accountId: string,
  offerIds: string[],
  /**
   * Budżet czasu na CAŁĄ weryfikację. Po jego wyczerpaniu przestajemy pytać
   * i oddajemy „nie wiadomo" — nigdy „gotowe". Bez budżetu seria odpowiedzi
   * 429 (każda z `Retry-After` do 30 s) mogłaby przekroczyć `maxDuration`
   * trasy, a wtedy użytkownik nie zobaczyłby ŻADNEGO raportu, choć polecenie
   * END już poleciało.
   */
  budgetMs = VERIFY_TIME_BUDGET_MS,
): Promise<Map<string, CloseVerification>> {
  const out = new Map<string, CloseVerification>();
  const deadline = Date.now() + budgetMs;
  let pendingIds = [...offerIds];

  for (const wait of VERIFY_DELAYS_MS) {
    if (pendingIds.length === 0) break;
    if (Date.now() + wait >= deadline) break;
    if (wait > 0) await sleep(wait);
    const checks = await runWithConcurrency(pendingIds, DEDUP_FETCH_CONCURRENCY, (id) =>
      readPublicationStatus(accountId, id),
    );
    const stillUnclear: string[] = [];
    pendingIds.forEach((id, i) => {
      const c = checks[i];
      out.set(id, c);
      // Powtarzamy dla ofert wciąż wystawionych ORAZ dla nieudanych odczytów —
      // chwilowy 5xx nie może przesądzić o tym, że stanu „nie da się ustalić".
      if (c.ended !== true) stillUnclear.push(id);
    });
    pendingIds = stillUnclear;
  }

  return out;
}

// ===================== GŁÓWNA OPERACJA =====================

export interface EndDuplicatesOptions {
  accountId: string;
  offerIds: string[];
  dryRun: boolean;
  /** Dawna nazwa `allowUnsure` — działa tak samo. */
  allowSetRemoval: boolean;
  /**
   * D-32: świadoma zgoda na zamknięcie oferty, której reguły nie umiały porównać z ofertą
   * zostającą (para „niepewna”) albo zestawu bez oferty zostającej. Nigdy nie dotyczy
   * twardej różnicy (inny produkt) ani rozstrzygnięcia AI „inny produkt”.
   */
  allowUnsure?: boolean;
  /**
   * Mapa `offerId → klucz grupy` z raportu: GTIN-14, a dla ofert bez EAN-u `p:{karta}` /
   * `s:{sygnatura}` (D-32).
   */
  expectedEans?: Record<string, string>;
  /** Ile ofert objął skan — do progu udziału w koncie. */
  scannedOfferCount?: number;
  /** Ile ofert obejmuje cały przebieg wysyłany paczkami (D-28) — do progu udziału. */
  runOfferCount?: number;
  /** Świadoma zgoda na przekroczenie progu udziału. */
  acknowledgeLargeShare?: boolean;
  /**
   * Klucz GTIN grupy → ID WSZYSTKICH jej aktywnych ofert z raportu (dla grup,
   * w których coś zaznaczono). Bez tej mapy serwer nie wie, czy zaznaczenie
   * nie obejmuje całej grupy — przy realnym zapisie jej brak to odmowa.
   */
  groupMembers?: Record<string, string[]>;
  /** Świadoma zgoda na zakończenie WSZYSTKICH ofert danego EAN-u. */
  acknowledgeWholeGroup?: boolean;
  /**
   * Audyt 07.12 (D1): oferty, których dotyczy zgoda „cała grupa / cały produkt” — dokładnie te,
   * które dialog pokazał w ostrzeżeniu. Zgoda działa tylko na nie; sama flaga
   * `acknowledgeWholeGroup` bez tej listy niczego nie przepuszcza (stary klient → F5).
   */
  acknowledgedWholeIds?: string[];
  /**
   * W6 (audyt funkcji 10.12, decyzja A 18.12.2026): osobna zgoda „zamknij też zestawy” — ZESTAW, po którym
   * nie zostaje oferta tego samego produktu (cała grupa / cały produkt), zamykamy tylko, gdy jego ID jest
   * na tej liście (oferty pokazane w oknie zamykania). Zgoda na niepewne (`allowUnsure`) jej nie zastępuje.
   */
  acknowledgedSetIds?: string[];
  /** Własne słowa zestawu z ustawień wykrywania w przeglądarce. */
  extraSetWords?: string[];
  /** Próg podobieństwa tytułów z raportu (0,5–1). */
  titleSimilarityThreshold?: number;
  /** Czy raport szukał sygnałów zestawu w opisach. */
  scanDescription?: boolean;
}

/**
 * Klucz grupy z raportu po polsku: EAN (GTIN-14 albo jak przyszedł), karta produktu `p:…`,
 * sygnatura `s:…` (D-32). `dopełniacz` — „ofert EAN-u 590…”, „ofert karty produktu …”.
 */
function groupKeyLabel(key: string, form: "mianownik" | "dopełniacz" = "mianownik"): string {
  if (key.startsWith("p:")) return `${form === "dopełniacz" ? "karty produktu" : "karta produktu"} ${key.slice(2)}`;
  if (key.startsWith("s:")) return `${form === "dopełniacz" ? "sygnatury" : "sygnatura"} ${key.slice(2)}`;
  return `${form === "dopełniacz" ? "EAN-u" : "EAN"} ${key}`;
}

/**
 * EAN-y, których WSZYSTKIE aktywne oferty są na liście do zakończenia.
 * Czysta funkcja — eksport dla testów.
 */
export function wholeGroupsSelected(
  ids: string[],
  groupMembers: Record<string, string[]>,
): string[] {
  const chosen = new Set(ids);
  return Object.entries(groupMembers)
    .filter(([, members]) => Array.isArray(members) && members.length > 0)
    .filter(([, members]) => members.every((id) => chosen.has(String(id))))
    .map(([ean]) => ean);
}

/**
 * Oferty objęte zgodą „cała grupa / cały produkt” (audyt 07.12, D1). Pusta, gdy brak flagi
 * `acknowledgeWholeGroup` albo listy `acknowledgedWholeIds`. Czysta funkcja — eksport dla testów.
 */
export function wholeConsentIds(
  opts: Pick<EndDuplicatesOptions, "acknowledgeWholeGroup" | "acknowledgedWholeIds">,
): Set<string> {
  if (opts.acknowledgeWholeGroup !== true || !Array.isArray(opts.acknowledgedWholeIds)) return new Set();
  return new Set(opts.acknowledgedWholeIds.map((s) => String(s).trim()).filter((s) => /^[1-9]\d*$/.test(s)));
}

/** Zestawy objęte osobną zgodą „zamknij też zestawy” (W6). Czysta funkcja — eksport dla testów. */
export function setConsentIds(opts: Pick<EndDuplicatesOptions, "acknowledgedSetIds">): Set<string> {
  if (!Array.isArray(opts.acknowledgedSetIds)) return new Set();
  return new Set(opts.acknowledgedSetIds.map((s) => String(s).trim()).filter((s) => /^[1-9]\d*$/.test(s)));
}

/**
 * Wygasza (END) wskazane oferty — po ponownej weryfikacji każdej z nich
 * PRZED operacją i po odczycie kontrolnym PO operacji.
 *
 * Kolejność jest istotna: NAJPIERW oceniamy wszystkie oferty, POTEM wysyłamy
 * jedno zbiorcze polecenie do Allegro, a NA KOŃCU czytamy stan każdej oferty.
 * Dzięki temu ani jedna oferta nie zostaje wygaszona, jeśli walidacja odrzuci coś
 * w połowie listy, a „zakończono" opiera się na odczycie, nie na deklaracji.
 */
export async function endDuplicateOffers(
  opts: EndDuplicatesOptions,
): Promise<DedupEndResponse> {
  const startedAt = Date.now();
  const ids = Array.from(
    new Set(opts.offerIds.map((s) => String(s).trim()).filter((s) => /^[1-9]\d*$/.test(s))),
  );
  if (ids.length === 0) {
    throw new AllegroError("Brak prawidłowych ID ofert.", 400, "no_offers");
  }
  if (ids.length > DEDUP_MAX_PER_RUN) {
    throw new AllegroError(
      `Limit bezpieczeństwa: maksymalnie ${DEDUP_MAX_PER_RUN} ofert na jedno kliknięcie (wskazano ${ids.length}). ` +
        "Zaznacz mniej ofert i zamknij resztę kolejnym kliknięciem.",
      400,
      "too_many_offers",
    );
  }

  // 🔴 Próg udziału w koncie — bariera przed AWARIĄ ALGORYTMU, nie przed człowiekiem.
  const scanned = opts.scannedOfferCount ?? 0;
  // Przebieg wysyłany paczkami po 20 (D-28): bez tego każda paczka z osobna
  // mieściłaby się pod progiem, choć cały przebieg go przekracza.
  const runCount = Math.max(ids.length, Math.floor(Number(opts.runOfferCount) || 0));
  if (
    !opts.dryRun &&
    !opts.acknowledgeLargeShare &&
    scanned >= DEDUP_SHARE_GUARD_MIN_OFFERS &&
    runCount > scanned * DEDUP_MAX_ACCOUNT_SHARE
  ) {
    const pct = Math.round((runCount / scanned) * 100);
    throw new AllegroError(
      `Wstrzymano: zaznaczono ${runCount} z ${scanned} przeskanowanych ofert (${pct} %), ` +
        `a próg ostrzegawczy to ${Math.round(DEDUP_MAX_ACCOUNT_SHARE * 100)} %. ` +
        "Tak duży udział zwykle oznacza błąd wykrywania, nie tyle duplikatów. " +
        "Przejrzyj zaznaczenie i potwierdź świadomie.",
      400,
      "large_share",
    );
  }

  /*
   * 🔴 Zakończenie WSZYSTKICH ofert jednego EAN-u to nie usunięcie duplikatu,
   * tylko koniec sprzedaży produktu. UI ostrzega przy grupie i wymaga zgody
   * w dialogu; serwer pilnuje tego niezależnie od przeglądarki.
   */
  if (!opts.dryRun) {
    if (!opts.groupMembers || typeof opts.groupMembers !== "object") {
      throw new AllegroError(
        "Brak danych o grupach duplikatów w żądaniu — przeładuj stronę (F5) i zeskanuj oferty ponownie.",
        400,
        "stale_client",
      );
    }
    const whole = wholeGroupsSelected(ids, opts.groupMembers);
    if (whole.length > 0 && opts.acknowledgeWholeGroup === true && !Array.isArray(opts.acknowledgedWholeIds)) {
      // Klient sprzed audytu 07.12 wysyła samą flagę — bez listy ofert nie wiemy, czego dotyczy zgoda.
      throw new AllegroError(
        "Strona ma starą wersję ofertatora — przeładuj ją (F5), zeskanuj oferty ponownie i potwierdź jeszcze raz. Nic nie wysłano.",
        400,
        "stale_client",
      );
    }
    const consent = wholeConsentIds(opts);
    // Zgoda musi obejmować KAŻDĄ ofertę każdej grupy zaznaczonej w całości (audyt 07.12, D1).
    const unconsented = whole.filter((key) => !(opts.groupMembers?.[key] ?? []).every((id) => consent.has(String(id))));
    if (unconsented.length > 0) {
      throw new AllegroError(
        `Wstrzymano: zaznaczono WSZYSTKIE aktywne oferty ${unconsented.length} ${unconsented.length === 1 ? "EAN-u" : "EAN-ów"} ` +
          `(${unconsented.slice(0, 5).join(", ")}${unconsented.length > 5 ? "…" : ""}). Po zakończeniu ten produkt zniknie ze sprzedaży — ` +
          "to nie jest usunięcie duplikatu. Zostaw choć jedną ofertę albo potwierdź świadomie.",
        400,
        "whole_group",
      );
    }
  }

  /*
   * 🔴 JEDNO kończenie ofert na konto naraz (audyt 10.11, H7). „Czy zostaje aktywna oferta
   * EAN-u" oceniamy w obrębie jednego żądania — dwie karty albo dwie osoby mogły więc razem
   * zamknąć WSZYSTKIE oferty produktu, każda zostawiając „tę drugą". Drugie żądanie dostaje
   * odmowę (nic nie wysłano), a pierwsze kończy pracę; świeży odczyt ofert zostających (niżej)
   * domyka przypadek „jedno po drugim". Tryb próbny niczego nie zmienia, więc blokady nie bierze.
   */
  let release: (() => Promise<void>) | null = null;
  if (!opts.dryRun) {
    release = await tryLock(`dedup-end.${opts.accountId}`, END_LOCK_TTL_MS);
    if (!release) {
      throw new AllegroError(
        "Na tym koncie trwa właśnie inne kończenie ofert (inna karta albo inna osoba). Nic nie wysłano. " +
          "Poczekaj, aż tamto się skończy, zeskanuj oferty ponownie i dopiero wtedy zamknij pozostałe.",
        409,
        "end_in_progress",
      );
    }
  }
  try {
    return await runEndDuplicates(opts, ids, startedAt);
  } finally {
    if (release) await release();
  }
}

/** Właściwa praca `endDuplicateOffers` — wołana już POD blokadą konta (przy realnym zapisie). */
async function runEndDuplicates(
  opts: EndDuplicatesOptions,
  ids: string[],
  startedAt: number,
): Promise<DedupEndResponse> {
  const config = dedupConfigFor(opts);
  const allowlist = await getDedupAllowlist();
  const allowlistOfferIds = new Set(allowlist.offerIds);
  // Klucze GTIN — lista wyjątków porównywana tak samo jak grupy w raporcie.
  const allowlistEans = new Set(
    allowlist.eans.map((e) => normalizeEan(e).key).filter((k): k is string => !!k),
  );

  // Budżet oceny (zasada domu nr 4): oferty, do których nie zdążymy, NIE trafiają
  // do polecenia i wracają jako „nie podjęto próby” — nigdy jako zamknięte.
  const reviewDeadline = startedAt + REVIEW_BUDGET_MS;
  const reviewed = await runWithConcurrency(ids, DEDUP_FETCH_CONCURRENCY, (offerId) =>
    Date.now() > reviewDeadline
      ? Promise.resolve<Reviewed>({
          offerId,
          kind: "POJEDYNCZY_PRODUKT",
          setSignals: [],
          blocked: null,
          fetchError: "nie podjęto próby (limit czasu żądania) — zamknij ją ponownie",
        })
      : reviewOffer({
          accountId: opts.accountId,
          offerId,
          allowlistOfferIds,
          allowlistEans,
          expectedEan: opts.expectedEans?.[offerId],
          config,
        }),
  );

  const results: DedupEndItemResult[] = [];
  const audit: DedupAuditEntry[] = [];
  const approved: Reviewed[] = [];
  const now = Date.now();

  const record = (
    r: Reviewed,
    state: OfferCloseState,
    message: string,
    snapshot = false,
    /** Nadpisanie decyzji w dzienniku (np. nic nie wysłano mimo stanu „błąd"). */
    decision?: DedupAuditEntry["decision"],
    /** Rodzaj powodu pominięcia — tylko dla `SKIPPED_*` (D-33). */
    skipCode?: DedupSkipCode,
  ) => {
    results.push({
      offerId: r.offerId,
      name: r.name,
      status: state,
      message,
      kind: r.kind,
      setSignals: r.setSignals,
      statusBefore: r.statusBefore,
      ...(skipCode ? { skipCode } : {}),
    });
    audit.push({
      timestamp: now,
      accountId: opts.accountId,
      offerId: r.offerId,
      name: r.name,
      ean: r.ean,
      kind: r.kind,
      // 🔴 DECYZJA wynika ze STANU, nie z trybu uruchomienia. Wyprowadzanie jej
      // z samego `dryRun` sprawiało, że oferta ZABLOKOWANA przed wysłaniem
      // czegokolwiek trafiała do dziennika jako `decision: "END"` — czyli
      // dziennik twierdziłby, że próbowaliśmy ją zakończyć, choć polecenie
      // nigdy jej nie objęło.
      decision: decision ?? auditDecision(state),
      reason: message,
      result: state,
      statusBefore: r.statusBefore,
      hasSnapshot: snapshot,
    });
  };

  for (const r of reviewed) {
    if (r.fetchError) {
      // Do tej oferty NIC nie wysłano — w dzienniku to pominięcie, nie „END".
      record(
        r,
        "CLOSE_FAILED",
        `Nie udało się pobrać oferty do weryfikacji: ${r.fetchError}. Nic nie wysłano.`,
        false,
        "SKIPPED",
      );
      continue;
    }
    if (r.blocked) {
      record(r, r.blocked.state, r.blocked.reason, false, undefined, r.blocked.code);
      continue;
    }
    approved.push(r);
  }

  /*
   * 🔴 PRZESŁANKA DUBLA (D-32, 23.11.2026) i CZY ZOSTAJE AKTYWNA OFERTA (audyt 10.11, H7).
   * Raport w przeglądarce bywa stary, a sama wspólna grupa (EAN, karta produktu) nie dowodzi,
   * że to ten sam produkt. Dla każdej kończonej oferty szukamy wśród ofert ZOSTAJĄCYCH jej
   * grupy takiej, która (a) jest AKTYWNA — świeży odczyt z Allegro, i (b) jest TYM SAMYM
   * produktem: reguły (`compareOffers` na świeżych danych obu ofert), zapisane rozstrzygnięcie
   * AI dla tych samych danych albo — tylko dla pary niepewnej — świadoma zgoda `allowUnsure`.
   * D-33: zapisane rozstrzygnięcie AI nadpisuje KAŻDĄ parę bez twardej różnicy — tak samo jak
   * raport w przeglądarce (`analyzeBucket`). Wcześniej serwer czytał je tylko dla par niepewnych,
   * więc AI „inny produkt” dla pary, którą reguły uznały za ten sam produkt, nie działało.
   * Inny produkt (zestaw obok pojedynczego, inna pojemność, tester…) nigdy nie jest przesłanką.
   * Bez takiej oferty polecenie tej oferty nie obejmie. Grupy zaznaczone w całości obsługuje
   * wyżej świadoma zgoda (`acknowledgeWholeGroup`).
   */
  if (approved.length > 0 && (opts.groupMembers || !opts.dryRun)) {
    const allowUnsure = opts.allowUnsure === true || opts.allowSetRemoval === true;
    const consent = wholeConsentIds(opts);
    const setConsent = setConsentIds(opts);
    const leaving = new Set(approved.map((r) => r.offerId));
    const groupOf = new Map<string, { key: string; survivors: string[] }>();
    for (const [key, members] of Object.entries(opts.groupMembers ?? {})) {
      const all = Array.isArray(members) ? members.map(String) : [];
      const survivors = all.filter((id) => !leaving.has(id));
      for (const id of all) if (leaving.has(id) && !groupOf.has(id)) groupOf.set(id, { key, survivors });
    }

    // Oferty zostające — pełny odczyt (status + dane do porównania), każda raz.
    const survivorIds = Array.from(new Set(approved.flatMap((r) => groupOf.get(r.offerId)?.survivors ?? [])));
    const survivorReads = await runWithConcurrency(survivorIds, DEDUP_FETCH_CONCURRENCY, (id) =>
      // Po wyczerpaniu budżetu oceny nie pytamy dalej — brak odpowiedzi to „nie wiem", nie „zostaje".
      Date.now() > reviewDeadline
        ? Promise.resolve<SurvivorRead>({ verification: { ended: null, error: "limit czasu żądania" } })
        : readSurvivor(opts.accountId, id),
    );
    const survivorById = new Map(survivorIds.map((id, i) => [id, survivorReads[i]]));

    // Porównania z aktywnymi ofertami zostającymi + zapisane rozstrzygnięcia AI (D-33: każda para
    // bez twardej różnicy, jak `analyzeBucket` w raporcie — AI może zmienić „ten sam” i „niepewne”).
    type Cmp = {
      id: string;
      relation: "SAME" | "UNSURE" | "DIFFERENT";
      hard: boolean;
      reasons: string[];
      /** Rozstrzygnięcie AI, które ZMIENIŁO relację z reguł (wtedy `relation` = relacja AI). */
      ai?: StoredPairVerdict;
    };
    const cmpOf = new Map<string, { active: Cmp[]; unread: number }>();
    const aiPairs: Array<[DedupOfferInput, DedupOfferInput]> = [];
    const aiPairIdx: Cmp[] = [];
    for (const r of approved) {
      const g = groupOf.get(r.offerId);
      const out = { active: [] as Cmp[], unread: 0 };
      for (const sid of g?.survivors ?? []) {
        const s = survivorById.get(sid);
        if (!s || s.verification.ended === null || (s.verification.ended === false && !s.input)) {
          out.unread++;
          continue;
        }
        if (s.verification.ended) continue;
        if (!r.input || !s.input) {
          out.unread++;
          continue;
        }
        const c = compareOffers(r.input, s.input, config);
        const cmp: Cmp = { id: sid, relation: c.relation, hard: c.hard, reasons: c.reasons };
        out.active.push(cmp);
        if (!c.hard && c.link) {
          aiPairs.push([r.input, s.input]);
          aiPairIdx.push(cmp);
        }
      }
      cmpOf.set(r.offerId, out);
    }
    const aiRead = await readPairVerdictsChecked(aiPairs);
    const aiRows = aiRead.rows;
    // Awaria magazynu: nie wiemy, czy AI nie oceniło któreś pary jako „inny produkt” (D-33) —
    // oferty z takimi parami wstrzymujemy, zamiast brać brak odczytu za brak sprzeciwu (audyt 07.12, D4).
    const aiUnread = new Set<string>();
    if (!aiRead.ok) {
      for (const r of approved) {
        const c = cmpOf.get(r.offerId);
        if (c && c.active.some((x) => aiPairIdx.includes(x))) aiUnread.add(r.offerId);
      }
    }
    aiPairIdx.forEach((cmp, i) => {
      const v = aiRows[i];
      // Jak w raporcie: rozstrzygnięcie działa tylko wtedy, gdy mówi co innego niż reguły.
      if (v && v.relation !== cmp.relation) {
        cmp.relation = v.relation;
        cmp.ai = v;
      }
    });

    const held = new Map<string, { state: OfferCloseState; reason: string; code: DedupSkipCode }>();
    for (const r of approved) {
      const g = groupOf.get(r.offerId);
      if (!g) {
        // Realny zapis bez grupy w żądaniu — nie wiemy, z czym porównać.
        if (!opts.dryRun) {
          held.set(r.offerId, {
            state: "SKIPPED_UNCERTAIN",
            reason: "Oferty nie ma w żadnej grupie przesłanej z raportu — nie wiem, która oferta zostaje. Przeskanuj ponownie.",
            code: "no_group",
          });
        }
        continue;
      }
      if (g.survivors.length === 0) {
        // Cała grupa zaznaczona (przy realnym zapisie zgoda sprawdzona wyżej). Zestaw — tylko z osobną zgodą (W6).
        if (r.kind === "ZESTAW" && !setConsent.has(r.offerId)) {
          held.set(r.offerId, {
            state: "SKIPPED_BLOCKED",
            reason:
              "Oferta rozpoznana jako ZESTAW/komplet i nie zostaje żadna oferta tego samego produktu — zamknięcie wymaga osobnej zgody „zamknij też zestawy” w oknie zamykania. " +
              `Sygnały: ${r.setSignals.map((s) => s.label).join("; ")}.`,
            code: "set_needs_consent",
          });
        } else {
          // Tryb próbny nie przyjmuje zgód (audyt 07.12, D5) — nie piszemy o zgodzie, której nie było.
          r.premise = opts.dryRun
            ? "zaznaczona cała grupa — przy zatwierdzeniu wymagana osobna zgoda w oknie zamykania"
            : "zamknięta cała grupa — świadoma zgoda";
        }
        continue;
      }
      if (aiUnread.has(r.offerId)) {
        held.set(r.offerId, {
          state: "SKIPPED_UNCERTAIN",
          reason:
            "Nie udało się odczytać zapisanych ocen AI dla tej oferty — nie wiem, czy AI nie uznało jej za inny produkt niż oferty, które zostają. " +
            "Nic nie wysłano; ponów za chwilę.",
          code: "survivor_unread",
        });
        continue;
      }
      const c = cmpOf.get(r.offerId) ?? { active: [], unread: 0 };
      // Najpierw para „ten sam” z reguł (bez sprzeciwu AI), potem „ten sam” z oceny AI.
      const same = c.active.find((x) => x.relation === "SAME" && !x.ai) ?? c.active.find((x) => x.relation === "SAME");
      if (same) {
        r.premise = same.ai
          ? `ten sam produkt co oferta ${same.id}, która zostaje (ocena AI: ${same.ai.reason || "bez uzasadnienia"})`
          : `ten sam produkt co oferta ${same.id}, która zostaje (reguły)`;
        continue;
      }
      const unsure = c.active.find((x) => x.relation === "UNSURE");
      if (unsure && allowUnsure) {
        r.premise = `niepewne — zamknięte za zgodą (oferta ${unsure.id} zostaje; ${unsure.reasons.join("; ")})`;
        continue;
      }
      if (c.active.length === 0) {
        held.set(
          r.offerId,
          c.unread > 0
            ? {
                state: "SKIPPED_UNCERTAIN",
                reason:
                  `Nie udało się potwierdzić, że zostaje aktywna oferta tego produktu (${groupKeyLabel(g.key)}, odczyt z Allegro nie powiódł się). ` +
                  "Nic nie wysłano dla tej oferty — ponów za chwilę.",
                code: "survivor_unread",
              }
            : {
                state: "SKIPPED_BLOCKED",
                reason:
                  `Wstrzymano: żadna z pozostałych ofert ${groupKeyLabel(g.key, "dopełniacz")} nie jest już aktywna — ktoś zakończył je po Twoim skanie. ` +
                  "Zakończenie tej oferty zdjęłoby produkt ze sprzedaży. Nic nie wysłano; zeskanuj oferty ponownie.",
                code: "no_active_survivor",
              },
        );
        continue;
      }
      if (c.unread > 0 || unsure) {
        held.set(r.offerId, {
          state: "SKIPPED_UNCERTAIN",
          reason: unsure
            ? `Nie wiem, czy to ten sam produkt co oferta ${unsure.id}, która zostaje: ${unsure.reasons.join("; ")}. ` +
              "Oceń grupę przez AI albo zaznacz zgodę na zamknięcie niepewnych. Nic nie wysłano."
            : "Nie udało się odczytać części ofert, które zostają — nie wiem, czy zostaje ten sam produkt. Nic nie wysłano; ponów za chwilę.",
          code: unsure ? "unsure" : "survivor_unread",
        });
        continue;
      }
      if (consent.has(r.offerId)) {
        // Zaznaczono wszystkie oferty TEGO produktu (zostają tylko inne produkty) — świadoma zgoda,
        // ale tylko dla ofert pokazanych w ostrzeżeniu dialogu (audyt 07.12, D1). Oferta, którą serwer
        // dopiero na świeżych danych uznał za inny produkt, NIE jest objęta cudzą zgodą.
        if (r.kind === "ZESTAW" && !setConsent.has(r.offerId)) {
          held.set(r.offerId, {
            state: "SKIPPED_BLOCKED",
            reason:
              "Oferta rozpoznana jako ZESTAW/komplet i nie zostaje żadna oferta tego samego produktu — zamknięcie wymaga osobnej zgody „zamknij też zestawy” w oknie zamykania. " +
              `Sygnały: ${r.setSignals.map((s) => s.label).join("; ")}.`,
            code: "set_needs_consent",
          });
        } else {
          r.premise = "wśród ofert, które zostają, nie ma tego produktu — świadoma zgoda na zakończenie całego produktu";
        }
        continue;
      }
      const first = c.active[0];
      held.set(r.offerId, {
        state: "SKIPPED_BLOCKED",
        reason:
          `To INNY produkt niż oferty, które zostają (np. ${first.id}: ${first.ai ? `ocena AI — ${first.ai.reason}` : first.reasons.join("; ")}) — ` +
          "nie jest dublem, a zakończenie zdjęłoby go ze sprzedaży. Nic nie wysłano.",
        code: "different_product",
      });
    }
    if (held.size > 0) {
      const kept: Reviewed[] = [];
      for (const r of approved) {
        const verdict = held.get(r.offerId);
        if (verdict) record(r, verdict.state, verdict.reason, false, undefined, verdict.code);
        else kept.push(r);
      }
      approved.length = 0;
      approved.push(...kept);
    }
  }

  // --- Tryb próbny: pokazujemy, co POLECIAŁOBY, i kończymy ------------------
  if (opts.dryRun) {
    for (const r of approved) {
      record(
        r,
        "DETECTED",
        "TRYB PRÓBNY — nic nie zostało wysłane. Po zatwierdzeniu oferta zostanie ZAKOŃCZONA (END), a jej wznawianie Allegro wyłączone." +
          (r.premise ? ` Przesłanka: ${r.premise}.` : ""),
      );
    }
    await appendDedupAudit(audit);
    return summarize(results, true);
  }

  if (approved.length === 0) {
    await appendDedupAudit(audit);
    return summarize(results, false);
  }

  // --- Kopie PRZED zmianą ---------------------------------------------------
  const snapshotOk = new Map<string, boolean>();
  const snapshots = await runWithConcurrency(approved, SNAPSHOT_CONCURRENCY, (r) =>
    saveDedupSnapshot(opts.accountId, r.offerId, r.raw),
  );
  approved.forEach((r, i) => snapshotOk.set(r.offerId, snapshots[i]));

  /*
   * --- WZNAWIANIE ALLEGRO wyłączone PRZED zakończeniem (03.12.2026) ---------
   * 23.11 zakończone duble wracały do sprzedaży ~15 min po potwierdzonym END. Oferta z włączonym
   * `publication.republish` może zostać wznowiona przez Allegro zaraz po zakończeniu, a wyłączenie
   * PO END (jak dotąd) bywało za późno albo nieudane na ofercie już zakończonej (niesprawdzone).
   * Na ofercie AKTYWNEJ zapis na pewno jest dozwolony. Best-effort: błąd nie wstrzymuje END
   * (zasada domu „pomocnicze nie blokują”), wynik raportujemy osobno.
   */
  const withRepublish = approved.filter((r) => r.republish === true).map((r) => r.offerId);
  let republishOff: DedupEndResponse["republishOff"];
  let republishLeft: string[] = [];
  /** Oferty, którym wyłączono wznawianie przed END (audyt 07.12, D17 — informacja przy pozycji, gdy END się nie uda). */
  const republishOffIds = new Set<string>();
  if (withRepublish.length > 0) {
    const budget = Math.min(REPUBLISH_BUDGET_MS, startedAt + REQUEST_DEADLINE_MS - 130_000 - Date.now());
    const rep = await setOffersRepublish(opts.accountId, withRepublish, false, Math.max(5_000, budget));
    rep.done.forEach((id) => republishOffIds.add(id));
    republishOff = { done: rep.done.length, failed: rep.failed.length, notTried: rep.notTried.length };
    republishLeft = [...rep.failed.map((f) => f.offerId), ...rep.notTried];
  }

  // --- JEDNO zbiorcze polecenie END ----------------------------------------
  //
  // 🔴 Wyjątek z tego wywołania (np. zerwana sieć) NIE MOŻE wywrócić całego
  // żądania. Polecenie mogło już polecieć do Allegro, a wtedy odpowiedź 500
  // bez raportu zostawiłaby użytkownika bez JAKIEJKOLWIEK informacji o ofertach,
  // które właśnie tknęliśmy. Zamiast tego idziemy dalej do odczytu kontrolnego —
  // on i tak jest jedynym źródłem prawdy o tym, co się stało.
  const generalErrors: string[] = [];
  let tasks = new Map<string, OfferTaskRecord>();
  try {
    const publication = await changeOffersPublicationDetailed(
      opts.accountId,
      approved.map((r) => r.offerId),
      "END",
    );
    tasks = publication.tasks;
    generalErrors.push(
      ...publication.result.errors.filter((e) => !e.offerId).map((e) => e.message),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "nieznany błąd";
    console.error(`[dedup] polecenie END nie zakończyło się poprawnie: ${message}`);
    generalErrors.push(
      `Polecenie zakończenia przerwane błędem (${message}). ` +
        "Stan ofert ustalam odczytem — nie zakładam ani sukcesu, ani porażki.",
    );
  }

  /*
   * Dziennik PRZED odczytem kontrolnym: gdyby funkcja zginęła w trakcie
   * weryfikacji (limit czasu), ślad wysłanego polecenia i tak zostaje.
   * Po weryfikacji dopisujemy wpisy z ostatecznym stanem.
   */
  try {
    await appendDedupAudit([
      ...audit,
      ...approved.map((r) => ({
        timestamp: now,
        accountId: opts.accountId,
        offerId: r.offerId,
        name: r.name,
        ean: r.ean,
        kind: r.kind,
        decision: "END" as const,
        reason: "Polecenie END wysłane — trwa odczyt kontrolny (wpis wstępny).",
        result: "CLOSE_REQUESTED" as OfferCloseState,
        statusBefore: r.statusBefore,
        hasSnapshot: Boolean(snapshotOk.get(r.offerId)),
        // Wpis końcowy tej samej oferty zastąpi ten wstępny (audyt 10.11, M9).
        preliminary: true,
      })),
    ]);
    audit.length = 0;
  } catch (err) {
    console.error("[dedup] wstępny wpis do dziennika nie zapisał się", err);
  }

  /**
   * 🔴 WERYFIKACJA STANU FAKTYCZNEGO — bez niej „zakończono" było kłamstwem.
   * Pytamy Allegro o PRAWDZIWY `publication.status` każdej oferty i dopiero on
   * przesądza o `CLOSE_CONFIRMED`.
   */
  const verified = await verifyEnded(
    opts.accountId,
    approved.map((r) => r.offerId),
    Math.max(5_000, Math.min(VERIFY_TIME_BUDGET_MS, startedAt + REQUEST_DEADLINE_MS - Date.now())),
  );

  for (const r of approved) {
    const task: OfferTaskRecord | undefined = tasks.get(r.offerId);
    const check = verified.get(r.offerId) ?? {
      ended: null,
      error: "brak odczytu kontrolnego",
    };
    const snapshotNote = snapshotOk.get(r.offerId)
      ? ""
      : " UWAGA: nie udało się zapisać kopii oferty przed zmianą.";

    const { state, message } = classifyCloseOutcome({
      task: task?.status ?? null,
      taskMessage: task?.message,
      verification: check,
    });

    if (state === "INCONSISTENT") {
      console.error(
        `[dedup] ROZBIEŻNOŚĆ dla oferty ${r.offerId}: zadanie Allegro=${task?.status}, ` +
          `status po zapisie=${check.status ?? "?"} (przed: ${r.statusBefore ?? "?"}).`,
      );
    }

    // D17: wznawianie wyłączone, a oferta nie jest potwierdzenie zamknięta — może zostać w sprzedaży bez wznawiania.
    const republishNote =
      state !== "CLOSE_CONFIRMED" && republishOffIds.has(r.offerId)
        ? " Wznawianie Allegro tej oferty wyłączono przed próbą zakończenia — jeśli zostaje w sprzedaży, włącz je w Allegro, gdy jest potrzebne."
        : "";
    record(
      r,
      state,
      `${message}${r.premise ? ` Przesłanka: ${r.premise}.` : ""}${republishNote}${snapshotNote}`,
      Boolean(snapshotOk.get(r.offerId)),
    );
  }

  // Druga próba wyłączenia wznawiania — tylko tam, gdzie przed END się nie udało (best-effort,
  // w zapasie pod `maxDuration`; Allegro może przyjąć zapis także na ofercie zakończonej).
  if (republishOff && republishLeft.length > 0) {
    // Audyt 07.12 (D14): w budżecie żądania, nie 30 s ponad nim — wcześniej mogła startować w 280. s
    // i zabić funkcję po END (bez wyniku i dziennika).
    const budget = Math.min(REPUBLISH_RETRY_BUDGET_MS, startedAt + REQUEST_DEADLINE_MS - Date.now());
    if (budget >= 5_000) {
      const rep = await setOffersRepublish(opts.accountId, republishLeft, false, budget);
      republishOff = {
        done: republishOff.done + rep.done.length,
        failed: rep.failed.length,
        notTried: rep.notTried.length,
      };
    }
  }

  // Wynik END już jest — awaria dziennika nie może zamienić go w 500 („stan nieznany” dla
  // wszystkich ofert, także pominiętych, którym nic nie wysłano; audyt 07.12, D13).
  try {
    await appendDedupAudit(audit);
  } catch (err) {
    console.error("[dedup] końcowy wpis do dziennika nie zapisał się", err);
    generalErrors.push("Wynik nie zapisał się w dzienniku decyzji (stan ofert powyżej jest odczytany z Allegro).");
  }
  const summary = summarize(results, false);
  if (republishOff) summary.republishOff = republishOff;
  // Jedna linia na żądanie — potwierdzenie przebiegu w `vercel logs` bez dziennika z Redisa.
  console.log(
    `[dedup] END konto ${opts.accountId}: wskazano ${ids.length}, wysłano ${approved.length}; ` +
      `potwierdzone ${summary.confirmed}, w toku ${summary.closeRequested}, ` +
      `nieodczytane ${summary.verificationPending}, rozbieżne ${summary.inconsistent}, ` +
      `błędy ${summary.failed}, pominięte ${summary.skippedBlocked + summary.skippedUncertain}; ` +
      `${Math.round((Date.now() - startedAt) / 1000)} s`,
  );
  if (generalErrors.length > 0) {
    summary.message = [summary.message, ...generalErrors].filter(Boolean).join(" • ");
  }
  return summary;
}

// ===================== PONOWNA WERYFIKACJA (SAM ODCZYT) =====================

export interface VerifyDuplicatesOptions {
  accountId: string;
  items: Array<{ offerId: string; state: OfferCloseState; name?: string }>;
}

/**
 * Domyka statusy ofert niepotwierdzonych — **wyłącznie ODCZYTEM**.
 *
 * 🔴 Ta funkcja NIE WYSYŁA polecenia END i nie ma prawa go wysłać. Domknięcie
 * statusu nie może wymagać drugiego ZAPISU: powtórka to powtórzone ryzyko,
 * a użytkownik potrzebuje odpowiedzi na pytanie „co się właściwie stało",
 * nie kolejnej próby.
 */
/** Ile ofert wolno sprawdzić jednym żądaniem i w jakim czasie (pod `maxDuration`). */
export const DEDUP_VERIFY_MAX = DEDUP_MAX_PER_RUN;
const DEDUP_VERIFY_BUDGET_MS = 240_000;

export async function verifyDuplicateOffers(
  opts: VerifyDuplicatesOptions,
): Promise<DedupEndResponse> {
  const items = opts.items
    .filter((i) => /^[1-9]\d*$/.test(String(i.offerId).trim()));
  if (items.length === 0) {
    throw new AllegroError("Brak ofert do sprawdzenia.", 400, "no_offers");
  }
  // Ciche ucięcie listy wyglądałoby jak sprawdzenie wszystkich (zasada domu nr 5).
  if (items.length > DEDUP_VERIFY_MAX) {
    throw new AllegroError(
      `Za dużo ofert do sprawdzenia naraz (${items.length}, limit ${DEDUP_VERIFY_MAX}) — sprawdź je paczkami.`,
      400,
      "too_many_offers",
    );
  }

  // Budżet czasu: ofert, do których nie zdążymy, nie czytamy — zostają w stanie
  // „nie wiadomo", nigdy jako potwierdzone.
  const deadline = Date.now() + DEDUP_VERIFY_BUDGET_MS;
  const checks = await runWithConcurrency(items, DEDUP_FETCH_CONCURRENCY, (item) =>
    Date.now() > deadline
      ? Promise.resolve({
          ended: null,
          error: "nie podjęto próby (limit czasu) — sprawdź ponownie",
        } as Awaited<ReturnType<typeof readPublicationStatus>>)
      : readPublicationStatus(opts.accountId, item.offerId),
  );

  const results: DedupEndItemResult[] = items.map((item, i) => {
    const { state, message } = classifyReverification(checks[i], item.state);
    return { offerId: item.offerId, name: item.name, status: state, message };
  });

  await appendDedupAudit(
    results.map((r) => ({
      timestamp: Date.now(),
      accountId: opts.accountId,
      offerId: r.offerId,
      name: r.name,
      kind: "POJEDYNCZY_PRODUKT" as DuplicateOfferKind,
      decision: "VERIFY" as const,
      reason: r.message ?? "Ponowne sprawdzenie stanu oferty (sam odczyt).",
      result: r.status,
      hasSnapshot: false,
    })),
  );

  const summary = summarize(results, false);
  console.log(
    `[dedup] SPRAWDZENIE konto ${opts.accountId}: ${items.length} ofert; potwierdzone ${summary.confirmed}, ` +
      `nadal aktywne ${summary.closeRequested + summary.inconsistent}, nieodczytane ${summary.verificationPending}`,
  );
  return summary;
}

// ===================== PODSUMOWANIE =====================

function summarize(results: DedupEndItemResult[], dryRun: boolean): DedupEndResponse {
  const counts = countCloseStates(results.map((r) => r.status));
  return {
    results,
    dryRun,
    requested: results.length,
    detected: counts.detected,
    confirmed: counts.confirmed,
    closeRequested: counts.requested,
    verificationPending: counts.verificationPending,
    inconsistent: counts.inconsistent,
    failed: counts.failed,
    skippedBlocked: counts.skippedBlocked,
    skippedUncertain: counts.skippedUncertain,
    message: describeCloseCounts(counts, dryRun),
  };
}

// ===================== PRZYWRÓCENIE ZAKOŃCZONYCH (ACTIVATE) =====================

/**
 * Przywraca oferty zakończone przez Duplikaty — z trybem próbnym, odczytem
 * potwierdzającym i wpisem w dzienniku (audyt B 06: wcześniej UI wołało
 * ACTIVATE bez dialogu, bez odczytu i bez śladu, a przycisk dało się kliknąć
 * drugi raz).
 *
 * „Przywrócono" wolno powiedzieć WYŁĄCZNIE po odczycie `publication.status`
 * = ACTIVE/ACTIVATING; inaczej `RESTORE_PENDING` (sprawdź później).
 */
export async function restoreDuplicateOffers(opts: {
  accountId: string;
  offerIds: string[];
  dryRun: boolean;
}): Promise<DedupRestoreResponse> {
  const ids = Array.from(
    new Set(opts.offerIds.map((x) => String(x).trim()).filter((x) => /^[1-9]\d*$/.test(x))),
  );
  if (ids.length === 0) throw new AllegroError("Brak prawidłowych ID ofert.", 400, "no_offers");
  if (ids.length > DEDUP_MAX_PER_RUN) {
    throw new AllegroError(
      `Za dużo ofert naraz (${ids.length}, limit ${DEDUP_MAX_PER_RUN}) — przywracaj je paczkami.`,
      400,
      "too_many_offers",
    );
  }

  const read = async (offerId: string) => {
    try {
      const res = await allegroFetchForAccount(
        opts.accountId,
        `/sale/product-offers/${encodeURIComponent(offerId)}`,
        { method: "GET", cache: "no-store" },
      );
      if (!res.ok) return { error: await readAllegroError(res) } as const;
      const raw = await res.json();
      const status = String((raw as { publication?: { status?: unknown } })?.publication?.status ?? "").toUpperCase();
      return { raw, status } as const;
    } catch (err) {
      return { error: err instanceof Error ? err.message : "błąd odczytu oferty" } as const;
    }
  };

  // Audyt 07.12 (D15): budżet czasu pod `maxDuration` — czego nie odczytamy przed nim, tego nie przywracamy.
  const startedAt = Date.now();
  const before = await runWithConcurrency(ids, DEDUP_FETCH_CONCURRENCY, async (offerId) =>
    Date.now() - startedAt > RESTORE_READ_BUDGET_MS ? ({ notTried: true } as const) : read(offerId),
  );
  const results: DedupRestoreItemResult[] = [];
  const toActivate: string[] = [];
  ids.forEach((offerId, i) => {
    const b = before[i];
    if ("notTried" in b) {
      results.push({ offerId, status: "RESTORE_FAILED", message: "Nie podjęto próby (limit czasu żądania) — nic nie wysłano. Przywróć tę ofertę jeszcze raz." });
      return;
    }
    if ("error" in b) {
      results.push({ offerId, status: "RESTORE_FAILED", message: `Nie udało się odczytać oferty: ${b.error}. Nic nie wysłano.` });
      return;
    }
    const name = String((b.raw as { name?: unknown })?.name ?? "");
    if (isPublishedStatus(b.status)) {
      results.push({
        offerId,
        name,
        status: "RESTORED",
        message: `Oferta jest już aktywna (${b.status}) — nic do przywrócenia.`,
        offer: offerToDedupInput(b.raw, { includeDescription: true, fallbackId: offerId }),
      });
      return;
    }
    toActivate.push(offerId);
    if (opts.dryRun) {
      results.push({ offerId, name, status: "RESTORE_DRY_RUN", message: `TRYB PRÓBNY — oferta (${b.status || "status nieznany"}) zostałaby przywrócona (ACTIVATE).` });
    }
  });

  if (!opts.dryRun && toActivate.length > 0) {
    let tasks = new Map<string, OfferTaskRecord>();
    try {
      tasks = (await changeOffersPublicationDetailed(opts.accountId, toActivate, "ACTIVATE")).tasks;
    } catch (err) {
      console.error("[dedup] polecenie ACTIVATE przerwane błędem — stan ustalam odczytem", err);
    }
    // Odczyt potwierdzający z jedną powtórką po 2 s (polecenia są asynchroniczne) — powtórka tylko w budżecie.
    let after = await runWithConcurrency(toActivate, DEDUP_FETCH_CONCURRENCY, read);
    if (
      Date.now() - startedAt < RESTORE_REQUEST_BUDGET_MS &&
      after.some((a) => !("error" in a) && !isPublishedStatus(a.status))
    ) {
      await new Promise((r) => setTimeout(r, 2000));
      after = await runWithConcurrency(toActivate, DEDUP_FETCH_CONCURRENCY, read);
    }
    toActivate.forEach((offerId, i) => {
      const a = after[i];
      if ("error" in a) {
        results.push({ offerId, status: "RESTORE_PENDING", message: `Polecenie wysłane, ale nie udało się odczytać oferty (${a.error}) — sprawdź ją w Allegro.` });
        return;
      }
      const name = String((a.raw as { name?: unknown })?.name ?? "");
      if (isPublishedStatus(a.status)) {
        results.push({
          offerId,
          name,
          status: "RESTORED",
          message: `Przywrócono — POTWIERDZONE odczytem (${a.status}).`,
          offer: offerToDedupInput(a.raw, { includeDescription: true, fallbackId: offerId }),
        });
      } else if (tasks.get(offerId)?.status === "FAIL") {
        // D15: Allegro odrzuciło ACTIVATE — to błąd z powodem, nie „sprawdź za chwilę”.
        const why = tasks.get(offerId)?.message;
        results.push({
          offerId,
          name,
          status: "RESTORE_FAILED",
          message: `Allegro odrzuciło przywrócenie${why ? `: ${why}` : ""}. Oferta ma status ${a.status || "nieznany"}.`,
        });
      } else {
        results.push({ offerId, name, status: "RESTORE_PENDING", message: `Polecenie wysłane, ale oferta nadal ma status ${a.status || "nieznany"} — sprawdź ją za chwilę.` });
      }
    });
  }

  const order = new Map(ids.map((x, i) => [x, i]));
  results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

  if (!opts.dryRun) {
    try {
      await appendDedupAudit(
        results.map((r) => ({
          timestamp: Date.now(),
          accountId: opts.accountId,
          offerId: r.offerId,
          name: r.name,
          kind: "POJEDYNCZY_PRODUKT" as DuplicateOfferKind,
          decision: "RESTORE" as const,
          reason: r.message,
          result: r.status,
          hasSnapshot: false,
        })),
      );
    } catch (err) {
      console.error("[dedup] wpis przywrócenia do dziennika nie zapisał się", err);
    }
  }
  return { dryRun: opts.dryRun, results };
}
