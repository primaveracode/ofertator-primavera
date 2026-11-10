/**
 * „Kalka" formatu HTML opisów Allegro — moduł CZYSTY (bez I/O, działa na
 * serwerze i w przeglądarce).
 *
 * Allegro przyjmuje w `description.sections[].items[].content` WYŁĄCZNIE wąski
 * podzbiór HTML-a. Cokolwiek poza nim (np. `<strong>`, `<div>`, `style=`,
 * `<img>`, linki) kończy się odrzuceniem całego PATCH-a błędem walidacji
 * („Invalid HTML subset" / „Invalid tag"), więc każdy `content`, który sami
 * generujemy lub który przyszedł od modelu, MUSI przejść przez ten moduł.
 *
 * Dwie funkcje, dwie różne role:
 *  - `normalizeDescriptionHtml` — KANONIZUJE dowolny HTML do dozwolonego
 *    podzbioru (mapuje `<strong>`→`<b>`, rozpakowuje `<span>`, wyrzuca atrybuty,
 *    zawija goły tekst w `<p>`…). Używamy jej dla treści ZMIENIANYCH.
 *  - `validateDescriptionHtml` — tylko SPRAWDZA, nic nie zmienia. Używamy jej
 *    jako ostatniej bramki przed zapisem oraz do wykrycia, że oferta miała
 *    niezgodny HTML jeszcze przed naszą edycją.
 *
 * ⚠️ ZASADA WIERNOŚCI (round-trip): treści, których użytkownik nie kazał
 * zmieniać, NIE przechodzą przez normalizację — wracają do Allegro bajt w bajt
 * takie, jakie przyszły z GET. Normalizacja dotyczy wyłącznie tego, co
 * faktycznie edytujemy.
 *
 * Alternatywa: oficjalna biblioteka `@allegro/convert-description`. Nie została
 * użyta świadomie — projekt wdraża się z katalogu przez Vercel CLI, a nowa
 * zależność zewnętrzna to ryzyko dla builda produkcyjnego. Gdyby kiedyś ją
 * wprowadzić, wystarczy podmienić implementację tych dwóch funkcji — reszta
 * modułu opisów nie zna szczegółów konwersji.
 */

/** Bloki dozwolone na najwyższym poziomie `content`. */
export const ALLOWED_BLOCK_TAGS = ["h1", "h2", "p", "ul", "ol"] as const;
/** Znaczniki liniowe dozwolone wewnątrz bloków i punktów listy. */
export const ALLOWED_INLINE_TAGS = ["b", "br"] as const;
/** Pełny dozwolony podzbiór (do komunikatów w UI). */
export const ALLOWED_TAGS: readonly string[] = [
  ...ALLOWED_BLOCK_TAGS,
  "li",
  ...ALLOWED_INLINE_TAGS,
];

type TextBlockTag = "h1" | "h2" | "p";
type ListTag = "ul" | "ol";

const TEXT_BLOCKS = new Set<string>(["h1", "h2", "p"]);
const LIST_BLOCKS = new Set<string>(["ul", "ol"]);
const VOID_TAGS = new Set(["br", "img", "hr", "input", "meta", "link", "col"]);
/** Znaczniki, których zawartość wyrzucamy razem z nimi. */
const DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "svg",
  "object",
  "video",
  "audio",
  "form",
]);

// ---- Tokenizacja -------------------------------------------------------------

type Token =
  | { kind: "text"; value: string }
  | { kind: "open"; tag: string }
  | { kind: "close"; tag: string };

const TAG_PATTERN =
  "<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<![^>]*>|<\\/?([a-zA-Z][a-zA-Z0-9]*)(?:\"[^\"]*\"|'[^']*'|[^>\"'])*>";

/**
 * Świeży skaner znaczników na każde wywołanie. Wspólny obiekt `RegExp` z flagą
 * `g` niesie stan (`lastIndex`), więc dwa przeplatające się przebiegi po tekście
 * potrafiłyby sobie ten stan zepsuć — a od poprawnego rozdzielenia tekstu
 * i znaczników zależy tu wszystko.
 */
