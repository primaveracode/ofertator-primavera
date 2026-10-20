/*
 * Testy odczytu wymiarów obrazu z nagłówka (`lib/image-dimensions.ts`).
 *
 * Nagłówki budujemy SYNTETYCZNIE, bajt po bajcie — dzięki temu test nie
 * potrzebuje ani sieci, ani plików binarnych w repo, a przede wszystkim
 * sprawdza dokładnie te miejsca, w których łatwo o pomyłkę: kolejność
 * bajtów, przesunięcia i znaczniki JPEG, które NIE są ramką obrazu.
 *
 * Dlaczego to ma własny plik testów: wymiary sterują kosztem analizy
 * (`lib/image-cost.ts`), więc błąd o jeden bajt w przesunięciu daje fałszywy
 * rachunek, a nie widoczną awarię.
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/image-dimensions.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const dim = require(path.join(OUT, "image-dimensions.js"));

let pass = 0;
const failures = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}

/* ---------- Budowniczowie syntetycznych nagłówków ---------- */

function png(width, height) {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // sygnatura
  b.set([0, 0, 0, 13], 8); // długość chunku IHDR
  b.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  new DataView(b.buffer).setUint32(16, width, false);
  new DataView(b.buffer).setUint32(20, height, false);
  return b;
}

function gif(width, height) {
  const b = new Uint8Array(13);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // "GIF89a"
  new DataView(b.buffer).setUint16(6, width, true);
  new DataView(b.buffer).setUint16(8, height, true);
  return b;
}

function webpVp8x(width, height) {
  const b = new Uint8Array(32);
  b.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  b.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  b.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  const w = width - 1;
  const h = height - 1;
  b.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 24);
  b.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 27);
  return b;
}

function webpVp8l(width, height) {
  const b = new Uint8Array(32);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  b.set([0x56, 0x50, 0x38, 0x4c], 12); // "VP8L"
  const packed = ((height - 1) << 14) | (width - 1);
  new DataView(b.buffer).setUint32(21, packed >>> 0, true);
  return b;
}

function webpVp8(width, height) {
  const b = new Uint8Array(32);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  b.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
  new DataView(b.buffer).setUint16(26, width, true);
  new DataView(b.buffer).setUint16(28, height, true);
  return b;
}

/**
 * JPEG z opcjonalnymi segmentami PRZED ramką obrazu. `before` to lista
 * [znacznik, długośćŁadunku] — służy do sprawdzenia, czy parser poprawnie
 * przeskakuje segmenty, zamiast czytać z pierwszego napotkanego 0xFF.
 */
function jpeg(width, height, before = [], sofMarker = 0xc0) {
  const parts = [[0xff, 0xd8]];
  for (const [marker, payloadLen] of before) {
    const seg = [0xff, marker, (payloadLen + 2) >> 8, (payloadLen + 2) & 0xff];
    for (let i = 0; i < payloadLen; i++) seg.push(0x00);
    parts.push(seg);
  }
  parts.push([
    0xff,
    sofMarker,
    0x00,
    0x11, // długość segmentu SOF = 17
    0x08, // precyzja
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    ...new Array(9).fill(0x00),
  ]);
  return new Uint8Array(parts.flat());
}

/* ---------- PNG ---------- */
check("PNG 1200x800", dim.readImageDimensions(png(1200, 800)), {
  width: 1200,
  height: 800,
  format: "png",
});
check("PNG 1x1", dim.readImageDimensions(png(1, 1)), {
  width: 1,
  height: 1,
  format: "png",
});
// Duże wymiary muszą przeżyć konwersję na liczbę bez znaku.
check("PNG 40000x30000 (bit znaku)", dim.readImageDimensions(png(40000, 30000)), {
  width: 40000,
  height: 30000,
  format: "png",
});

/* ---------- GIF ---------- */
check("GIF 640x480 (little-endian)", dim.readImageDimensions(gif(640, 480)), {
  width: 640,
  height: 480,
  format: "gif",
});

/* ---------- WebP, trzy warianty ---------- */
check("WebP VP8X 2560x1440", dim.readImageDimensions(webpVp8x(2560, 1440)), {
  width: 2560,
  height: 1440,
  format: "webp",
});
check("WebP VP8L 800x600", dim.readImageDimensions(webpVp8l(800, 600)), {
  width: 800,
  height: 600,
  format: "webp",
});
check("WebP VP8 (stratny) 1024x768", dim.readImageDimensions(webpVp8(1024, 768)), {
  width: 1024,
  height: 768,
  format: "webp",
});

