/**
 * „Zmiana zdjęć po EAN" — ETAP 3: plan zmiany galerii. CZYSTA logika (bez
 * sieci, bez magazynu, bez DOM). Testy: `tests/ean-photo-plan.test.js`.
 *
 * Etap 3 NIC nie zapisuje w Allegro. Nowe zdjęcia są w planie ZNACZNIKAMI
 * (`new:0`, `new:1`…), nie adresami — adres powstaje dopiero w etapie 4,
 * osobno na każdym koncie (upload na konto A nie daje adresu ważnego na
 * koncie B — docs/EAN_PHOTO_UPDATE.md §2.4).
 *
 * Cztery tryby (decyzje użytkownika 12.10 — docs §6.2):
 *  - `replace-main` — nowe zdjęcie główne; STARE GŁÓWNE ZNIKA (decyzja 1 A:
 *    BOK przysyła aktualne zdjęcie, stare jest nieaktualne),
 *  - `replace-at`   — podmiana wskazanego zdjęcia (po identyfikatorze pliku,
 *    gdy wskazano kafel; inaczej po pozycji),
 *  - `insert-at`    — wstawienie na pozycję, reszta przesuwa się w prawo,
 *  - `replace-all`  — cała galeria zastąpiona nowym zestawem.
 *
 * 🔴 Fałszywy sukces i ciche obcięcie są tu groźniejsze niż odmowa: plan,
 * który łamie limit galerii albo nie znajduje wskazanego zdjęcia, NIE jest
 * „poprawiany" po cichu — dostaje problem i oferta wypada z przebiegu.
 */
import { imageId } from "@/lib/ean-index";
import { eanKey } from "@/lib/ean-search";

// ---- Tryby i znaczniki --------------------------------------------------------

export type PhotoMode = "replace-main" | "replace-at" | "insert-at" | "replace-all";

export const PHOTO_MODES: readonly PhotoMode[] = ["replace-main", "replace-at", "insert-at", "replace-all"];

export const PHOTO_MODE_LABEL: Record<PhotoMode, string> = {
  "replace-main": "Nowe zdjęcie główne",
  "replace-at": "Podmień wskazane zdjęcie",
  "insert-at": "Wstaw na pozycję",
  "replace-all": "Zastąp całą galerię",
};

export const PHOTO_MODE_NOTE: Record<PhotoMode, string> = {
  "replace-main": "Nowe zdjęcie trafia na 1. miejsce (miniatura). Stare zdjęcie główne znika z galerii, reszta zostaje.",
  "replace-at": "Wskazane zdjęcie zostaje zastąpione nowym na tej samej pozycji. Kliknij kafel w galerii albo podaj pozycję.",
  "insert-at": "Nowe zdjęcia wchodzą na wskazaną pozycję, dotychczasowe przesuwają się dalej. Nic nie znika.",
  "replace-all": "Cała galeria oferty zostaje zastąpiona nowymi zdjęciami, w kolejności wgrania.",
};

/** Ile nowych zdjęć przyjmuje tryb. */
export function newImagesRange(mode: PhotoMode): { min: number; max: number | null } {
  return mode === "replace-main" || mode === "replace-at" ? { min: 1, max: 1 } : { min: 1, max: null };
}

const NEW_PREFIX = "new:";

/** Znacznik n-tego nowego zdjęcia (indeks w liście wgranych plików). */
export function newToken(index: number): string {
  return `${NEW_PREFIX}${index}`;
}

export function isNewToken(entry: string): boolean {
  return entry.startsWith(NEW_PREFIX);
}

