/**
 * Plan poprawki miniatury („Poprawa miniatur", etap 2) — CZYSTY moduł.
 *
 * Dla oferty z werdyktem z etapu 1 wybieramy pierwszą pasującą ścieżkę:
 *   A  ZLA_KOLEJNOSC  → kandydat na 1. miejsce, reszta w niezmienionej kolejności
 *   B  DO_OBROBKI     → kandydat z wymienionym tłem na 1. miejsce; oryginał ZOSTAJE
 *                       w galerii (P-4 A), chyba że galeria jest pełna — wtedy
 *                       nowa wersja zastępuje swój oryginał (11.8-1 A)
 *   C  BRAK_PACKSHOTU → zdjęcie z karty produktu Allegro (gotowy packshot na białym
 *                       — istniejący adres; z innym tłem — przez ścieżkę B);
 *                       brak packshotu → „wymaga zdjęcia". Nigdy nie generujemy
 *                       zdjęcia produktu.
 *
 * Etap 2 tylko PROPONUJE — nic nie jest zapisywane w Allegro (publikacja = etap 4).
 */
import type { QcIssue, QcResult } from "@/lib/thumbnail-qc";
import {
  thumbnailProblems,
  type DecisionState,
  type GalleryImageSignals,
} from "@/lib/thumbnail-verdict";

export type FixPath = "A" | "B" | "C";

export type FixStatus =
  /** Propozycja gotowa do akceptacji (etap 4). */
  | "READY"
  /** Kontrola jakości nie przeszła — do ręcznej weryfikacji. */
  | "REVIEW"
  /** Nie ma z czego zrobić miniatury — lista do ręcznej poprawy. */
  | "NEEDS_PHOTO"
  /** Wymaga decyzji człowieka (np. kilka produktów pod jednym EAN, pełna galeria). */
  | "NEEDS_DECISION"
  /** Awaria (zdjęcie nieczytelne, błąd Allegro) — można ponowić. */
  | "FAILED";

export const FIX_STATUS_LABEL: Record<FixStatus, string> = {
  READY: "gotowe do akceptacji",
  REVIEW: "do ręcznej weryfikacji",
  NEEDS_PHOTO: "wymaga zdjęcia",
  NEEDS_DECISION: "wymaga decyzji",
  FAILED: "błąd przygotowania",
};

export const FIX_PATH_LABEL: Record<FixPath, string> = {
  A: "A · zmiana kolejności",
  B: "B · wymiana tła",
  C: "C · zdjęcie z karty produktu",
};

/** Znacznik nowego zdjęcia w proponowanej kolejności (adres powstanie przy publikacji). */
export const NEW_IMAGE = "@nowa-miniatura";

/** Ścieżka naprawy dla werdyktu z etapu 1 (`null` — nic do naprawy albo za wcześnie). */
export function fixPathFor(state: DecisionState): FixPath | null {
  if (state === "ZLA_KOLEJNOSC") return "A";
  if (state === "DO_OBROBKI") return "B";
  if (state === "BRAK_PACKSHOTU") return "C";
  return null;
}

/**
 * Ścieżka A: kandydat na 1. miejsce, pozostałe zdjęcia w niezmienionej
 * kolejności względnej. Kandydat 0 → bez zmian.
 */
export function planReorder(images: readonly string[], candidateIndex: number): string[] {
  if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= images.length) {
    throw new Error(`Indeks kandydata ${candidateIndex} spoza galerii (${images.length} zdjęć).`);
  }
  if (candidateIndex === 0) return [...images];
  return [images[candidateIndex], ...images.slice(0, candidateIndex), ...images.slice(candidateIndex + 1)];
}

export type InsertPlan =
  | { ok: true; order: string[]; replaced: string | null }
  | { ok: false; reason: string };

/**
 * Ścieżki B i C: nowe zdjęcie na 1. miejscu, reszta galerii zostaje.
 * Limit Allegro (16) obejmuje zdjęcia z karty produktu.
 *  - B (`originalIndex` = obrabiane zdjęcie): przy pełnej galerii nowa wersja
 *    zastępuje swój oryginał (decyzja 11.8-1 A),
 *  - C (`originalIndex` = null): przy pełnej galerii — decyzja człowieka.
 */
export function planInsertNew(
  images: readonly string[],
  opts: { newImage: string; originalIndex: number | null; catalogCount: number; maxImages: number },
): InsertPlan {
  const { newImage, originalIndex, catalogCount, maxImages } = opts;
  if (originalIndex !== null && (originalIndex < 0 || originalIndex >= images.length)) {
    throw new Error(`Indeks oryginału ${originalIndex} spoza galerii (${images.length} zdjęć).`);
  }
  if (images.length + catalogCount + 1 <= maxImages) {
    return { ok: true, order: [newImage, ...images], replaced: null };
  }
  if (originalIndex === null) {
    return {
      ok: false,
      reason: `Galeria pełna (${images.length} zdjęć oferty + ${catalogCount} z karty produktu, limit ${maxImages}) — trzeba zdecydować, które zdjęcie usunąć.`,
    };
  }
  const rest = images.filter((_, i) => i !== originalIndex);
  return { ok: true, order: [newImage, ...rest], replaced: images[originalIndex] };
}

export type CatalogChoice =
  | { kind: "use"; index: number }
  | { kind: "process"; index: number }
  | { kind: "none"; reason: string };

/**
 * Ścieżka C: wybór zdjęcia z karty produktu. Ta sama reguła co dla miniatury
 * (lib/thumbnail-verdict.ts): zdjęcie bez problemów → użyj adresu; packshot
 * z innym tłem (bez napisów, widać produkt) → ścieżka B; inaczej „wymaga zdjęcia".
 */
export function chooseCatalogImage(images: GalleryImageSignals[], erotica: boolean): CatalogChoice {
  if (images.length === 0) return { kind: "none", reason: "Karta produktu nie ma zdjęć." };
  for (let i = 0; i < images.length; i++) {
    if (images[i].ai && thumbnailProblems(images[i], erotica).length === 0) return { kind: "use", index: i };
  }
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const ai = img.ai;
    if (!ai || img.bg === null) continue;
    if (ai.type !== "packshot" && ai.type !== "packaging_only") continue;
    if (ai.shows_offered_product === false || ai.has_text_or_logo_overlay) continue;
    if (erotica && ai.multiple) continue;
    return { kind: "process", index: i };
  }
  const unrated = images.filter((img) => !img.ai).length;
  return {
    kind: "none",
    reason:
      unrated === images.length
        ? "Zdjęcia karty produktu nie zostały ocenione."
        : "Karta produktu nie ma packshotu, którego dałoby się użyć jako miniatury.",
  };
}

/** Status propozycji ścieżki B z kontroli jakości (przed i po kompresji). */
export function statusFromQc(
  qc: Pick<QcResult, "failures" | "warnings">,
  encodedFailures: QcIssue[],
): { status: FixStatus; lowConfidence: boolean; reasons: string[] } {
  const failures = [...qc.failures, ...encodedFailures];
  if (failures.some((f) => f.code === "overlay_not_removed")) {
    return { status: "NEEDS_PHOTO", lowConfidence: true, reasons: failures.map((f) => f.message) };
  }
  if (failures.length > 0) {
    return {
      status: "REVIEW",
      lowConfidence: true,
      reasons: [...failures.map((f) => f.message), ...qc.warnings.map((w) => w.message)],
    };
  }
  return {
    status: "READY",
    lowConfidence: qc.warnings.length > 0,
    reasons: qc.warnings.map((w) => w.message),
  };
}
