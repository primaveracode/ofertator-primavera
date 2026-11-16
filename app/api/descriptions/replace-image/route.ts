import { NextRequest, NextResponse } from "next/server";

import {
  ALLEGRO_IMAGE_TYPES,
  AllegroError,
  getConnectionStatus,
  uploadOfferImageBinary,
} from "@/lib/allegro";
import {
  collectImageUrls,
  getOfferDescription,
  replaceDescriptionImage,
} from "@/lib/offer-description";
import { UPLOAD_MAX_BYTES } from "@/lib/ean-photo-publish";
import { allegroImageTypeFromBytes } from "@/lib/image-dimensions";
import type { ApiErrorBody, ReplaceImageResponse } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ten sam zdrowy limit co przy zdjęciach galerii (Allegro odpowiada 413). */
// Limit wysyłki do funkcji (platforma ucina powyżej 4,5 MB) — jak w 04, 08 i 09 (audyt 10.11, L21).
const MAX_BYTES = UPLOAD_MAX_BYTES;

/**
 * POST /api/descriptions/replace-image  (multipart/form-data)
 *
 * Podmienia JEDNO zdjęcie w TREŚCI OPISU oferty na plik z dysku.
 *
 * Dlaczego osobny endpoint, a nie zwykła edycja opisu: cała zakładka „Edycja
 * opisów" ma twardą blokadę „obrazy w opisie muszą zostać identyczne" — po to,
 * żeby zmiana tekstu nigdy nie ruszyła zdjęć. Tutaj uchylamy ją WYŁĄCZNIE dla
 * jawnie wskazanej pozycji, a `replaceDescriptionImage` sprawdza, że różnica
 * wystąpiła dokładnie tam i nigdzie więcej.
 *
 * Pola: accountId?, offerId, index (1 = pierwsze zdjęcie w opisie), dryRun, image.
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
  const index = Number(form.get("index"));
  const dryRun = String(form.get("dryRun") ?? "true") !== "false";
  const file = form.get("image");

  if (!/^\d+$/.test(offerId)) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe ID oferty." },
      { status: 400 },
    );
  }
  if (!Number.isInteger(index) || index < 1) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowa pozycja zdjęcia w opisie." },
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
        error: `Plik waży ${(file.size / 1_000_000).toFixed(1)} MB — limit wysyłki to ${MAX_BYTES / 1_000_000} MB. Zmniejsz zdjęcie.`,
        code: "image_too_big",
      },
      { status: 400 },
    );
  }
  // Typ pliku z BAJTÓW, nie z deklaracji przeglądarki.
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
  /**
   * Adres zdjęcia, które użytkownik widział pod tą pozycją. Inny adres dziś =
   * opis zmienił się od wczytania; podmiana „po numerze" trafiłaby w złe zdjęcie.
   */
  const expectedUrl = String(form.get("expectedUrl") ?? "").trim() || undefined;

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

    // Kontrole w trybie próbnym i PRZED wgraniem pliku przy zapisie.
    const info = await getOfferDescription(accountId, offerId);
    const skip = (message: string) =>
      NextResponse.json<ReplaceImageResponse>({ offerId, status: "skipped", position: index, dryRun, message });
    if (info.unsupported) return skip(info.unsupported);
    const urls = collectImageUrls(info.description);
    if (index > urls.length) {
      return skip(
        urls.length === 0
          ? "Opis tej oferty nie zawiera zdjęć."
          : `Opis ma ${urls.length} zdjęć — pozycja ${index} nie istnieje.`,
      );
    }
    if (expectedUrl && urls[index - 1] !== expectedUrl) {
      return skip(
        `Pod pozycją ${index} w opisie jest teraz inne zdjęcie niż to, które widzisz (opis zmienił się od wczytania). Wczytaj zdjęcia oferty ponownie i wybierz zdjęcie jeszcze raz.`,
      );
    }

    // --- Tryb próbny: te same kontrole, zero wysyłki ---
    if (dryRun) {
      return NextResponse.json<ReplaceImageResponse>({
        offerId,
        status: "dry-run",
        position: index,
        dryRun: true,
        oldUrl: urls[index - 1],
        images: urls,
        message: `Podmieniłoby zdjęcie nr ${index} z ${urls.length} w treści opisu; plik „${file.name}" (${(file.size / 1024).toFixed(0)} kB) zostałby wgrany do Allegro. Tekst opisu i pozostałe zdjęcia bez zmian.`,
      });
    }

    // --- Zapis: wgranie i PATCH bez przerwy (wgrany plik jest tymczasowy) ---
    const uploaded = await uploadOfferImageBinary({ accountId, data, contentType });

    const out = await replaceDescriptionImage({
      accountId,
      offerId,
      index,
      newUrl: uploaded.url,
      expectedUrl,
    });

    return NextResponse.json<ReplaceImageResponse>({
      offerId: out.offerId,
      // Bez odczytu potwierdzającego to „niepotwierdzone", nie sukces (zasada domu nr 1).
      status: out.confirmed ? "ok" : "pending",
      position: out.index,
      oldUrl: out.oldUrl,
      newUrl: out.newUrl,
      expiresAt: uploaded.expiresAt,
      // Kopia opisu sprzed podmiany — także przy „niepotwierdzone" (zmiana mogła wejść).
      backupTimestamp: out.backupTimestamp,
      message: out.confirmed ? undefined : out.note,
      dryRun: false,
    });
  } catch (err) {
    const guardCodes = [
      "unsupported_description",
      "no_description",
      "no_images",
      "bad_position",
      "images_changed",
      "invalid_description",
      "stale_position",
    ];
    if (err instanceof AllegroError) {
      const isGuard = guardCodes.includes(err.code);
      return NextResponse.json<ReplaceImageResponse>(
        {
          offerId,
          status: isGuard ? "skipped" : "error",
          position: index,
          dryRun: false,
          message: err.message,
        },
        { status: isGuard ? 200 : err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas podmiany zdjęcia w opisie." },
      { status: 500 },
    );
  }
}
