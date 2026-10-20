/**
 * Odczyt wymiarów obrazu z NAGŁÓWKA pliku — CZYSTA LOGIKA.
 *
 * Bez zależności i bez `node:*` (operujemy na `Uint8Array`, nie na `Buffer`),
 * więc moduł działa tak samo na serwerze i w przeglądarce, a testy nie
 * potrzebują ani sieci, ani biblioteki graficznej.
 *
 * 🔴 PO CO TO JEST. Koszt analizy zależy przede wszystkim od ROZDZIELCZOŚCI
 * (patrz `lib/image-cost.ts`). Żeby powiedzieć użytkownikowi PRZED startem,
 * ile realnie zapłaci, musimy znać wymiary — a nie chcemy w tym celu pobierać
 * kilkuset pełnych zdjęć. Znacznik z wymiarami leży blisko początku pliku we
 * wszystkich formatach, które przyjmuje i Allegro, i Anthropic, więc wystarczy
 * żądanie zakresowe na pierwsze kilkadziesiąt kilobajtów.
 *
 * Obsługiwane formaty = część wspólna obu stron: JPEG, PNG, WebP, GIF.
 */

export type ImageFormat = "jpeg" | "png" | "webp" | "gif";

export interface ImageDimensions {
  width: number;
  height: number;
  format: ImageFormat;
}

/** Ile bajtów od początku pliku wystarczy, żeby znaleźć wymiary. */
export const HEADER_BYTES_NEEDED = 65536;

function u16be(b: Uint8Array, at: number): number {
  return (b[at] << 8) | b[at + 1];
}
function u32be(b: Uint8Array, at: number): number {
  // `>>> 0` — bez tego bit znaku zamieniłby duże wymiary w liczby ujemne.
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}
function u16le(b: Uint8Array, at: number): number {
  return b[at] | (b[at + 1] << 8);
}
function u32le(b: Uint8Array, at: number): number {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
}
function ascii(b: Uint8Array, from: number, to: number): string {
  let s = "";
  for (let i = from; i < to && i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function readPng(b: Uint8Array): ImageDimensions | null {
  // Sygnatura 8 B, nagłówek chunku 8 B, potem szerokość i wysokość (BE).
  if (b.length < 24) return null;
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
  if (ascii(b, 12, 16) !== "IHDR") return null;
  return { width: u32be(b, 16), height: u32be(b, 20), format: "png" };
}

function readGif(b: Uint8Array): ImageDimensions | null {
  if (b.length < 10) return null;
  if (ascii(b, 0, 4) !== "GIF8") return null;
  return { width: u16le(b, 6), height: u16le(b, 8), format: "gif" };
}

function readWebp(b: Uint8Array): ImageDimensions | null {
  if (b.length < 30) return null;
  if (ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 12) !== "WEBP") return null;

  const chunk = ascii(b, 12, 16);

  if (chunk === "VP8X") {
    // Rozszerzony WebP: wymiary jako 24-bitowe LE, zapisane jako „wymiar − 1".
    const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width: w, height: h, format: "webp" };
  }
  if (chunk === "VP8L") {
    // Bezstratny: 14 bitów na wymiar, upakowane od bajtu 21, też „− 1".
    const packed = u32le(b, 21);
    return {
      width: 1 + (packed & 0x3fff),
      height: 1 + ((packed >> 14) & 0x3fff),
      format: "webp",
    };
  }
  if (chunk === "VP8 ") {
    // Stratny: klatka kluczowa, wymiary od bajtu 26, górne 2 bity to skala.
    return {
      width: u16le(b, 26) & 0x3fff,
      height: u16le(b, 28) & 0x3fff,
      format: "webp",
    };
  }
  return null;
}

function readJpeg(b: Uint8Array): ImageDimensions | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;

  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1];

    // 0xFF jako wypełniacz, 0x01 (TEM) oraz RST0–RST7 i SOI/EOI nie mają ładunku.
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }

    const len = u16be(b, i + 2);
    if (len < 2) return null; // uszkodzony nagłówek — nie zgadujemy

    /*
     * SOF0–SOF15 niosą wymiary ramki. Trzy znaczniki z tego zakresu to co
     * innego i pominięcie ich jest KONIECZNE: 0xC4 to tablice Huffmana,
     * 0xC8 to rozszerzenie JPEG, 0xCC to tablice arytmetyczne. Potraktowanie
     * któregokolwiek jak ramki dałoby wymiary wzięte z przypadkowych bajtów,
     * czyli fałszywy — i zwykle zaniżony — koszt.
     */
    const isStartOfFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;

    if (isStartOfFrame) {
      // Uwaga na kolejność w PLIKU: wysokość stoi przed szerokością.
      return {
        width: u16be(b, i + 7),
        height: u16be(b, i + 5),
        format: "jpeg",
      };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * Wymiary obrazu z początkowych bajtów pliku, albo `null`, gdy formatu nie
 * rozpoznano lub nagłówek jest niekompletny.
 *
 * 🔴 `null` znaczy „nie wiem", nigdy „zero". Wywołujący MUSI to rozróżnić:
 * przyjęcie zerowych wymiarów dałoby zerowy koszt, czyli szacunek obiecujący
 * darmową analizę. `lib/image-cost.ts` traktuje nieznane wymiary jako
 * najgorszy przypadek dla danej warstwy.
 */
export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  const found =
    readPng(bytes) ?? readGif(bytes) ?? readWebp(bytes) ?? readJpeg(bytes);
  if (!found) return null;
  // Wymiar 0 albo ujemny znaczy, że trafiliśmy w nie ten bajt — lepiej „nie wiem".
  if (!(found.width > 0) || !(found.height > 0)) return null;
  return found;
}

/**
 * Typ pliku dla Allegro rozpoznany z BAJTÓW (nagłówka), nie z deklaracji
 * przeglądarki. Allegro przyjmuje JPEG, PNG i WEBP; GIF i nierozpoznany plik
 * = `null` (odmowa przed wysyłką). Plik z rozszerzeniem .jpg, który jest
 * PNG-iem, poleci z poprawnym `Content-Type`.
 */
export function allegroImageTypeFromBytes(
  bytes: Uint8Array,
): "image/jpeg" | "image/png" | "image/webp" | null {
  const dims = readImageDimensions(bytes);
  if (!dims) return null;
  if (dims.format === "jpeg") return "image/jpeg";
  if (dims.format === "png") return "image/png";
  if (dims.format === "webp") return "image/webp";
  return null;
}