/** Indeks nowego zdjęcia ze znacznika albo null (zwykły adres). */
export function newTokenIndex(entry: string): number | null {
  if (!isNewToken(entry)) return null;
  const n = Number(entry.slice(NEW_PREFIX.length));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// ---- Plan galerii ---------------------------------------------------------------

export interface PhotoChange {
  mode: PhotoMode;
  /** Pozycja 1-indeksowana (replace-at / insert-at). */
  position?: number | null;
  /**
   * replace-at: stały identyfikator wskazanego zdjęcia (`imageId`). Ma
   * pierwszeństwo przed pozycją — oferty z tym samym EAN-em mają często RÓŻNĄ
   * kolejność zdjęć, a podmienić trzeba ten sam plik, nie tę samą pozycję.
   */
  targetImageId?: string | null;
}

/** Nowe zdjęcie w planie (SHA-256 pliku — do wykrycia duplikatów i bramki EAN). */
export interface NewImage {
  sha256: string;
}

export interface PlanOptions {
  /** Limit galerii (16 — konto firmowe; obejmuje zdjęcia karty produktu). */
  maxImages: number;
  /** Ile zdjęć karty produktu Allegro dokleja do galerii (liczą się do limitu). */
  catalogImages?: number;
}

export type PlanIssueCode =
  | "catalog_only"
  | "no_new_images"
  | "too_many_new"
  | "duplicate_new"
  | "bad_position"
  | "target_missing"
  | "over_limit"
  | "empty_result";

export interface PlanIssue {
  code: PlanIssueCode;
  message: string;
}

export type SlotKind = "kept" | "moved" | "new";

export interface SlotDiff {
  /** Pozycja 1-indeksowana w galerii PO zmianie. */
  position: number;
  entry: string;
  kind: SlotKind;
  /** Pozycja tego zdjęcia przed zmianą (dla `kept`/`moved`). */
  from: number | null;
}

export interface GalleryPlan {
  ok: boolean;
  before: string[];
  /** Galeria po zmianie: adresy istniejących zdjęć + znaczniki nowych. */
  after: string[];
  slots: SlotDiff[];
  /** Zdjęcia, które znikną z galerii (adresy sprzed zmiany). */
  removed: string[];
  /** Pozycje (1-indeksowane, po zmianie), na których coś się zmienia. */
  changedPositions: number[];
  /** Czy zmienia się miniatura (pozycja 1). */
  mainChanged: boolean;
  issues: PlanIssue[];
}

const keyOf = (entry: string): string => (isNewToken(entry) ? entry : imageId(entry) ?? entry);

function invalid(before: string[], issues: PlanIssue[]): GalleryPlan {
  return { ok: false, before, after: before, slots: [], removed: [], changedPositions: [], mainChanged: false, issues };
}

/**
 * Nowa galeria oferty dla zmiany `change` i nowych zdjęć `newImages`
 * (w kolejności wgrania). Nie rzuca — każda przeszkoda trafia do `issues`.
 */
export function planGallery(
  current: readonly string[],
  change: PhotoChange,
  newImages: readonly NewImage[],
  opts: PlanOptions,
): GalleryPlan {
  const before = current.filter((u) => typeof u === "string" && u.trim().length > 0);
  const issues: PlanIssue[] = [];
  const range = newImagesRange(change.mode);

  if (before.length === 0) {
    return invalid(before, [
      {
        code: "catalog_only",
        message: "Oferta nie ma własnych zdjęć — pokazuje wyłącznie zdjęcia karty produktu, których nie da się zmienić z poziomu oferty.",
      },
    ]);
  }
  if (newImages.length < range.min) {
    issues.push({ code: "no_new_images", message: "Dodaj nowe zdjęcie." });
  } else if (range.max !== null && newImages.length > range.max) {
    issues.push({
      code: "too_many_new",
      message: `Ten tryb przyjmuje jedno nowe zdjęcie (wgrano ${newImages.length}). Użyj „Wstaw na pozycję” albo „Zastąp całą galerię”.`,
    });
  }
  const seen = new Map<string, number>();
  newImages.forEach((img, i) => {
    const prev = seen.get(img.sha256);
    if (prev !== undefined) {
      issues.push({ code: "duplicate_new", message: `Nowe zdjęcia ${prev + 1} i ${i + 1} to ten sam plik.` });
    } else seen.set(img.sha256, i);
  });
  if (issues.length > 0) return invalid(before, issues);

  const tokens = newImages.map((_, i) => newToken(i));
  let after: string[];
  switch (change.mode) {
    case "replace-main":
      after = [tokens[0], ...before.slice(1)];
      break;
    case "replace-at": {
      let idx = -1;
      if (change.targetImageId) {
        idx = before.findIndex((u) => imageId(u) === change.targetImageId);
        if (idx < 0) {
          return invalid(before, [{ code: "target_missing", message: "W tej ofercie nie ma wskazanego zdjęcia." }]);
        }
      } else {
        const p = Number(change.position);
        if (!Number.isInteger(p) || p < 1 || p > before.length) {
          return invalid(before, [
            { code: "bad_position", message: `Pozycja ${change.position ?? "—"} poza galerią (ta oferta ma ${before.length} zdjęć).` },
          ]);
        }
        idx = p - 1;
      }
      after = before.slice();
      after[idx] = tokens[0];
      break;
    }
    case "insert-at": {
      const p = Number(change.position);
      if (!Number.isInteger(p) || p < 1 || p > before.length + 1) {
        return invalid(before, [
          {
            code: "bad_position",
            message: `Pozycja ${change.position ?? "—"} poza zakresem 1–${before.length + 1} (ta oferta ma ${before.length} zdjęć).`,
          },
        ]);
      }
      after = [...before.slice(0, p - 1), ...tokens, ...before.slice(p - 1)];
      break;
    }
    case "replace-all":
      after = tokens.slice();
      break;
    default:
      return invalid(before, [{ code: "bad_position", message: "Nieznany tryb zmiany." }]);
  }

  if (after.length < 1) issues.push({ code: "empty_result", message: "Oferta musi mieć co najmniej jedno zdjęcie." });
  const catalog = Math.max(0, opts.catalogImages ?? 0);
  if (after.length + catalog > opts.maxImages) {
    issues.push({
      code: "over_limit",
      message:
        catalog > 0
          ? `Po zmianie galeria miałaby ${after.length} zdjęć + ${catalog} z karty produktu = ${after.length + catalog}, a limit Allegro to ${opts.maxImages}.`
          : `Po zmianie galeria miałaby ${after.length} zdjęć, a limit Allegro to ${opts.maxImages}.`,
    });
  }

  const diff = diffGallery(before, after);
  return { ok: issues.length === 0, before, ...diff, after, issues };
}

/**
 * Różnica „przed → po" porównywana po identyfikatorach plików (ten sam plik
 * w innym wariancie rozmiaru to to samo zdjęcie). Liczy krotności, więc
 * powtórzone zdjęcie w galerii nie myli wyniku.
 */
export function diffGallery(
  before: readonly string[],
  after: readonly string[],
): Pick<GalleryPlan, "slots" | "removed" | "changedPositions" | "mainChanged"> {
  const positions = new Map<string, number[]>();
  before.forEach((u, i) => {
    const k = keyOf(u);
    const list = positions.get(k) ?? [];
    list.push(i);
    positions.set(k, list);
  });
  // Najpierw zdjęcia, które zostały na swoim miejscu — żeby duplikat nie
  // „ukradł" pozycji zdjęciu, które się nie ruszyło.
  const used = new Set<number>();
  const fromOf: Array<number | null> = after.map((e, i) => {
    if (isNewToken(e)) return null;
    const list = positions.get(keyOf(e)) ?? [];
    if (list.includes(i) && keyOf(before[i]) === keyOf(e)) {
      used.add(i);
      return i;
    }
    return null;
  });
  after.forEach((e, i) => {
    if (isNewToken(e) || fromOf[i] !== null) return;
    const free = (positions.get(keyOf(e)) ?? []).find((p) => !used.has(p));
    if (free !== undefined) {
      used.add(free);
      fromOf[i] = free;
    }
  });
  const slots: SlotDiff[] = after.map((entry, i) => {
    const from = fromOf[i];
    const kind: SlotKind = from === null ? "new" : from === i ? "kept" : "moved";
    return { position: i + 1, entry, kind, from: from === null ? null : from + 1 };
  });
  const removed = before.filter((_, i) => !used.has(i));
  const changedPositions = slots.filter((s) => s.kind !== "kept").map((s) => s.position);
  // Usunięcie ostatniego zdjęcia też jest zmianą, choć nie ma pozycji „po".
  return { slots, removed, changedPositions, mainChanged: slots.length === 0 || slots[0].kind !== "kept" };
}

// ---- Karta produktu: „zaufane wartości" ------------------------------------------

/**
 * Ścieżki `trustedContent` karty produktu (np. `images`, `name`, `description`)
 * — elementy, które Allegro wymusza zgodne z kartą (od 21.07.2025). Allegro nie
 * publikuje stabilnie kształtu tego pola, więc odczyt jest defensywny: tablica
 * napisów albo obiektów z `path`/`name`. `null` = karta nie ma tego pola.
 */
export function trustedPaths(product: unknown): string[] | null {
  const tc = (product as { trustedContent?: unknown })?.trustedContent;
  if (tc === undefined || tc === null) return null;
  const raw = Array.isArray(tc) ? tc : (tc as { paths?: unknown })?.paths;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const p of raw) {
    if (typeof p === "string") out.push(p.trim());
    else if (p && typeof p === "object") {
      const v = (p as { path?: unknown; name?: unknown }).path ?? (p as { name?: unknown }).name;
      if (typeof v === "string") out.push(v.trim());
    }
  }
  return out.filter(Boolean);
}

