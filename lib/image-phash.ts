/**
 * Hash percepcyjny zdjęcia (pHash, 64 bity) — CZYSTY moduł: bez sieci,
 * bez DOM, bez bibliotek. Działa tak samo w przeglądarce (Web Worker),
 * na serwerze i w testach.
 *
 * Po co: to samo zdjęcie wisi w wielu ofertach i na wielu kontach (kopie
 * ofert mają RÓŻNE adresy, bo kopiowanie wgrywa plik od nowa). Klucz po
 * adresie nie rozpozna tej samej treści — hash percepcyjny tak, więc wynik
 * klasyfikacji modelu płacimy raz na zdjęcie, a nie raz na ofertę.
 *
 * Algorytm (klasyczny pHash):
 *  1. obraz → odcienie szarości 32×32 (średnia z obszaru, przezroczystość
 *     nałożona na BIEL — tak samo jak pokazuje ją Allegro),
 *  2. dwuwymiarowa DCT-II, z której bierzemy 8×8 najniższych częstotliwości,
 *  3. bit = współczynnik większy od mediany (mediana bez składowej stałej).
 *
 * ⚠️ Hash jest odporny na przeskalowanie i rekompresję JPEG, ale NIE jest
 * kryptograficzny: dwa różne zdjęcia mogą dać ten sam hash (np. konturówki
 * w odcieniach 03 i 04 w małej rozdzielczości). Dlatego cache klasyfikacji
 * łączy hash z TYTUŁEM oferty (patrz lib/thumbnail-contract.ts), a wynik
 * obróbki zdjęcia (etap 2) ma klucz po SHA-256 bajtów, nie po pHash.
 */

/** Obraz jako surowe piksele RGBA (np. `ImageData`). */
export interface RgbaImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

const HASH_GRID = 32;
const HASH_LOW = 8;

/** Jasność piksela (BT.601) po nałożeniu na białe tło. */
function lumaOnWhite(r: number, g: number, b: number, a: number): number {
  const alpha = a / 255;
  const rr = r * alpha + 255 * (1 - alpha);
  const gg = g * alpha + 255 * (1 - alpha);
  const bb = b * alpha + 255 * (1 - alpha);
  return 0.299 * rr + 0.587 * gg + 0.114 * bb;
}

/**
 * Odcienie szarości w siatce `size`×`size` — średnia z prostokąta źródła.
 * Deterministyczna (bez zależności od algorytmu skalowania przeglądarki).
 */
export function grayscaleGrid(img: RgbaImage, size: number): Float64Array {
  const { data, width, height } = img;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    throw new Error("Nieprawidłowe dane obrazu.");
  }
  const out = new Float64Array(size * size);
  for (let ty = 0; ty < size; ty++) {
    const y0 = Math.floor((ty * height) / size);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / size));
    for (let tx = 0; tx < size; tx++) {
      const x0 = Math.floor((tx * width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / size));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < Math.min(y1, height); y++) {
        let i = (y * width + x0) * 4;
        for (let x = x0; x < Math.min(x1, width); x++, i += 4) {
          sum += lumaOnWhite(data[i], data[i + 1], data[i + 2], data[i + 3]);
          n++;
        }
      }
      out[ty * size + tx] = n > 0 ? sum / n : 255;
    }
  }
  return out;
}

let cosTable: Float64Array | null = null;
/** cos((2x+1)uπ / 2N) dla N = 32, u < 8 — liczone raz. */
function dctCos(): Float64Array {
  if (cosTable) return cosTable;
  const t = new Float64Array(HASH_LOW * HASH_GRID);
  for (let u = 0; u < HASH_LOW; u++) {
    for (let x = 0; x < HASH_GRID; x++) {
      t[u * HASH_GRID + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * HASH_GRID));
    }
  }
  cosTable = t;
  return t;
}

/** pHash jako 16 znaków szesnastkowych (64 bity). */
export function perceptualHash(img: RgbaImage): string {
  const g = grayscaleGrid(img, HASH_GRID);
  const c = dctCos();
  const coeffs = new Float64Array(HASH_LOW * HASH_LOW);
  for (let v = 0; v < HASH_LOW; v++) {
    for (let u = 0; u < HASH_LOW; u++) {
      let s = 0;
      for (let y = 0; y < HASH_GRID; y++) {
        const cy = c[v * HASH_GRID + y];
        const row = y * HASH_GRID;
        for (let x = 0; x < HASH_GRID; x++) {
          s += g[row + x] * c[u * HASH_GRID + x] * cy;
        }
      }
      coeffs[v * HASH_LOW + u] = s;
    }
  }
  // Mediana bez składowej stałej (DC = jasność całości, zdominowałaby próg).
  const ac = Array.from(coeffs.slice(1)).sort((a, b) => a - b);
  const median = (ac[31] + ac[32]) / 2;
  let hex = "";
  for (let nib = 0; nib < 16; nib++) {
    let value = 0;
    for (let bit = 0; bit < 4; bit++) {
      value = (value << 1) | (coeffs[nib * 4 + bit] > median ? 1 : 0);
    }
    hex += value.toString(16);
  }
  return hex;
}

/** Odległość Hamminga dwóch hashy szesnastkowych równej długości. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) {
    throw new Error("Hashe mają różną długość.");
  }
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}
