/**
 * Szablon opisu — układanie opisu oferty według wizualnego wzorca.
 * Moduł CZYSTY (serwer i przeglądarka), bez I/O.
 *
 * PO CO: ten sam produkt w wielu wariantach ma mieć JEDEN, spójny układ opisu —
 * taki, jaki użytkownik złożył w edytorze wyglądającym jak edytor Allegro.
 *
 * ŻELAZNA ZASADA: szablon zmienia WYŁĄCZNIE tekst i to, GDZIE w układzie stoją
 * zdjęcia. Sam zestaw zdjęć zostaje nietknięty:
 *  - nie dodajemy żadnego zdjęcia (szablon nie zna adresów — ma tylko slots),
 *  - nie usuwamy żadnego zdjęcia (nadwyżka ląduje na końcu opisu),
 *  - nie zmieniamy ich kolejności (slots wypełniamy po kolei).
 * Dzięki temu spłaszczona lista adresów zdjęć po zastosowaniu szablonu jest
 * IDENTYCZNA jak przed nim — a to dokładnie ten warunek, którego pilnuje
 * bramka zapisu w `lib/offer-description.ts`.
 */
import {
  normalizeDescriptionHtml,
  validateDescriptionHtml,
} from "@/lib/allegro-description-html";
import type {
  AllegroDescription,
  DescriptionItem,
  DescriptionTemplate,
  TemplateSection,
  TemplateSectionLayout,
} from "@/types";

/** Slot w sekcji: miejsce na tekst albo na zdjęcie oferty. */
export type TemplateSlot = "text" | "image";

/** Kolejność slotów w danym układzie — jak w edytorze Allegro. */
export function layoutSlots(layout: TemplateSectionLayout): TemplateSlot[] {
  switch (layout) {
    case "TEXT":
      return ["text"];
    case "IMAGE":
      return ["image"];
    case "IMAGE_TEXT":
      return ["image", "text"];
    case "TEXT_IMAGE":
      return ["text", "image"];
    case "IMAGE_IMAGE":
      return ["image", "image"];
    default:
      return ["text"];
  }
}

export const LAYOUT_LABELS: Record<TemplateSectionLayout, string> = {
  TEXT: "Tylko tekst",
  IMAGE: "Tylko zdjęcie",
  IMAGE_TEXT: "Zdjęcie i tekst",
  TEXT_IMAGE: "Tekst i zdjęcie",
  IMAGE_IMAGE: "Dwa zdjęcia",
};

export const LAYOUT_ORDER: TemplateSectionLayout[] = [
  "TEXT",
  "IMAGE",
  "IMAGE_TEXT",
  "TEXT_IMAGE",
  "IMAGE_IMAGE",
];

/** Ile slotów tekstowych ma dany układ (do trzymania tablicy `texts`). */
export function textSlotCount(layout: TemplateSectionLayout): number {
  return layoutSlots(layout).filter((s) => s === "text").length;
}

/** Ile miejsc na zdjęcia ma cały szablon. */
export function countImageSlots(template: DescriptionTemplate): number {
  return template.sections.reduce(
    (sum, s) => sum + layoutSlots(s.layout).filter((x) => x === "image").length,
    0,
  );
}

/** Pusta sekcja danego układu (z odpowiednią liczbą slotów tekstowych). */
export function emptySection(
  layout: TemplateSectionLayout,
  key: string,
): TemplateSection {
  return {
    key,
    layout,
    texts: new Array<string>(textSlotCount(layout)).fill(""),
  };
}

/**
 * Dopasowuje tablicę `texts` do liczby slotów po zmianie układu — tekst nie może
 * zniknąć tylko dlatego, że użytkownik kliknął inny wariant, a potem wrócił.
 */
export function resizeTexts(
  texts: string[],
  layout: TemplateSectionLayout,
): string[] {
  const need = textSlotCount(layout);
  // Tylko DOPINAMY brakujące pola. Nadwyżki nie ucinamy — inaczej przełączenie
  // układu na „Dwa zdjęcia" i powrót bezpowrotnie kasowałoby wpisany tekst.
  // Warstwy stosujące szablon czytają tylko tyle pól, ile ma dany układ.
  const out = [...texts];
  while (out.length < need) out.push("");
  return out;
}

/**
 * Czy szablon ma jakąkolwiek treść tekstową WIDOCZNĄ w swoim układzie.
 * Liczą się tylko pola należące do slotów tekstowych — teksty „zaparkowane"
 * po przełączeniu układu nie trafiają do opisu, więc nie mogą też udawać,
 * że szablon ma treść.
 */
export function templateHasText(template: DescriptionTemplate): boolean {
  return template.sections.some((s) =>
    s.texts
      .slice(0, textSlotCount(s.layout))
      .some((t) => normalizeDescriptionHtml(t).html.length > 0),
  );
}

