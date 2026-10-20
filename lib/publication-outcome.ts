/**
 * Odczyt i klasyfikacja WYNIKU polecenia publikacji Allegro — CZYSTA LOGIKA.
 *
 * Moduł nie ma sieci, nie ma AI i nie importuje niczego z `lib/allegro.ts`.
 * Dostaje surowe odpowiedzi API jako `unknown` i zwraca dane. Dzięki temu cała
 * logika, która dotąd decydowała o słowie „zakończono", da się sprawdzić czystym
 * Nodem — a to ona kłamała.
 *
 * 🔴 ZASADA NADRZĘDNA TEGO MODUŁU:
 *   Status „zamknięta" wolno zwrócić WYŁĄCZNIE po ponownym odczytaniu stanu
 *   oferty z API i potwierdzeniu, że nie jest aktywna. Odpowiedź 2xx na żądanie
 *   zamknięcia NIE JEST dowodem zamknięcia. Brak potwierdzenia = „niepotwierdzone",
 *   nigdy „zamknięte".
 *
 * Dlaczego to powstało (przyczyna źródłowa, `ANALIZA-DUPLIKATY.md` sekcja 4):
 *  1. `runOfferCommand` czytał `/tasks` TYLKO gdy zbiorczy licznik `failed > 0`,
 *     więc informacja „ta konkretna oferta została zakończona" nie istniała nigdzie
 *     — był tylko licznik. Wszystko dalej było wnioskowaniem z sumy.
 *  2. `waitForCommand` uznawał polecenie za zakończone po samym `completedAt`,
 *     nawet gdy `taskCount` nie miał ani jednego zadania. Cała paczka znikała
 *     wtedy bez sukcesu, błędu i „w toku", a podsumowanie meldowało `ok: true`.
 */

// ===================== ODCZYT STATUSU POLECENIA =====================

export interface CommandProgress {
  total: number;
  success: number;
  failed: number;
  /**
   * Czy Allegro rozpisało polecenie na zadania. **Kluczowe dla poprawności:**
   * odpowiedź z `completedAt`, ale bez ani jednego zadania, NIE jest dowodem
   * wykonania czegokolwiek — i nie wolno jej tak traktować.
   */
  hasTaskCount: boolean;
  /**
   * Czy przetwarzanie polecenia dobiegło końca W SPOSÓB ROZLICZALNY, tzn. znamy
   * liczbę zadań i wszystkie się rozstrzygnęły. Samo `completedAt` bez zadań
   * daje `false` — wolimy zgłosić „nie wiem" niż fałszywy sukces.
   */
  settled: boolean;
  /** Surowy znacznik zakończenia z API (do diagnostyki, nie do decyzji). */
  completedAt: string | null;
}

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function readCommandProgress(raw: unknown): CommandProgress {
  const data = (raw ?? {}) as { taskCount?: unknown; completedAt?: unknown };
  const tc = (data.taskCount ?? null) as {
    total?: unknown;
    success?: unknown;
    failed?: unknown;
  } | null;

  const hasTaskCount =
    tc !== null && typeof tc === "object" && toCount(tc.total) > 0;
  const total = hasTaskCount ? toCount(tc?.total) : 0;
  const success = toCount(tc?.success);
  const failed = toCount(tc?.failed);
  const completedAtRaw = data.completedAt;
  const completedAt =
    typeof completedAtRaw === "string" && completedAtRaw.trim()
      ? completedAtRaw
      : null;

  return {
    total,
    success,
    failed,
    hasTaskCount,
    // 🔴 `completedAt` NIE wystarcza. Bez rozpisanych zadań nie wiemy, czy
    // cokolwiek się wydarzyło — a „nie wiem" nigdy nie może udawać sukcesu.
    settled: hasTaskCount && success + failed >= total,
    completedAt,
  };
}

// ===================== ODCZYT ZADAŃ PER OFERTA =====================

/**
 * Status pojedynczego zadania polecenia. `PROCEEDING` obejmuje wszystkie stany
 * „jeszcze się dzieje" (`NEW`, `PROCEEDING`, `WAITING`), `UNKNOWN` — status,
 * którego nie rozumiemy. Oba znaczą „NIE potwierdzam", nigdy „gotowe".
 */
