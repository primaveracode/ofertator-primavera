"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  List,
  ListOrdered,
  Plus,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { normalizeDescriptionHtml } from "@/lib/allegro-description-html";
import {
  LAYOUT_LABELS,
  LAYOUT_ORDER,
  emptySection,
  layoutSlots,
  resizeTexts,
} from "@/lib/description-template";
import { cn } from "@/lib/utils";
import type {
  DescriptionTemplate,
  TemplateSection,
  TemplateSectionLayout,
} from "@/types";

/**
 * Wizualny edytor szablonu opisu — odwzorowuje edytor opisu Allegro: sekcje
 * z wyborem układu, pasek formatowania pod polem tekstowym oraz akcje sekcji
 * (usuń, duplikuj, przenieś).
 *
 * DWIE RZECZY, KTÓRYCH TU NIE MA — celowo:
 *  1. Szablon NIE zawiera adresów zdjęć. W miejscach na zdjęcia są slots,
 *     które przy zastosowaniu wypełniają się WŁASNYMI zdjęciami każdej oferty.
 *     Dlatego jeden szablon może uporządkować setki wariantów, nie ruszając
 *     ani jednego pliku.
 *  2. Nie ma wgrywania zdjęć — nic nie trafia do `POST /sale/images`.
 *
 * Każda zmiana tekstu przechodzi od razu przez `normalizeDescriptionHtml`, więc
 * ze edytora NIE MA JAK wyjść HTML poza podzbiorem, który przyjmuje Allegro —
 * nawet po wklejeniu treści z Worda czy ze strony.
 */

const BLOCK_STYLES: { value: "p" | "h1" | "h2"; label: string }[] = [
  { value: "p", label: "Podstawowy tekst" },
  { value: "h1", label: "Nagłówek 1" },
  { value: "h2", label: "Nagłówek 2" },
];

function newKey(): string {
  return Math.random().toString(36).slice(2, 9);
}

/** Miniatura układu sekcji — ikona jak w pasku wyboru układu na Allegro. */
function LayoutGlyph({ layout }: { layout: TemplateSectionLayout }) {
  const lines = (x: number, w: number) => (
    <>
      <rect x={x} y={3} width={w} height={1.6} rx={0.8} />
      <rect x={x} y={6.6} width={w} height={1.6} rx={0.8} />
      <rect x={x} y={10.2} width={w * 0.66} height={1.6} rx={0.8} />
    </>
  );
  const image = (x: number, w: number) => (
    <rect x={x} y={2.6} width={w} height={10.8} rx={1.2} opacity={0.5} />
  );

  return (
    <svg viewBox="0 0 24 16" className="h-4 w-6" fill="currentColor" aria-hidden="true">
      {layout === "TEXT" && lines(2, 20)}
      {layout === "IMAGE" && image(2, 20)}
      {layout === "IMAGE_TEXT" && (
        <>
          {image(2, 9)}
          {lines(13.5, 8.5)}
        </>
      )}
      {layout === "TEXT_IMAGE" && (
        <>
          {lines(2, 8.5)}
          {image(13, 9)}
        </>
      )}
      {layout === "IMAGE_IMAGE" && (
        <>
          {image(2, 9)}
          {image(13, 9)}
        </>
      )}
    </svg>
  );
}

/** Pole tekstowe z formatowaniem — wynikiem jest zawsze HTML w podzbiorze Allegro. */
/**
 * ⚠️ EKSPORTOWANE (2026-09-15) na potrzeby zakładki „Dodatkowe akapity".
 * To JEDYNA zmiana w tym pliku — samo słowo `export`, zero zmian w zachowaniu.
 *
 * Powód: ten komponent ma cztery udokumentowane pułapki (`focus()` przy
 * zaznaczeniu, `resizeTexts`, odczyt stanu paska z DOM, `defaultParagraphSeparator`)
 * opisane w CLAUDE.md sekcja 7. Skopiowanie go do drugiej zakładki znaczyłoby,
 * że każda przyszła poprawka musi trafić w dwa miejsca — a ta, która trafi
 * w jedno, po cichu zostawi błąd w drugim. Jeden edytor, jedno miejsce napraw.
 */
