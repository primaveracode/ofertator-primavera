/**
 * Porównywanie opisów — moduł CZYSTY (serwer i przeglądarka).
 *
 * Dwa poziomy:
 *  - `diffDescriptions` — co się stało z ELEMENTAMI opisu (zmieniony, dodany,
 *    usunięty). Buduje to serwer, żeby UI nie musiał zgadywać, który element
 *    z „po" odpowiada któremu z „przed" (operacje typu szablon przesuwają
 *    numerację).
 *  - `diffWords` — różnica SŁOWO PO SŁOWIE w obrębie jednego elementu, do
 *    podświetlenia w podglądzie „przed → po".
 */
import { descriptionHtmlToText } from "@/lib/allegro-description-html";
import type { AllegroDescription, DescriptionItemDiff } from "@/types";

interface FlatItem {
  sectionIndex: number;
  itemIndex: number;
  content: string;
}

/** Elementy TEXT opisu w kolejności występowania (obrazy pomijamy — nie zmieniamy ich). */
function flattenTextItems(d: AllegroDescription | null): FlatItem[] {
  if (!d) return [];
  const out: FlatItem[] = [];
  d.sections.forEach((section, si) => {
    section.items.forEach((item, ii) => {
      if (item.type === "TEXT") {
        out.push({ sectionIndex: si, itemIndex: ii, content: item.content });
      }
    });
  });
  return out;
}

/**
 * Dopasowuje elementy „przed" do „po" i klasyfikuje zmiany.
 *
 * Algorytm jest celowo prosty (dwa wskaźniki z krótkim oknem wyprzedzenia), bo
 * operacje, które wykonujemy, są przewidywalne: podmiana treści w miejscu,
 * dodanie sekcji na końcu/początku, zwinięcie tekstów przez szablon.
 * `LOOKAHEAD` decyduje, kiedy uznajemy element za usunięty, a kiedy za zmieniony.
 */
const LOOKAHEAD = 3;

export function diffDescriptions(
  before: AllegroDescription | null,
  after: AllegroDescription | null,
): DescriptionItemDiff[] {
  const olds = flattenTextItems(before);
  const news = flattenTextItems(after);
  const diffs: DescriptionItemDiff[] = [];

  let oi = 0;
  let ni = 0;

  while (oi < olds.length && ni < news.length) {
    const o = olds[oi];
    const n = news[ni];

    if (o.content === n.content) {
      diffs.push({
        sectionIndex: o.sectionIndex,
        itemIndex: o.itemIndex,
        kind: "unchanged",
      });
      oi++;
      ni++;
      continue;
    }

    // Czy bieżący „nowy" pojawia się dalej w „starych"? Jeśli tak, elementy
    // pominięte po drodze zostały usunięte (typowe dla szablonu).
    let foundAt = -1;
    for (let k = oi + 1; k < Math.min(olds.length, oi + 1 + LOOKAHEAD); k++) {
      if (olds[k].content === n.content) {
        foundAt = k;
        break;
      }
    }
    if (foundAt >= 0) {
      for (let k = oi; k < foundAt; k++) {
        diffs.push({
          sectionIndex: olds[k].sectionIndex,
          itemIndex: olds[k].itemIndex,
          kind: "removed",
          before: olds[k].content,
        });
      }
      oi = foundAt;
      continue;
    }

    diffs.push({
      sectionIndex: o.sectionIndex,
      itemIndex: o.itemIndex,
      kind: "modified",
      before: o.content,
      after: n.content,
    });
    oi++;
    ni++;
  }

  for (; oi < olds.length; oi++) {
    diffs.push({
      sectionIndex: olds[oi].sectionIndex,
      itemIndex: olds[oi].itemIndex,
      kind: "removed",
      before: olds[oi].content,
    });
  }
  for (; ni < news.length; ni++) {
    diffs.push({
      sectionIndex: news[ni].sectionIndex,
      itemIndex: news[ni].itemIndex,
      kind: "added",
      after: news[ni].content,
    });
  }

  return diffs;
}

/** Czy w ogóle cokolwiek się zmieniło (szybsze i pewniejsze niż porównanie JSON-ów). */
export function hasChanges(diffs: DescriptionItemDiff[]): boolean {
  return diffs.some((d) => d.kind !== "unchanged");
}

// ---- Różnica słowo po słowie -------------------------------------------------

export type WordDiffKind = "same" | "add" | "del";

export interface WordDiffPart {
  kind: WordDiffKind;
  value: string;
}

/** Dzieli tekst na słowa i separatory (spacje, znaki interpunkcyjne, nowe linie). */
function tokenizeWords(text: string): string[] {
  return text.match(/\s+|[^\s]+/g) ?? [];
}

/** Górny limit tokenów w diffie — chroni przed O(n²) na gigantycznym opisie. */
const MAX_DIFF_TOKENS = 1200;

/**
 * Różnica słowo po słowie dwóch treści HTML — porównujemy ich WERSJE TEKSTOWE,
 * bo użytkownik ocenia treść, nie znaczniki. Podgląd samego HTML-a jest w UI
 * dostępny osobno.
 */
export function diffWords(beforeHtml: string, afterHtml: string): WordDiffPart[] {
  const a = tokenizeWords(descriptionHtmlToText(beforeHtml));
  const b = tokenizeWords(descriptionHtmlToText(afterHtml));

  if (a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) {
    // Za długie na porównanie słów — pokaż całość jako usunięte + dodane.
    return [
      { kind: "del", value: a.join("") },
      { kind: "add", value: b.join("") },
    ];
  }

  // Klasyczne LCS na tablicy długości — wystarczające przy tych rozmiarach.
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const parts: WordDiffPart[] = [];
  const push = (kind: WordDiffKind, value: string) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.value += value;
    else parts.push({ kind, value });
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push("del", a[i]);
      i++;
    } else {
      push("add", b[j]);
      j++;
    }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("add", b[j++]);

  return parts;
}
