import { NextRequest, NextResponse } from "next/server";

import {
  ALLEGRO_IMAGE_TYPES,
  AllegroError,
  getConnectionStatus,
  getOfferImages,
  replaceOfferImage,
  uploadOfferImageBinary,
} from "@/lib/allegro";
import { UPLOAD_MAX_BYTES } from "@/lib/ean-photo-publish";
import { getImageBackup } from "@/lib/image-backup-store";
import { checkUploadBytes } from "@/lib/ean-photo-plan";
import { allegroImageTypeFromBytes } from "@/lib/image-dimensions";
import type { ApiErrorBody, ReplaceImageResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Limit rozmiaru pliku = limit WYSYŁKI do funkcji (platforma ucina żądania powyżej 4,5 MB,
 * zanim trasa je zobaczy — dawne 20 MB było martwe, audyt 10.11, L21). Ten sam próg co w 08/09;
 * klient zmniejsza większe pliki przed wysłaniem (`lib/upload-blob.ts`).
 */
const MAX_BYTES = UPLOAD_MAX_BYTES;

/**
 * POST /api/cleanup/replace  (multipart/form-data)
 *
 * Podmienia JEDNO zdjęcie oferty na plik z dysku. Przepływ:
 *   plik → POST /sale/images (domena upload.allegro.pl) → PATCH oferty z pełną
 *   listą zdjęć, w której zmienia się wyłącznie jeden adres.
 *
 * Pola: accountId?, offerId, position (1 = miniatura), dryRun,
 *       allowThumbnailReplacement, image (plik), expectedUrl? (adres zdjęcia,
 *       które użytkownik widział pod tą pozycją).
 *
 * ZABEZPIECZENIA (po stronie serwera):
 *  1. `dryRun` jest domyślny — bez jawnego `dryRun=false` NIC nie jest wgrywane
 *     ani zapisywane; dostajesz podgląd listy, która by poleciała,
 *  2. format pliku sprawdzany przed wysyłką (JPEG/PNG/WEBP),
 *  3. podmiana miniatury wymaga `allowThumbnailReplacement=true`,
 *  4. kopia starej listy zdjęć zapisuje się przed PATCH-em,
 *  5. oferty na zdjęciach z katalogu produktów są pomijane z wyjaśnieniem,
 *  6. `expectedUrl`: gdy pod pozycją stoi dziś INNE zdjęcie niż to, które
 *     użytkownik widział (np. po usunięciu wcześniejszego zdjęcia numeracja się
 *     przesunęła), odmawiamy — podmiana trafiłaby w złe zdjęcie.
 */
export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Oczekiwano formularza multipart/form-data z plikiem zdjęcia." },
      { status: 400 },
    );
  }

  const offerId = String(form.get("offerId") ?? "").trim();
  const position = Number(form.get("position"));
  const dryRun = String(form.get("dryRun") ?? "true") !== "false";
  const allowThumbnailReplacement =
    String(form.get("allowThumbnailReplacement") ?? "false") === "true";
  const file = form.get("image");
  const expectedUrl = String(form.get("expectedUrl") ?? "").trim() || undefined;
  const staleMessage = (actual: string | undefined) =>
    `Pod pozycją ${position} jest teraz inne zdjęcie niż to, które widzisz (${actual ? "galeria oferty zmieniła się od wczytania" : "pozycja już nie istnieje"}). Wczytaj zdjęcia oferty ponownie i wybierz zdjęcie jeszcze raz.`;

  if (!/^\d+$/.test(offerId)) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe ID oferty." },
      { status: 400 },
    );
  }
  if (!Number.isInteger(position) || position < 1) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowa pozycja zdjęcia (1 = miniatura)." },
      { status: 400 },
    );
  }
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie przesłano pliku zdjęcia." },
      { status: 400 },
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Plik waży ${(file.size / 1_000_000).toFixed(1)} MB — limit wysyłki to ${MAX_BYTES / 1_000_000} MB. Zmniejsz zdjęcie (Allegro i tak przeskaluje je do 2560×2560).`,
        code: "image_too_big",
      },
      { status: 400 },
    );
  }

  // Typ pliku z BAJTÓW, nie z nagłówka przeglądarki (ta potrafi podać typ
  // po rozszerzeniu, a plik .jpg bywa PNG-iem albo czymś zupełnie innym).
  const data = await file.arrayBuffer();
  const contentType = allegroImageTypeFromBytes(new Uint8Array(data));
  if (!contentType) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Allegro przyjmuje tylko ${ALLEGRO_IMAGE_TYPES.join(", ")} — przesłany plik („${file.name}”) nim nie jest.`,
        code: "image_unsupported_type",
      },
      { status: 400 },
    );
  }
  // Wymiary z nagłówka pliku (M11 audytu 06/08) — klient sprawdza je przy wyborze, serwer nie ufa klientowi.
  const sized = checkUploadBytes(new Uint8Array(data));
  if (!sized.ok) {
    return NextResponse.json<ApiErrorBody>({ error: sized.error, code: sized.code }, { status: 400 });
  }

  const startedAt = Date.now();
  let usedAccountId: string | undefined;
  try {
    let accountId = String(form.get("accountId") ?? "") || undefined;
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
    usedAccountId = accountId;

    /*
     * Te same kontrole w trybie próbnym i PRZED wgraniem pliku przy zapisie —
     * wcześniej zapis sprawdzał pozycję przed wgraniem tylko z `expectedUrl`,
     * a miniaturę i katalog dopiero po wgraniu (plik lądował w Allegro na darmo).
     */
    const info = await getOfferImages(accountId, offerId);
    const skip = (message: string) =>
      NextResponse.json<ReplaceImageResponse>({ offerId, status: "skipped", position, dryRun, message });
    if (info.usesCatalogImages) {
      return skip("Zdjęcia z katalogu produktów — brak możliwości podmiany z poziomu oferty.");
    }
    if (position > info.images.length) {
      return skip(`Oferta ma ${info.images.length} zdjęć — pozycja ${position} nie istnieje.`);
    }
    if (expectedUrl && info.images[position - 1] !== expectedUrl) {
      return skip(staleMessage(info.images[position - 1]));
    }
    if (position === 1 && !allowThumbnailReplacement) {
      return skip("To miniatura (pierwsze zdjęcie) — wymaga osobnego potwierdzenia.");
    }

    // --- Tryb próbny: te same kontrole, zero wysyłki ---
    if (dryRun) {
      return NextResponse.json<ReplaceImageResponse>({
        offerId,
        status: "dry-run",
        position,
        dryRun: true,
        oldUrl: info.images[position - 1],
        images: info.images,
        message: `Podmieniłoby zdjęcie nr ${position} z ${info.images.length}; plik „${file.name}" (${(file.size / 1024).toFixed(0)} kB) zostałby wgrany do Allegro, reszta galerii bez zmian.`,
      });
    }

    // --- Zapis: wgranie pliku i PATCH w jednym przebiegu ---
    // Kolejność jest istotna: wgrany plik jest tymczasowy („usuniemy go, jeśli
    // nie użyjesz w ofercie"), więc PATCH musi nastąpić od razu po uploadzie.
    // Kontrole (wyżej) poszły PRZED wgraniem — po co wgrywać plik do złej pozycji.
    const uploaded = await uploadOfferImageBinary({ accountId, data, contentType });

    const out = await replaceOfferImage({
      accountId,
      offerId,
      position,
      newUrl: uploaded.url,
      allowThumbnailReplacement,
      expectedUrl,
    });

    return NextResponse.json<ReplaceImageResponse>({
      offerId: out.offerId,
      status: "ok",
      position: out.position,
      oldUrl: out.oldUrl,
      newUrl: out.newUrl,
      // Galeria z odczytu po zapisie, gdy Allegro ułożyło ją po swojemu — inaczej wysłana.
      images: out.actualImages ?? out.images,
      expiresAt: uploaded.expiresAt,
      backupTimestamp: out.backupTimestamp,
      warning: out.warning,
      dryRun: false,
    });
  } catch (err) {
    // Świadoma odmowa zapisu to „pominięto", nie „błąd".
    const guardCodes = [
      "catalog_images",
      "thumbnail_protected",
      "no_images",
      "bad_position",
      "stale_position",
    ];
    if (err instanceof AllegroError && err.code === "patch_unconfirmed") {
      /*
       * 🔴 „Niepotwierdzone" to NIE błąd: zapis mógł wejść, a kopia galerii sprzed podmiany
       * już leży w magazynie. Oddajemy jej znacznik, żeby „Przywróć poprzednie zdjęcia"
       * objęło tę ofertę (audyt 10.11, M18 — wcześniej „błąd" bez znacznika, bez „Przywróć").
       */
      let backupTimestamp: number | undefined;
      try {
        const backup = usedAccountId ? await getImageBackup(offerId, usedAccountId) : null;
        if (backup && backup.reason === "replace" && backup.timestamp >= startedAt) {
          backupTimestamp = backup.timestamp;
        }
      } catch {
        // Brak znacznika = brak „Przywróć" dla tej oferty; komunikat i tak każe sprawdzić ofertę.
      }
      return NextResponse.json<ReplaceImageResponse>({
        offerId,
        status: "pending",
        position,
        dryRun: false,
        backupTimestamp,
        message: err.message,
      });
    }
    if (err instanceof AllegroError) {
      const isGuard = guardCodes.includes(err.code);
      return NextResponse.json<ReplaceImageResponse>(
        {
          offerId,
          status: isGuard ? "skipped" : "error",
          position,
          dryRun: false,
          message: err.message,
        },
        { status: isGuard ? 200 : err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas podmiany zdjęcia." },
      { status: 500 },
    );
  }
}