export function RichText({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (html: string) => void;
  placeholder: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  /** Ostatnia wartość, którą sami wypuściliśmy — chroni kursor przed przepisaniem DOM. */
  const applied = React.useRef<string | null>(null);
  const [styleOpen, setStyleOpen] = React.useState(false);
  /**
   * Stan formatowania W MIEJSCU KURSORA — odczytywany z DOM, nie pamiętany po
   * ostatnim kliknięciu. Bez tego pasek kłamał: pokazywał ostatnio wybrany styl
   * niezależnie od tego, w której linii stoi kursor.
   */
  const [marks, setMarks] = React.useState<{
    block: "p" | "h1" | "h2";
    bold: boolean;
    ul: boolean;
    ol: boolean;
  }>({ block: "p", bold: false, ul: false, ol: false });

  /**
   * Ustala formatowanie kursora, idąc od zaznaczenia w górę drzewa do granicy
   * pola. Świadomie NIE używamy `queryCommandState` — jego wynik zależy od tego,
   * czy dokument ma focus, więc pasek gasł przy każdym kliknięciu obok.
   */
  const syncMarks = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    let node: Node | null = selection.getRangeAt(0).startContainer;
    if (!el.contains(node)) return; // kursor jest w innym polu — nie nadpisuj

    let block: "p" | "h1" | "h2" = "p";
    let bold = false;
    let ul = false;
    let ol = false;
    while (node && node !== el) {
      if (node.nodeType === 1) {
        const tag = (node as Element).tagName.toLowerCase();
        if (tag === "b" || tag === "strong") bold = true;
        else if (tag === "ul") ul = true;
        else if (tag === "ol") ol = true;
        else if (tag === "h1") block = "h1";
        else if (tag === "h2") block = "h2";
      }
      node = node.parentNode;
    }

    setMarks((prev) =>
      prev.block === block &&
      prev.bold === bold &&
      prev.ul === ul &&
      prev.ol === ol
        ? prev // bez zmian — nie wywołuj przerysowania (selectionchange sypie zdarzeniami)
        : { block, bold, ul, ol },
    );
  }, []);

  React.useEffect(() => {
    document.addEventListener("selectionchange", syncMarks);
    return () => document.removeEventListener("selectionchange", syncMarks);
  }, [syncMarks]);

  /**
   * Enter ma tworzyć NOWY akapit, nie `<br>` ani `<div>`. To nie kosmetyka:
   * dwie linie w JEDNYM bloku nie mogą mieć różnych styli, więc bez tego
   * zmiana „Nagłówek 1" na drugiej linii przestawiała też pierwszą.
   */
  const ensureEditingDefaults = () => {
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
      // Wolimy znaczniki (<b>) od stylów inline — Allegro nie przyjmuje atrybutów.
      document.execCommand("styleWithCSS", false, "false");
    } catch {
      // starsze przeglądarki — normalizacja i tak posprząta
    }
  };

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Przepisujemy DOM tylko wtedy, gdy wartość przyszła Z ZEWNĄTRZ. Gdybyśmy
    // robili to po każdym znaku, kursor skakałby na początek pola.
    if (applied.current === value) return;
    el.innerHTML = value;
    applied.current = value;
  }, [value]);

  React.useEffect(() => {
    if (!styleOpen) return;
    const close = () => setStyleOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [styleOpen]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const { html } = normalizeDescriptionHtml(el.innerHTML);
    applied.current = html;
    onChange(html);
  };

  const exec = (command: string, arg?: string) => {
    const el = ref.current;
    if (!el) return;

    // NIE wołaj focus(), gdy zaznaczenie jest już w tym polu. focus() potrafi
    // zwinąć zaznaczenie do karetki, a wtedy polecenia działające na ZAKRESIE
    // (pogrubienie) po cichu nic nie robią — w odróżnieniu od tych działających
    // na bloku (listy, nagłówki), które i tak by zadziałały. Ten jeden warunek
    // decyduje o tym, czy przycisk „B" jest sprawny.
    const selection = window.getSelection();
    const selectionInside =
      !!selection &&
      selection.rangeCount > 0 &&
      el.contains(selection.getRangeAt(0).commonAncestorContainer);
    if (!selectionInside) el.focus();

    ensureEditingDefaults();
    document.execCommand(command, false, arg);
    emit();
    syncMarks();
  };

  /** Po opuszczeniu pola pokazujemy dokładnie tę treść, która poleci do Allegro. */
  const handleBlur = () => {
    const el = ref.current;
    if (!el) return;
    const { html } = normalizeDescriptionHtml(el.innerHTML);
    if (el.innerHTML !== html) el.innerHTML = html;
    applied.current = html;
    onChange(html);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    // Wklejamy jako czysty tekst — inaczej wjeżdżają tabele, style i czcionki.
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    document.execCommand("insertText", false, text);
    emit();
  };

  const toolButton = (
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    active = false,
  ) => (
    <button
      type="button"
      title={active ? `${label} (włączone)` : label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()} // nie zabieraj zaznaczenia z pola
      onClick={onClick}
      className={cn(
        "flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] transition-colors duration-150",
        active
          ? "bg-champagne/16 text-champagne-ink ring-1 ring-inset ring-champagne/40"
          : "text-muted-foreground hover:bg-surface-3 hover:text-foreground",
      )}
    >
      {icon}
    </button>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border border-hairline/60 bg-surface-2/60">
      <div className="relative flex-1">
        <div
          ref={ref}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={placeholder}
          onInput={() => {
            emit();
            syncMarks();
          }}
          onFocus={ensureEditingDefaults}
          onKeyUp={syncMarks}
          onMouseUp={syncMarks}
          onBlur={handleBlur}
          onPaste={handlePaste}
          className={cn(
            "min-h-[132px] px-3 py-2.5 text-sm outline-none",
            "[&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold",
            "[&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold",
            "[&_p]:mb-1.5 [&_ul]:mb-1.5 [&_ol]:mb-1.5",
            "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5",
          )}
        />
        {!value && (
          <span className="pointer-events-none absolute left-3 top-2.5 text-sm text-muted-foreground">
            {placeholder}
          </span>
        )}
      </div>

      {/* Pasek formatowania — jak na Allegro: pod treścią sekcji. */}
      <div className="flex flex-wrap items-center gap-1 border-t border-hairline/50 bg-surface-2/70 px-2 py-2">
        {toolButton("Cofnij", <Undo2 className="h-4 w-4" />, () => exec("undo"))}
        {toolButton("Ponów", <Redo2 className="h-4 w-4" />, () => exec("redo"))}

        <span aria-hidden className="mx-1 h-5 w-px bg-hairline/70" />

        <div className="relative">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              setStyleOpen((v) => !v);
            }}
            className={cn(
              "flex h-7 items-center gap-1 rounded px-2 text-xs transition-colors hover:bg-accent",
              marks.block === "p"
                ? "text-foreground"
                : "bg-primary/15 font-medium text-primary",
            )}
          >
            {BLOCK_STYLES.find((s) => s.value === marks.block)?.label}
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          {styleOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-1 w-44 overflow-hidden rounded-[10px] border border-hairline/70 bg-popover shadow-panel">
              {BLOCK_STYLES.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setStyleOpen(false);
                    exec("formatBlock", `<${s.value}>`);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent",
                    s.value === marks.block && "font-medium text-primary",
                  )}
                >
                  {s.label}
                  {s.value === marks.block && <Check className="h-3.5 w-3.5" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <span aria-hidden className="mx-1 h-5 w-px bg-hairline/70" />

        {toolButton(
          "Pogrubienie",
          <Bold className="h-4 w-4" />,
          () => exec("bold"),
          marks.bold,
        )}
        {toolButton(
          "Lista punktowana",
          <List className="h-4 w-4" />,
          () => exec("insertUnorderedList"),
          marks.ul,
        )}
        {toolButton(
          "Lista numerowana",
          <ListOrdered className="h-4 w-4" />,
          () => exec("insertOrderedList"),
          marks.ol,
        )}
      </div>
    </div>
  );
}