export type OfferTaskStatus = "SUCCESS" | "FAIL" | "PROCEEDING" | "UNKNOWN";

export interface OfferTaskRecord {
  offerId: string;
  status: OfferTaskStatus;
  /** Powód niepowodzenia, gdy Allegro go podało. */
  message?: string;
}

export function normalizeTaskStatus(raw: unknown): OfferTaskStatus {
  const s = String(raw ?? "").trim().toUpperCase();
  if (!s) return "UNKNOWN";
  // Kolejność ma znaczenie: „FAIL"/„ERROR" wygrywa nad wszystkim, żeby żaden
  // wariant nazwy błędu nie prześlizgnął się jako sukces.
  if (s.includes("FAIL") || s.includes("ERROR")) return "FAIL";
  if (s === "SUCCESS" || s === "SUCCEEDED" || s === "DONE" || s === "OK") {
    return "SUCCESS";
  }
  if (s === "NEW" || s === "PROCEEDING" || s === "PROCESSING" || s === "WAITING") {
    return "PROCEEDING";
  }
  return "UNKNOWN";
}

function taskMessage(task: {
  message?: unknown;
  errors?: Array<{ message?: unknown; userMessage?: unknown; code?: unknown }>;
}): string | undefined {
  const fromErrors = Array.isArray(task?.errors)
    ? task.errors
        .map((e) => String(e?.userMessage ?? e?.message ?? e?.code ?? "").trim())
        .filter(Boolean)
        .join("; ")
    : "";
  const text = fromErrors || String(task?.message ?? "").trim();
  return text || undefined;
}

/** Czyta jedną stronę odpowiedzi `GET /sale/{resource}/{commandId}/tasks`. */
export function readCommandTasks(raw: unknown): OfferTaskRecord[] {
  const data = (raw ?? {}) as { tasks?: unknown };
  if (!Array.isArray(data.tasks)) return [];
  const out: OfferTaskRecord[] = [];
  for (const entry of data.tasks) {
    const task = (entry ?? {}) as {
      offer?: { id?: unknown };
      status?: unknown;
      message?: unknown;
      errors?: Array<{ message?: unknown; userMessage?: unknown; code?: unknown }>;
    };
    const offerId = String(task?.offer?.id ?? "").trim();
    if (!offerId) continue;
    out.push({
      offerId,
      status: normalizeTaskStatus(task.status),
      message: taskMessage(task),
    });
  }
  return out;
}

