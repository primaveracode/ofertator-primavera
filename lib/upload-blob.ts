/**
 * Przygotowanie pliku zdjęcia do wgrania na konto Allegro — PO STRONIE KLIENTA
 * (canvas, `createImageBitmap`). Wspólne dla zakładki 09 (nowe zdjęcia z dysku)
 * i 08 (obrobione miniatury) — pakiet P3c; wcześniej 08 odmawiało pliku > 4 MB,
 * a 09 umiało go zmniejszyć.
 *
 * Plik mieszczący się w limicie i w dozwolonym formacie wraca bez zmian. Inny —
 * jest zmniejszany do `UPLOAD_MAX_SIDE` dłuższego boku i kodowany jako JPEG 92
 * (przezroczystość PNG → biel, bo JPEG nie ma kanału alfa).
 */

import { UPLOAD_MAX_BYTES, UPLOAD_MAX_SIDE, fitSide } from "@/lib/ean-photo-publish";
import { UPLOAD_TYPES } from "@/lib/ean-photo-plan";

function fmtSize(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`;
}

export async function prepareUploadBlob(source: Blob, name: string): Promise<Blob> {
  if (source.size <= UPLOAD_MAX_BYTES && (UPLOAD_TYPES as readonly string[]).includes(source.type)) {
    return source;
  }
  let blob: Blob;
  const bitmap = await createImageBitmap(source);
  try {
    const size = fitSide(bitmap.width, bitmap.height, UPLOAD_MAX_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("brak kontekstu 2D");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, size.width, size.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, 0, 0, size.width, size.height);
    blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("nie udało się zakodować JPEG"))), "image/jpeg", 0.92),
    );
  } finally {
    bitmap.close();
  }
  if (blob.size > UPLOAD_MAX_BYTES) {
    throw new Error(
      `„${name}” nawet po zmniejszeniu ma ${fmtSize(blob.size)} — za dużo (limit ${fmtSize(UPLOAD_MAX_BYTES)}).`,
    );
  }
  return blob;
}

/**
 * Zmniejsza obraz, aż zmieści się w `maxBytes` (etap 3 zakładki 08: wersja na
 * białym tle dla zdjęcia bloku 07, limit 700 kB). Kolejno mniejszy dłuższy bok
 * i niższa jakość JPEG; tło białe (JPEG bez alfy). Rzuca, gdy nawet najmniejszy
 * wariant się nie mieści.
 */
export async function shrinkToBytes(source: Blob, maxBytes: number, name: string): Promise<Blob> {
  if (source.size <= maxBytes && (UPLOAD_TYPES as readonly string[]).includes(source.type)) return source;
  const bitmap = await createImageBitmap(source);
  try {
    for (const side of [2000, 1600, 1280, 1024, 800]) {
      for (const quality of [0.9, 0.82, 0.75]) {
        const size = fitSide(bitmap.width, bitmap.height, side);
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const g = canvas.getContext("2d");
        if (!g) throw new Error("brak kontekstu 2D");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, size.width, size.height);
        g.imageSmoothingQuality = "high";
        g.drawImage(bitmap, 0, 0, size.width, size.height);
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("nie udało się zakodować JPEG"))), "image/jpeg", quality),
        );
        if (blob.size <= maxBytes) return blob;
      }
    }
  } finally {
    bitmap.close();
  }
  throw new Error(`„${name}” nie mieści się w ${fmtSize(maxBytes)} nawet po zmniejszeniu.`);
}