function tagScanner(): RegExp {
  return new RegExp(TAG_PATTERN, "g");
}

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  const re = tagScanner();
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: "text", value: html.slice(last, m.index) });
    }
    last = re.lastIndex;
    const raw = m[0];
    // Komentarze, CDATA i deklaracje (<!DOCTYPE …>) po prostu znikają.
    if (raw.startsWith("<!")) continue;
    const tag = (m[1] ?? "").toLowerCase();
    if (!tag) continue;
    if (raw.startsWith("</")) tokens.push({ kind: "close", tag });
    else tokens.push({ kind: "open", tag });
  }
  if (last < html.length) {
    tokens.push({ kind: "text", value: html.slice(last) });
  }
  return tokens;
}

/** Fragment `content`: znacznik albo tekst — do edycji SAMEGO tekstu. */
export interface HtmlSegment {
  kind: "tag" | "text";
  value: string;
  /** Dla znaczników: nazwa (małymi literami) i czy to domknięcie. */
  tag?: string;
  closing?: boolean;
}

/**
 * Rozbija `content` na znaczniki i tekst. Kluczowe dla „znajdź i zamień":
 * podmieniamy WYŁĄCZNIE w segmentach tekstowych, więc żadna zamiana nie może
 * uszkodzić struktury HTML (np. szukanie litery „b" nie ruszy `<b>`).
 */
export function splitHtmlSegments(html: string): HtmlSegment[] {
  const out: HtmlSegment[] = [];
  const re = tagScanner();
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m.index > last) out.push({ kind: "text", value: html.slice(last, m.index) });
    last = re.lastIndex;
    const raw = m[0];
    const tag = (m[1] ?? "").toLowerCase();
    out.push({
      kind: "tag",
      value: raw,
      tag: tag || undefined,
      closing: raw.startsWith("</"),
    });
  }
  if (last < html.length) out.push({ kind: "text", value: html.slice(last) });
  return out;
}

/** Czy znacznik otwiera nagłówek (`h1`/`h2`) — używane przy „zamrażaniu" nagłówków. */
export function isHeadingTag(tag: string | undefined): boolean {
  return tag === "h1" || tag === "h2";
}

// ---- Drzewo dozwolonego podzbioru -------------------------------------------

type InlineNode =
  | { t: "text"; value: string }
  | { t: "br" }
  | { t: "b"; children: InlineNode[] };

/**
 * Blok najwyższego poziomu. `kind` jest jawnym dyskryminatorem — bez niego
 * TypeScript nie zawęża uniona, bo `t` jest w każdym wariancie unią literałów
 * ("h1"|"h2"|"p" vs "ul"|"ol"), a nie jednym literałem.
 */
type TextBlock = { kind: "text"; t: TextBlockTag; children: InlineNode[] };
type ListBlock = {
  kind: "list";
  t: ListTag;
  items: { children: InlineNode[] }[];
};
type Block = TextBlock | ListBlock;

/** Czy w gałęzi jest jakikolwiek widoczny tekst (spacje się nie liczą). */
function hasText(nodes: InlineNode[]): boolean {
  return nodes.some((n) =>
    n.t === "text"
      ? n.value.trim().length > 0
      : n.t === "b"
        ? hasText(n.children)
        : false,
  );
}