/** Ile zadań jest łącznie (do stronicowania). `null` = API nie podało. */
export function readTasksTotalCount(raw: unknown): number | null {
  const value = (raw as { totalCount?: unknown } | null)?.totalCount;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

// ===================== STAN PUBLIKACJI OFERTY =====================

/**
 * Statusy publikacji, w których oferta JEST widoczna i sprzedaje się na Allegro.
 * `ACTIVATING` wchodzi tu celowo — oferta właśnie wchodzi do sprzedaży.
 */
const LIVE_PUBLICATION_STATUSES = new Set(["ACTIVE", "ACTIVATING"]);

export function isPublishedStatus(status: string | null | undefined): boolean {
  return LIVE_PUBLICATION_STATUSES.has(String(status ?? "").trim().toUpperCase());
}

/** Wynik odczytu kontrolnego oferty PO wysłaniu polecenia. */
export interface CloseVerification {
  /** `true` = potwierdzono brak aktywności, `false` = wciąż wystawiona, `null` = nie wiadomo. */
  ended: boolean | null;
  /** Odczytany `publication.status` (do komunikatu). */
  status?: string;
  /** Powód, dla którego odczyt się nie udał. */
  error?: string;
}

// ===================== KLASYFIKACJA KOŃCOWA =====================

/**
 * Jawny model stanu oferty w tej operacji. Zastępuje binarne
 * „zamknięte / niezamknięte", które nie miało jak wyrazić najważniejszego
 * przypadku: „Allegro zgłosiło sukces, a oferta nadal jest aktywna".
 */
export type OfferCloseState =
  /** Wykryto duplikat, nic nie zrobiono (tryb próbny). */
  | "DETECTED"
  /** Nie potwierdzono przesłanki duplikatu — do ręcznej decyzji. */
  | "SKIPPED_UNCERTAIN"
  /** Oferty nie wolno zamknąć (aukcja, nieaktywna, lista wyjątków, zestaw). */
  | "SKIPPED_BLOCKED"
  /** Żądanie wysłane, Allegro jeszcze go nie zastosowało. */
  | "CLOSE_REQUESTED"
  /** Odczyt kontrolny POTWIERDZA, że oferta nie jest aktywna. */
  | "CLOSE_CONFIRMED"
  /** Allegro odrzuciło zamknięcie tej oferty. */
  | "CLOSE_FAILED"
  /** Zlecono, ale stanu oferty NIE DA SIĘ ODCZYTAĆ — brak rozstrzygnięcia. */
  | "VERIFICATION_PENDING"
  /** Allegro zgłosiło sukces, a odczyt kontrolny pokazuje ofertę aktywną. */
  | "INCONSISTENT";

/** Stany, w których wolno powiedzieć użytkownikowi „zamknięte". Jest DOKŁADNIE jeden. */
export const CONFIRMED_CLOSE_STATES: readonly OfferCloseState[] = ["CLOSE_CONFIRMED"];

/** Stany wymagające ponownego sprawdzenia stanu oferty (sam ODCZYT, bez zapisu). */
export const NEEDS_REVERIFICATION_STATES: readonly OfferCloseState[] = [
  "CLOSE_REQUESTED",
  "VERIFICATION_PENDING",
  "INCONSISTENT",
];

export function isConfirmedClose(state: OfferCloseState): boolean {
  return CONFIRMED_CLOSE_STATES.includes(state);
}

export function needsReverification(state: OfferCloseState): boolean {
  return NEEDS_REVERIFICATION_STATES.includes(state);
}

export interface ClassifyCloseInput {
  /** Wynik zadania polecenia dla TEJ oferty. `null` = Allegro nic o niej nie powiedziało. */
  task: OfferTaskStatus | null;
  /** Komunikat błędu z zadania albo z odpowiedzi na polecenie. */
  taskMessage?: string;
  /** Odczyt kontrolny stanu oferty PO poleceniu. */
  verification: CloseVerification;
}

export interface ClassifiedClose {
  state: OfferCloseState;
  message: string;
}

/**
 * Składa wynik zadania Allegro i odczyt kontrolny w JEDEN, jawny stan.
 *
 * Tablica decyzyjna (wiersz = co powiedziało Allegro o zadaniu,
 * kolumna = co pokazał odczyt kontrolny oferty):
 *
 * | zadanie \ odczyt | nieaktywna        | wciąż aktywna     | nie udało się odczytać |
 * |------------------|-------------------|-------------------|------------------------|
 * | FAIL             | CLOSE_FAILED      | CLOSE_FAILED      | CLOSE_FAILED           |
 * | SUCCESS          | CLOSE_CONFIRMED   | **INCONSISTENT**  | VERIFICATION_PENDING   |
 * | PROCEEDING       | CLOSE_CONFIRMED   | CLOSE_REQUESTED   | VERIFICATION_PENDING   |
 * | UNKNOWN / brak   | CLOSE_CONFIRMED   | CLOSE_REQUESTED   | VERIFICATION_PENDING   |
 *
 * Dwie rzeczy, które ta tablica załatwia, a których stary kod nie umiał:
 *  - „SUCCESS + oferta aktywna" ma WŁASNY stan (`INCONSISTENT`), zamiast chować
 *    się pod tym samym „w toku" co polecenie, które się jeszcze przetwarza;
 *  - `CLOSE_CONFIRMED` wymaga ODCZYTU, nie deklaracji Allegro — dlatego
 *    „FAIL + oferta nieaktywna" to nadal błąd (oferta była zakończona wcześniej,
 *    nie przez nas), a „PROCEEDING + oferta nieaktywna" to już potwierdzenie.
 */
export function classifyCloseOutcome(input: ClassifyCloseInput): ClassifiedClose {
  const { task, verification } = input;
  const reason = input.taskMessage?.trim();
  const seen = verification.status
    ? `status ${verification.status.toUpperCase()}`
    : "status nieznany";

  if (task === "FAIL") {
    return {
      state: "CLOSE_FAILED",
      message:
        `Allegro ODRZUCIŁO zakończenie tej oferty${reason ? `: ${reason}` : "."} ` +
        `Odczyt kontrolny: ${seen}.`,
    };
  }

  if (verification.ended === null) {
    return {
      state: "VERIFICATION_PENDING",
      message:
        "Polecenie zakończenia zostało wysłane, ale NIE UDAŁO SIĘ odczytać stanu oferty" +
        `${verification.error ? `: ${verification.error}` : ""}. ` +
        "Zakończenia NIE potwierdzam — sprawdź ofertę ponownie.",
    };
  }

  if (verification.ended === true) {
    return {
      state: "CLOSE_CONFIRMED",
      message: `Oferta zakończona — POTWIERDZONE odczytem z Allegro (${seen}). Można ją przywrócić.`,
    };
  }

  if (task === "SUCCESS") {
    return {
      state: "INCONSISTENT",
      message:
        "🔴 ROZBIEŻNOŚĆ: Allegro zgłosiło zakończenie tej oferty jako udane, " +
        `ale odczyt kontrolny pokazuje ją jako WCIĄŻ AKTYWNĄ (${seen}). ` +
        "Nie uznaję tego za zamknięcie — sprawdź ofertę w Allegro.",
    };
  }

  return {
    state: "CLOSE_REQUESTED",
    message:
      `Polecenie zakończenia zostało wysłane i jest w trakcie przetwarzania, ` +
      `a oferta ma nadal ${seen}. Zakończenia NIE potwierdzam — sprawdź stan ponownie za chwilę.`,
  };
}

/**
 * Klasyfikuje ofertę na podstawie SAMEGO odczytu stanu — bez wysyłania czegokolwiek.
 * Używane przez ponowną weryfikację ofert niepotwierdzonych: domknięcie statusu
 * nie może wymagać ponownego ZAPISU, bo drugi zapis to drugie ryzyko.
 */
export function classifyReverification(
  verification: CloseVerification,
  previous: OfferCloseState,
): ClassifiedClose {
  if (verification.ended === true) {
    return {
      state: "CLOSE_CONFIRMED",
      message: `Oferta zakończona — POTWIERDZONE ponownym odczytem (status ${
        verification.status?.toUpperCase() ?? "nieznany"
      }).`,
    };
  }
  if (verification.ended === null) {
    return {
      state: "VERIFICATION_PENDING",
      message:
        "Nadal nie udało się odczytać stanu oferty" +
        `${verification.error ? `: ${verification.error}` : ""}. Spróbuj jeszcze raz później.`,
    };
  }
  // Oferta wciąż aktywna. Gdy polecenie zgłoszono kiedyś jako udane, to jest
  // rozbieżność — i pozostaje nią po ponownym sprawdzeniu.
  const wasReportedDone = previous === "INCONSISTENT";
  return wasReportedDone
    ? {
        state: "INCONSISTENT",
        message:
          "🔴 ROZBIEŻNOŚĆ UTRZYMUJE SIĘ: Allegro zgłosiło zakończenie, a oferta nadal " +
          `jest aktywna (status ${verification.status?.toUpperCase() ?? "nieznany"}). ` +
          "Zakończ ją ręcznie w Allegro albo powtórz operację.",
      }
    : {
        state: "CLOSE_REQUESTED",
        message:
          `Oferta nadal jest aktywna (status ${
            verification.status?.toUpperCase() ?? "nieznany"
          }). Polecenie zostało wysłane, ale skutku nie widać — powtórz operację albo ` +
          "sprawdź ofertę w Allegro.",
      };
}

// ===================== PODSUMOWANIE OPERACJI =====================

export interface CloseStateCounts {
  detected: number;
  confirmed: number;
  requested: number;
  verificationPending: number;
  inconsistent: number;
  failed: number;
  skippedBlocked: number;
  skippedUncertain: number;
}

export function countCloseStates(states: OfferCloseState[]): CloseStateCounts {
  const counts: CloseStateCounts = {
    detected: 0,
    confirmed: 0,
    requested: 0,
    verificationPending: 0,
    inconsistent: 0,
    failed: 0,
    skippedBlocked: 0,
    skippedUncertain: 0,
  };
  for (const state of states) {
    switch (state) {
      case "DETECTED":
        counts.detected++;
        break;
      case "CLOSE_CONFIRMED":
        counts.confirmed++;
        break;
      case "CLOSE_REQUESTED":
        counts.requested++;
        break;
      case "VERIFICATION_PENDING":
        counts.verificationPending++;
        break;
      case "INCONSISTENT":
        counts.inconsistent++;
        break;
      case "CLOSE_FAILED":
        counts.failed++;
        break;
      case "SKIPPED_BLOCKED":
        counts.skippedBlocked++;
        break;
      case "SKIPPED_UNCERTAIN":
        counts.skippedUncertain++;
        break;
    }
  }
  return counts;
}

/**
 * Zdanie podsumowujące. **Liczba „zakończono" bierze WYŁĄCZNIE `CLOSE_CONFIRMED`** —
 * stany niepotwierdzone są wypisywane osobno i nigdy się z nią nie sumują.
 */
export function describeCloseCounts(counts: CloseStateCounts, dryRun: boolean): string {
  const parts: string[] = [];
  if (dryRun) {
    parts.push(`Tryb próbny: ${counts.detected} do zakończenia`);
  } else if (counts.confirmed > 0) {
    parts.push(`Zakończono i potwierdzono ${counts.confirmed}`);
  }
  if (counts.inconsistent > 0) parts.push(`ROZBIEŻNOŚCI ${counts.inconsistent}`);
  if (counts.requested > 0) parts.push(`wysłano bez potwierdzenia ${counts.requested}`);
  if (counts.verificationPending > 0) {
    parts.push(`do ponownego sprawdzenia ${counts.verificationPending}`);
  }
  if (counts.skippedBlocked > 0) parts.push(`zablokowane ${counts.skippedBlocked}`);
  if (counts.skippedUncertain > 0) parts.push(`niepewne ${counts.skippedUncertain}`);
  if (counts.failed > 0) parts.push(`błędy ${counts.failed}`);
  return parts.length > 0 ? `${parts.join(", ")}.` : "Nic nie zostało zmienione.";
}

// ===================== WYNIK PER OFERTA (zakładka 03) =====================

/** Wynik jednej oferty w raporcie „Wyłączania ofert” (zgodny z `PublicationOfferResult`). */
export interface OfferCommandResult {
  offerId: string;
  status: "ok" | "error" | "pending";
  message?: string;
}

/**
 * Składa wynik PER OFERTA z zadań polecenia (pakiet P3b: eksport raportu
 * i „Ponów nieudane” w zakładce 03).
 *
 * „ok” wyłącznie przy zadaniu SUCCESS; FAIL = błąd; cała reszta (brak zadania,
 * zadanie w toku, 5xx na PUT) = „bez potwierdzenia” — nigdy sukces. Komunikat
 * bierzemy z zadania, a gdy go nie ma — z błędu przypisanego do tej oferty.
 */
export function offerResultsFromTasks(
  ids: readonly string[],
  tasks: ReadonlyMap<string, OfferTaskRecord>,
  errors: ReadonlyArray<{ offerId: string; message: string }>,
): OfferCommandResult[] {
  const messages = new Map<string, string>();
  for (const e of errors) {
    if (e.offerId && !messages.has(e.offerId)) messages.set(e.offerId, e.message);
  }
  return ids.map((offerId) => {
    const task = tasks.get(offerId);
    if (task?.status === "SUCCESS") return { offerId, status: "ok" };
    if (task?.status === "FAIL") {
      return {
        offerId,
        status: "error",
        message: task.message || messages.get(offerId) || "Allegro odrzuciło operację dla tej oferty.",
      };
    }
    return {
      offerId,
      status: "pending",
      message: messages.get(offerId) ?? "Allegro nie potwierdziło wyniku — sprawdź ofertę za chwilę.",
    };
  });
}
