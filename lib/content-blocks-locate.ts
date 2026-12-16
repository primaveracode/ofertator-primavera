/**
 * Odnajdywanie sekcji bloku w opisie oferty — moduł CZYSTY (bez I/O, bez sieci).
 *
 * 🔴 TO JEST NAJTRUDNIEJSZA CZĘŚĆ MODUŁU I JEGO POWÓD ISTNIENIA.
 * Dodanie bloku do 500 ofert jest łatwe. Wyjęcie go po tygodniu, gdy część
 * opisów ktoś w międzyczasie ręcznie edytował, gdy sekcja przesunęła się
 * o jedną pozycję i gdy tekst został podredagowany — to jest problem, który
 * ten plik rozwiązuje.
 *
 * ŻELAZNA ZASADA: przy jakiejkolwiek niejednoznaczności NIE RUSZAMY OPISU.
 * Zostawienie jednego bloku za dużo jest odwracalne jednym kliknięciem.
 * Wycięcie cudzej sekcji z opisu oferty — nie jest.
 *
 * Czego tu NIE MA i być nie może: przywracania zapisanej kopii opisu jako
 * metody wycofywania. Kopia sprzed zmiany to stan sprzed TYGODNIA — jej zapis
 * skasowałby wszystko, co w międzyczasie zrobił człowiek. Kopie służą wyłącznie
 * diagnostyce i ręcznemu ratunkowi pojedynczej oferty.
 */
import { descriptionHtmlToText } from "@/lib/allegro-description-html";
import {
  canonicalImageUrl,
  canonicalText,
  sectionFingerprint,
} from "@/lib/content-blocks";
import { levenshtein } from "@/lib/dedup-detect";
import type {
  AllegroDescription,
  BlockLocateStrategy,
  DescriptionSection,
} from "@/types";

/**
 * Próg podobieństwa dla bloków tekstowych. 0,9 to ta sama wartość, na której
 * stoi porównywanie tytułów w `lib/dedup-detect.ts` — przepuszcza literówkę
 * i poprawioną odmianę, zatrzymuje przepisany od nowa akapit.
 */
export const TEXT_MATCH_THRESHOLD = 0.9;

export interface LocateInput {
  description: AllegroDescription | null;
  /** Fingerprint sekcji w postaci, w jakiej ją WSTAWIONO (z ewidencji). */
  expectedFingerprint: string;
  /** Indeks sekcji w momencie wstawiania — kotwica pozycyjna. */
  recordedIndex: number;
  /**
   * Adres zdjęcia bloku. Gdy podany, jest MOCNĄ kotwicą (ścieżka 3) i wyłącza
   * kotwicę tekstową — jeśli zdjęcia bloku nie ma już w opisie, to nie jest
   * podredagowany blok, tylko coś innego.
   */
  imageUrl?: string;
  /**
   * Treść bloku. Używana WYŁĄCZNIE dla bloków bez zdjęcia (ścieżka 3b)
   * i wyłącznie na zapisanej pozycji.
   */
  contentHtml?: string;
  textThreshold?: number;
  /**
   * Ile elementów ma sekcja bloku (`buildBlockSection(block).items.length`). Sekcja ze
   * zdjęciem bloku i WIĘKSZĄ liczbą elementów nie jest uznawana za blok — przy bloku
   * „samo zdjęcie” dopisany obok tekst sprzedawcy zostałby wycięty (audyt 10.11, L32).
   * Brak = 2 (dawne zachowanie: zdjęcie + najwyżej jeden tekst).
   */
  blockItemCount?: number;
}

export interface LocateOutcome {
  strategy: BlockLocateStrategy;
  /** Indeks sekcji do wycięcia; -1 = nie znaleziono albo nie wolno wycinać. */
  index: number;
  /** Pozostałe trafienia fingerprintu — do raportu, NIE do wycięcia. */
  extraMatches: number[];
  /** Podobieństwo tekstu (tylko ścieżka 3b), 0–1. */
  similarity?: number;
  /** Czytelne po polsku wyjaśnienie, gotowe do wstawienia w raport. */
  note: string;
  /** `true` = wymagana ręczna decyzja; automat NIE MOŻE tknąć opisu. */
  manual: boolean;
}

// ---- Podobieństwo tekstu ----------------------------------------------------