/* ---------- JPEG ---------- */
check("JPEG 2000x1500, SOF od razu", dim.readImageDimensions(jpeg(2000, 1500)), {
  width: 2000,
  height: 1500,
  format: "jpeg",
});

// Realny plik z aparatu: APP0 (JFIF) i APP1 (EXIF) przed ramką.
check(
  "JPEG z segmentami APP0 i APP1 przed ramką",
  dim.readImageDimensions(jpeg(2560, 2560, [[0xe0, 14], [0xe1, 1000]])),
  { width: 2560, height: 2560, format: "jpeg" },
);

// SOF2 = JPEG progresywny. Allegro takie przyjmuje, więc musi działać.
check(
  "JPEG progresywny (SOF2)",
  dim.readImageDimensions(jpeg(1200, 1200, [], 0xc2)),
  { width: 1200, height: 1200, format: "jpeg" },
);

/*
 * 🔴 NAJWAŻNIEJSZY TEST TEGO PLIKU.
 * 0xC4 (tablice Huffmana), 0xC8 i 0xCC leżą w zakresie 0xC0–0xCF, ale NIE są
 * ramkami obrazu. Parser, który by ich nie pominął, odczytałby wymiary
 * z przypadkowych bajtów tablicy — i zwróciłby liczby wyglądające sensownie.
 * Błąd nie objawiłby się awarią, tylko zaniżonym rachunkiem.
 */
check(
  "JPEG: 0xC4 (Huffman) NIE jest mylony z ramką",
  dim.readImageDimensions(jpeg(1600, 900, [[0xc4, 400]])),
  { width: 1600, height: 900, format: "jpeg" },
);
check(
  "JPEG: 0xCC (tablice arytmetyczne) NIE jest mylony z ramką",
  dim.readImageDimensions(jpeg(1600, 900, [[0xcc, 60]])),
  { width: 1600, height: 900, format: "jpeg" },
);
check(
  "JPEG: 0xC8 NIE jest mylony z ramką",
  dim.readImageDimensions(jpeg(1600, 900, [[0xc8, 40]])),
  { width: 1600, height: 900, format: "jpeg" },
);

/* ---------- „Nie wiem" to nie „zero" ---------- */
check("pusty bufor → null", dim.readImageDimensions(new Uint8Array(0)), null);
check(
  "losowe bajty → null",
  dim.readImageDimensions(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])),
  null,
);
check(
  "obcięty nagłówek PNG → null",
  dim.readImageDimensions(png(100, 100).slice(0, 18)),
  null,
);
check(
  "PNG z zerowymi wymiarami → null (nie {0,0})",
  dim.readImageDimensions(png(0, 0)),
  null,
);
check(
  "JPEG bez ramki obrazu → null",
  dim.readImageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)])),
  null,
);
check(
  "RIFF, ale nie WEBP → null",
  dim.readImageDimensions(
    (() => {
      const b = webpVp8x(100, 100);
      b.set([0x41, 0x56, 0x49, 0x20], 8); // "AVI "
      return b;
    })(),
  ),
  null,
);

/* ---------- Typ pliku dla Allegro z bajtów (podmiana zdjęć, P3) ---------- */
check("typ z bajtów: JPEG", dim.allegroImageTypeFromBytes(jpeg(600, 600)), "image/jpeg");
check("typ z bajtów: PNG (choćby plik nazywał się .jpg)", dim.allegroImageTypeFromBytes(png(600, 600)), "image/png");
check("typ z bajtów: WEBP", dim.allegroImageTypeFromBytes(webpVp8x(600, 600)), "image/webp");
check("typ z bajtów: GIF → odmowa (Allegro go nie przyjmuje)", dim.allegroImageTypeFromBytes(gif(600, 600)), null);
check("typ z bajtów: tekst → odmowa", dim.allegroImageTypeFromBytes(new TextEncoder().encode("to nie jest obraz")), null);

/* ---------- Podsumowanie ---------- */
console.log(`\nimage-dimensions: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
