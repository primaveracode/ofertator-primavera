import { NextRequest, NextResponse } from "next/server";

import { AllegroError, getConnectionStatus, getOfferImages } from "@/lib/allegro";
import { analysisExclusionFor } from "@/lib/analysis-exclusions";
import { AnthropicError } from "@/lib/anthropic";
import { isAllowedVisionModel } from "@/config/models";
import {
  analyzeOfferImages,
  DEFAULT_ANALYSIS_SETTINGS,
} from "@/lib/image-analysis";
import type {
  AnalyzeImagesRequest,
  AnalyzeImagesResponse,
  ApiErrorBody,
  OfferAnalysisResult,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert wolno przetworzyć w jednym żądaniu (UI woła po jednej — progres). */
const MAX_OFFERS_PER_REQUEST = 5;

/**
 * Budżet czasu pod `maxDuration = 300`.
 *
 * 🔴 Trasa nie miała go dotąd w ogóle, mimo że na jedną ofertę przypada nawet
 * kilkanaście wywołań modelu. Po ubiciu funkcji przez platformę klient widzi
 * błąd sieci, TOKENY ZA WYKONANE JUŻ WYWOŁANIA SĄ ZAPŁACONE, a jeśli scalenie
 * cache nie zdążyło — bezpowrotnie stracone. Przy następnym podejściu płacimy
 * za te same zdjęcia po raz drugi.
 */
const TIME_BUDGET_MS = 250_000;
/**
 * Po tym czasie od startu żądania nie zaczynamy oceny kolejnych zdjęć oferty. Wywołanie modelu
 * w toku może trwać do ok. 90 s (limit jednej próby), więc 200 s zostawia zapas pod 300 s trasy.
 */
const IMAGE_DEADLINE_MS = 200_000;

/**
 * POST /api/cleanup/analyze
 * Pobiera zdjęcia wskazanych ofert i klasyfikuje je modelem wizualnym.
 * Body: { accountId?, offerIds: string[], settings }.
 */
export async function POST(req: NextRequest) {
  let body: AnalyzeImagesRequest;
  try {
    body = (await req.json()) as AnalyzeImagesRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerIds = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((s) => String(s).trim())
        .filter((s) => /^\d+$/.test(s)),
    ),
  );

  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert do analizy." },
      { status: 400 },
    );
  }

  /*
   * 🔴 ODMOWA CAŁEGO ŻĄDANIA, NIE CICHE OBCIĘCIE.
   * Wcześniej stało tu `.slice(0, MAX_OFFERS_PER_REQUEST)`, więc żądanie
   * z 20 ofertami dostawało HTTP 200 i wynik dla pięciu. Obcięcie wygląda
   * jak udana analiza wszystkiego — to ta sama pułapka, którą zamknięto
   * w `/api/allegro/publication`, `/api/allegro/copy` i `/api/blocks/apply`.
   */
  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu: ${offerIds.length}. Limit to ${MAX_OFFERS_PER_REQUEST}.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  // Model spoza białej listy = odmowa (wcześniej po cichu zamieniany na domyślny,
  // więc raport mógł pochodzić z innego modelu, niż wybrano).
  const requestedModel = String(body?.settings?.model ?? "").trim();
  if (requestedModel && !isAllowedVisionModel(requestedModel)) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Model „${requestedModel}” nie jest dozwolony do analizy zdjęć.`, code: "model_not_allowed" },
      { status: 400 },
    );
  }

  const settings = {
    ...DEFAULT_ANALYSIS_SETTINGS,
    ...(body?.settings ?? {}),
    criteria: {
      ...DEFAULT_ANALYSIS_SETTINGS.criteria,
      ...(body?.settings?.criteria ?? {}),
    },
    // Tylko dwie znane wartości. Pełny (kilkanaście razy droższy) ruleset wyłącznie na jawne
    // `"full"`; brak pola lub literówka = tryb infografik, jak domyślnie w UI (audyt 10.12, D4 —
    // wcześniej brak pola włączał droższy tryb).
    mode:
      body?.settings?.mode === "full"
        ? ("full" as const)
        : ("infographic" as const),
  };

  try {
    let accountId = body.accountId;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const results: OfferAnalysisResult[] = [];
    let analyzedImages = 0;
    let cachedImages = 0;
    let failedImages = 0;
    let rateLimited = 0;

    const startedAt = Date.now();

    for (const offerId of offerIds) {
      /*
       * Oferta, do której zabrakło czasu, wraca jako „nie podjęto próby" —
       * NIGDY jako pusty, udany wynik. Pusta analiza wygląda jak oferta bez
       * naruszeń, a to najgorsza możliwa pomyłka tej funkcji.
       */
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        results.push({
          offerId,
          name: "",
          imageCount: 0,
          violationCount: 0,
          uncertainCount: 0,
          failedCount: 0,
          maxConfidence: 0,
          images: [],
          catalogOnly: false,
          notChecked: true,
          error: "Nie podjęto próby analizy (limit czasu żądania).",
        });
        continue;
      }

      try {
        const info = await getOfferImages(accountId, offerId);

        /*
         * 🔴 ZAKAZ ANALIZY (decyzja użytkownika, `lib/analysis-exclusions.ts`):
         * oferta z „NIVEA" w tytule NIE trafia do modelu w żadnym trybie.
         * Sprawdzane tutaj, na serwerze, przed jakimkolwiek wywołaniem
         * Anthropic — ustawienia z przeglądarki nie mają jak tego ominąć.
         * Oferta nie znika z raportu: wraca z `excluded` i powodem.
         */
        /*
         * Oferta BEZ tytułu: zakaz marek sprawdza się po tytule, więc pusty tytuł ominąłby go
         * i zdjęcia poszłyby do modelu (audyt 10.11, L13). Odmawiamy — nic nie kosztuje.
         */
        if (!String(info.name ?? "").trim()) {
          results.push({
            offerId: info.offerId,
            name: "",
            status: info.status,
            thumbnail: info.images[0] ?? info.catalogImages[0],
            imageCount: info.images.length || info.catalogImages.length,
            violationCount: 0,
            uncertainCount: 0,
            failedCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: false,
            notChecked: true,
            error:
              "Nie analizuję oferty bez tytułu — bez niego nie da się sprawdzić marek wyłączonych z analizy. Uzupełnij tytuł w Allegro i ponów.",
          });
          continue;
        }
        const exclusion = analysisExclusionFor(info.name);
        if (exclusion) {
          results.push({
            offerId: info.offerId,
            name: info.name,
            status: info.status,
            thumbnail: info.images[0] ?? info.catalogImages[0],
            imageCount: info.images.length || info.catalogImages.length,
            violationCount: 0,
            uncertainCount: 0,
            failedCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: false,
            excluded: exclusion.reason,
          });
          continue;
        }

        // Zdjęcia z katalogu produktów są nieedytowalne — nie ma czego czyścić.
        if (info.usesCatalogImages) {
          results.push({
            offerId: info.offerId,
            name: info.name,
            status: info.status,
            thumbnail: info.catalogImages[0],
            imageCount: info.catalogImages.length,
            violationCount: 0,
            uncertainCount: 0,
            failedCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: true,
            error: "Zdjęcia z katalogu — brak możliwości edycji.",
          });
          continue;
        }

        if (info.images.length === 0) {
          results.push({
            offerId: info.offerId,
            name: info.name,
            status: info.status,
            imageCount: 0,
            violationCount: 0,
            uncertainCount: 0,
            failedCount: 0,
            maxConfidence: 0,
            images: [],
            catalogOnly: false,
            error: "Oferta nie ma zdjęć.",
          });
          continue;
        }

        const { images, analyzed, fromCache, failed, rateLimited: limited } =
          // Termin dla POJEDYNCZYCH zdjęć: klient wysyła jedną ofertę na żądanie, więc budżet
          // sprawdzany tylko między ofertami nie działał (audyt 10.11, M21).
          await analyzeOfferImages(info.images, settings, { deadline: startedAt + IMAGE_DEADLINE_MS });
        rateLimited += limited ?? 0;
        analyzedImages += analyzed;
        cachedImages += fromCache;
        failedImages += failed;

        /*
         * 🔴 TRZY ROZDZIELNE LICZNIKI — naruszenia, niepewne, bez oceny.
         * Poprzednia wersja sumowała naruszenia z niepewnymi w jednym
         * `flaggedCount`, więc „8 oznaczonych" znaczyło w praktyce
         * 2 naruszenia i 6 zdjęć do obejrzenia. Mieszanie pewności
         * z niepewnością kosztuje czas człowieka — czyli to, co ta funkcja
         * ma oszczędzać.
         */
        const violations = images.filter(
          (i) => !i.skipped && i.verdict === "VIOLATION",
        );
        const uncertain = images.filter(
          (i) => !i.skipped && i.verdict === "UNCERTAIN",
        );
        const withoutVerdict = images.filter(
          (i) =>
            i.verdict === "ANALYSIS_FAILED" || i.verdict === "IMAGE_UNAVAILABLE",
        );

        results.push({
          offerId: info.offerId,
          name: info.name,
          status: info.status,
          thumbnail: info.images[0],
          imageCount: info.images.length,
          violationCount: violations.length,
          uncertainCount: uncertain.length,
          failedCount: withoutVerdict.length,
          maxConfidence: violations.reduce((m, i) => Math.max(m, i.confidence), 0),
          images,
          catalogOnly: false,
          // Zdjęcia z karty produktu — Allegro pokazuje je w ofercie obok
          // naszych, więc UI musi je pokazać, choć nie da się ich edytować.
          catalogImages: info.catalogImages,
          // Zdjęcia z treści opisu — osobne miejsce, osobna ścieżka podmiany.
          descriptionImages: info.descriptionImages,
          // Gdy ŻADNEGO zdjęcia nie udało się ocenić, powiedz to wprost —
          // inaczej „0 oznaczonych" wyglądałoby jak czysta oferta.
          error:
            withoutVerdict.length === images.filter((i) => !i.skipped).length &&
            withoutVerdict.length > 0
              ? `Nie udało się ocenić żadnego zdjęcia: ${withoutVerdict[0].error ?? "błąd analizy"}`
              : undefined,
        });
      } catch (err) {
        // Odmowa CAŁEGO konta Anthropic zatrzymuje przebieg (4xx dla klienta).
        if (err instanceof AnthropicError && (err.code === "anthropic_account" || err.code.startsWith("ai_"))) throw err;
        // Jedna niedostępna oferta nie może przerwać całej analizy.
        results.push({
          offerId,
          name: "",
          imageCount: 0,
          violationCount: 0,
          uncertainCount: 0,
          failedCount: 0,
          maxConfidence: 0,
          images: [],
          catalogOnly: false,
          notChecked: true,
          error:
            err instanceof AllegroError || err instanceof AnthropicError
              ? err.message
              : "Nie udało się przeanalizować oferty.",
        });
      }
    }

    return NextResponse.json<AnalyzeImagesResponse>({
      results,
      analyzedImages,
      cachedImages,
      failedImages,
      rateLimited,
    });
  } catch (err) {
    if (err instanceof AllegroError || err instanceof AnthropicError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas analizy zdjęć." },
      { status: 500 },
    );
  }
}