function foldForCompare(value: string): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Podobieństwo dwóch treści: znormalizowana odległość Levenshteina (0–1).
 *
 * Świadomie NIE używamy `titleSimilarity` z `lib/dedup-detect.ts` — tamta miara
 * sortuje słowa przed porównaniem, bo w tytułach ofert kolejność jest przypadkowa.
 * W akapicie kolejność słów JEST treścią, więc przestawione zdanie ma być
 * rozpoznane jako zmiana, a nie jako ten sam tekst.
 */
export function textSimilarity(a: string, b: string): number {
  const x = foldForCompare(a);
  const y = foldForCompare(b);
  if (!x && !y) return 1;
  const max = Math.max(x.length, y.length);
  if (max === 0) return 1;
  return Math.max(0, 1 - levenshtein(x, y) / max);
}

/** Tekst sekcji sprowadzony do czystej treści (bez znaczników). */
function sectionText(section: DescriptionSection): string {
  return (section?.items ?? [])
    .filter((i): i is { type: "TEXT"; content: string } => i.type === "TEXT")
    .map((i) => descriptionHtmlToText(i.content))
    .join(" ");
}

function sectionHasImage(section: DescriptionSection, canonical: string): boolean {
  return (section?.items ?? []).some(
    (i) => i.type === "IMAGE" && canonicalImageUrl(i.url) === canonical,
  );
}

function plSections(n: number): string {
  if (n === 1) return "sekcję";
  const last = n % 10;
  const teen = n % 100;
  return last >= 2 && last <= 4 && !(teen >= 12 && teen <= 14) ? "sekcje" : "sekcji";
}

// ---- Kaskada ----------------------------------------------------------------

/**
 * Szuka sekcji bloku w AKTUALNYM opisie oferty. Cztery ścieżki, w kolejności
 * od najpewniejszej do najsłabszej — pierwsza, która da jednoznaczny wynik,
 * wygrywa.
 */
