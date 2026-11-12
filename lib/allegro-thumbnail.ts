/**
 * Adres MINIATURY zdjęcia z serwera Allegro — czysta logika (bez sieci).
 *
 * Serwer `*.allegroimg.com` oddaje warianty zdjęcia po zmianie pierwszego segmentu
 * ścieżki: `/original/…` → `/s80/…`. Wybór wariantu jest ZMIERZONY (2026-10-02, 27
 * zdjęć produktów z publicznego listingu): `s80` dał małą wersję w 27/27 (80–128 px,
 * maks. 8 kB), a `s180` w 7/27 zwrócił cały oryginał (do 1080 px, 500 kB) — dlatego
 * większych wariantów nie używamy do miniatur.
 *
 * Powód istnienia: „Duplikaty" pokazywały miniaturę 64 px z oryginału — przy 5000
 * ofert przeglądarka pobierała 1,48 GB zdjęć (docs/PERFORMANCE_AUDIT.md, W4).
 *
 * Przepisujemy WYŁĄCZNIE adresy `https://*.allegroimg.com/{original|sNNN}/…`
 * (host z kropką graniczną — `allegroimg.com.zly.net` nie przejdzie). Każdy inny
 * adres wraca bez zmian, więc w najgorszym razie widać oryginał, a nie pustkę.
 */
export const THUMBNAIL_VARIANT = "s80";

/**
 * Wariant PODGLĄDU (kafel do ~300 px, na którym człowiek ocenia treść zdjęcia).
 * `s512` to wariant, który Allegro oddaje i który dostaje model (lib/image-infographic.ts,
 * sprawdzone 2026-09-30). Powód: kafel pokazujący oryginał trzyma w pamięci karty
 * rozkodowany obraz 4 B/piksel — 1600×1600 px to ~10 MB, 2560×2560 px to ~26 MB NA ZDJĘCIE;
 * kilkaset rozwiniętych zdjęć w „Zaśmieconych" zabijało kartę Chrome (2026-11-12).
 */
export const PREVIEW_VARIANT = "s512";

export function allegroThumbnailUrl(url: string | null | undefined): string | null {
  return allegroVariantUrl(url, THUMBNAIL_VARIANT);
}

/** Jak `allegroThumbnailUrl`, ale wariant podglądu (`s512`). Obcy adres wraca bez zmian. */
export function allegroPreviewUrl(url: string | null | undefined): string | null {
  return allegroVariantUrl(url, PREVIEW_VARIANT);
}

function allegroVariantUrl(url: string | null | undefined, variant: string): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol !== "https:") return url;
  const host = parsed.hostname.toLowerCase();
  if (host !== "allegroimg.com" && !host.endsWith(".allegroimg.com")) return url;
  const parts = parsed.pathname.split("/"); // ["", "original", "hash", ...]
  if (parts.length < 3 || !/^(original|s\d{2,4})$/.test(parts[1])) return url;
  parts[1] = variant;
  parsed.pathname = parts.join("/");
  return parsed.toString();
}
