import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  getOffer,
  patchOfferName,
  waitForOperation,
} from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
import { writeJsonMany } from "@/lib/storage";
import { isValidForSave, normalizeTitle } from "@/lib/title";
import type {
  AllegroSaveRequestBody,
  AllegroSaveResponseBody,
  AllegroSaveResultItem,
  ApiErrorBody,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Górny limit ofert na JEDNO żądanie. Jedna oferta to odczyt tytułu, PATCH,
 * polling operacji (do ~8 s) i odczyt potwierdzający, więc długa lista nie
 * zmieści się w `maxDuration`. Klient dzieli zapis na paczki — ten limit
 * jest zabezpieczeniem serwera, nie mechanizmem roboczym.
 */
const MAX_ITEMS_PER_REQUEST = 25;

/**
 * Budżet czasu na całe żądanie, z zapasem pod `maxDuration = 120`.
 * Po jego wyczerpaniu NIE zaczynamy kolejnej oferty i raportujemy pozostałe
 * jako niepodjęte. Bez tego żądanie ginęło w timeoucie, a klient nie dowiadywał
 * się, które tytuły zdążyły się zapisać — czyli cichy zapis częściowy.
 */
const TIME_BUDGET_MS = 95_000;

/** Ile ofert z jednej paczki zapisujemy naraz. */
const SAVE_CONCURRENCY = 5;

/** Jak długo trzymamy kopię starego tytułu (do ręcznego ratunku). */
const TITLE_BACKUP_TTL_S = 180 * 24 * 60 * 60;

// Kody błędów Allegro, przy których nie ma sensu kontynuować zapisu reszty.
const FATAL_CODES = new Set([
  "not_connected",
  "no_account",
  "not_configured",
  "env_mismatch",
  "refresh_failed",
  // Sesji konta nie udało się teraz odświeżyć (limit czasu / trwa inne odświeżenie) —
  // kolejne oferty trafiłyby w to samo, każda po kilkunastu sekundach czekania.
  "refresh_timeout",
  "refresh_busy",
]);

/** Allegro potrafi zwinąć podwójne spacje — porównujemy tytuły po normalizacji (także zapisu polskich liter). */
const comparable = (s: string) => normalizeTitle(s).replace(/\s+/g, " ").trim();
const sameTitle = (a: string, b: string) => comparable(a) === comparable(b);

/**
 * POST /api/allegro/save
 * Zapisuje nowe tytuły wybranych ofert (PATCH name) i monitoruje status
 * asynchronicznej operacji. Wymaga wcześniejszego potwierdzenia w UI.
 *
 * ZABEZPIECZENIA (plan napraw P1.7, audyt A8):
 *  1. `dryRun` DOMYŚLNY — zapis wyłącznie na jawne `dryRun: false`; tryb
 *     próbny sprawdza reguły i czyta bieżący tytuł, nic nie wysyła,
 *  2. przed PATCH-em kopia starego tytułu (`title-backup.{konto}.{oferta}`,
 *     180 dni) — do ręcznego ratunku,
 *  3. po zapisie ODCZYT tytułu i porównanie — inaczej „niepotwierdzone",
 *  4. 429 i 5xx przy sprawdzaniu statusu operacji nie są już „błędem"
 *     (tytuł mógł się zapisać, a ponowienie zapisałoby go drugi raz).
 */
export async function POST(req: NextRequest) {
  let body: AllegroSaveRequestBody;
  try {
    body = (await req.json()) as AllegroSaveRequestBody;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak ofert do zapisania." },
      { status: 400 },
    );
  }

  if (items.length > MAX_ITEMS_PER_REQUEST) {
    // Odmawiamy CAŁEGO żądania, zamiast po cichu obciąć listę: obcięcie
    // wyglądałoby dla użytkownika jak udany zapis wszystkich tytułów.
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Zbyt wiele ofert w jednym żądaniu (${items.length}). Maksimum to ${MAX_ITEMS_PER_REQUEST} — podziel zapis na mniejsze paczki.`,
        code: "too_many_items",
      },
      { status: 400 },
    );
  }

  const dryRun = body?.dryRun !== false;
  const startedAt = Date.now();
  let fatal: { message: string; code: string; status: number } | null = null;

  // Konto, na które idzie zapis (i klucz kopii starego tytułu) — ustalone RAZ na całe żądanie:
  // to, które było w oknie zapisu, a bez niego aktywne teraz. Aktywne konto jest wspólne dla
  // zespołu, więc jego zmiana w trakcie nie może przekierować reszty zapisu (audyt 10.12, D2).
  let accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
  if (!accountId) {
    try {
      accountId = (await getConnectionStatus()).activeId ?? "";
    } catch {
      // Brak konta i tak wyjdzie przy pierwszym zapytaniu (`not_connected`).
    }
  }
  const account = accountId || undefined;

  /*
   * Oferty zapisujemy RÓWNOLEGLE (SAVE_CONCURRENCY naraz). Wcześniej szły jedna
   * po drugiej, a każda to PATCH + czekanie na operację Allegro (do ~8 s) —
   * paczka 10 tytułów trwała do 80 s. Odświeżanie tokenu jest pod blokadą per
   * konto z ponownym sprawdzeniem (`refreshActiveTokens`), więc równoległe
   * żądania go nie psują. Raport wraca w kolejności z żądania.
   */
  const results = await runWithConcurrency(
    items,
    SAVE_CONCURRENCY,
    async (item): Promise<AllegroSaveResultItem> => {
      const offerId = String(item.offerId ?? "").trim();
      const title = normalizeTitle(String(item.title ?? "")).trim();

      // Budżet czasu: lepiej zwrócić uczciwy raport częściowy niż dać żądaniu
      // zginąć w timeoucie, po którym nie wiadomo, co się zapisało.
      if (fatal || Date.now() - startedAt > TIME_BUDGET_MS) {
        return {
          offerId,
          status: "error",
          message: fatal
            ? "Nie podjęto próby zapisu (wcześniejszy błąd połączenia z Allegro) — ponów zapis dla tych ofert."
            : "Nie podjęto próby zapisu (limit czasu żądania) — ponów zapis dla tych ofert.",
        };
      }
      if (!/^\d+$/.test(offerId)) {
        return {
          offerId,
          status: "error",
          message: "Nieprawidłowe ID oferty (oczekiwano liczby).",
        };
      }
      if (!isValidForSave(title)) {
        return {
          offerId,
          status: "error",
          message: "Tytuł nie spełnia reguł (12–75 znaków, min. 3 słowa).",
        };
      }

      try {
        // Odczyt PRZED zapisem: tryb próbny pokazuje bieżący tytuł, zapis
        // zachowuje go w kopii (bez kopii zmiany tytułu nie da się cofnąć).
        const before = await getOffer(offerId, account);
        if (dryRun) {
          return {
            offerId,
            status: "dry-run",
            currentTitle: before.name,
            message: sameTitle(before.name, title)
              ? "Tryb próbny — tytuł w Allegro jest już taki sam."
              : `Tryb próbny — zmieniłoby „${before.name}" na „${title}".`,
          };
        }
        if (before.name) {
          try {
            await writeJsonMany(
              [
                {
                  key: `title-backup.${accountId}.${offerId}`,
                  value: { offerId, accountId, title: before.name, timestamp: Date.now() },
                },
              ],
              TITLE_BACKUP_TTL_S,
            );
          } catch (err) {
            // Kopia jest zabezpieczeniem, nie warunkiem zapisu (jak kopia stanów).
            console.warn("[save] nie udało się zapisać kopii tytułu", {
              offerId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        const patch = await patchOfferName(offerId, title, account);
        let opNote: string | undefined;
        let opFailed: string | undefined;
        if (!patch.immediate && patch.operationId) {
          const op = await waitForOperation(offerId, patch.operationId, {
            tries: 6,
            intervalMs: 1200,
            accountId: account,
          });
          // „FAILED" ze statusu operacji NIE kończy sprawy przed odczytem: o wyniku
          // decyduje tytuł w Allegro (audyt 10.11, M1 — status bywał fałszywie zły).
          if (op.status === "FAILED") opFailed = op.message || "Operacja edycji nie powiodła się.";
          else if (op.status !== "SUCCESS") opNote = op.message;
        }

        // 🔴 Odczyt potwierdzający (zasada domu nr 1): o „zapisano" decyduje
        // tytuł w Allegro, nie kod odpowiedzi ani status operacji.
        let after: string | null = null;
        try {
          after = (await getOffer(offerId, account)).name;
        } catch {
          after = null;
        }
        if (after !== null && sameTitle(after, title)) {
          return { offerId, status: "saved", operationId: patch.operationId ?? undefined };
        }
        if (opFailed) {
          return {
            offerId,
            status: "error",
            operationId: patch.operationId ?? undefined,
            currentTitle: after ?? undefined,
            message:
              after === null
                ? `${opFailed} Nie udało się też odczytać tytułu po zapisie — sprawdź ofertę, zanim ponowisz.`
                : opFailed,
          };
        }
        if (!patch.immediate && after !== null && sameTitle(after, before.name)) {
          // Operacja jeszcze się nie zakończyła — stary tytuł to oczekiwany stan pośredni.
          return {
            offerId,
            status: "pending",
            operationId: patch.operationId ?? undefined,
            message: `Zmiana w toku — sprawdź ofertę za chwilę.${opNote ? ` ${opNote}` : ""}`,
          };
        }
        console.warn("[save] tytuł po zapisie niepotwierdzony", { offerId, after });
        return {
          offerId,
          status: "unconfirmed",
          operationId: patch.operationId ?? undefined,
          currentTitle: after ?? undefined,
          message:
            after === null
              ? "Allegro przyjęło zmianę, ale nie udało się odczytać tytułu po zapisie — sprawdź ofertę, zanim ponowisz."
              : `Allegro przyjęło zmianę, ale w ofercie jest „${after}" — sprawdź ofertę, zanim ponowisz.`,
        };
      } catch (err) {
        // Wyjątek spoza Allegro (zerwane połączenie, limit czasu próby) to BRAK ODPOWIEDZI,
        // nie odmowa — mówimy to wprost zamiast surowego komunikatu sieci.
        const message =
          err instanceof AllegroError
            ? err.message
            : `Brak odpowiedzi Allegro (${err instanceof Error ? err.message : String(err)}) — nie wiadomo, czy tytuł się zapisał. Sprawdź ofertę albo ponów zapis (ponowny zapis tego samego tytułu jest bezpieczny).`;
        if (err instanceof AllegroError && FATAL_CODES.has(err.code)) {
          // Problem z połączeniem/konfiguracją — nie zaczynamy kolejnych ofert.
          fatal = fatal ?? { message, code: err.code, status: err.status };
        }
        return { offerId, status: "error", message };
      }
    },
  );

  if (fatal) {
    const f = fatal as { message: string; code: string; status: number };
    // 🔴 Razem z błędem oddajemy wyniki ofert, które zdążyły się rozstrzygnąć: zapis idzie
    // równolegle, więc część tytułów mogła już wejść do Allegro. Bez `results` klient
    // oznaczał całą paczkę jako błąd — także oferty faktycznie zapisane (audyt 10.11, M2).
    return NextResponse.json<ApiErrorBody & AllegroSaveResponseBody>(
      { error: f.message, code: f.code, results },
      { status: f.status },
    );
  }

  const response: AllegroSaveResponseBody = { results };
  return NextResponse.json(response);
}