/**
 * Sprawdza szablon PRZED użyciem (nie sprawdza ofert — te walidują się osobno).
 * Zwraca listę problemów; pusta = szablon jest gotowy.
 */
export function validateTemplate(template: DescriptionTemplate): string[] {
  const problems: string[] = [];
  if (!template?.sections?.length) {
    return ["Szablon nie ma żadnej sekcji."];
  }
  if (!templateHasText(template)) {
    problems.push(
      "Szablon nie zawiera żadnego tekstu — opis złożony z samych zdjęć nie zostanie zapisany.",
    );
  }
  template.sections.forEach((section, si) => {
    const slots = layoutSlots(section.layout);
    let ti = 0;
    slots.forEach((slot) => {
      if (slot !== "text") return;
      const raw = section.texts[ti++] ?? "";
      const { html } = normalizeDescriptionHtml(raw);
      if (!html) {
        problems.push(`Sekcja ${si + 1}: pole tekstowe jest puste.`);
        return;
      }
      for (const p of validateDescriptionHtml(html)) {
        problems.push(`Sekcja ${si + 1}: ${p}`);
      }
    });
  });
  return problems;
}

export interface ApplyTemplateResult {
  description: AllegroDescription;
  warnings: string[];
  /** Ile zdjęć oferty trafiło w slots szablonu. */
  imagesPlaced: number;
  /** Ile zdjęć dopisano na końcu, bo szablon nie miał dla nich miejsca. */
  imagesAppended: number;
  /** Ile slotów zostało puste, bo oferta ma mniej zdjęć niż szablon. */
  emptySlots: number;
}

/**
 * Składa nowy opis: tekst z szablonu + WŁASNE zdjęcia oferty w kolejności,
 * w jakiej były. `fillText` pozwala warstwie wyżej rozwinąć znaczniki
 * (`{{nazwa}}`, `{{kolor}}`), zanim treść zostanie znormalizowana.
 */
export function applyLayoutTemplate(
  original: AllegroDescription,
  template: DescriptionTemplate,
  fillText: (html: string) => string = (h) => h,
): ApplyTemplateResult {
  const warnings: string[] = [];
  const images = collectImages(original);
  const sections: AllegroDescription["sections"] = [];

  let imageCursor = 0;
  let emptySlots = 0;

  for (const section of template.sections) {
    const slots = layoutSlots(section.layout);
    const items: DescriptionItem[] = [];
    let textIndex = 0;

    for (const slot of slots) {
      if (slot === "text") {
        const raw = section.texts[textIndex++] ?? "";
        const { html } = normalizeDescriptionHtml(fillText(raw));
        if (html) items.push({ type: "TEXT", content: html });
        continue;
      }
      if (imageCursor < images.length) {
        items.push({ type: "IMAGE", url: images[imageCursor++] });
      } else {
        // Oferta ma mniej zdjęć niż szablon — slot po prostu przepada.
        // NIE wstawiamy pustego IMAGE, bo Allegro odrzuciłoby taki element.
        emptySlots++;
      }
    }

    if (items.length > 0) sections.push({ items });
  }

  // Nadwyżka zdjęć — dopisujemy na końcu. Żadne zdjęcie nie może zginąć przez
  // to, że szablon ma dla nich za mało miejsca.
  const appendedStart = imageCursor;
  for (; imageCursor < images.length; imageCursor++) {
    sections.push({ items: [{ type: "IMAGE", url: images[imageCursor] }] });
  }
  const imagesAppended = imageCursor - appendedStart;

  if (imagesAppended > 0) {
    warnings.push(
      `Szablon ma mniej miejsc na zdjęcia niż ta oferta — ${imagesAppended} ${imagesAppended === 1 ? "zdjęcie dodano" : "zdjęć dodano"} na końcu opisu. Żadne zdjęcie nie zostało usunięte.`,
    );
  }
  if (emptySlots > 0) {
    warnings.push(
      `Ta oferta ma mniej zdjęć niż szablon — ${emptySlots} ${emptySlots === 1 ? "miejsce na zdjęcie zostało" : "miejsc na zdjęcia zostało"} pominięte.`,
    );
  }

  return {
    description: { sections },
    warnings,
    imagesPlaced: appendedStart,
    imagesAppended,
    emptySlots,
  };
}

/** Adresy zdjęć opisu w kolejności występowania. */
export function collectDescriptionImages(d: AllegroDescription | null): string[] {
  return collectImages(d);
}

function collectImages(d: AllegroDescription | null): string[] {
  if (!d) return [];
  const out: string[] = [];
  for (const section of d.sections) {
    for (const item of section.items) {
      if (item.type === "IMAGE") out.push(item.url);
    }
  }
  return out;
}