export function locateBlockSection(input: LocateInput): LocateOutcome {
  const sections = input.description?.sections ?? [];
  const threshold = input.textThreshold ?? TEXT_MATCH_THRESHOLD;

  if (sections.length === 0) {
    return {
      strategy: "none",
      index: -1,
      extraMatches: [],
      manual: true,
      note: "Oferta nie ma opisu — nie ma z czego wycinać bloku.",
    };
  }

  // --- ŚCIEŻKA 1 i 2: fingerprint ---
  const fingerprints = sections.map((s) => sectionFingerprint(s));
  const matches: number[] = [];
  fingerprints.forEach((fp, i) => {
    if (fp === input.expectedFingerprint) matches.push(i);
  });

  if (matches.length === 1) {
    const index = matches[0];
    return guardLastSection(sections, {
      strategy: "fingerprint",
      index,
      extraMatches: [],
      manual: false,
      note:
        index === input.recordedIndex
          ? "Blok rozpoznany co do znaku, na zapisanej pozycji."
          : `Blok rozpoznany co do znaku; przesunął się z pozycji ${input.recordedIndex + 1} na ${index + 1}.`,
    });
  }

  if (matches.length > 1) {
    // Wiele identycznych sekcji: wycinamy tę najbliższą zapisanej pozycji,
    // resztę wyłącznie raportujemy.
    let chosen = matches[0];
    let bestDistance = Math.abs(chosen - input.recordedIndex);
    for (const candidate of matches.slice(1)) {
      const distance = Math.abs(candidate - input.recordedIndex);
      if (distance < bestDistance) {
        chosen = candidate;
        bestDistance = distance;
      }
    }
    // 🔴 REMIS (audyt 10.12, W9): dwie kopie równie blisko zapisanej pozycji (np. [blok, tekst, blok]
    // i ewidencja na środku) — nie wiemy, którą wstawiliśmy. Dawniej wygrywała wcześniejsza, czyli
    // zgadywanie. Żelazna zasada: przy niejednoznaczności opis nietknięty.
    const tied = matches.filter((i) => Math.abs(i - input.recordedIndex) === bestDistance);
    if (tied.length > 1) {
      return {
        strategy: "fingerprint-multi",
        index: -1,
        extraMatches: matches,
        manual: true,
        note: `Opis zawiera ${matches.length} identyczne ${plSections(matches.length)} tej treści (pozycje ${matches.map((i) => i + 1).join(", ")}), a sekcje nr ${tied.map((i) => i + 1).join(" i ")} są równie blisko zapisanej pozycji (${input.recordedIndex + 1}) — nie zgaduję, którą wyciąć. Opis pozostaje nietknięty.`,
      };
    }
    return guardLastSection(sections, {
      strategy: "fingerprint-multi",
      index: chosen,
      extraMatches: matches.filter((i) => i !== chosen),
      manual: false,
      note: `Opis zawiera ${matches.length} identyczne ${plSections(matches.length)} tej treści — wycinam tę najbliższą zapisanej pozycji (nr ${chosen + 1}). Pozostałe zostają i wymagają przejrzenia.`,
    });
  }

  // --- ŚCIEŻKA 3: kotwica zdjęcia (blok podredagowany) ---
  const canonicalUrl = input.imageUrl ? canonicalImageUrl(input.imageUrl) : "";
  if (canonicalUrl) {
    const withImage: number[] = [];
    sections.forEach((s, i) => {
      if (sectionHasImage(s, canonicalUrl)) withImage.push(i);
    });

    if (withImage.length > 0) {
      const pick = withImage.includes(input.recordedIndex)
        ? input.recordedIndex
        : withImage.length === 1
          ? withImage[0]
          : -1;

      if (pick < 0) {
        return {
          strategy: "none",
          index: -1,
          extraMatches: withImage,
          manual: true,
          note: `Zdjęcie bloku występuje w ${withImage.length} ${plSections(withImage.length)} opisu i żadna nie stoi na zapisanej pozycji — nie zgaduję, którą wyciąć. Opis pozostaje nietknięty.`,
        };
      }

      // Sekcja rozrosła się ponad kształt bloku (przy „zdjęcie + tekst” najwyżej dwa
      // elementy, przy „samo zdjęcie” jeden) → mogła wchłonąć treść dopisaną ręcznie.
      // Wycięcie jej skasowałoby cudzą pracę, więc oddajemy sprawę człowiekowi.
      const maxItems = Math.max(1, input.blockItemCount ?? 2);
      if ((sections[pick].items ?? []).length > maxItems) {
        return {
          strategy: "none",
          index: -1,
          extraMatches: withImage,
          manual: true,
          note: `Sekcja nr ${pick + 1} zawiera zdjęcie bloku, ale ma ${sections[pick].items.length} elementów — ktoś dopisał do niej własną treść. Opis pozostaje nietknięty.`,
        };
      }

      return guardLastSection(sections, {
        strategy: "image-anchor",
        index: pick,
        extraMatches: withImage.filter((i) => i !== pick),
        manual: false,
        note: `Treść bloku została zmieniona po dodaniu, ale zdjęcie się zgadza — usuwam wariant zmodyfikowany (sekcja nr ${pick + 1}).`,
      });
    }

    return {
      strategy: "none",
      index: -1,
      extraMatches: [],
      manual: true,
      note: "Nie znaleziono ani tej samej treści, ani zdjęcia bloku — opis pozostaje nietknięty.",
    };
  }

  // --- ŚCIEŻKA 3b: kotwica tekstowa, WYŁĄCZNIE na zapisanej pozycji ---
  const anchorText = String(input.contentHtml ?? "").trim();
  if (
    anchorText &&
    input.recordedIndex >= 0 &&
    input.recordedIndex < sections.length
  ) {
    const section = sections[input.recordedIndex];
    const items = section.items ?? [];
    const onlyText = items.length > 0 && items.every((i) => i.type === "TEXT");
    if (onlyText) {
      const similarity = textSimilarity(
        sectionText(section),
        descriptionHtmlToText(canonicalText(anchorText)),
      );
      if (similarity >= threshold) {
        return guardLastSection(sections, {
          strategy: "text-similar",
          index: input.recordedIndex,
          extraMatches: [],
          similarity,
          manual: false,
          note: `Tekst bloku został podredagowany (zgodność ${Math.round(similarity * 100)}%), ale stoi na zapisanej pozycji — usuwam wariant zmodyfikowany.`,
        });
      }
      return {
        strategy: "none",
        index: -1,
        extraMatches: [],
        similarity,
        manual: true,
        note: `Sekcja na zapisanej pozycji przypomina blok tylko w ${Math.round(similarity * 100)}% (próg ${Math.round(threshold * 100)}%) — opis pozostaje nietknięty.`,
      };
    }
  }

  // --- ŚCIEŻKA 4: nic nie pasuje ---
  return {
    strategy: "none",
    index: -1,
    extraMatches: [],
    manual: true,
    note: "Nie odnaleziono bloku w opisie tej oferty — opis pozostaje nietknięty.",
  };
}

