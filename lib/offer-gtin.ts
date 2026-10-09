/**
 * Odczyt kodu GTIN (EAN/ISBN/ISSN) z surowej oferty Allegro — CZYSTA logika.
 *
 * Wydzielone z `lib/dedup-fetch.ts` (09.10), żeby z tej samej logiki korzystał
 * indeks „Zmiany zdjęć po EAN" i dało się ją testować bez warstwy sieciowej.
 * Zachowanie bez zmian — `lib/dedup-fetch.ts` reeksportuje te nazwy.
 */
import type { EanSource } from "@/types";

/**
 * Parametry Allegro niosące kod GTIN. Potwierdzone w dokumentacji („Parametr GTIN
 * w ofertach oraz produktach"): EAN = 225693, ISBN = 245669, ISSN = 245673.
 * Rozpoznajemy je też po fladze `options.isGTIN` i po nazwie — Allegro może
 * dodać kolejne identyfikatory, a sztywna lista trzech id-ków by ich nie objęła.
 */
export const GTIN_PARAMETER_IDS = ["225693", "245669", "245673"];

const GTIN_NAME_RE = /\b(ean|gtin|isbn|issn)\b/i;

export interface RawParameter {
  id?: unknown;
  name?: unknown;
  values?: unknown;
  valuesLabels?: unknown;
  options?: { isGTIN?: unknown };
}

/** Czy ten parametr oferty/produktu niesie kod GTIN. */
export function isGtinParameter(param: RawParameter): boolean {
  if (param?.options?.isGTIN === true) return true;
  if (GTIN_PARAMETER_IDS.includes(String(param?.id ?? ""))) return true;
  return GTIN_NAME_RE.test(String(param?.name ?? ""));
}

/**
 * Wszystkie niepuste wartości parametru (`values` mają pierwszeństwo nad etykietami).
 *
 * 🔴 Zwracamy LISTĘ, nie pierwszy element. Parametr GTIN bywa WIELOWARTOŚCIOWY —
 * tak Allegro opisuje ofertę niosącą kilka kodów (np. komplet). Poprzednia wersja
 * brała po cichu pierwszą wartość, więc taka oferta trafiała do grupy EAN-u
 * swojego PIERWSZEGO składnika i wyglądała tam jak zwykły duplikat. Liczba
 * wartości jedzie dalej w `eanValueCount` i podnosi status grupy.
 */
export function allParameterValues(param: RawParameter): string[] {
  const out: string[] = [];
  for (const key of ["values", "valuesLabels"] as const) {
    const list = param?.[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const text = String(item ?? "").trim();
      if (text && !out.includes(text)) out.push(text);
    }
    if (out.length > 0) break; // `values` wygrywa z etykietami
  }
  return out;
}

export function findGtinInParameters(params: unknown): { value: string; count: number } | null {
  if (!Array.isArray(params)) return null;
  for (const param of params) {
    const p = param as RawParameter;
    if (isGtinParameter(p)) {
      const values = allParameterValues(p);
      if (values.length > 0) return { value: values[0], count: values.length };
    }
  }
  return null;
}

export interface EanCandidate {
  raw: string;
  source: EanSource;
  /** Ile wartości niósł parametr, z którego wzięto kod (1 = jednoznaczny). */
  valueCount: number;
}

/**
 * Zbiera WSZYSTKIE możliwe źródła EAN-u z oferty, w kolejności zaufania.
 *
 * Czytamy wszystkie, a nie jedno, bo Allegro jest w trakcie migracji: stare pole
 * `ean` jest już tylko do odczytu i ma zostać usunięte, a nowe oferty trzymają
 * kod w parametrze. Wybranie jednego źródła „na wyczucie" oznaczałoby ciche
 * pominięcie części ofert — a oferta bez rozpoznanego EAN-u jest dla dedupu
 * niewidoczna (decyzja D-2 w docs/dedup/DECISIONS.md).
 */
export function collectEanCandidates(offer: unknown): EanCandidate[] {
  const o = offer as {
    parameters?: unknown;
    ean?: unknown;
    productSet?: unknown;
  };
  const candidates: EanCandidate[] = [];

  const fromParameters = findGtinInParameters(o?.parameters);
  if (fromParameters) {
    candidates.push({
      raw: fromParameters.value,
      source: "parameter",
      valueCount: fromParameters.count,
    });
  }

  const legacy = String(o?.ean ?? "").trim();
  if (legacy) candidates.push({ raw: legacy, source: "legacyField", valueCount: 1 });

  if (Array.isArray(o?.productSet)) {
    for (const entry of o.productSet) {
      const product = (entry as { product?: unknown })?.product as
        | { id?: unknown; idType?: unknown; parameters?: unknown }
        | undefined;
      if (!product) continue;

      const fromProduct = findGtinInParameters(product.parameters);
      if (fromProduct) {
        candidates.push({
          raw: fromProduct.value,
          source: "productParameter",
          valueCount: fromProduct.count,
        });
      }
      // Gdy ofertę powiązano z produktem PO KODZIE GTIN, `product.id` JEST kodem.
      if (String(product.idType ?? "").toUpperCase() === "GTIN") {
        const id = String(product.id ?? "").trim();
        if (id) candidates.push({ raw: id, source: "productId", valueCount: 1 });
      }
    }
  }

  return candidates;
}
