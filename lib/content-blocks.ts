/**
 * „Dodatkowe akapity" — rdzeń logiki bloków treści. Moduł CZYSTY: bez I/O, bez
 * sieci, bez AI, bez `node:crypto`. Działa tak samo na serwerze, w przeglądarce
 * i w testach uruchamianych gołym Nodem.
 *
 * PO CO: blok to jedna SEKCJA opisu Allegro (`description.sections[]`), którą
 * doklejamy na początek albo koniec opisu wielu ofert naraz — i którą trzeba
 * potem umieć z tych ofert wyjąć, nie ruszając reszty treści.
 *
 * 🔴 DLACZEGO FINGERPRINT, A NIE IDENTYFIKATOR: sekcje opisu Allegro NIE MAJĄ
 * identyfikatorów, a dozwolony podzbiór HTML (`lib/allegro-description-html.ts`)
 * nie przepuszcza ani komentarzy, ani atrybutów — nie ma więc gdzie zapisać
 * znacznika „to nasz blok". Jedyne, co zostaje, to rozpoznawanie po TREŚCI.
 * Stąd kanonizacja (żeby nieistotne różnice białych znaków nie zrywały
 * dopasowania) i skrót SHA-256 (żeby w ewidencji trzymać 64 znaki, a nie całą
 * sekcję).
 *
 * 🔴 DLACZEGO WŁASNY SHA-256, A NIE `node:crypto`: ten moduł jest importowany
 * także przez warstwę przeglądarki (podgląd bloku), a `node:crypto` wywróciłby
 * build kliencki. Implementacja jest ~70 linii, deterministyczna i sprawdzona
 * wektorami testowymi NIST (`tests/content-blocks.test.js`). Nowa zależność
 * zewnętrzna była tu nieproporcjonalna do problemu.
 */
import {
  decodeEntities,
  normalizeDescriptionHtml,
  validateDescriptionHtml,
} from "@/lib/allegro-description-html";
import type {
  AllegroDescription,
  BlockPosition,
  ContentBlockDraft,
  ContentBlockType,
  DescriptionItem,
  DescriptionSection,
} from "@/types";

/**
 * Limit długości jednego `content` — ten sam, którego pilnuje
 * `lib/offer-description.ts` przed wysyłką do Allegro. Trzymamy go także tutaj,
 * żeby blok nie do zapisania dał się odrzucić już w edytorze, a nie dopiero
 * przy pierwszym z 500 PATCH-y.
 */
export const MAX_BLOCK_CONTENT_CHARS = 30_000;

/**
 * Próg ostrzeżenia o liczbie sekcji w opisie.
 *
 * ⚠️ To NIE jest potwierdzony limit Allegro — dokumentacja go w tym miejscu nie
 * podaje, a zgadywanie twardej bramki kończyłoby się blokowaniem ofert, które
 * Allegro przyjmuje bez zastrzeżeń. Dlatego: OSTRZEGAMY, nie blokujemy, a gdy
 * Allegro odmówi, oferta wraca z jego własnym komunikatem. Po potwierdzeniu
 * liczby w dokumentacji zamień to na twardą walidację przed wysyłką.
 */
export const SECTION_COUNT_WARN = 20;

export const BLOCK_TYPE_LABELS: Record<ContentBlockType, string> = {
  IMAGE_TEXT: "Zdjęcie i tekst",
  TEXT_ONLY: "Sam tekst",
  IMAGE_ONLY: "Samo zdjęcie",
};

export const POSITION_LABELS: Record<BlockPosition, string> = {
  TOP: "Na początku opisu",
  BOTTOM: "Na końcu opisu",
};

export function blockNeedsImage(type: ContentBlockType): boolean {
  return type === "IMAGE_TEXT" || type === "IMAGE_ONLY";
}

export function blockNeedsText(type: ContentBlockType): boolean {
  return type === "IMAGE_TEXT" || type === "TEXT_ONLY";
}

// ===================== SHA-256 (czysty TypeScript) =====================

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/** Skrót SHA-256 tekstu (UTF-8) w zapisie szesnastkowym, małymi literami. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  // Długość w BITACH jako 64 bity: górne słowo to len*8 / 2^32, czyli len / 2^29.
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  // Dopełnienie: bajt 0x80, zera, na końcu 64-bitowa długość w bitach (BE).
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, bitLenHi);
  dv.setUint32(total - 4, bitLenLo);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let out = "";
  for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, "0");
  return out;
}

// ===================== KANONIZACJA =====================

/** JSON z kluczami posortowanymi rekurencyjnie — ten sam obiekt = ten sam tekst. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/**
 * Adres zdjęcia sprowadzony do postaci porównywalnej: bez parametrów zapytania
 * i bez kotwicy, z hostem małymi literami.
 *
 * ŚCIEŻKI NIE RUSZAMY — w adresach allegroimg.com wielkość liter ma znaczenie,
 * a dwa różne zdjęcia różnią się właśnie ścieżką.
 */