/** Miejsce na zdjęcie oferty — pokazuje, KTÓRE zdjęcie tu wejdzie. */
function ImageSlot({ number, url }: { number: number; url?: string }) {
  return (
    <div className="flex min-h-[132px] flex-col items-center justify-center gap-1.5 rounded-[10px] border-2 border-dashed border-champagne/30 bg-champagne/[0.06] p-3 text-center">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt=""
          className="max-h-28 w-auto rounded object-contain"
          loading="lazy"
        />
      ) : (
        <ImageIcon className="h-6 w-6 text-muted-foreground" />
      )}
      <span className="text-xs font-medium">Zdjęcie oferty nr {number}</span>
      <span className="text-[11px] leading-tight text-muted-foreground">
        wypełni się własnym zdjęciem każdej oferty
      </span>
    </div>
  );
}

export interface DescriptionVisualEditorProps {
  value: DescriptionTemplate;
  onChange: (next: DescriptionTemplate) => void;
  /** Limit sekcji — 1, gdy edytujemy treść jednej sekcji. */
  maxSections?: number;
  /** Zdjęcia konkretnej oferty — pokazywane w slotach zamiast ikony. */
  offerImages?: string[];
}

export function DescriptionVisualEditor({
  value,
  onChange,
  maxSections = 30,
  offerImages,
}: DescriptionVisualEditorProps) {
  const sections = value.sections;

  /** Numery zdjęć per slot — użytkownik widzi, w jakiej kolejności się wypełnią. */
  const imageNumbers = React.useMemo(() => {
    let n = 0;
    return sections.map((s) =>
      layoutSlots(s.layout).map((slot) => (slot === "image" ? ++n : 0)),
    );
  }, [sections]);

  const update = (next: TemplateSection[]) => onChange({ sections: next });

  const setLayout = (index: number, layout: TemplateSectionLayout) =>
    update(
      sections.map((s, i) =>
        i === index ? { ...s, layout, texts: resizeTexts(s.texts, layout) } : s,
      ),
    );

  const setText = (index: number, textIndex: number, html: string) =>
    update(
      sections.map((s, i) =>
        i === index
          ? { ...s, texts: s.texts.map((t, ti) => (ti === textIndex ? html : t)) }
          : s,
      ),
    );

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= sections.length) return;
    const next = [...sections];
    [next[index], next[target]] = [next[target], next[index]];
    update(next);
  };

  const duplicate = (index: number) => {
    if (sections.length >= maxSections) return;
    const next = [...sections];
    next.splice(index + 1, 0, { ...sections[index], key: newKey() });
    update(next);
  };

  const remove = (index: number) =>
    update(sections.filter((_, i) => i !== index));

  const add = () => {
    if (sections.length >= maxSections) return;
    update([...sections, emptySection("TEXT", newKey())]);
  };

  return (
    <div className="space-y-3">
      {sections.length === 0 && (
        <p className="rounded-md border border-dashed border-hairline/70 p-6 text-center text-sm text-muted-foreground">
          Szablon jest pusty. Dodaj pierwszą sekcję.
        </p>
      )}

      {sections.map((section, si) => {
        const slots = layoutSlots(section.layout);
        let textCursor = 0;

        return (
          <div key={section.key} className="overflow-hidden rounded-[12px] border border-hairline/60 bg-surface/70 shadow-soft">
            {/* Belka sekcji: wybór układu + akcje — układ jak na Allegro */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline/50 bg-surface-2/70 px-2 py-2">
              <div className="flex items-center gap-0.5">
                {LAYOUT_ORDER.map((layout) => (
                  <button
                    key={layout}
                    type="button"
                    title={LAYOUT_LABELS[layout]}
                    aria-label={LAYOUT_LABELS[layout]}
                    aria-pressed={section.layout === layout}
                    onClick={() => setLayout(si, layout)}
                    className={cn(
                      "flex h-8 w-9 cursor-pointer items-center justify-center rounded-[7px] transition-colors duration-150",
                      section.layout === layout
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <LayoutGlyph layout={layout} />
                  </button>
                ))}
                <span className="ml-2 text-xs text-muted-foreground">
                  Sekcja {si + 1} · {LAYOUT_LABELS[section.layout]}
                </span>
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  title="Usuń sekcję"
                  aria-label="Usuń sekcję"
                  onClick={() => remove(si)}
                  className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="Duplikuj sekcję"
                  aria-label="Duplikuj sekcję"
                  onClick={() => duplicate(si)}
                  disabled={sections.length >= maxSections}
                  className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  <Copy className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="Przenieś w górę"
                  aria-label="Przenieś w górę"
                  onClick={() => move(si, -1)}
                  disabled={si === 0}
                  className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="Przenieś w dół"
                  aria-label="Przenieś w dół"
                  onClick={() => move(si, 1)}
                  disabled={si === sections.length - 1}
                  className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Treść sekcji w wybranym układzie */}
            <div
              className={cn(
                "grid gap-3 p-3",
                slots.length > 1 ? "sm:grid-cols-2" : "grid-cols-1",
              )}
            >
              {slots.map((slot, slotIndex) => {
                if (slot === "image") {
                  const number = imageNumbers[si][slotIndex];
                  return (
                    <ImageSlot
                      key={`img-${slotIndex}`}
                      number={number}
                      url={offerImages?.[number - 1]}
                    />
                  );
                }
                const textIndex = textCursor++;
                return (
                  <RichText
                    key={`txt-${slotIndex}`}
                    value={section.texts[textIndex] ?? ""}
                    onChange={(html) => setText(si, textIndex, html)}
                    placeholder="Wpisz treść tej sekcji…"
                  />
                );
              })}
            </div>
          </div>
        );
      })}

      {sections.length < maxSections && (
        <Button type="button" variant="outline" onClick={add}>
          <Plus className="mr-1.5 h-4 w-4" />
          Dodaj sekcję
        </Button>
      )}
    </div>
  );
}