// ---- Rozstrzygnięcie wpisu „niepotwierdzonego” (PENDING) ----------------------

export interface PendingBlockInput {
  description: AllegroDescription | null;
  /** Odcisk z ewidencji (wersja, którą zapisywano). */
  recordedFingerprint: string;
  /** Odcisk AKTUALNEJ wersji bloku z biblioteki (po ewentualnej edycji, D-12). */
  currentFingerprint: string;
  imageUrl?: string;
  contentHtml?: string;
  textThreshold?: number;
}

export type PendingBlockVerdict =
  /** Sekcja bloku jest w opisie co do znaku (zapisana albo aktualna wersja). */
  | { kind: "present"; fingerprint: string; index: number }
  /** Odcisku nie ma, ale jest sekcja wyglądająca na blok (zmodyfikowany wariant / starsza wersja). */
  | { kind: "variant"; indexes: number[] }
  /** Ani odcisku, ani wariantu — bloku w opisie nie ma. */
  | { kind: "absent" };

/**
 * Co jest w opisie oferty dla wpisu „niepotwierdzone” — sam ODCZYT, bez decyzji o zapisie.
 *
 * Wcześniej sprawdzenie szukało wyłącznie odcisku z ewidencji, więc wariant bloku
 * (ręcznie poprawiony, albo nowa wersja po niepotwierdzonej aktualizacji D-12) dawał
 * „bloku nie ma” → wpis zwolniony, a ponowne dodanie dublowało treść (audyt 10.11, M5).
 * Wariant szukamy tymi samymi kotwicami co wycofywanie: zdjęcie bloku w dowolnej sekcji,
 * a dla bloku bez zdjęcia — sekcja z samym tekstem podobna co najmniej w progu.
 */
export function classifyPendingBlock(input: PendingBlockInput): PendingBlockVerdict {
  const sections = input.description?.sections ?? [];
  const fingerprints = sections.map((s) => sectionFingerprint(s));
  for (const fp of [input.recordedFingerprint, input.currentFingerprint]) {
    const index = fp ? fingerprints.indexOf(fp) : -1;
    if (index >= 0) return { kind: "present", fingerprint: fp, index };
  }

  const indexes: number[] = [];
  const canonicalUrl = input.imageUrl ? canonicalImageUrl(input.imageUrl) : "";
  if (canonicalUrl) {
    sections.forEach((s, i) => {
      if (sectionHasImage(s, canonicalUrl)) indexes.push(i);
    });
  } else {
    const anchor = String(input.contentHtml ?? "").trim();
    if (anchor) {
      const anchorText = descriptionHtmlToText(canonicalText(anchor));
      const threshold = input.textThreshold ?? TEXT_MATCH_THRESHOLD;
      sections.forEach((s, i) => {
        const items = s.items ?? [];
        if (items.length === 0 || !items.every((it) => it.type === "TEXT")) return;
        if (textSimilarity(sectionText(s), anchorText) >= threshold) indexes.push(i);
      });
    }
  }
  return indexes.length > 0 ? { kind: "variant", indexes } : { kind: "absent" };
}

/**
 * Ostatnia sekcja opisu jest nie do ruszenia: Allegro odrzuca opis bez sekcji
 * (`validateDescriptionPayload` w `lib/offer-description.ts` mówi to wprost).
 * Bez tej bramki wycofanie bloku z oferty, która ma WYŁĄCZNIE ten blok,
 * kończyłoby się odmową Allegro w połowie joba — zamiast czytelnym „do ręcznej
 * decyzji" jeszcze przed wysyłką.
 */
function guardLastSection(
  sections: DescriptionSection[],
  outcome: LocateOutcome,
): LocateOutcome {
  if (sections.length > 1) return outcome;
  return {
    ...outcome,
    strategy: "none",
    index: -1,
    manual: true,
    note: "Blok jest JEDYNĄ sekcją opisu tej oferty — Allegro nie przyjmuje pustego opisu. Uzupełnij opis albo zakończ ofertę ręcznie.",
  };
}
