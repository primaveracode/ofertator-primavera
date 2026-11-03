/**
 * Werdykt miniatury oferty — CZYSTY moduł. Łączy sygnały z pikseli
 * (lib/thumbnail-heuristics.ts) i oceny modelu (lib/thumbnail-contract.ts)
 * w jeden z czterech wyników ze zlecenia i wskazuje zdjęcie-kandydata:
 *
 *  OK             — miniatura spełnia zasady (białe tło, sam produkt, bez nakładek),
 *  ZLA_KOLEJNOSC  — w galerii JEST dobry packshot na białym, ale nie na 1. miejscu
 *                   (ścieżka A: tylko zmiana kolejności, nic nie wgrywamy),
 *  DO_OBROBKI     — jest packshot, ale z niewłaściwym tłem albo nakładką
 *                   (ścieżka B: wymiana tła w etapie 2),
 *  BRAK_PACKSHOTU — w galerii nie ma zdjęcia samego produktu
 *                   (ścieżka C: katalog Allegro albo „wymaga zdjęcia").
 *
 * Stany przejściowe: DO_KLASYFIKACJI (piksele nie rozstrzygają — potrzebny
 * model) i NIE_SPRAWDZONO (awaria: zdjęcie nieczytelne, model nie ocenił).
 *
 * 🔴 O BIELI TŁA ROZSTRZYGAJĄ PIKSELE, NIE MODEL. Model nie odróżni 247 od
 * 255; heurystyka tak. Ocena tła z modelu służy wyłącznie jako zapas, gdy
 * pikseli nie udało się odczytać — i wtedy wynik jest „niskiej pewności".
 *
 * 🔴 AWARIA NIE UDAJE WYNIKU. Zdjęcie bez oceny nie może zostać kandydatem,
 * a miniatura bez oceny i bez białego tła daje NIE_SPRAWDZONO, nie „OK".
 */
import type { BackgroundClass } from "@/lib/thumbnail-heuristics";
import { BACKGROUND_LABEL } from "@/lib/thumbnail-heuristics";
import type { AiImageClass, ImageType } from "@/lib/thumbnail-contract";
import { IMAGE_TYPE_LABEL } from "@/lib/thumbnail-contract";

export type ThumbnailVerdict = "OK" | "ZLA_KOLEJNOSC" | "DO_OBROBKI" | "BRAK_PACKSHOTU";
export type DecisionState = ThumbnailVerdict | "DO_KLASYFIKACJI" | "NIE_SPRAWDZONO";

/** Sygnały jednego zdjęcia galerii (kolejność tablicy = kolejność w ofercie). */
export interface GalleryImageSignals {
  url: string;
  /** Klasa tła z pikseli; `null` = zdjęcia nie udało się odczytać. */
  bg: BackgroundClass | null;
  /** Udział bieli w tle (0–1) — do rozstrzygania remisów między kandydatami. */
  whiteShare?: number;
  /** Ocena modelu; `undefined` = nie pytano, `null` = model nie ocenił (awaria). */
  ai?: AiImageClass | null;
}

export interface OfferDecision {
  state: DecisionState;
  /** Skąd werdykt: same piksele czy piksele + model. */
  source: "heuristic" | "model" | null;
  /** Indeks (od 0) zdjęcia-kandydata na miniaturę — dla ZLA_KOLEJNOSC i DO_OBROBKI. */
  candidateIndex: number | null;
  /** Uzasadnienia po polsku, w kolejności ważności. */
  reasons: string[];
  /** Pewność modelu poniżej progu albo tło ocenione bez pikseli → do ręcznej oceny. */
  lowConfidence: boolean;
  /** Kandydat ma nakładkę (napis/logo) — etap 2 musi sprawdzić, czy leży poza produktem. */
  candidateHasOverlay: boolean;
}

export interface DecideOptions {
  /** Kategoria Erotyka: tylko sam produkt, jedno ujęcie, bez ludzi (zasady Allegro). */
  erotica: boolean;
  /** Pewność modelu (0–1), poniżej której wynik oznaczamy do ręcznej oceny. */
  minConfidence?: number;
}

export const DEFAULT_MIN_CONFIDENCE = 6 / 9;

/** Sito miniatury z samych pikseli: białe tło → OK bez dalszych kosztów. */
export function sieveThumbnail(bg: BackgroundClass | null): "OK" | "CHECK" {
  return bg === "white" ? "OK" : "CHECK";
}

/**
 * Typy, które wolno mieć na miniaturze (poza tłem i nakładkami).
 * 🔴 „back” (tył opakowania: skład, kod kreskowy) NIGDY — ani na miniaturze,
 * ani jako kandydat ścieżek A/B (13.10: tył saszetki trafił na miniaturę).
 */
function typeAllowedOnThumbnail(ai: AiImageClass, erotica: boolean): boolean {
  if (ai.type === "packshot" || ai.type === "packaging_only") return true;
  // Allegro dopuszcza modelkę RAZEM z produktem — ale nie w Erotyce.
  return !erotica && ai.type === "model" && ai.shows_offered_product === true;
}