export function canonicalImageUrl(url: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname}`;
  } catch {
    return raw.split("#")[0].split("?")[0];
  }
}

/**
 * Treść tekstowa sprowadzona do postaci porównywalnej:
 * normalizacja do podzbioru Allegro → encje → cudzysłowy typograficzne na proste
 * → ciągi białych znaków na pojedynczą spację.
 *
 * WIELKOŚCI LITER NIE ZMIENIAMY — „Pakujemy ekologicznie" i „PAKUJEMY
 * EKOLOGICZNIE" to dwie różne treści, nie ta sama z innym formatowaniem.
 */
export function canonicalText(html: string, opts: { keepQuotes?: boolean } = {}): string {
  const normalized = normalizeDescriptionHtml(String(html ?? "")).html;
  const decoded = decodeEntities(normalized);
  // `keepQuotes` — wariant ŚCISŁY do odczytu potwierdzającego zmiany samych cudzysłowów
  // (audyt 10.11, L16). Domyślna postać (odciski bloków w ewidencji 07) zostaje bez zmian.
  const quotes = opts.keepQuotes
    ? decoded
    : decoded.replace(/[“”„‟«»]/g, '"').replace(/[‘’‚‛′]/g, "'");
  return quotes.replace(/\s+/g, " ").trim();
}

/** Kanoniczna, porównywalna postać sekcji (wejście do fingerprintu). */
export function canonicalizeSection(
  section: DescriptionSection,
  opts: { keepQuotes?: boolean } = {},
): string {
  const items = (section?.items ?? []).map((item) =>
    item.type === "TEXT"
      ? { type: "TEXT", value: canonicalText(item.content, opts) }
      : { type: "IMAGE", value: canonicalImageUrl(item.url) },
  );
  return stableStringify({ items });
}

/** Fingerprint sekcji — SHA-256 jej postaci kanonicznej. */
export function sectionFingerprint(section: DescriptionSection): string {
  return sha256Hex(canonicalizeSection(section));
}

/** Fingerprinty wszystkich sekcji opisu, w kolejności występowania. */
export function fingerprintAll(
  description: AllegroDescription | null,
): string[] {
  return (description?.sections ?? []).map((s) => sectionFingerprint(s));
}

// ===================== BUDOWA SEKCJI Z BLOKU =====================

export interface BlockSectionSource {
  type: ContentBlockType;
  imageUrl?: string;
  contentHtml?: string;
}

/**
 * Składa sekcję opisu z bloku.
 *
 * Kolejność elementów jest istotna i odpowiada układom edytora Allegro
 * (por. `layoutSlots` w `lib/description-template.ts`): w `IMAGE_TEXT` zdjęcie
 * stoi PRZED tekstem, więc Allegro renderuje je po lewej, a tekst po prawej.
 */
export function buildBlockSection(
  block: BlockSectionSource,
): DescriptionSection {
  const items: DescriptionItem[] = [];
  const text = normalizeDescriptionHtml(String(block.contentHtml ?? "")).html;
  const url = String(block.imageUrl ?? "").trim();

  if (blockNeedsImage(block.type) && url) {
    items.push({ type: "IMAGE", url });
  }
  if (blockNeedsText(block.type) && text) {
    items.push({ type: "TEXT", content: text });
  }
  return { items };
}

// ===================== WALIDACJA BLOKU =====================

const BLOCK_TYPES: ContentBlockType[] = ["IMAGE_TEXT", "TEXT_ONLY", "IMAGE_ONLY"];
const POSITIONS: BlockPosition[] = ["TOP", "BOTTOM"];

/**
 * Sprawdza blok PRZED zapisaniem w bibliotece i przed każdym jobem.
 * Zwraca listę problemów po polsku; pusta lista = blok jest zdatny do użycia.
 *
 * `opts.requireImageUrl` rozróżnia dwa momenty: przy zapisie w bibliotece blok
 * może jeszcze nie mieć adresu w Allegro (plik dopiero czeka na upload), ale
 * przed zastosowaniem do ofert adres MUSI już być.
 */
export function validateBlockDraft(
  draft: ContentBlockDraft,
  opts: { requireImageUrl?: boolean } = {},
): string[] {
  const problems: string[] = [];

  if (!String(draft?.name ?? "").trim()) {
    problems.push("Blok musi mieć nazwę roboczą.");
  }
  if (!BLOCK_TYPES.includes(draft?.type)) {
    problems.push("Nieznany typ bloku.");
    return problems; // dalsze kontrole zależą od typu
  }
  if (!POSITIONS.includes(draft?.defaultPosition)) {
    problems.push("Pozycja domyślna musi być ustawiona na początek albo koniec opisu.");
  }

  if (blockNeedsText(draft.type)) {
    const html = normalizeDescriptionHtml(String(draft.contentHtml ?? "")).html;
    if (!html) {
      problems.push("Blok tego typu musi mieć treść tekstową.");
    } else {
      if (html.length > MAX_BLOCK_CONTENT_CHARS) {
        problems.push(
          `Treść ma ${html.length} znaków — Allegro przyjmuje najwyżej ${MAX_BLOCK_CONTENT_CHARS}.`,
        );
      }
      for (const p of validateDescriptionHtml(html)) problems.push(p);
    }
  }

  if (blockNeedsImage(draft.type)) {
    const url = String(draft.imageUrl ?? "").trim();
    if (!url && opts.requireImageUrl) {
      problems.push(
        "Blok tego typu wymaga zdjęcia wgranego do Allegro — wgraj plik przed zastosowaniem bloku.",
      );
    }
  }

  const expires = String(draft?.expiresAt ?? "").trim();
  if (expires && Number.isNaN(Date.parse(expires))) {
    problems.push("Data wygaśnięcia jest nieczytelna (oczekiwano formatu RRRR-MM-DD).");
  }

  return problems;
}

// ===================== WSTAWIANIE I WYCINANIE SEKCJI =====================

export interface InsertOutcome {
  description: AllegroDescription;
  sectionIndex: number;
}

/**
 * Wstawia sekcję na początku albo na końcu opisu. Pozostałe sekcje przechodzą
 * przez tę funkcję BEZ DOTKNIĘCIA — te same obiekty, ta sama kolejność.
 */
export function insertBlockSection(
  description: AllegroDescription | null,
  section: DescriptionSection,
  position: BlockPosition,
): InsertOutcome {
  const sections = [...(description?.sections ?? [])];
  const index = position === "TOP" ? 0 : sections.length;
  sections.splice(index, 0, section);
  return { description: { sections }, sectionIndex: index };
}

/** Usuwa sekcję o wskazanym indeksie (nie sprawdza, czy wolno — od tego jest bramka). */
export function removeSectionAt(
  description: AllegroDescription,
  index: number,
): AllegroDescription {
  const sections = [...(description?.sections ?? [])];
  if (index >= 0 && index < sections.length) sections.splice(index, 1);
  return { sections };
}

/**
 * Podmienia sekcję o wskazanym indeksie na nową (aktualizacja bloku, D-12).
 * Pozostałe sekcje przechodzą BEZ DOTKNIĘCIA — te same obiekty, ta sama kolejność.
 */
export function replaceSectionAt(
  description: AllegroDescription,
  index: number,
  section: DescriptionSection,
): AllegroDescription {
  const sections = [...(description?.sections ?? [])];
  if (index >= 0 && index < sections.length) sections[index] = section;
  return { sections };
}

export type SectionChange =
  | { kind: "insert"; index: number; fingerprint: string }
  | { kind: "remove"; index: number }
  /** Aktualizacja bloku (D-12): ta sama liczba sekcji, zmieniona DOKŁADNIE jedna. */
  | { kind: "replace"; index: number; fingerprint: string };

/**
 * 🔴 BRAMKA MODUŁU. Potwierdza, że różnica między opisem PRZED i PO to
 * DOKŁADNIE jedna sekcja na wskazanej pozycji — i nic poza tym.
 *
 * To odpowiednik reguły, której pilnuje `applyOfferDescription` w
 * `lib/offer-description.ts` („obrazy muszą zostać identyczne"). Tam bramka
 * zakazuje ruszania obrazów; tu blok ze zdjęciem MUSI je dodać, więc warunek
 * jest inny, ale równie wąski: wszystkie pozostałe sekcje muszą mieć identyczne
 * fingerprinty, w niezmienionej kolejności.
 *
 * Zwraca `null`, gdy wszystko się zgadza, albo powód odmowy zapisu.
 */
export function verifyOnlyChange(
  before: AllegroDescription | null,
  after: AllegroDescription,
  change: SectionChange,
): string | null {
  const beforeSections = before?.sections ?? [];
  const afterSections = after?.sections ?? [];

  if (change.kind === "insert") {
    if (afterSections.length !== beforeSections.length + 1) {
      return `Opis po zmianie ma ${afterSections.length} sekcji zamiast ${beforeSections.length + 1} — zapis wstrzymany.`;
    }
    if (change.index < 0 || change.index >= afterSections.length) {
      return `Pozycja wstawianej sekcji (${change.index}) jest poza opisem — zapis wstrzymany.`;
    }
    const inserted = sectionFingerprint(afterSections[change.index]);
    if (inserted !== change.fingerprint) {
      return "Sekcja na wskazanej pozycji nie jest tą, którą zbudowano z bloku — zapis wstrzymany.";
    }
    const rest = afterSections.filter((_, i) => i !== change.index);
    return compareSectionLists(beforeSections, rest);
  }

  if (change.kind === "replace") {
    if (afterSections.length !== beforeSections.length) {
      return `Opis po zmianie ma ${afterSections.length} sekcji zamiast ${beforeSections.length} — zapis wstrzymany.`;
    }
    if (change.index < 0 || change.index >= afterSections.length) {
      return `Pozycja podmienianej sekcji (${change.index}) jest poza opisem — zapis wstrzymany.`;
    }
    if (sectionFingerprint(afterSections[change.index]) !== change.fingerprint) {
      return "Sekcja na wskazanej pozycji nie jest nową wersją bloku — zapis wstrzymany.";
    }
    return compareSectionLists(
      beforeSections.filter((_, i) => i !== change.index),
      afterSections.filter((_, i) => i !== change.index),
    );
  }

  if (afterSections.length !== beforeSections.length - 1) {
    return `Opis po zmianie ma ${afterSections.length} sekcji zamiast ${beforeSections.length - 1} — zapis wstrzymany.`;
  }
  if (change.index < 0 || change.index >= beforeSections.length) {
    return `Pozycja usuwanej sekcji (${change.index}) jest poza opisem — zapis wstrzymany.`;
  }
  const kept = beforeSections.filter((_, i) => i !== change.index);
  return compareSectionLists(kept, afterSections);
}

function compareSectionLists(
  expected: DescriptionSection[],
  actual: DescriptionSection[],
): string | null {
  if (expected.length !== actual.length) {
    return `Zmiana dotknęłaby innych sekcji opisu (${expected.length} ≠ ${actual.length}) — zapis wstrzymany.`;
  }
  for (let i = 0; i < expected.length; i++) {
    if (sectionFingerprint(expected[i]) !== sectionFingerprint(actual[i])) {
      return `Zmiana dotknęłaby także sekcji nr ${i + 1} opisu — zapis wstrzymany.`;
    }
  }
  return null;
}

/**
 * Różnica między opisem WYSŁANYM a ODCZYTANYM po zapisie (audyt 10.12, W10). `null` = te same
 * sekcje w tej samej kolejności (co do odcisku). Wcześniej po zapisie sprawdzano tylko obecność
 * bloku — gdy Allegro (albo równoległa edycja) zgubiło inną sekcję, wynik i tak był „ok”.
 */
export function describeReadBackDiff(
  sent: AllegroDescription,
  read: AllegroDescription | null,
): string | null {
  const a = sent?.sections ?? [];
  const b = read?.sections ?? [];
  if (a.length !== b.length) {
    return `odczytany opis ma ${b.length} sekcji, a wysłany ${a.length}`;
  }
  const differ: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (sectionFingerprint(a[i]) !== sectionFingerprint(b[i])) differ.push(i + 1);
  }
  if (differ.length === 0) return null;
  return `sekcje nr ${differ.slice(0, 5).join(", ")}${differ.length > 5 ? "…" : ""} różnią się od wysłanych`;
}

// ===================== ROZMIAR OPISU =====================

/**
 * Ostrzeżenia o rozmiarze opisu po wstawieniu bloku. Świadomie OSTRZEŻENIA,
 * nie bramka — patrz komentarz przy `SECTION_COUNT_WARN`.
 */
export function describeDescriptionSize(
  description: AllegroDescription,
): string[] {
  const warnings: string[] = [];
  const count = description?.sections?.length ?? 0;
  if (count > SECTION_COUNT_WARN) {
    warnings.push(
      `Opis miałby ${count} sekcji — to powyżej progu ostrożnościowego (${SECTION_COUNT_WARN}). Jeśli Allegro odrzuci zapis, oferta wróci z jego komunikatem.`,
    );
  }
  for (const section of description?.sections ?? []) {
    for (const item of section.items) {
      if (item.type === "TEXT" && item.content.length > MAX_BLOCK_CONTENT_CHARS) {
        warnings.push(
          `Jedna z sekcji ma ${item.content.length} znaków (limit ${MAX_BLOCK_CONTENT_CHARS}).`,
        );
      }
    }
  }
  return warnings;
}
