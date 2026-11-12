/**
 * Odcisk CAŁEGO opisu oferty — CZYSTA logika (bez sieci, bez AI), działa
 * także w przeglądarce.
 *
 * Po co: zapis opisu (zakładka 05) porównywał z bieżącą ofertą wyłącznie
 * ZDJĘCIA. Gdy między podglądem a zapisem ktoś zmienił treść (blok z zakładki
 * 07, ręczna poprawka w panelu Allegro), zapis po cichu ją nadpisywał. Odcisk
 * oryginału z podglądu porównany ze świeżym odczytem wyłapuje każdą taką zmianę.
 *
 * Drugie zastosowanie: odczyt POTWIERDZAJĄCY po PATCH-u (zasada domu nr 1) —
 * opis odczytany po zapisie musi mieć ten sam odcisk co wysłany.
 *
 * Postać kanoniczna sekcji pochodzi z `lib/content-blocks.ts` (ta sama, której
 * używa wycofywanie bloków): HTML znormalizowany do podzbioru Allegro, encje
 * zdekodowane, cudzysłowy typograficzne ujednolicone, białe znaki zwinięte,
 * adres zdjęcia bez query i kotwicy. Dzięki temu kanonizacja HTML po stronie
 * Allegro nie daje fałszywych alarmów, a każda realna zmiana treści — tak.
 */
import { canonicalizeSection, fingerprintAll, sha256Hex, stableStringify } from "@/lib/content-blocks";
import type { AllegroDescription } from "@/types";

/** Odcisk oferty bez opisu — stały, żeby „brak opisu" też dało się porównać. */
export const EMPTY_DESCRIPTION_FINGERPRINT = "brak-opisu";

export function descriptionFingerprint(
  description: AllegroDescription | null | undefined,
): string {
  if (!description || !Array.isArray(description.sections) || description.sections.length === 0) {
    return EMPTY_DESCRIPTION_FINGERPRINT;
  }
  return sha256Hex(stableStringify(fingerprintAll(description)));
}

/**
 * Odcisk ŚCISŁY: jak `descriptionFingerprint`, ale cudzysłowy typograficzne („ ” ‘ ’ « »)
 * NIE są ujednolicane. Tylko do odczytu potwierdzającego zmiany, którą zwykły odcisk
 * uznaje za „bez zmian” (np. zamiana samych cudzysłowów) — inaczej odczyt potwierdzał
 * zapis, który do Allegro nie doszedł (audyt 10.11, L16).
 */
export function descriptionFingerprintStrict(
  description: AllegroDescription | null | undefined,
): string {
  if (!description || !Array.isArray(description.sections) || description.sections.length === 0) {
    return EMPTY_DESCRIPTION_FINGERPRINT;
  }
  return sha256Hex(
    stableStringify(description.sections.map((s) => sha256Hex(canonicalizeSection(s, { keepQuotes: true })))),
  );
}
