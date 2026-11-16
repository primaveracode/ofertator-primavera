/**
 * Silnik edycji opisów — TRYB BEZ API (deterministyczny) + ochrona wariantów.
 *
 * Moduł CZYSTY: żadnych zapytań sieciowych, żadnego I/O. To samo wejście daje
 * zawsze to samo wyjście, więc podgląd („przed → po") jest wiarygodny.
 *
 * DWIE ZASADY, na których stoi całość:
 *
 *  1. Zamiany wykonujemy WYŁĄCZNIE w segmentach TEKSTOWYCH `content`, nigdy
 *     w znacznikach (patrz `splitHtmlSegments`). Dzięki temu masowa zamiana nie
 *     może rozwalić struktury HTML opisu.
 *
 *  2. OCHRONA WARIANTÓW: nazwa produktu, linia i kolor są „zamrażane" — przed
 *     zamianą podmieniamy je na znaczniki zastępcze, a po zamianie wstawiamy
 *     z powrotem. Jedna masowa zmiana nie może więc ujednolicić wszystkich
 *     ofert do jednej nazwy ani jednego koloru.
 *
 * Obrazy (`items` typu IMAGE) nie są tu w ogóle dotykane — operacje działają
 * tylko na elementach TEXT, a sekcje i ich kolejność zostają bez zmian
 * (wyjątkiem są operacje, o które użytkownik wprost prosi: dodanie sekcji,
 * podmiana sekcji, szablon).
 */
import {
  descriptionHtmlToText,
  isHeadingTag,
  normalizeDescriptionHtml,
  splitHtmlSegments,
} from "@/lib/allegro-description-html";
import { applyLayoutTemplate } from "@/lib/description-template";
import type {
  AllegroDescription,
  DescriptionItem,
  DescriptionOperation,
  DescriptionProtection,
} from "@/types";

/** Domyślne ustawienia ochrony — bezpieczne, „nie psuj wariantów". */
export const DEFAULT_PROTECTION: DescriptionProtection = {
  freezeHeadings: true,
  freezeOfferName: true,
  freezeColorWords: true,
  frozenPhrases: [],
  frozenRegexes: [],
  verifyAfterEdit: true,
};

/**
 * Rdzenie POLSKICH nazw kolorów — dopasowanie obejmuje odmianę, bo regex
 * dokleja `\p{L}*` (czarn → czarny/czarna/czarnym/czarnego…).
 * Lista jest świadomie zachowawcza: same kolory, bez słów wieloznacznych.
 *
 * 19.10 (audyt B): bez granicy słowa NA POCZĄTKU rdzeń łapał środek innych
 * słów, a kilka rdzeni było wieloznacznych w kosmetykach — fałszywe blokady
 * zapisu. Usunięte: „kremow" (konsystencja: „kremowa konsystencja" — oferta
 * 1818481194). „biał" nie łapie „białko" (lookahead).
 */
const COLOR_STEMS_PL = [
  "czarn",
  "biał(?!k)",
  "bial(?!k)",
  "czerwon",
  "różow",
  "rozow",
  "fiolet",
  "niebiesk",
  "granatow",
  "zielon",
  "żółt",
  "zolt",
  "złot",
  "zlot",
  "srebrn",
  "beżow",
  "bezow",
  "brązow",
  "brazow",
  "szar",
  "turkusow",
  "miętow",
  "mietow",
  "koralow",
  "bordow",
  "morelow",
  "pudrow",
  "łososiow",
  "lososiow",
  "miedzian",
  "grafitow",
  "purpurow",
  "lawendow",
  "przezrocz",
] as const;

/**
 * ANGIELSKIE nazwy kolorów / nazwy handlowe — dopasowanie WYŁĄCZNIE całego
 * słowa (ta sama zasada co w Duplikatach): rdzeń „rose" łapał „Rosemary",
 * „gold" — „Golden". Usunięte „aqua" (pierwszy składnik INCI prawie każdego
 * kosmetyku — blokował zapis niemal każdego opisu).
 */
const COLOR_WORDS_EN = [
  "black",
  "white",
  "pink",
  "purple",
  "violet",
  "blue",
  "navy",
  "green",
  "yellow",
  "gold",
  "silver",
  "beige",
  "brown",
  "grey",
  "gray",
  "turquoise",
  "mint",
  "coral",
  "burgundy",
  "cream",
  "rose",
  "lilac",
  "magenta",
  "nude",
  "peach",
] as const;

