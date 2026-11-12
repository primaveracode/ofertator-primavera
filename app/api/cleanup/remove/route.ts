import { NextRequest, NextResponse } from "next/server";

import {
  AllegroError,
  getConnectionStatus,
  getOfferImages,
} from "@/lib/allegro";
import { catalogLockedMessage, splitCatalogLocked } from "@/lib/catalog-locked-images";
import { plPhotos } from "@/lib/cleanup-description";
import { previewDescriptionRemoval, removeImagesWithDescription } from "@/lib/cleanup-remove";
import { runWithConcurrency } from "@/lib/concurrency";
import type {
  ApiErrorBody,
  ImageRemovalResult,
  RemoveImagesRequest,
  RemoveImagesResponse,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/*
 * Budżet czasu pod `maxDuration`. Każda oferta to teraz PATCH + odczyt
 * potwierdzający, a w najgorszym razie druga próba zapisu z odczekaniem —
 * czyli kilka sekund zamiast jednej. Bez budżetu duża paczka z wieloma
 * niepotwierdzonymi ofertami mogłaby wyczerpać limit funkcji i przerwać
 * żądanie BEZ raportu. Oferty, do których nie zdążymy, wracają z jawnym
 * „nie podjęto próby" — nigdy jako sukces.
 */
const TIME_BUDGET_MS = 200_000;

/*
 * Pułap ofert w JEDNYM żądaniu. Klient wysyła paczkami po 5; powyżej pułapu
 * odmawiamy CAŁEGO żądania (zasada domu nr 5), zamiast po cichu ucinać listę.
 * Dziesięć ofert to w najgorszym razie (limit czasu każdego wywołania, dwie
 * próby zapisu) wciąż mniej niż `maxDuration` — wcześniej wszystkie oferty szły
 * jednym żądaniem, a przekroczenie limitu funkcji gubiło CAŁY raport, także
 * dla ofert, w których zdjęcia już zniknęły.
 */
const MAX_TARGETS_PER_REQUEST = 10;

/*
 * Oferty z jednego żądania przetwarzamy RÓWNOLEGLE (wcześniej jedna po drugiej).
 * Każda ma osobną kopię (blokada per oferta) i osobny zapis w Allegro, więc nie
 * wchodzą sobie w drogę; raport dalej jest per oferta.
 */
const TARGET_CONCURRENCY = 5;

/**
 * POST /api/cleanup/remove
 * Usuwa wskazane zdjęcia z ofert (PATCH z pełną listą zdjęć do zachowania).
 * Body: { accountId?, targets: [{offerId, removeUrls}], dryRun, allowThumbnailRemoval }.
 *
 * `dryRun: true` NIE wysyła nic do Allegro — zwraca dokładny payload (listę
 * zdjęć, która zostałaby zapisana) do podglądu w UI. Brak `dryRun` w żądaniu
 * traktujemy jako dry-run (bezpieczna domyślna wartość).
 */
export async function POST(req: NextRequest) {
  let body: RemoveImagesRequest;
  try {
    body = (await req.json()) as RemoveImagesRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const targets = (Array.isArray(body?.targets) ? body.targets : [])
    .map((t) => ({
      offerId: String(t?.offerId ?? "").trim(),
      removeUrls: Array.isArray(t?.removeUrls)
        ? Array.from(new Set(t.removeUrls.map((u) => String(u)).filter(Boolean)))
        : [],
      // Zgoda per oferta ma pierwszeństwo przed zbiorczą (starsi klienci).
      allowThumbnailRemoval:
        typeof t?.allowThumbnailRemoval === "boolean"
          ? t.allowThumbnailRemoval
          : body?.allowThumbnailRemoval === true,
    }))
    .filter((t) => /^\d+$/.test(t.offerId) && t.removeUrls.length > 0);

  if (targets.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak zdjęć wskazanych do usunięcia." },
      { status: 400 },
    );
  }
  if (new Set(targets.map((t) => t.offerId)).size !== targets.length) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: "Ta sama oferta występuje w żądaniu więcej niż raz.",
        code: "duplicate_offer",
      },
      { status: 400 },
    );
  }
  if (targets.length > MAX_TARGETS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${targets.length}, maksymalnie ${MAX_TARGETS_PER_REQUEST}). Nic nie zostało zmienione.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  // Domyślnie dry-run: usuwamy tylko na wyraźne `dryRun: false`.
  const dryRun = body?.dryRun !== false;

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

    const results: ImageRemovalResult[] = [];
    const startedAt = Date.now();

    await runWithConcurrency(targets, TARGET_CONCURRENCY, async (target) => {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        results.push({
          offerId: target.offerId,
          status: "skipped",
          removed: 0,
          message:
            "Nie podjęto próby — wyczerpany limit czasu żądania. Uruchom usuwanie ponownie dla pozostałych ofert.",
        });
        return;
      }

      try {
        if (dryRun) {
          // Podgląd: policz payload dokładnie tak, jak zrobi to zapis.
          const info = await getOfferImages(accountId, target.offerId);
          if (info.usesCatalogImages) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message: "Zdjęcia z katalogu produktów — brak możliwości edycji.",
            });
            return;
          }
          const notFound = target.removeUrls.filter(
            (u) => !info.images.includes(u),
          );
          // Ta sama reguła co w zapisie: zdjęć z karty produktu nie wysyłamy.
          const { locked: catalogLocked, free } = splitCatalogLocked(
            target.removeUrls.filter((u) => info.images.includes(u)),
            info.catalogImages,
          );
          const toRemove = new Set(free);
          const kept = info.images.filter((u) => !toRemove.has(u));
          if (toRemove.size === 0 && catalogLocked.length > 0) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              catalogLocked,
              message: catalogLockedMessage(catalogLocked.length),
            });
            return;
          }
          const removesThumbnail =
            info.images.length > 0 && toRemove.has(info.images[0]);

          if (kept.length === 0) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message:
                "Wszystkie zdjęcia oznaczone — wymagana ręczna weryfikacja (oferta musi zachować co najmniej jedno zdjęcie).",
            });
            return;
          }
          if (removesThumbnail && !target.allowThumbnailRemoval) {
            results.push({
              offerId: target.offerId,
              status: "skipped",
              removed: 0,
              message:
                "Zaznaczono miniaturę (pierwsze zdjęcie) — wymaga osobnego potwierdzenia.",
            });
            return;
          }
          // Zdjęcia, które są też w OPISIE, znikną z opisu tym samym zapisem (Allegro
          // trzyma w galerii każde zdjęcie z opisu — bez tego wracałyby na koniec galerii).
          const desc = await previewDescriptionRemoval(accountId, target.offerId, free, info.descriptionImages);
          results.push({
            offerId: target.offerId,
            status: "dry-run",
            removed: info.images.length - kept.length,
            descriptionRemoved: desc.removed > 0 ? desc.removed : undefined,
            keptUrls: kept,
            notFound: notFound.length > 0 ? notFound : undefined,
            catalogLocked: catalogLocked.length > 0 ? catalogLocked : undefined,
            message:
              `PATCH /sale/product-offers/${target.offerId} → images: ${kept.length} URL-i do zachowania.` +
              (notFound.length > 0
                ? ` ${notFound.length} z zaznaczonych zdjęć nie ma już w ofercie — zostaną pominięte.`
                : "") +
              (catalogLocked.length > 0 ? ` ${catalogLockedMessage(catalogLocked.length)}` : "") +
              (desc.removed > 0
                ? ` Z OPISU oferty zniknie ${plPhotos(desc.removed)} (tekst opisu zostaje) — galeria i opis jednym zapisem.`
                : "") +
              (desc.note ? ` ${desc.note}` : ""),
          });
          return;
        }

        const out = await removeImagesWithDescription({
          accountId,
          offerId: target.offerId,
          removeUrls: target.removeUrls,
          allowThumbnailRemoval: target.allowThumbnailRemoval,
        });

        /*
         * Kolejność sprawdzeń jest istotna: BRAK POTWIERDZENIA rozstrzygamy
         * PRZED liczbą usuniętych zdjęć. Wcześniej status zależał wyłącznie od
         * tego, czy Allegro nie zwróciło błędu — więc zapis przyjęty, lecz
         * niewykonany, meldował się jako „ok".
         */
        let status: ImageRemovalResult["status"];
        let message: string | undefined;
        const lockedNote = [
          out.catalogLocked.length > 0 ? catalogLockedMessage(out.catalogLocked.length) : undefined,
          out.descriptionRemoved
            ? out.descriptionConfirmed
              ? `Z opisu usunięto ${plPhotos(out.descriptionRemoved)} (tekst został) — potwierdzone odczytem.`
              : `Z opisu miało zniknąć ${plPhotos(out.descriptionRemoved)}, ale odczyt nie potwierdził opisu — sprawdź opis oferty.`
            : undefined,
          out.descriptionNote,
        ]
          .filter(Boolean)
          .join(" ") || undefined;

        if (!out.confirmed) {
          status = "pending";
          message = out.retryUseless
            ? `Allegro przywraca ${out.stillPresent.length === 1 ? "to zdjęcie" : `te zdjęcia (${out.stillPresent.length})`} na koniec galerii${out.descriptionNote ? "" : " (trzyma je coś poza galerią, np. karta produktu)"} — ponawianie nic nie da.`
            : out.stillPresent.length > 0
              ? `Allegro przyjęło zmianę, ale po zapisie ${out.stillPresent.length} z zaznaczonych zdjęć NADAL jest w ofercie. Sprawdź ofertę i w razie potrzeby ponów.`
              : (out.note ??
                "Allegro nie potwierdziło zmiany — sprawdź ofertę przed ponowieniem.");
          if (lockedNote) message = `${message} ${lockedNote}`;
        } else if (out.removed > 0) {
          status = "ok";
          const parts = [
            out.warning,
            out.note,
            out.notFound.length > 0
              ? `${out.notFound.length} z zaznaczonych zdjęć nie było już w ofercie (usunięte wcześniej).`
              : undefined,
            lockedNote,
          ].filter(Boolean);
          message = parts.length > 0 ? parts.join(" ") : undefined;
        } else {
          status = "skipped";
          message =
            lockedNote ??
            "Nie znaleziono wskazanych zdjęć w ofercie — nic nie zmieniono.";
        }

        results.push({
          offerId: out.offerId,
          status,
          removed: out.removed,
          keptUrls: out.keptUrls,
          stillPresent: out.stillPresent.length > 0 ? out.stillPresent : undefined,
          notFound: out.notFound.length > 0 ? out.notFound : undefined,
          removedUrls: out.removedUrls.length > 0 ? out.removedUrls : undefined,
          backupTimestamp: out.backupTimestamp,
          message,
          actualImages: out.actualImages,
          warning: out.warning,
          retryUseless: out.retryUseless,
          catalogLocked: out.catalogLocked.length > 0 ? out.catalogLocked : undefined,
          descriptionRemoved: out.descriptionRemoved || undefined,
          descriptionConfirmed: out.descriptionRemoved ? out.descriptionConfirmed : undefined,
        });
      } catch (err) {
        // Błąd jednej oferty nie może zatrzymać pozostałych — raport per oferta.
        const isGuard =
          err instanceof AllegroError &&
          [
            "catalog_images",
            "thumbnail_protected",
            "would_remove_all",
            "no_images",
          ].includes(err.code);
        results.push({
          offerId: target.offerId,
          status: isGuard ? "skipped" : "error",
          removed: 0,
          message:
            err instanceof AllegroError
              ? err.message
              : "Nie udało się zmienić zdjęć oferty.",
        });
      }
    });

    // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
    const order = new Map(targets.map((t, i) => [t.offerId, i]));
    results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

    return NextResponse.json<RemoveImagesResponse>({ results, dryRun });
  } catch (err) {
    if (err instanceof AllegroError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas usuwania zdjęć." },
      { status: 500 },
    );
  }
}