/** Tło białe wg pikseli; bez pikseli — wg modelu (z niską pewnością). */
function backgroundIsWhite(img: GalleryImageSignals): { white: boolean; fromPixels: boolean } {
  if (img.bg !== null) return { white: img.bg === "white", fromPixels: true };
  return { white: img.ai?.background === "white", fromPixels: false };
}

/** Problemy zdjęcia jako miniatury (pusta lista = zdjęcie dobre na miniaturę). */
export function thumbnailProblems(img: GalleryImageSignals, erotica: boolean): string[] {
  const problems: string[] = [];
  const ai = img.ai;
  const bg = backgroundIsWhite(img);
  if (!bg.white) {
    problems.push(
      img.bg !== null
        ? `tło: ${BACKGROUND_LABEL[img.bg]}`
        : "tło nieodczytane z pikseli i model nie widzi białego",
    );
  }
  if (!ai) return problems;
  if (!typeAllowedOnThumbnail(ai, erotica)) {
    problems.push(
      erotica && ai.type === "model"
        ? "osoba na miniaturze — w Erotyce niedozwolone"
        : `treść: ${IMAGE_TYPE_LABEL[ai.type]}`,
    );
  }
  if (ai.has_text_or_logo_overlay) problems.push("nałożony napis, logo lub ramka");
  if (ai.shows_offered_product === false) problems.push("nie widać produktu z oferty");
  if (erotica && ai.multiple) problems.push("kilka ujęć lub produktów — w Erotyce tylko jedno ujęcie");
  return problems;
}

/**
 * Kandydat ścieżki A (gotowe zdjęcie na 1. miejsce): bez żadnego problemu
 * i z produktem z oferty widocznym NA PEWNO — „nie da się ocenić” (`null`)
 * nie wystarcza, bo na miniaturę trafiłoby zdjęcie, którego nikt nie rozpoznał.
 */
function usableAsThumbnail(img: GalleryImageSignals, erotica: boolean): boolean {
  return !!img.ai && img.ai.shows_offered_product === true && thumbnailProblems(img, erotica).length === 0;
}

/**
 * Zdjęcie, któremu wolno wymienić tło (ścieżka B, też zdjęcie karty w C).
 * 🔴 03.11 (Eveline 18979934061): Haiku nazwał „packshotem” gąbki w aranżacji
 * na fioletowym tle i wycinanie produktu ze SCENY albo z KILKU sztuk w kadrze
 * dawało miniaturę, która nadal nie jest zdjęciem produktu. Takie zdjęcia nie
 * są kandydatami — oferta idzie wtedy do karty produktu albo „wymaga zdjęcia”.
 */
export function processableCandidate(img: GalleryImageSignals): boolean {
  const ai = img.ai;
  if (!ai || img.bg === null) return false;
  if (ai.type !== "packshot" && ai.type !== "packaging_only") return false;
  if (ai.shows_offered_product === false) return false;
  return ai.background !== "scene" && !ai.multiple;
}

const TYPE_RANK: Partial<Record<ImageType, number>> = {
  packshot: 0,
  packaging_only: 1,
  model: 2,
};

/** Łatwość obróbki tła w etapie 2 (mniej = łatwiej). */
const BG_EASE: Record<BackgroundClass, number> = {
  white: 0,
  transparent: 1,
  near_white: 2,
  uniform_color: 3,
  dark: 4,
  mixed: 5,
};

function byBestCandidate(images: GalleryImageSignals[]) {
  return (a: number, b: number): number => {
    const A = images[a];
    const B = images[b];
    const ai = A.ai as AiImageClass;
    const bi = B.ai as AiImageClass;
    return (
      (TYPE_RANK[ai.type] ?? 9) - (TYPE_RANK[bi.type] ?? 9) ||
      Number(ai.multiple) - Number(bi.multiple) ||
      (ai.shows_offered_product === true ? 0 : 1) - (bi.shows_offered_product === true ? 0 : 1) ||
      bi.confidence - ai.confidence ||
      (B.whiteShare ?? 0) - (A.whiteShare ?? 0) ||
      a - b
    );
  };
}

/**
 * Werdykt oferty. `images` to galeria WŁASNYCH zdjęć oferty w kolejności
 * z Allegro (indeks 0 = miniatura).
 */