const COLOR_RE = new RegExp(
  `(?<!\\p{L})(?:(?:${COLOR_STEMS_PL.join("|")})\\p{L}*|(?:${COLOR_WORDS_EN.join("|")})(?!\\p{L}))`,
  "giu",
);

// ---- Wykrywanie chronionych fraz --------------------------------------------

/** Kolory obecne w tekście opisu (w formie, w jakiej faktycznie występują). */
export function detectColorWords(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(COLOR_RE)) {
    const word = m[0].trim();
    if (word.length >= 3) found.add(word);
  }
  return Array.from(found);
}

/**
 * Tokeny z nazwy oferty, które identyfikują produkt: wyrazy z wielkiej litery
 * (marki, linie) oraz wyrazy z cyfrą (pojemności, indeksy). Zwykłych, małych
 * słów NIE zamrażamy — inaczej „zamrożone" byłoby pół opisu i żadna zamiana
 * by nie działała.
 */
// Wzorce z właściwościami Unicode (`\p{…}`) budujemy przez `new RegExp`, a nie
// jako literały — projekt kompiluje się do ES2017, w którym TypeScript nie
// dopuszcza takich escape'ów w literałach wyrażeń regularnych.
const TOKEN_SPLIT_RE = new RegExp("[\\s,;/|()\\[\\]]+", "u");
const TRIM_NON_ALNUM_RE = new RegExp(
  "^[^\\p{L}\\p{N}]+|[^\\p{L}\\p{N}%]+$",
  "gu",
);
const STARTS_UPPER_RE = new RegExp("^\\p{Lu}", "u");
const HAS_DIGIT_RE = new RegExp("\\p{N}", "u");

function identityTokens(offerName: string): string[] {
  const tokens = offerName.split(TOKEN_SPLIT_RE).map((t) => t.trim());
  const out: string[] = [];
  for (const t of tokens) {
    const clean = t.replace(TRIM_NON_ALNUM_RE, "");
    if (clean.length < 3) continue;
    if (STARTS_UPPER_RE.test(clean) || HAS_DIGIT_RE.test(clean)) out.push(clean);
  }
  return out;
}

/** Cały tekst opisu (wszystkie elementy TEXT) jako czysty tekst. */
export function descriptionToPlainText(d: AllegroDescription | null): string {
  if (!d) return "";
  const parts: string[] = [];
  for (const s of d.sections) {
    for (const i of s.items) {
      if (i.type === "TEXT") parts.push(descriptionHtmlToText(i.content));
    }
  }
  return parts.join("\n");
}

/** Tekst pierwszego nagłówka (`<h1>`/`<h2>`) w opisie — zwykle nazwa/linia. */
export function firstHeadingText(d: AllegroDescription | null): string {
  if (!d) return "";
  for (const s of d.sections) {
    for (const i of s.items) {
      if (i.type !== "TEXT") continue;
      const m = i.content.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
      if (m) {
        const text = descriptionHtmlToText(m[1]);
        if (text) return text;
      }
    }
  }
  return "";
}

/**
 * Teksty WSZYSTKICH nagłówków `<h1>`/`<h2>`. W trybie AI dokładamy je do fraz
 * chronionych — w trybie bez API nagłówki są pomijane strukturalnie, ale model
 * dostaje cały tekst, więc trzeba mu je wskazać wprost i potem sprawdzić.
 */
export function collectHeadingTexts(d: AllegroDescription | null): string[] {
  if (!d) return [];
  const out = new Set<string>();
  for (const s of d.sections) {
    for (const i of s.items) {
      if (i.type !== "TEXT") continue;
      for (const m of i.content.matchAll(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/gi)) {
        const text = descriptionHtmlToText(m[1]);
        if (text) out.add(text);
      }
    }
  }
  return Array.from(out);
}

/**
 * Frazy chronione dla KONKRETNEJ oferty — wyłącznie takie, które faktycznie
 * występują w jej opisie. Zwracamy je do UI (użytkownik widzi, co jest
 * zamrożone) i używamy do weryfikacji wyniku edycji.
 */