/** Czy ścieżki obejmują zdjęcia (`images`, `images[0]`, `/images`, `images.url`…). */
export function trustBlocksImages(paths: readonly string[] | null): boolean {
  if (!paths) return false;
  return paths.some((p) => /^\/?images(?:$|[.[/])/i.test(p.trim()));
}

// ---- Kwalifikacja oferty ----------------------------------------------------------

/** Stan karty produktu oferty z punktu widzenia zdjęć. */
export type TrustState = "none" | "free" | "blocked" | "unknown";

export type Eligibility = "editable" | "uncertain" | "blocked" | "ended" | "catalog-only" | "gone" | "error";

export interface LiveFacts {
  /** Odczyt się nie udał: oferta zniknęła albo błąd. */
  readState: "ok" | "gone" | "error";
  status?: string | null;
  imageCount?: number;
  trust?: TrustState;
}

export const ELIGIBILITY_LABEL: Record<Eligibility, string> = {
  editable: "do zmiany",
  uncertain: "do zmiany — karta niesprawdzona",
  blocked: "zablokowane przez kartę produktu",
  ended: "zakończona",
  "catalog-only": "tylko zdjęcia karty produktu",
  gone: "oferty już nie ma",
  error: "błąd odczytu",
};

/** Czy ofertę w ogóle można zaznaczyć do zmiany. */
export function isSelectable(e: Eligibility): boolean {
  return e === "editable" || e === "uncertain";
}

/**
 * Kwalifikacja oferty na podstawie ŚWIEŻEGO odczytu (indeks nigdy nie jest
 * źródłem prawdy dla zmiany). Kolejność: zniknęła/błąd → zakończona → brak
 * własnych zdjęć → blokada karty → karta niesprawdzona (403 katalogu: zapis
 * w etapie 4 rozstrzygnie odczyt potwierdzający) → do zmiany.
 */
export function offerEligibility(f: LiveFacts): Eligibility {
  if (f.readState === "gone") return "gone";
  if (f.readState === "error") return "error";
  const s = String(f.status ?? "").toUpperCase();
  if (s === "ENDED" || s === "ARCHIVED") return "ended";
  if ((f.imageCount ?? 0) === 0) return "catalog-only";
  if (f.trust === "blocked") return "blocked";
  if (f.trust === "unknown") return "uncertain";
  return "editable";
}

/**
 * Domyślne zaznaczenie: wszystkie oferty z tym samym EAN-em, które da się
 * zmienić. „Prawdopodobne" (bez EAN-u) NIGDY nie są zaznaczane automatycznie.
 */
export function defaultSelected(match: "same" | "probable", e: Eligibility): boolean {
  return match === "same" && isSelectable(e);
}

// ---- Bramka „jedno zdjęcie główne = jeden EAN" ---------------------------------------

export interface MainAssignment {
  key: string;
  ean: string | null;
  /** SHA-256 NOWEGO zdjęcia głównego (null — główne się nie zmienia albo zostaje stare). */
  mainSha: string | null;
}

export interface MainConflict {
  sha: string;
  /** Różne EAN-y (null = oferta bez EAN-u), które dostałyby to samo zdjęcie główne. */
  eans: Array<string | null>;
  keys: string[];
}

/**
 * To samo nowe zdjęcie główne przypisane ofertom o RÓŻNYCH EAN-ach (albo
 * ofercie bez EAN-u) — różne odcienie dostałyby jedną miniaturę. Taki przebieg
 * wymaga osobnego potwierdzenia (zasada bezpieczeństwa ze zlecenia).
 */
export function mainPhotoConflicts(list: readonly MainAssignment[]): MainConflict[] {
  const bySha = new Map<string, { eans: Map<string, string | null>; keys: string[] }>();
  for (const a of list) {
    if (!a.mainSha) continue;
    let g = bySha.get(a.mainSha);
    if (!g) bySha.set(a.mainSha, (g = { eans: new Map(), keys: [] }));
    const k = eanKey(a.ean) ?? "∅";
    if (!g.eans.has(k)) g.eans.set(k, a.ean ? a.ean : null);
    g.keys.push(a.key);
  }
  const out: MainConflict[] = [];
  for (const [sha, g] of bySha) {
    if (g.eans.size > 1) out.push({ sha, eans: [...g.eans.values()], keys: g.keys });
  }
  return out;
}

/** SHA-256 nowego zdjęcia głównego w planie (null, gdy miniatura się nie zmienia). */
export function newMainSha(plan: GalleryPlan, newImages: readonly NewImage[]): string | null {
  if (!plan.ok || plan.after.length === 0) return null;
  const idx = newTokenIndex(plan.after[0]);
  return idx === null ? null : newImages[idx]?.sha256 ?? null;
}

// ---- Podsumowanie ------------------------------------------------------------------------

export interface PlanSummaryEntry {
  accountId: string;
  selected: boolean;
  plan: GalleryPlan | null;
}

export interface PlanSummary {
  /** Zaznaczone oferty z poprawnym planem — te zmienią się w etapie 4. */
  offers: number;
  accounts: number;
  /** Zaznaczone, ale plan ma problem (wypadną z przebiegu). */
  withIssues: number;
  /** Zaznaczone, w których zmienia się miniatura. */
  mainChanged: number;
  /** Ile zdjęć zniknie łącznie z galerii. */
  removedImages: number;
}

export function summarizePlans(entries: readonly PlanSummaryEntry[]): PlanSummary {
  const accounts = new Set<string>();
  const s: PlanSummary = { offers: 0, accounts: 0, withIssues: 0, mainChanged: 0, removedImages: 0 };
  for (const e of entries) {
    // `plan: null` = planu jeszcze nie ma (brak nowych zdjęć, odczyt trwa) — to nie jest problem oferty.
    if (!e.selected || !e.plan) continue;
    if (!e.plan.ok) {
      s.withIssues++;
      continue;
    }
    s.offers++;
    accounts.add(e.accountId);
    if (e.plan.mainChanged) s.mainChanged++;
    s.removedImages += e.plan.removed.length;
  }
  s.accounts = accounts.size;
  return s;
}

// ---- Nowy plik ------------------------------------------------------------------------------

export const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
/** Dłuższy bok min. 500 px (jak podmiana w zakładce 04), maks. 26 Mpx (zasady Allegro). */
export const UPLOAD_MIN_LONGER_PX = 500;
export const UPLOAD_MAX_MEGAPIXELS = 26;

export interface FileCheck {
  ok: boolean;
  errors: string[];
  notes: string[];
}

/** Walidacja wgrywanego pliku (typ i wymiary) — przed jakąkolwiek obróbką. */
export function checkUploadFile(type: string, width: number, height: number): FileCheck {
  const errors: string[] = [];
  const notes: string[] = [];
  if (!(UPLOAD_TYPES as readonly string[]).includes(type)) {
    errors.push(`Nieobsługiwany format (${type || "nieznany"}). Allegro przyjmuje JPEG, PNG i WEBP.`);
  }
  const longer = Math.max(width, height);
  if (!(width > 0 && height > 0)) errors.push("Nie udało się odczytać wymiarów zdjęcia.");
  else {
    if (longer < UPLOAD_MIN_LONGER_PX) {
      errors.push(`Za małe zdjęcie: ${width}×${height} px. Wymagane min. ${UPLOAD_MIN_LONGER_PX} px na dłuższym boku.`);
    }
    const mp = (width * height) / 1_000_000;
    if (mp > UPLOAD_MAX_MEGAPIXELS) {
      errors.push(`Za duża rozdzielczość: ${mp.toFixed(1)} Mpx (limit Allegro to ${UPLOAD_MAX_MEGAPIXELS} Mpx).`);
    }
    if (longer > 2560) notes.push("Allegro przeskaluje do 2560 px.");
  }
  return { ok: errors.length === 0, errors, notes };
}