/** Escapowanie tekstu; poprawne encje (`&amp;`, `&#8211;`) zostawiamy w spokoju. */
function escapeText(value: string): string {
  return value
    .replace(/&(?!(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function serializeInline(nodes: InlineNode[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.t === "text") out += escapeText(n.value);
    else if (n.t === "br") out += "<br>";
    else {
      const inner = serializeInline(n.children);
      if (inner.trim().length > 0) out += `<b>${inner}</b>`;
      else out += inner;
    }
  }
  return out;
}

function serializeBlocks(blocks: Block[]): string {
  let out = "";
  for (const b of blocks) {
    if (b.kind === "list") {
      const items = b.items
        .filter((i) => hasText(i.children))
        .map((i) => `<li>${trimInlineHtml(serializeInline(i.children))}</li>`)
        .join("");
      if (items) out += `<${b.t}>${items}</${b.t}>`;
    } else {
      const inner = trimInlineHtml(serializeInline(b.children));
      if (inner) out += `<${b.t}>${inner}</${b.t}>`;
    }
  }
  return out;
}

/** Obcina wiodące/końcowe spacje i `<br>` na brzegach bloku. */
function trimInlineHtml(html: string): string {
  return html
    .replace(/^(?:\s|(?:<br>))+/i, "")
    .replace(/(?:\s|(?:<br>))+$/i, "")
    .trim();
}

// ---- Normalizacja ------------------------------------------------------------

export interface HtmlNormalizeResult {
  /** HTML w dozwolonym podzbiorze Allegro. */
  html: string;
  /** Czy cokolwiek zmieniono względem wejścia. */
  changed: boolean;
  /** Co zmieniono — do pokazania użytkownikowi (bez duplikatów). */
  notes: string[];
}

/**
 * Sprowadza dowolny HTML do podzbioru akceptowanego przez Allegro.
 * Nigdy nie rzuca — najgorszy przypadek to pusty wynik (`html: ""`), który
 * warstwa wyżej odrzuca jako „pusta treść".
 */
export function normalizeDescriptionHtml(input: string): HtmlNormalizeResult {
  const notes = new Set<string>();
  const blocks: Block[] = [];

  let currentText: TextBlock | null = null;
  let currentList: ListBlock | null = null;
  let currentItem: { children: InlineNode[] } | null = null;
  /** Stos miejsc, do których trafia tekst (szczyt = najgłębszy `<b>`). */
  let inlineStack: InlineNode[][] = [];
  let skipUntil: string | null = null;

  const closeText = () => {
    if (currentText) {
      blocks.push(currentText);
      currentText = null;
    }
    inlineStack = [];
  };
  const closeItem = () => {
    if (currentItem && currentList) {
      currentList.items.push(currentItem);
    }
    currentItem = null;
    inlineStack = [];
  };
  const closeList = () => {
    closeItem();
    if (currentList) {
      blocks.push(currentList);
      currentList = null;
    }
  };
  const openTextBlock = (tag: TextBlockTag) => {
    closeList();
    closeText();
    currentText = { kind: "text", t: tag, children: [] };
    inlineStack = [currentText.children];
  };
  /** Zwraca aktywny cel dla treści liniowej, otwierając w razie potrzeby `<p>`. */
  const target = (): InlineNode[] => {
    if (inlineStack.length === 0) {
      if (currentList && !currentItem) {
        // Tekst luzem między `<li>` — Allegro dopuszcza w liście tylko `<li>`.
        currentItem = { children: [] };
        inlineStack = [currentItem.children];
        notes.add("Tekst luzem w liście przeniesiono do punktu listy.");
      } else {
        openTextBlock("p");
        notes.add("Goły tekst zawinięto w akapit <p>.");
      }
    }
    return inlineStack[inlineStack.length - 1];
  };

  for (const token of tokenize(input)) {
    if (skipUntil) {
      if (token.kind === "close" && token.tag === skipUntil) skipUntil = null;
      continue;
    }

    if (token.kind === "text") {
      // Kolaps białych znaków — jak w HTML-u; wcięcia źródła nie są treścią.
      const value = token.value.replace(/\s+/g, " ");
      if (!value) continue;
      if (!value.trim() && inlineStack.length === 0) continue; // sama spacja między blokami
      target().push({ t: "text", value });
      continue;
    }

    const tag = token.tag;

    if (token.kind === "open") {
      if (DROP_WITH_CONTENT.has(tag)) {
        skipUntil = tag;
        notes.add(`Usunięto niedozwolony element <${tag}> wraz z zawartością.`);
        continue;
      }
      switch (tag) {
        case "h1":
        case "h2":
          openTextBlock(tag);
          continue;
        case "h3":
        case "h4":
        case "h5":
        case "h6":
          openTextBlock("h2");
          notes.add(`Nagłówek <${tag}> zamieniono na <h2> (Allegro zna tylko h1 i h2).`);
          continue;
        case "p":
          openTextBlock("p");
          continue;
        case "div":
        case "section":
        case "article":
        case "main":
        case "header":
        case "footer":
        case "aside":
        case "blockquote":
        case "pre":
          openTextBlock("p");
          notes.add(`Element <${tag}> zamieniono na akapit <p>.`);
          continue;
        case "ul":
        case "ol":
          closeList();
          closeText();
          currentList = { kind: "list", t: tag, items: [] };
          continue;
        case "li":
          if (!currentList) {
            closeText();
            currentList = { kind: "list", t: "ul", items: [] };
            notes.add("Punkt <li> bez listy — otoczono listą <ul>.");
          }
          closeItem();
          currentItem = { children: [] };
          inlineStack = [currentItem.children];
          continue;
        case "b":
        case "strong": {
          if (tag === "strong") notes.add("Znacznik <strong> zamieniono na <b>.");
          const bold: InlineNode = { t: "b", children: [] };
          target().push(bold);
          inlineStack.push((bold as { t: "b"; children: InlineNode[] }).children);
          continue;
        }
        case "br":
          target().push({ t: "br" });
          continue;
        case "img":
          notes.add(
            "Usunięto <img> z treści — obrazy w opisie Allegro muszą być osobnym elementem IMAGE.",
          );
          continue;
        case "hr":
          closeText();
          notes.add("Usunięto <hr> (niedozwolony).");
          continue;
        case "tr":
          // Tabele rozpakowujemy w tekst; wiersze rozdzielamy przejściem do nowej linii.
          if (inlineStack.length > 0 && hasText(inlineStack[inlineStack.length - 1])) {
            target().push({ t: "br" });
          }
          notes.add("Tabelę rozpisano na tekst (Allegro nie dopuszcza tabel w opisie).");
          continue;
        case "table":
        case "thead":
        case "tbody":
        case "tfoot":
        case "caption":
        case "colgroup":
        case "col":
        case "td":
        case "th":
          continue; // rozpakowanie — treść komórek leci dalej jako tekst
        case "i":
        case "em":
        case "u":
        case "s":
        case "strike":
        case "del":
        case "ins":
        case "mark":
        case "small":
        case "sub":
        case "sup":
          notes.add(`Znacznik <${tag}> usunięto, zachowując tekst (brak w podzbiorze Allegro).`);
          continue;
        case "a":
          notes.add("Usunięto odsyłacz <a>, zachowując jego tekst (linki są niedozwolone).");
          continue;
        default:
          notes.add(`Nieznany znacznik <${tag}> usunięto, zachowując tekst.`);
          continue;
      }
    }

    // token.kind === "close"
    switch (tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
      case "p":
      case "div":
      case "section":
      case "article":
      case "main":
      case "header":
      case "footer":
      case "aside":
      case "blockquote":
      case "pre":
        closeText();
        continue;
      case "ul":
      case "ol":
        closeList();
        continue;
      case "li":
        closeItem();
        continue;
      case "b":
      case "strong":
        if (inlineStack.length > 1) inlineStack.pop();
        continue;
      case "td":
      case "th":
        // Granica komórki — żeby wyrazy się nie zlepiły.
        if (inlineStack.length > 0) target().push({ t: "text", value: " " });
        continue;
      default:
        continue;
    }
  }

  closeList();
  closeText();

  const html = serializeBlocks(blocks);
  const original = input ?? "";
  return {
    html,
    changed: html !== original.trim(),
    notes: Array.from(notes),
  };
}

// ---- Walidacja (nic nie zmienia) --------------------------------------------

/**
 * Sprawdza, czy `content` mieści się w podzbiorze Allegro. Zwraca listę
 * problemów (pusta = HTML jest poprawny). Kolejność i treść komunikatów są
 * przeznaczone dla użytkownika, nie dla maszyny.
 */
export function validateDescriptionHtml(input: string): string[] {
  const problems: string[] = [];
  const add = (msg: string) => {
    if (problems.length < 12 && !problems.includes(msg)) problems.push(msg);
  };

  if (typeof input !== "string") return ["Treść nie jest tekstem."];
  if (!input.trim()) return ["Pusta treść sekcji."];

  // Atrybuty sprawdzamy WEWNĄTRZ znaczników, nie w całym tekście — inaczej
  // zwykłe zdanie zawierające „style =" fałszywie blokowałoby zapis.
  for (const seg of splitHtmlSegments(input)) {
    if (seg.kind === "tag" && /\s[a-zA-Z][a-zA-Z0-9:-]*\s*=/.test(seg.value)) {
      add(
        `Znacznik <${seg.tag ?? "?"}> ma atrybuty (np. style/class/href) — Allegro nie dopuszcza atrybutów w opisie.`,
      );
      break;
    }
  }

  // Stos otwartych znaczników — sprawdzamy dozwolone tagi i zagnieżdżenia.
  const stack: string[] = [];
  const top = () => (stack.length ? stack[stack.length - 1] : null);

  for (const token of tokenize(input)) {
    if (token.kind === "text") {
      if (!token.value.trim()) continue;
      const parent = top();
      if (parent === null) {
        add("Tekst musi znajdować się w bloku (<p>, <h1>, <h2>, <ul>, <ol>).");
      } else if (parent === "ul" || parent === "ol") {
        add("W <ul>/<ol> dozwolone są wyłącznie elementy <li>.");
      }
      continue;
    }

    if (token.kind === "open") {
      const tag = token.tag;
      if (!ALLOWED_TAGS.includes(tag)) {
        add(
          `Niedozwolony znacznik <${tag}>. Dozwolone: ${ALLOWED_TAGS.map((t) => `<${t}>`).join(", ")}.`,
        );
        continue;
      }
      if (tag === "br") {
        if (top() === null) add("<br> poza blokiem tekstowym.");
        continue;
      }
      const parent = top();
      if (TEXT_BLOCKS.has(tag) || LIST_BLOCKS.has(tag)) {
        if (parent !== null) {
          add(`Blok <${tag}> nie może być zagnieżdżony w <${parent}>.`);
        }
      } else if (tag === "li") {
        if (parent !== "ul" && parent !== "ol") {
          add("<li> musi być bezpośrednio w <ul> lub <ol>.");
        }
      } else if (tag === "b") {
        if (parent === null || parent === "ul" || parent === "ol") {
          add("<b> musi znajdować się w bloku tekstowym lub w <li>.");
        }
      }
      stack.push(tag);
      continue;
    }

    // domknięcie
    const tag = token.tag;
    if (VOID_TAGS.has(tag)) continue;
    if (!ALLOWED_TAGS.includes(tag)) {
      add(`Niedozwolony znacznik zamykający </${tag}>.`);
      continue;
    }
    if (top() !== tag) {
      add(`Nieprawidłowe zamknięcie </${tag}> — znaczniki muszą być poprawnie zagnieżdżone.`);
      // Domknij „na siłę", żeby jeden błąd nie zalał raportu kolejnymi.
      const at = stack.lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    stack.pop();
  }

  if (stack.length > 0) {
    add(`Niedomknięte znaczniki: ${stack.map((t) => `<${t}>`).join(", ")}.`);
  }
  return problems;
}

// ---- Tekst z HTML-a ---------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  oacute: "ó",
  hellip: "…",
  ndash: "–",
  mdash: "—",
};

/**
 * Numer znaku, który `String.fromCodePoint` przyjmie. Poza zakresem (np. `&#99999999;`)
 * rzuca `RangeError` — encja zostaje wtedy bez zmian (audyt 10.11, L7).
 */
function isCodePoint(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff;
}

/** Dekoduje podstawowe encje HTML (na potrzeby porównań i podglądu tekstowego). */
export function decodeEntities(value: string): string {
  return value.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (all, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const n = Number.parseInt(code.slice(2), 16);
      return isCodePoint(n) ? String.fromCodePoint(n) : all;
    }
    if (code.startsWith("#")) {
      const n = Number.parseInt(code.slice(1), 10);
      return isCodePoint(n) ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}

/**
 * Zamienia `content` na czysty tekst — używane do weryfikacji, czy chronione
 * frazy (nazwa produktu, linia, kolor) przetrwały edycję, oraz do diffa.
 */
export function descriptionHtmlToText(input: string): string {
  const parts: string[] = [];
  for (const token of tokenize(input ?? "")) {
    if (token.kind === "text") {
      parts.push(token.value);
      continue;
    }
    // Nowa linia tylko na OTWARCIU bloku — liczenie też domknięć dawałoby
    // podwójne przejścia między akapitami i punktami listy.
    if (
      token.kind === "open" &&
      (token.tag === "br" || TEXT_BLOCKS.has(token.tag) || token.tag === "li")
    ) {
      parts.push("\n");
    }
  }
  return decodeEntities(parts.join(""))
    .replace(/[ \t ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