export function decideOffer(images: GalleryImageSignals[], opts: DecideOptions): OfferDecision {
  const minConfidence = opts.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const base = { candidateIndex: null, lowConfidence: false, candidateHasOverlay: false };

  if (images.length === 0) {
    return { ...base, state: "NIE_SPRAWDZONO", source: null, reasons: ["Oferta nie ma własnych zdjęć."] };
  }

  const thumb = images[0];

  // ---- Bez modelu: rozstrzygają wyłącznie piksele miniatury ----
  if (thumb.ai === undefined) {
    if (thumb.bg === "white") {
      return {
        ...base,
        state: "OK",
        source: "heuristic",
        reasons: ["Miniatura na białym tle (pomiar pikseli). Treści zdjęcia nie sprawdzano."],
      };
    }
    return {
      ...base,
      state: "DO_KLASYFIKACJI",
      source: "heuristic",
      reasons: [
        thumb.bg === null
          ? "Nie udało się odczytać miniatury — potrzebna ocena modelu."
          : `Tło miniatury: ${BACKGROUND_LABEL[thumb.bg]} — potrzebna ocena galerii przez model.`,
      ],
    };
  }

  const failed = images.filter((img) => img.ai === null).length;
  const failedNote = failed > 0 ? [`${failed} ${failed === 1 ? "zdjęcie" : "zdjęć"} bez oceny modelu.`] : [];

  if (thumb.ai === null) {
    if (thumb.bg === "white") {
      return {
        ...base,
        state: "OK",
        source: "heuristic",
        lowConfidence: true,
        reasons: ["Miniatura na białym tle (pomiar pikseli); model jej nie ocenił.", ...failedNote],
      };
    }
    return {
      ...base,
      state: "NIE_SPRAWDZONO",
      source: null,
      reasons: ["Model nie ocenił miniatury, a jej tło nie jest białe.", ...failedNote],
    };
  }

  const thumbProblems = thumbnailProblems(thumb, opts.erotica);
  if (thumbProblems.length === 0) {
    return {
      ...base,
      state: "OK",
      source: "model",
      lowConfidence: thumb.ai.confidence < minConfidence || thumb.bg === null,
      reasons: ["Miniatura zgodna z zasadami.", ...failedNote],
    };
  }
  const thumbNote = `Miniatura: ${thumbProblems.join("; ")}.`;

  // ---- Ścieżka A: dobry packshot na białym dalej w galerii ----
  const goodLater = images
    .map((_, i) => i)
    .filter((i) => i > 0 && usableAsThumbnail(images[i], opts.erotica));
  if (goodLater.length > 0) {
    const best = goodLater.sort(byBestCandidate(images))[0];
    const ai = images[best].ai as AiImageClass;
    return {
      ...base,
      state: "ZLA_KOLEJNOSC",
      source: "model",
      candidateIndex: best,
      lowConfidence: ai.confidence < minConfidence || images[best].bg === null,
      reasons: [
        thumbNote,
        `Zdjęcie ${best + 1} (${IMAGE_TYPE_LABEL[ai.type]}) jest na białym tle — wystarczy przenieść je na 1. miejsce.`,
        ...failedNote,
      ],
    };
  }

  // ---- Ścieżka B: packshot jest, ale tło albo nakładka do poprawy ----
  const processable = images
    .map((_, i) => i)
    .filter((i) => {
      const img = images[i];
      if (!processableCandidate(img)) return false;
      return img.bg !== "white" || (img.ai as AiImageClass).has_text_or_logo_overlay;
    });
  if (processable.length > 0) {
    const best = processable.sort((a, b) => {
      const A = images[a];
      const B = images[b];
      const aa = A.ai as AiImageClass;
      const bb = B.ai as AiImageClass;
      return (
        Number(aa.has_text_or_logo_overlay) - Number(bb.has_text_or_logo_overlay) ||
        BG_EASE[A.bg as BackgroundClass] - BG_EASE[B.bg as BackgroundClass] ||
        byBestCandidate(images)(a, b)
      );
    })[0];
    const img = images[best];
    const ai = img.ai as AiImageClass;
    const reasons = [
      thumbNote,
      `Zdjęcie ${best + 1} (${IMAGE_TYPE_LABEL[ai.type]}), tło: ${BACKGROUND_LABEL[img.bg as BackgroundClass]} — do wymiany tła na białe (etap 2).`,
    ];
    if (ai.has_text_or_logo_overlay) {
      reasons.push(
        "Na zdjęciu jest nałożony napis lub logo: zostanie usunięty tylko, jeśli leży poza produktem; inaczej oferta trafi do „wymaga zdjęcia”.",
      );
    }
    return {
      ...base,
      state: "DO_OBROBKI",
      source: "model",
      candidateIndex: best,
      lowConfidence: ai.confidence < minConfidence,
      candidateHasOverlay: ai.has_text_or_logo_overlay,
      reasons: [...reasons, ...failedNote],
    };
  }

  return {
    ...base,
    state: "BRAK_PACKSHOTU",
    source: "model",
    lowConfidence: failed > 0,
    reasons: [
      thumbNote,
      "W galerii nie ma zdjęcia samego produktu, które można wstawić albo obrobić (aranżacje, sceny i kilka sztuk w kadrze się nie liczą) — etap 2 sprawdzi katalog Allegro (EAN), a gdy tam też nic nie ma: „wymaga zdjęcia”.",
      ...failedNote,
    ],
  };
}

/** Czy ścieżka kategorii (nazwy od korzenia) należy do Erotyki. */
export function isEroticaCategoryPath(names: readonly string[]): boolean {
  return names.some((n) => n.trim().toLowerCase() === "erotyka");
}

export const STATE_LABEL: Record<DecisionState, string> = {
  OK: "OK",
  ZLA_KOLEJNOSC: "zła kolejność",
  DO_OBROBKI: "do obróbki",
  BRAK_PACKSHOTU: "brak packshotu",
  DO_KLASYFIKACJI: "do oceny modelem",
  NIE_SPRAWDZONO: "nie sprawdzono",
};
