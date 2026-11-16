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
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { tryLock } from "@/lib/storage";
import { DEFAULT_DEDUP_CONFIG, detectSetSignals, normalizeEan } from "@/lib/dedup-detect";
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
  /** `null` = oferta przechodzi; inaczej stan pominięcia + powód. */
  blocked: { state: OfferCloseState; reason: string } | null;
  /** Surowa oferta — do zrzutu przed zmianą. */
  raw?: unknown;
  /** Błąd pobrania (oferta w ogóle nie została oceniona). */
  fetchError?: string;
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
 *  5. **przesłanka duplikatu** — oferta bez poprawnego EAN-u albo z EAN-em innym
 *     niż grupa wskazana przez przeglądarkę NIE JEST potwierdzonym duplikatem.
 *     Wcześniej trasa zamykała takie oferty bez mrugnięcia;
 *  6. zestaw — wymaga jawnej zgody.
 */
async function reviewOffer(opts: {
  accountId: string;
  offerId: string;
  allowSetRemoval: boolean;
  allowlistOfferIds: Set<string>;
  allowlistEans: Set<string>;
  /** Klucz GTIN grupy, do której przeglądarka przypisała tę ofertę. */
  expectedEan?: string;
  /** Własne słowa zestawu z ustawień wykrywania (te same, które widział raport). */
  extraSetWords?: string[];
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
  // Te same słowa zestawu co w raporcie w przeglądarce — wcześniej serwer znał
  // tylko słownik domyślny, więc oferta uznana w UI za zestaw mogła przejść.
  const setSignals = detectSetSignals(
    input,
    opts.extraSetWords && opts.extraSetWords.length > 0
      ? {
          ...DEFAULT_DEDUP_CONFIG.set,
          setWords: [...DEFAULT_DEDUP_CONFIG.set.setWords, ...opts.extraSetWords],
        }
      : DEFAULT_DEDUP_CONFIG.set,
  );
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
      },
    };
  }
  if (!isPublishedStatus(statusBefore)) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason: `Oferta NIE JEST aktywna (status ${statusBefore}) — nie ma czego kończyć. Pomijam, żeby nie zgłosić cudzej roboty jako swojej.`,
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
      },
    };
  }

  // --- 5. Przesłanka duplikatu ----------------------------------------------
  if (!normalized.valid || !normalized.key) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_UNCERTAIN",
        reason: `Nie potwierdzam, że to duplikat: ${normalized.reason ?? "oferta nie ma poprawnego EAN-u"}. Grupowanie duplikatów opiera się WYŁĄCZNIE na EAN-ie.`,
      },
    };
  }
  if (opts.expectedEan && opts.expectedEan !== normalized.key) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_UNCERTAIN",
        reason: `EAN oferty (${normalized.ean}) NIE ZGADZA SIĘ z grupą wskazaną w raporcie. Raport jest nieaktualny albo oferta zmieniła kod — przeskanuj ponownie.`,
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
      },
    };
  }

  // --- 6. Zestaw -------------------------------------------------------------
  if (kind === "ZESTAW" && !opts.allowSetRemoval) {
    return {
      ...withData,
      blocked: {
        state: "SKIPPED_BLOCKED",
        reason:
          "Oferta rozpoznana jako ZESTAW/komplet — wygaszenie wymaga osobnego potwierdzenia. " +
          `Sygnały: ${setSignals.map((s) => s.label).join("; ")}.`,
      },
    };
  }

  return { ...withData, blocked: null };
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
  allowSetRemoval: boolean;
  /** Mapa `offerId → kanoniczny klucz GTIN grupy` z raportu w przeglądarce. */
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
  /** Własne słowa zestawu z ustawień wykrywania w przeglądarce. */
  extraSetWords?: string[];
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
    new Set(opts.offerIds.map((s) => String(s).trim()).filter((s) => /^\d+$/.test(s))),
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
    if (whole.length > 0 && !opts.acknowledgeWholeGroup) {
      throw new AllegroError(
        `Wstrzymano: zaznaczono WSZYSTKIE aktywne oferty ${whole.length} ${whole.length === 1 ? "EAN-u" : "EAN-ów"} ` +
          `(${whole.slice(0, 5).join(", ")}${whole.length > 5 ? "…" : ""}). Po zakończeniu ten produkt zniknie ze sprzedaży — ` +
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
          allowSetRemoval: opts.allowSetRemoval,
          allowlistOfferIds,
          allowlistEans,
          expectedEan: opts.expectedEans?.[offerId],
          extraSetWords: opts.extraSetWords,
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
  ) => {
    results.push({
      offerId: r.offerId,
      name: r.name,
      status: state,
      message,
      kind: r.kind,
      setSignals: r.setSignals,
      statusBefore: r.statusBefore,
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
      record(r, r.blocked.state, r.blocked.reason);
      continue;
    }
    approved.push(r);
  }

  /*
   * 🔴 CZY PO END ZOSTAJE AKTYWNA OFERTA EAN-u? (audyt 10.11, H7)
   * Raport w przeglądarce bywa stary: ofertę, która miała „zostać", mógł w międzyczasie zakończyć
   * ktoś inny (albo druga karta). Dla każdej grupy, z której coś kończymy i w której WEDŁUG RAPORTU
   * coś zostaje, czytamy z Allegro stan ofert zostających, aż trafimy na aktywną. Żadna nieaktywna
   * = zakończenie zdjęłoby produkt ze sprzedaży → oferty tej grupy NIE trafiają do polecenia.
   * Grupy zaznaczone w całości obsługuje wyżej świadoma zgoda (`acknowledgeWholeGroup`).
   */
  if (opts.groupMembers && approved.length > 0) {
    const leaving = new Set(approved.map((r) => r.offerId));
    const groups = Object.entries(opts.groupMembers)
      .map(([ean, members]) => {
        const all = Array.isArray(members) ? members.map(String) : [];
        return {
          ean,
          ending: all.filter((id) => leaving.has(id)),
          survivors: all.filter((id) => !leaving.has(id)),
        };
      })
      .filter((g) => g.ending.length > 0 && g.survivors.length > 0);
    const verdicts = await runWithConcurrency(groups, DEDUP_FETCH_CONCURRENCY, async (g) => {
      let unreadable = 0;
      for (const id of g.survivors) {
        // Po wyczerpaniu budżetu oceny nie pytamy dalej — brak odpowiedzi to „nie wiem", nie „zostaje".
        if (Date.now() > reviewDeadline) {
          unreadable++;
          continue;
        }
        const check = await readPublicationStatus(opts.accountId, id);
        if (check.ended === false) return "active" as const;
        if (check.ended === null) unreadable++;
      }
      return unreadable > 0 ? ("unknown" as const) : ("none" as const);
    });
    const held = new Map<string, { state: OfferCloseState; reason: string }>();
    groups.forEach((g, i) => {
      if (verdicts[i] === "active") return;
      const verdict =
        verdicts[i] === "none"
          ? {
              state: "SKIPPED_BLOCKED" as OfferCloseState,
              reason:
                `Wstrzymano: żadna z pozostałych ofert EAN-u ${g.ean} nie jest już aktywna — ktoś zakończył je po Twoim skanie. ` +
                "Zakończenie tej oferty zdjęłoby produkt ze sprzedaży. Nic nie wysłano; zeskanuj oferty ponownie.",
            }
          : {
              state: "SKIPPED_UNCERTAIN" as OfferCloseState,
              reason:
                `Nie udało się potwierdzić, że zostaje aktywna oferta EAN-u ${g.ean} (odczyt z Allegro nie powiódł się). ` +
                "Nic nie wysłano dla tej oferty — ponów za chwilę.",
            };
      for (const id of g.ending) if (!held.has(id)) held.set(id, verdict);
    });
    if (held.size > 0) {
      const kept: Reviewed[] = [];
      for (const r of approved) {
        const verdict = held.get(r.offerId);
        if (verdict) record(r, verdict.state, verdict.reason);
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
        "TRYB PRÓBNY — nic nie zostało wysłane. Po zatwierdzeniu oferta zostanie ZAKOŃCZONA (END). " +
          "Zakończenie jest odwracalne: ofertę można przywrócić (ACTIVATE).",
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
      : " ⚠️ Nie udało się zapisać kopii oferty przed zmianą.";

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

    record(r, state, `${message}${snapshotNote}`, Boolean(snapshotOk.get(r.offerId)));
  }

  await appendDedupAudit(audit);
  const summary = summarize(results, false);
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
    .filter((i) => /^\d+$/.test(String(i.offerId).trim()));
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
    new Set(opts.offerIds.map((x) => String(x).trim()).filter((x) => /^\d+$/.test(x))),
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

  const before = await runWithConcurrency(ids, DEDUP_FETCH_CONCURRENCY, read);
  const results: DedupRestoreItemResult[] = [];
  const toActivate: string[] = [];
  ids.forEach((offerId, i) => {
    const b = before[i];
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
    try {
      await changeOffersPublicationDetailed(opts.accountId, toActivate, "ACTIVATE");
    } catch (err) {
      console.error("[dedup] polecenie ACTIVATE przerwane błędem — stan ustalam odczytem", err);
    }
    // Odczyt potwierdzający z jedną powtórką po 2 s (polecenia są asynchroniczne).
    let after = await runWithConcurrency(toActivate, DEDUP_FETCH_CONCURRENCY, read);
    if (after.some((a) => !("error" in a) && !isPublishedStatus(a.status))) {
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