export function collectProtectedPhrases(
  description: AllegroDescription | null,
  offerName: string,
  protection: DescriptionProtection,
): string[] {
  const text = descriptionToPlainText(description);
  const haystack = text.toLowerCase();
  const found = new Set<string>();

  const addIfPresent = (phrase: string) => {
    const p = phrase.trim();
    if (p.length < 2) return;
    if (haystack.includes(p.toLowerCase())) found.add(p);
  };

  if (protection.freezeOfferName && offerName.trim()) {
    addIfPresent(offerName);
    for (const token of identityTokens(offerName)) addIfPresent(token);
  }
  if (protection.freezeColorWords) {
    for (const color of detectColorWords(text)) found.add(color);
  }
  for (const phrase of protection.frozenPhrases ?? []) addIfPresent(phrase);
  for (const pattern of protection.frozenRegexes ?? []) {
    const { re } = userRegExp(pattern, "giu");
    if (!re) continue;
    for (const m of text.matchAll(re)) {
      const value = m[0]?.trim() ?? "";
      if (value.length >= 2) found.add(value);
    }
  }

  return Array.from(found);
}

/**
 * Sprawdza, czy chronione frazy przetrwały edycję. Zwraca te, które zniknęły —
 * to jedyny mechanizm, który wychwyci, że model (albo zbyt szeroka zamiana)
 * nadpisał nazwę produktu, linię lub kolor.
 */
export function findLostPhrases(
  before: AllegroDescription | null,
  after: AllegroDescription | null,
  phrases: string[],
): string[] {
  if (phrases.length === 0) return [];
  const beforeText = descriptionToPlainText(before).toLowerCase();
  const afterText = descriptionToPlainText(after).toLowerCase();
  const lost: string[] = [];
  for (const phrase of phrases) {
    const p = phrase.toLowerCase();
    if (beforeText.includes(p) && !afterText.includes(p)) lost.push(phrase);
  }
  return lost;
}

// ---- Narzędzia regex / maskowanie -------------------------------------------

function safeRegExp(pattern: string, flags: string): RegExp | null {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** Najdłuższy wzorzec użytkownika (zamiana regex, frazy-wzorce ochrony). */
export const MAX_USER_PATTERN_CHARS = 200;

/**
 * Wzorzec ze ZAGNIEŻDŻONYM powtórzeniem — `(a+)+`, `(a*)*`, `(a+)*`,
 * `(\w+\s?)+` — potrafi zawiesić silnik na długim tekście (katastrofalny
 * nawrót, ReDoS) i zająć funkcję na pełne 300 s. Heurystyka: grupa, w której
 * jest `+` albo `*`, a za nią kolejny kwantyfikator.
 */
export function hasNestedQuantifier(pattern: string): boolean {
  return /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/.test(pattern);
}

/**
 * Wzorzec WPISANY PRZEZ UŻYTKOWNIKA: limit długości, odmowa zagnieżdżonych
 * powtórzeń, potem kompilacja. Zwraca wyrażenie albo powód odmowy.
 */
export function userRegExp(
  pattern: string,
  flags: string,
): { re: RegExp; error?: undefined } | { re?: undefined; error: string } {
  if (pattern.length > MAX_USER_PATTERN_CHARS) {
    return { error: `Wzorzec „${pattern.slice(0, 40)}…" ma ${pattern.length} znaków (limit ${MAX_USER_PATTERN_CHARS}).` };
  }
  if (hasNestedQuantifier(pattern)) {
    return {
      error: `Wzorzec „${pattern}" ma zagnieżdżone powtórzenia (np. (a+)+) — mógłby zawiesić przetwarzanie. Uprość go.`,
    };
  }
  const re = safeRegExp(pattern, flags);
  return re ? { re } : { error: `Niepoprawne wyrażenie regularne: „${pattern}".` };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wzorzec dla szukanego tekstu. Białe znaki dopasowujemy elastycznie (spacja,
 * `&nbsp;`, twarda spacja), bo w opisach z Allegro mieszają się wszystkie trzy —
 * bez tego „znajdź i zamień" po cichu nic by nie znajdowało.
 */
function literalPattern(phrase: string, wholeWord: boolean): string {
  const escaped = escapeRegExp(phrase)
    .split(/\s+/)
    .filter((p) => p.length > 0)
    .join("(?:\\s|&nbsp;|&#160;|\\u00a0)+");
  return wholeWord ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped;
}

// Znaczniki zastępcze dla zamrożonych fragmentów: dwa znaki z prywatnego
// obszaru Unicode (U+E000, U+E001). Zapisane przez `fromCharCode`, a nie jako
// dosłowne znaki, bo dosłowne byłyby w edytorze NIEWIDZIALNE i wyglądałyby jak
// puste stringi — a od nich zależy cała ochrona wariantów.
const MASK_OPEN = String.fromCharCode(0xe000);
const MASK_CLOSE = String.fromCharCode(0xe001);
/**
 * Numer fragmentu w znaczniku zapisany „cyframi” z Obszaru Prywatnego Unicode (U+E010–U+E01F, szesnastkowo),
 * a NIE cyframi 0–9: reguła zamieniająca cyfry (np. „0” → „1”) zmieniała numer w znaczniku i podstawiała
 * INNĄ frazę chronioną w to miejsce (audyt 10.11, L15).
 */
const MASK_DIGIT_BASE = 0xe010;
const MASK_DIGIT_CLASS = "[\\ue010-\\ue01f]";

function encodeMaskIndex(n: number): string {
  return n
    .toString(16)
    .split("")
    .map((c) => String.fromCharCode(MASK_DIGIT_BASE + parseInt(c, 16)))
    .join("");
}

function decodeMaskIndex(code: string): number {
  return parseInt(
    Array.from(code)
      .map((c) => (c.charCodeAt(0) - MASK_DIGIT_BASE).toString(16))
      .join(""),
    16,
  );
}

interface MaskResult {
  masked: string;
  values: string[];
}

/** Scala nachodzące na siebie zakresy (chronione frazy mogą się przeplatać). */
function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: Array<[number, number]> = [sorted[0]];
  for (const [start, end] of sorted.slice(1)) {
    const last = out[out.length - 1];
    if (start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Zamienia chronione fragmenty na znaczniki zastępcze. */
function maskProtected(
  text: string,
  literals: string[],
  regexes: RegExp[],
): MaskResult {
  const ranges: Array<[number, number]> = [];

  const collect = (re: RegExp) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let guard = 0;
    while ((m = re.exec(text)) !== null && guard++ < 5000) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      ranges.push([m.index, m.index + m[0].length]);
    }
  };

  for (const literal of literals) {
    const re = safeRegExp(literalPattern(literal, false), "giu");
    if (re) collect(re);
  }
  for (const re of regexes) collect(new RegExp(re.source, "giu"));

  const merged = mergeRanges(ranges);
  if (merged.length === 0) return { masked: text, values: [] };

  const values: string[] = [];
  let masked = "";
  let cursor = 0;
  for (const [start, end] of merged) {
    masked += text.slice(cursor, start);
    masked += `${MASK_OPEN}${encodeMaskIndex(values.length)}${MASK_CLOSE}`;
    values.push(text.slice(start, end));
    cursor = end;
  }
  masked += text.slice(cursor);
  return { masked, values };
}

interface UnmaskResult {
  text: string;
  /** Ile chronionych fragmentów zginęło (zamiana zjadła placeholder). */
  lost: number;
}

function unmaskProtected(text: string, values: string[]): UnmaskResult {
  let lost = 0;
  const restored = text.replace(
    new RegExp(`${MASK_OPEN}(${MASK_DIGIT_CLASS}+)${MASK_CLOSE}`, "g"),
    (_all, idx: string) => values[decodeMaskIndex(idx)] ?? "",
  );
  for (const value of values) {
    if (!restored.includes(value)) lost++;
  }
  // Resztki po rozerwanym placeholderze — usuwamy, by nie trafiły do Allegro.
  const cleaned = restored.replace(
    new RegExp(`[${MASK_OPEN}${MASK_CLOSE}]|${MASK_DIGIT_CLASS}`, "g"),
    "",
  );
  return { text: cleaned, lost };
}

// ---- Operacje ----------------------------------------------------------------

export interface ManualEditInput {
  description: AllegroDescription;
  offerName: string;
  operations: DescriptionOperation[];
  protection: DescriptionProtection;
}

export interface ManualEditOutput {
  description: AllegroDescription;
  warnings: string[];
  protectedPhrases: string[];
  /** Liczba dokonanych podmian (do raportu „co się właściwie stało"). */
  replacements: number;
}

/**
 * Stosuje operacje po kolei na kopii opisu. Nie rzuca wyjątkami — problemy
 * (np. błędny regex, nieznaleziona sekcja) wracają jako `warnings`, żeby jedna
 * oferta nie wywracała całej paczki.
 */
export function applyDescriptionOperations({
  description,
  offerName,
  operations,
  protection,
}: ManualEditInput): ManualEditOutput {
  const warnings: string[] = [];
  const protectedPhrases = collectProtectedPhrases(
    description,
    offerName,
    protection,
  );
  const regexes: RegExp[] = [];
  for (const pattern of protection.frozenRegexes ?? []) {
    const out = userRegExp(pattern, "giu");
    if (out.re) regexes.push(out.re);
    else warnings.push(`Pominięto wzorzec ochrony: ${out.error}`);
  }

  let working: AllegroDescription = {
    sections: description.sections.map((s) => ({ items: [...s.items] })),
  };
  let replacements = 0;

  for (const op of operations) {
    switch (op.type) {
      case "replace": {
        const out = runReplace(working, op, {
          literals: protectedPhrases,
          regexes,
          freezeHeadings: protection.freezeHeadings,
        });
        working = out.description;
        replacements += out.count;
        warnings.push(...out.warnings);
        break;
      }
      case "addSection": {
        const { html, notes } = prepareHtml(op.html ?? "", working, offerName);
        warnings.push(...notes);
        if (!html) {
          warnings.push("Nie dodano sekcji — treść jest pusta lub niedozwolona.");
          break;
        }
        const section = { items: [{ type: "TEXT" as const, content: html }] };
        working = {
          sections:
            op.position === "start"
              ? [section, ...working.sections]
              : [...working.sections, section],
        };
        break;
      }
      case "replaceSection": {
        const out = runReplaceSection(working, op, offerName);
        working = out.description;
        warnings.push(...out.warnings);
        break;
      }
      case "template": {
        const out = runTemplate(working, op, offerName);
        working = out.description;
        warnings.push(...out.warnings);
        break;
      }
      case "layoutTemplate": {
        const out = runLayoutTemplate(working, op, offerName);
        working = out.description;
        warnings.push(...out.warnings);
        break;
      }
      default:
        warnings.push(
          `Nieznana operacja: ${String((op as { type?: string }).type)}.`,
        );
    }
  }

  return { description: working, warnings, protectedPhrases, replacements };
}

/** Normalizuje HTML wprowadzony przez użytkownika i rozwija znaczniki `{{…}}`. */
function prepareHtml(
  rawHtml: string,
  description: AllegroDescription,
  offerName: string,
): { html: string; notes: string[] } {
  const filled = fillPlaceholders(rawHtml, description, offerName);
  const { html, notes } = normalizeDescriptionHtml(filled);
  return { html, notes };
}

/**
 * Znaczniki dostępne w treści wpisywanej przez użytkownika. Istnieją właśnie
 * dla ochrony wariantów: pozwalają wstawić wspólny szablon, ale zachować
 * nazwę / nagłówek / kolor konkretnej oferty.
 */
export function fillPlaceholders(
  html: string,
  description: AllegroDescription | null,
  offerName: string,
): string {
  const heading = firstHeadingText(description);
  const colors = detectColorWords(descriptionToPlainText(description));
  return html
    .replace(/\{\{\s*nazwa\s*\}\}/gi, offerName)
    .replace(/\{\{\s*nagl[oó]wek\s*\}\}/gi, heading || offerName)
    .replace(/\{\{\s*kolor\s*\}\}/gi, colors[0] ?? "");
}

interface ReplaceContext {
  literals: string[];
  regexes: RegExp[];
  freezeHeadings: boolean;
}

function runReplace(
  description: AllegroDescription,
  op: DescriptionOperation,
  ctx: ReplaceContext,
): { description: AllegroDescription; count: number; warnings: string[] } {
  const warnings: string[] = [];
  const find = op.find ?? "";
  if (!find) {
    return {
      description,
      count: 0,
      warnings: ["Pominięto zamianę bez szukanego tekstu."],
    };
  }

  const flags = `g${op.caseSensitive ? "" : "i"}u`;
  const pattern = op.useRegex
    ? op.wholeWord
      ? `(?<![\\p{L}\\p{N}])(?:${find})(?![\\p{L}\\p{N}])`
      : find
    : literalPattern(find, op.wholeWord === true);
  // Wzorzec użytkownika przechodzi kontrolę ReDoS; wzorzec zbudowany z tekstu
  // dosłownego (escape) jest bezpieczny z definicji.
  const compiled = op.useRegex
    ? (() => {
        const out = userRegExp(find, flags);
        return out.re ? { re: out.re } : { error: out.error };
      })()
    : { re: safeRegExp(pattern, flags) ?? undefined };
  if (op.useRegex && compiled.re) {
    // Granicę słowa doklejamy dopiero tu — sprawdzany był wzorzec użytkownika.
    compiled.re = safeRegExp(pattern, flags) ?? undefined;
  }
  const re = compiled.re;
  if (!re) {
    return {
      description,
      count: 0,
      warnings: [
        `${"error" in compiled && compiled.error ? compiled.error : `Niepoprawne wyrażenie regularne: „${find}".`} Zamianę pominięto.`,
      ],
    };
  }

  const replaceWith = op.replaceWith ?? "";
  /**
   * Tryb regex: `$1`…`$9` w tekście zamiany wstawiają przechwycone grupy,
   * `$` — znak dolara (jak w String.replace). Wcześniej szły dosłownie.
   */
  const expand = (groups: unknown[]): string =>
    op.useRegex
      ? replaceWith.replace(/\$(\$|[1-9])/g, (_m, d: string) =>
          d === "$" ? "$" : String(groups[Number(d) - 1] ?? ""),
        )
      : replaceWith;
  let count = 0;
  let lostTotal = 0;

  const sections = description.sections.map((section) => ({
    items: section.items.map((item) => {
      if (item.type !== "TEXT") return item;

      const segments = splitHtmlSegments(item.content);
      let inHeading = false;
      let changed = false;

      const rebuilt = segments
        .map((seg) => {
          if (seg.kind === "tag") {
            if (isHeadingTag(seg.tag)) inHeading = !seg.closing;
            return seg.value;
          }
          // Nagłówki („zamrożone") pomijamy w całości — tam siedzi nazwa i linia.
          if (ctx.freezeHeadings && inHeading) return seg.value;

          const { masked, values } = maskProtected(
            seg.value,
            ctx.literals,
            ctx.regexes,
          );
          re.lastIndex = 0;
          const replaced = masked.replace(re, (...args: unknown[]) => {
            count++;
            changed = true;
            // args = [dopasowanie, ...grupy, pozycja, tekst, (grupy nazwane)?]
            const tail = typeof args[args.length - 1] === "object" ? 3 : 2;
            return expand(args.slice(1, args.length - tail));
          });
          if (values.length === 0) return replaced;
          const { text, lost } = unmaskProtected(replaced, values);
          lostTotal += lost;
          return text;
        })
        .join("");

      return changed ? { type: "TEXT" as const, content: rebuilt } : item;
    }),
  }));

  if (lostTotal > 0) {
    warnings.push(
      `Zamiana naruszyła ${lostTotal} chronionych fragmentów (nazwa/linia/kolor) — sprawdź podgląd przed zapisem.`,
    );
  }
  if (count === 0) {
    // Najczęstsza przyczyna „nic nie znaleziono" przy włączonej ochronie:
    // szukany tekst SAM jest zamrożony. Powiedz to wprost, zamiast kazać
    // użytkownikowi zgadywać, dlaczego zamiana nie działa.
    const needle = find.toLowerCase();
    const clash = ctx.literals.find(
      (p) => p.toLowerCase().includes(needle) || needle.includes(p.toLowerCase()),
    );
    warnings.push(
      clash
        ? `Nie zmieniono „${find}" — pokrywa się z chronionym fragmentem „${clash}" (ochrona wariantów). Wyłącz odpowiednią regułę ochrony, jeśli zamiana ma dojść do skutku.`
        : `Nie znaleziono „${find}" w tekście opisu — nic nie zmieniono.`,
    );
  }

  return { description: { sections }, count, warnings };
}

function runReplaceSection(
  description: AllegroDescription,
  op: DescriptionOperation,
  offerName: string,
): { description: AllegroDescription; warnings: string[] } {
  const warnings: string[] = [];
  const phrase = (op.matchPhrase ?? "").trim();
  if (!phrase) {
    return {
      description,
      warnings: ["Podmiana sekcji wymaga frazy identyfikującej sekcję."],
    };
  }
  const { html, notes } = prepareHtml(op.html ?? "", description, offerName);
  warnings.push(...notes);
  if (!html) {
    return {
      description,
      warnings: [...warnings, "Podmiana sekcji: nowa treść jest pusta."],
    };
  }

  const needle = phrase.toLowerCase();
  const index = description.sections.findIndex((s) =>
    s.items.some(
      (i) =>
        i.type === "TEXT" &&
        descriptionHtmlToText(i.content).toLowerCase().includes(needle),
    ),
  );
  if (index < 0) {
    return {
      description,
      warnings: [
        ...warnings,
        `Nie znaleziono sekcji z frazą „${phrase}" — nic nie zmieniono.`,
      ],
    };
  }

  // Obrazy tej sekcji zostają na swoich miejscach; podmieniamy tylko tekst.
  const target = description.sections[index];
  let textReplaced = false;
  // Adnotacja typu jest konieczna: bez niej TypeScript wnioskuje typ elementu
  // z PIERWSZEGO `return` (obraz) i odrzuca gałąź tekstową.
  const items = target.items.flatMap((item): DescriptionItem[] => {
    if (item.type !== "TEXT") return [item];
    if (textReplaced) return [];
    textReplaced = true;
    return [{ type: "TEXT", content: html }];
  });

  const sections = [...description.sections];
  sections[index] = { items };
  return { description: { sections }, warnings };
}

/**
 * Układa CAŁY opis według wizualnego szablonu: tekst pochodzi z szablonu,
 * a zdjęcia — WŁASNE zdjęcia tej oferty, po kolei, w slots układu. Zestaw
 * zdjęć i ich kolejność zostają nietknięte (szczegóły w
 * `lib/description-template.ts`).
 */
function runLayoutTemplate(
  description: AllegroDescription,
  op: DescriptionOperation,
  offerName: string,
): { description: AllegroDescription; warnings: string[] } {
  const template = op.template;
  if (!template?.sections?.length) {
    return { description, warnings: ["Szablon jest pusty — nic nie zmieniono."] };
  }

  const out = applyLayoutTemplate(description, template, (raw) =>
    fillPlaceholders(raw, description, offerName),
  );
  return {
    description: out.description,
    warnings: [
      ...out.warnings,
      `Szablon ułożył opis na nowo: tekst z szablonu, ${out.imagesPlaced} ${
        out.imagesPlaced === 1 ? "zdjęcie oferty" : "zdjęć oferty"
      } w wyznaczonych miejscach. Zdjęcia pozostają te same i w tej samej kolejności.`,
    ],
  };
}

function runTemplate(
  description: AllegroDescription,
  op: DescriptionOperation,
  offerName: string,
): { description: AllegroDescription; warnings: string[] } {
  const warnings: string[] = [];
  const { html, notes } = prepareHtml(op.html ?? "", description, offerName);
  warnings.push(...notes);
  if (!html) {
    return {
      description,
      warnings: [...warnings, "Szablon jest pusty — nic nie zmieniono."],
    };
  }

  let textInserted = false;
  const sections: AllegroDescription["sections"] = [];
  for (const section of description.sections) {
    const items = section.items.flatMap((item): DescriptionItem[] => {
      if (item.type === "IMAGE") return [item];
      if (!textInserted) {
        textInserted = true;
        return [{ type: "TEXT", content: html }];
      }
      return []; // pozostałe teksty zastępuje szablon
    });
    if (items.length > 0) sections.push({ items });
  }
  if (!textInserted) {
    sections.push({ items: [{ type: "TEXT", content: html }] });
  }

  warnings.push(
    "Szablon podmienił CAŁY tekst opisu (obrazy zostały bez zmian) — sprawdź podgląd szczególnie uważnie.",
  );
  return { description: { sections }, warnings };
}
