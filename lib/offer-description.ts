/**
 * Odczyt i zapis OPISÓW ofert Allegro — WYWOŁYWANE WYŁĄCZNIE PO STRONIE SERWERA.
 *
 * Korzysta z istniejącej integracji (`lib/allegro.ts`): te same tokeny, to samo
 * odświeżanie, to samo ponawianie przy 429. Nie ma tu drugiego klienta ani
 * drugiej autoryzacji — tylko warstwa opisów.
 *
 * Ścieżka jest ta sama, co dla reszty operacji na ofertach:
 *   GET   /sale/product-offers/{offerId}   → pełna oferta (w tym `description`)
 *   PATCH /sale/product-offers/{offerId}   → wysyłamy WYŁĄCZNIE pole `description`
 *
 * WIERNOŚĆ (round-trip): parsujemy dokładnie strukturę Allegro
 * (`sections[].items[]`, TEXT/IMAGE) z zachowaniem kolejności, a przy zapisie
 * serializujemy ją 1:1. Jeśli opis zawiera element typu, którego nie znamy,
 * ODMAWIAMY edycji tej oferty — lepiej pominąć niż zgubić treść.
 */
import {
  AllegroError,
  allegroFetchForAccount,
  readAllegroError,
} from "@/lib/allegro";
import { validateDescriptionHtml } from "@/lib/allegro-description-html";
import {
  listOfferDescriptionBackups,
  saveDescriptionBackup,
} from "@/lib/description-backup-store";
import { descriptionFingerprint, descriptionFingerprintStrict } from "@/lib/description-fingerprint";
import { diffDescriptions } from "@/lib/description-diff";
import type {
  AllegroDescription,
  DescriptionItem,
  DescriptionSection,
} from "@/types";

/** Maksymalna długość jednego `content` — Allegro odrzuca zbyt długie sekcje. */
const MAX_CONTENT_LENGTH = 30_000;

export interface OfferDescriptionInfo {
  offerId: string;
  name: string;
  status: string;
  /** Opis w postaci typowanej — `null`, gdy oferta nie ma opisu. */
  description: AllegroDescription | null;
  /**
   * Powód, dla którego oferty NIE wolno edytować (np. nieznany typ elementu).
   * Gdy ustawione, warstwa wyżej pomija ofertę z tym komunikatem.
   */
  unsupported?: string;
}

// ---- Parsowanie / serializacja ----------------------------------------------

interface ParseOutcome {
  description: AllegroDescription | null;
  unsupported?: string;
}

/**
 * Zamienia surowy `description` z Allegro na typowaną strukturę.
 * Zachowuje kolejność sekcji i elementów. Nieznany typ elementu = odmowa edycji
 * (zwracamy `unsupported`), bo przepisanie takiej oferty by ją okaleczyło.
 */
export function parseDescription(raw: unknown): ParseOutcome {
  if (raw == null) return { description: null };
  const sectionsRaw = (raw as { sections?: unknown })?.sections;
  if (!Array.isArray(sectionsRaw)) {
    return {
      description: null,
      unsupported: "Opis oferty ma nieznaną strukturę (brak tablicy `sections`).",
    };
  }

  const sections: DescriptionSection[] = [];
  for (const s of sectionsRaw) {
    const itemsRaw = (s as { items?: unknown })?.items;
    if (!Array.isArray(itemsRaw)) {
      return {
        description: null,
        unsupported: "Sekcja opisu nie ma tablicy `items` — pomijam ofertę.",
      };
    }
    const items: DescriptionItem[] = [];
    for (const i of itemsRaw) {
      const item = (i ?? {}) as { type?: unknown; content?: unknown; url?: unknown };
      const type = String(item.type ?? "").toUpperCase();
      if (type === "TEXT") {
        items.push({ type: "TEXT", content: String(item.content ?? "") });
      } else if (type === "IMAGE") {
        items.push({ type: "IMAGE", url: String(item.url ?? "") });
      } else {
        return {
          description: null,
          unsupported: `Opis zawiera element nieznanego typu („${type || "brak typu"}") — pomijam ofertę, żeby nic nie zgubić.`,
        };
      }
    }
    sections.push({ items });
  }

  return { description: { sections } };
}

export interface DescriptionCounts {
  sections: number;
  textItems: number;
  imageItems: number;
}

export function countDescription(d: AllegroDescription | null): DescriptionCounts {
  if (!d) return { sections: 0, textItems: 0, imageItems: 0 };
  let textItems = 0;
  let imageItems = 0;
  for (const s of d.sections) {
    for (const i of s.items) {
      if (i.type === "TEXT") textItems++;
      else imageItems++;
    }
  }
  return { sections: d.sections.length, textItems, imageItems };
}

/** Wszystkie URL-e obrazów opisu w kolejności występowania. */
export function collectImageUrls(d: AllegroDescription | null): string[] {
  if (!d) return [];
  const out: string[] = [];
  for (const s of d.sections) {
    for (const i of s.items) if (i.type === "IMAGE") out.push(i.url);
  }
  return out;
}

// ---- Walidacja przed zapisem -------------------------------------------------

/** Domeny zdjęć Allegro: sama domena albo jej subdomena (M14 audytu 06/08 — wcześniej „nieallegro.pl” przechodziło). */
const ALLEGRO_IMAGE_DOMAINS = ["allegroimg.com", "allegro.pl", "allegrosandbox.pl", "allegrostatic.com"];

function isAllegroHostedImage(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return ALLEGRO_IMAGE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/**
 * OSTATNIA BRAMKA przed wysłaniem do Allegro. Sprawdza strukturę, dozwolony
 * podzbiór HTML w każdym `content` oraz to, że obrazy są hostowane u Allegro.
 *
 * `originalImageUrls` (gdy podane) zwalnia z kontroli hosta obrazy, które
 * przyszły z GET tej samej oferty — nie odrzucamy tego, co Allegro samo zwróciło.
 */
export function validateDescriptionPayload(
  description: AllegroDescription,
  originalImageUrls?: string[],
): string[] {
  const problems: string[] = [];
  const known = new Set(originalImageUrls ?? []);

  if (!description || !Array.isArray(description.sections)) {
    return ["Opis nie ma poprawnej struktury (`sections`)."];
  }
  if (description.sections.length === 0) {
    return ["Opis musi mieć co najmniej jedną sekcję."];
  }

  let anyContent = false;
  description.sections.forEach((section, si) => {
    if (!section || !Array.isArray(section.items) || section.items.length === 0) {
      problems.push(`Sekcja ${si + 1} jest pusta (brak elementów).`);
      return;
    }
    section.items.forEach((item, ii) => {
      const where = `sekcja ${si + 1}, element ${ii + 1}`;
      if (item?.type === "TEXT") {
        if (typeof item.content !== "string" || !item.content.trim()) {
          problems.push(`${where}: pusta treść tekstowa.`);
          return;
        }
        if (item.content.length > MAX_CONTENT_LENGTH) {
          problems.push(
            `${where}: treść ma ${item.content.length} znaków (limit ${MAX_CONTENT_LENGTH}).`,
          );
        }
        for (const p of validateDescriptionHtml(item.content)) {
          problems.push(`${where}: ${p}`);
        }
        anyContent = true;
      } else if (item?.type === "IMAGE") {
        if (typeof item.url !== "string" || !item.url.trim()) {
          problems.push(`${where}: brak adresu obrazu.`);
          return;
        }
        if (!known.has(item.url) && !isAllegroHostedImage(item.url)) {
          problems.push(
            `${where}: obraz musi być hostowany u Allegro (adres „${item.url.slice(0, 60)}…" nie przejdzie walidacji).`,
          );
        }
        anyContent = true;
      } else {
        problems.push(`${where}: nieznany typ elementu.`);
      }
    });
  });

  if (!anyContent) problems.push("Opis nie zawiera żadnej treści.");
  return problems;
}

// ---- Odczyt / zapis ---------------------------------------------------------

/** Pobiera ofertę i wyciąga z niej opis (plus nazwę i status — do UI i ochrony). */
export async function getOfferDescription(
  accountId: string,
  offerId: string,
): Promise<OfferDescriptionInfo> {
  const res = await allegroFetchForAccount(
    accountId,
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "GET" },
  );
  if (!res.ok) {
    throw new AllegroError(
      `Nie udało się pobrać oferty ${offerId}: ${await readAllegroError(res)}`,
      res.status,
      "get_offer_failed",
    );
  }
  const offer = await res.json();
  const parsed = parseDescription(offer?.description);

  return {
    offerId: String(offer?.id ?? offerId),
    name: String(offer?.name ?? ""),
    status: String(offer?.publication?.status ?? ""),
    description: parsed.description,
    unsupported: parsed.unsupported,
  };
}

/**
 * Wysyła PATCH wyłącznie z polem `description`. Nie dotykamy żadnego innego
 * pola oferty — dzięki temu masowa edycja opisów nie może wpłynąć na cenę,
 * stan, dostawę czy zdjęcia galerii.
 */
export async function patchOfferDescription(
  accountId: string,
  offerId: string,
  description: AllegroDescription,
): Promise<void> {
  const res = await allegroFetchForAccount(
    accountId,
    `/sale/product-offers/${encodeURIComponent(offerId)}`,
    { method: "PATCH", body: JSON.stringify({ description }) },
  );
  if (res.status === 200 || res.status === 202) return;

  const detail = await readAllegroError(res);
  const serverError = res.status >= 500;
  console.error(
    serverError
      ? "[offer-description] błąd serwera Allegro przy zmianie opisu (stan nieznany)"
      : "[offer-description] Allegro odrzuciło zmianę opisu",
    { offerId, status: res.status, detail, counts: countDescription(description) },
  );
  throw new AllegroError(
    serverError
      ? `Allegro zwróciło błąd serwera (${res.status}) przy zmianie opisu oferty ${offerId}: ${detail}`
      : `Allegro odrzuciło zmianę opisu oferty ${offerId}: ${detail}`,
    res.status,
    "patch_description_failed",
  );
}

/**
 * Czy błąd zapisu oznacza STAN NIEZNANY (zasada domu 3): 5xx albo brak odpowiedzi
 * (sieć, przerwanie, limit czasu). Allegro mogło zapis przyjąć — rozstrzyga odczyt.
 * 4xx = jednoznaczna odmowa, zapisu nie było.
 */
export function isUnknownWriteError(err: unknown): boolean {
  if (err instanceof AllegroError) return err.status >= 500;
  return true;
}

/**
 * PATCH opisu, który przy stanie nieznanym NIE rzuca (audyt 10.11, H4): zwraca notatkę,
 * a wywołujący MUSI sprawdzić wynik odczytem. Odmowa 4xx nadal jest wyjątkiem.
 * `null` = Allegro przyjęło zapis (200/202).
 */
export async function patchOfferDescriptionOrUnknown(
  accountId: string,
  offerId: string,
  description: AllegroDescription,
): Promise<string | null> {
  try {
    await patchOfferDescription(accountId, offerId, description);
    return null;
  } catch (err) {
    if (!isUnknownWriteError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[offer-description] PATCH opisu bez jednoznacznej odpowiedzi — sprawdzam odczytem", {
      offerId,
      error: msg,
    });
    return `Allegro nie odpowiedziało jednoznacznie na zapis (${msg}).`;
  }
}


// ---- Zapis z odczytem potwierdzającym ----------------------------------------

/** Odstęp przed drugim odczytem, gdy pierwszy nie potwierdził zapisu. */
const VERIFY_DESCRIPTION_RETRY_MS = 2500;

export interface DescriptionWriteOutcome {
  /** Odczyt po zapisie pokazał DOKŁADNIE wysłany opis (po normalizacji obu stron). */
  confirmed: boolean;
  /** Przy braku potwierdzenia: co poszło nie tak (do raportu). */
  note?: string;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * PATCH opisu + ODCZYT POTWIERDZAJĄCY (zasada domu nr 1).
 *
 * Wcześniej sukcesem był sam kod 200/202 — zapis odrzucony później przez
 * Allegro wyglądał jak udany. Teraz: PATCH → odczyt → porównanie odcisków
 * (`descriptionFingerprint`, obie strony znormalizowane, więc kanonizacja HTML
 * przez Allegro nie daje fałszywych alarmów) → przy różnicy odczekanie 2,5 s
 * i drugi odczyt → nadal różnie = „niepotwierdzone".
 *
 * ⚠️ Celowo BEZ drugiego PATCH-a: opis to cała treść oferty, a powtórka zapisu
 * w ciemno mogłaby nadpisać zmianę zrobioną w międzyczasie przez kogoś innego.
 * Odmowę Allegro (4xx na PATCH) zgłasza `patchOfferDescription` wyjątkiem. 5xx / brak
 * odpowiedzi to STAN NIEZNANY — idziemy do odczytu jak po 200 (audyt 10.11, H4); bez
 * zgodności wynik to „niepotwierdzone”, nigdy „Allegro odrzuciło”.
 */
export async function patchDescriptionConfirmed(
  accountId: string,
  offerId: string,
  description: AllegroDescription,
  /** `true` = porównanie ŚCISŁE (z rodzajem cudzysłowów) — gdy zmiana jest dla zwykłego odcisku niewidoczna (L16). */
  strictQuotes = false,
): Promise<DescriptionWriteOutcome> {
  const sendNote = await patchOfferDescriptionOrUnknown(accountId, offerId, description);
  const fingerprintOf = strictQuotes ? descriptionFingerprintStrict : descriptionFingerprint;
  const expected = fingerprintOf(description);
  let note = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleepMs(VERIFY_DESCRIPTION_RETRY_MS);
    try {
      const after = await getOfferDescription(accountId, offerId);
      if (fingerprintOf(after.description) === expected) return { confirmed: true };
      note = sendNote
        ? `${sendNote} Odczyt oferty pokazuje inny opis — zapis mógł nie dojść.`
        : "Allegro przyjęło zapis, ale odczyt oferty po nim pokazuje inny opis.";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      note = sendNote
        ? `${sendNote} Nie udało się też odczytać oferty (${msg}).`
        : `Allegro przyjęło zapis, ale nie udało się odczytać oferty po nim (${msg}).`;
    }
  }
  console.warn("[descriptions] PATCH opisu bez potwierdzenia", {
    offerId,
    note,
    counts: countDescription(description),
  });
  return {
    confirmed: false,
    note: `${note} Sprawdź opis oferty w Allegro, zanim ponowisz.`,
  };
}

export interface ApplyDescriptionResult extends DescriptionWriteOutcome {
  offerId: string;
  counts: DescriptionCounts;
}

/**
 * Odmowa, gdy opis zmienił się PO podglądzie. Bez tej bramki zapis nadpisywał
 * po cichu blok dodany w zakładce 07 albo ręczną poprawkę z panelu Allegro.
 * Brak odcisku (stary klient sprzed tej zmiany) też jest odmową — nie zgadujemy.
 */
export function assertDescriptionUnchanged(
  current: AllegroDescription | null,
  baseFingerprint: string | undefined,
): void {
  if (!baseFingerprint) {
    throw new AllegroError(
      "Brak odcisku opisu z podglądu — przeładuj stronę (F5) i przygotuj podgląd ponownie.",
      409,
      "description_stale",
    );
  }
  if (descriptionFingerprint(current) !== baseFingerprint) {
    throw new AllegroError(
      "Opis zmienił się po podglądzie (np. dodany blok albo ręczna poprawka) — odśwież podgląd, żeby niczego nie nadpisać.",
      409,
      "description_stale",
    );
  }
}

/**
 * Zapisuje nowy opis oferty: kontrola „czy opis jest nadal taki jak
 * w podglądzie" → walidacja → kopia zapasowa oryginału → PATCH z odczytem
 * potwierdzającym. Kolejność jest istotna — bez kopii sprzed zmiany nie ma
 * z czego cofnąć.
 */
export async function applyOfferDescription(opts: {
  accountId: string;
  offerId: string;
  description: AllegroDescription;
  /** Odcisk opisu, na którym liczono podgląd (`descriptionFingerprint`). */
  baseFingerprint: string | undefined;
}): Promise<ApplyDescriptionResult> {
  const current = await getOfferDescription(opts.accountId, opts.offerId);
  if (current.unsupported) {
    throw new AllegroError(current.unsupported, 400, "unsupported_description");
  }
  assertDescriptionUnchanged(current.description, opts.baseFingerprint);

  const problems = validateDescriptionPayload(
    opts.description,
    collectImageUrls(current.description),
  );
  if (problems.length > 0) {
    throw new AllegroError(
      `Opis nie przeszedł walidacji formatu Allegro: ${problems.slice(0, 3).join(" • ")}`,
      400,
      "invalid_description",
    );
  }

  // Obrazy muszą przetrwać edycję w niezmienionej postaci i kolejności.
  const before = collectImageUrls(current.description);
  const after = collectImageUrls(opts.description);
  if (before.length !== after.length || before.some((u, i) => u !== after[i])) {
    throw new AllegroError(
      "Nowy opis zmienia obrazy oferty (liczbę lub kolejność) — zapis wstrzymany.",
      400,
      "images_changed",
    );
  }

  if (current.description) {
    await saveDescriptionBackup({
      offerId: current.offerId,
      accountId: opts.accountId,
      name: current.name,
      description: current.description,
      timestamp: Date.now(),
      reason: "edit",
    });
  }

  // Zmiana niewidoczna dla zwykłego odcisku (np. same cudzysłowy „ ” → " ") — potwierdzamy
  // ściśle, inaczej odczyt NIEZMIENIONEGO opisu dawał „potwierdzone” (audyt 10.11, L16).
  const strictQuotes =
    descriptionFingerprint(opts.description) === descriptionFingerprint(current.description);
  const outcome = await patchDescriptionConfirmed(
    opts.accountId,
    opts.offerId,
    opts.description,
    strictQuotes,
  );
  return {
    offerId: current.offerId,
    counts: countDescription(opts.description),
    ...outcome,
  };
}

export interface ReplaceDescriptionImageResult extends DescriptionWriteOutcome {
  offerId: string;
  index: number; // 1-based, wśród obrazów opisu
  oldUrl: string;
  newUrl: string;
  imageCount: number;
  /** Znacznik kopii opisu zapisanej PRZED podmianą — po nim zakładka 04 cofa zmianę (audyt M17). */
  backupTimestamp: number;
}

/**
 * Podmienia JEDNO zdjęcie w TREŚCI OPISU oferty.
 *
 * To jedyne miejsce, w którym wolno ruszyć obrazy opisu — cała reszta modułu
 * pilnuje, żeby edycja tekstu ich nie dotknęła. Dlatego bramka jest tu wąska
 * i jawna: liczba obrazów musi zostać ta sama, a różnica może wystąpić
 * DOKŁADNIE na wskazanej pozycji. Jakakolwiek inna zmiana = odmowa zapisu.
 */
export async function replaceDescriptionImage(opts: {
  accountId: string;
  offerId: string;
  index: number;
  newUrl: string;
  /** Adres, który MA stać pod `index`; inny = opis zmienił się od wczytania. */
  expectedUrl?: string;
}): Promise<ReplaceDescriptionImageResult> {
  const current = await getOfferDescription(opts.accountId, opts.offerId);
  if (current.unsupported) {
    throw new AllegroError(current.unsupported, 400, "unsupported_description");
  }
  if (!current.description) {
    throw new AllegroError(
      "Oferta nie ma opisu — nie ma w nim czego podmieniać.",
      400,
      "no_description",
    );
  }

  const before = collectImageUrls(current.description);
  if (before.length === 0) {
    throw new AllegroError(
      "Opis tej oferty nie zawiera żadnych zdjęć.",
      400,
      "no_images",
    );
  }
  if (!Number.isInteger(opts.index) || opts.index < 1 || opts.index > before.length) {
    throw new AllegroError(
      `Opis ma ${before.length} zdjęć, więc pozycja ${opts.index} nie istnieje.`,
      400,
      "bad_position",
    );
  }

  if (opts.expectedUrl && before[opts.index - 1] !== opts.expectedUrl) {
    throw new AllegroError(
      `Pod pozycją ${opts.index} w opisie jest teraz inne zdjęcie niż wskazane — opis zmienił się od wczytania.`,
      409,
      "stale_position",
    );
  }

  let seen = 0;
  const next: AllegroDescription = {
    sections: current.description.sections.map((section) => ({
      items: section.items.map((item): DescriptionItem => {
        if (item.type !== "IMAGE") return item;
        seen++;
        return seen === opts.index ? { type: "IMAGE", url: opts.newUrl } : item;
      }),
    })),
  };

  const after = collectImageUrls(next);
  const changedAt = after
    .map((url, i) => (url === before[i] ? -1 : i))
    .filter((i) => i >= 0);
  if (
    after.length !== before.length ||
    changedAt.length !== 1 ||
    changedAt[0] !== opts.index - 1
  ) {
    throw new AllegroError(
      "Zmiana dotknęłaby innych zdjęć opisu niż wskazane — zapis wstrzymany.",
      400,
      "images_changed",
    );
  }

  const problems = validateDescriptionPayload(next, [...before, opts.newUrl]);
  if (problems.length > 0) {
    throw new AllegroError(
      `Opis nie przeszedł walidacji formatu Allegro: ${problems.slice(0, 3).join(" • ")}`,
      400,
      "invalid_description",
    );
  }

  // Kopia PRZED zmianą — „Przywróć poprzednie opisy" cofa także podmianę zdjęcia.
  const backupTimestamp = Date.now();
  await saveDescriptionBackup({
    offerId: current.offerId,
    accountId: opts.accountId,
    name: current.name,
    description: current.description,
    timestamp: backupTimestamp,
    reason: "image",
  });

  const outcome = await patchDescriptionConfirmed(opts.accountId, opts.offerId, next);
  return {
    offerId: current.offerId,
    index: opts.index,
    oldUrl: before[opts.index - 1],
    newUrl: opts.newUrl,
    imageCount: after.length,
    backupTimestamp,
    ...outcome,
  };
}

// ---- Przywracanie z kopii ----------------------------------------------------

export interface RestoreDescriptionOutcome extends DescriptionWriteOutcome {
  offerId: string;
  /** `dry-run` = tylko podgląd; `same` = opis już jest taki jak w kopii. */
  kind: "dry-run" | "restored" | "same";
  backupTimestamp: number;
  /** Po jakiej operacji powstała kopia (gdy zapisane). */
  backupReason?: string;
  counts: DescriptionCounts;
  /** Ile elementów opisu zmieni (albo zmieniło) przywrócenie. */
  changedItems: number;
  /** Krótki opis różnicy — do podglądu przed zapisem. */
  summary: string;
  /** Odcisk opisu w Allegro w chwili odczytu — podgląd odsyła go przy zapisie (audyt 10.11, L17). */
  currentFingerprint: string;
  /** Nazwy bloków z 07 zachowanych w przywracanym opisie (audyt 10.12, W1). */
  keptBlocks?: string[];
}

/** Plan zachowania bloków z 07 przy przywracaniu (wstrzykiwany przez trasę — bez zależności od 07 tutaj). */
export type RestoreBlockPlanner = (
  current: AllegroDescription | null,
  backup: AllegroDescription,
) => Promise<{ target: AllegroDescription; keptBlocks: string[]; blocked?: string }>;

const BACKUP_REASON_LABELS: Record<string, string> = {
  edit: "edycja opisu (zakładka 05)",
  image: "podmiana zdjęcia w opisie",
  cleanup: "usunięcie zdjęć (zakładka 04)",
};

/**
 * Przywraca opis oferty z kopii — z TRYBEM PRÓBNYM i kopią stanu sprzed
 * przywrócenia.
 *
 * Kopia wybierana jest jawnie (`backupTimestamp` z podglądu) — inaczej zapis
 * mógłby trafić w inną, nowszą kopię niż ta, którą użytkownik obejrzał.
 * Bez znacznika bierzemy najnowszą kopię sprzed zmiany, ale NIGDY kopię
 * `before-restore` (stan sprzed poprzedniego przywrócenia) — dwa kliknięcia
 * „Przywróć" nie mogą przełączać opisu tam i z powrotem.
 */
export async function restoreOfferDescription(opts: {
  accountId: string;
  offerId: string;
  dryRun: boolean;
  backupTimestamp?: number;
  /** Odcisk opisu z podglądu (`currentFingerprint` trybu próbnego); wymagany przy zapisie. */
  baseFingerprint?: string;
  /** Zachowanie bloków z 07 (W1): opis docelowy = kopia + sekcje bloków dodanych po niej. */
  planBlocks?: RestoreBlockPlanner;
}): Promise<RestoreDescriptionOutcome> {
  const backups = await listOfferDescriptionBackups(opts.offerId, opts.accountId);
  const backup =
    typeof opts.backupTimestamp === "number"
      ? backups.find((b) => b.timestamp === opts.backupTimestamp)
      : backups.find((b) => b.reason !== "before-restore");
  if (!backup?.description) {
    throw new AllegroError(
      typeof opts.backupTimestamp === "number"
        ? `Kopia opisu oferty ${opts.offerId} z podglądu już nie istnieje — odśwież podgląd.`
        : `Brak zapisanej kopii opisu dla oferty ${opts.offerId}.`,
      404,
      "no_backup",
    );
  }

  const current = await getOfferDescription(opts.accountId, opts.offerId);
  if (current.unsupported) {
    throw new AllegroError(current.unsupported, 400, "unsupported_description");
  }

  // Bloki z 07 dodane PO kopii zostają w opisie (W1, audyt 10.12); niejednoznaczny blok = odmowa
  // dla tej oferty (opis nietknięty). Plan liczony tak samo w podglądzie i przy zapisie.
  const plan = opts.planBlocks
    ? await opts.planBlocks(current.description, backup.description)
    : { target: backup.description, keptBlocks: [] as string[] };
  if (plan.blocked) {
    throw new AllegroError(plan.blocked, 409, "block_ambiguous");
  }
  const target = plan.target;
  const keptNote =
    plan.keptBlocks.length > 0
      ? ` Zachowam ${plan.keptBlocks.length === 1 ? "blok" : "bloki"} z zakładki 07: ${plan.keptBlocks.map((n) => `„${n}”`).join(", ")} (dodane po tej kopii; usuwa się je w 07 przyciskiem „Wycofaj”).`
      : "";

  const diffs = current.description
    ? diffDescriptions(current.description, target)
    : [];
  const changedItems = diffs.filter((d) => d.kind !== "unchanged").length;
  const counts = countDescription(target);
  const when = new Date(backup.timestamp).toLocaleString("pl-PL", {
    timeZone: "Europe/Warsaw",
  });
  const reasonLabel = backup.reason ? BACKUP_REASON_LABELS[backup.reason] : undefined;
  const base = {
    offerId: opts.offerId,
    backupTimestamp: backup.timestamp,
    backupReason: reasonLabel,
    counts,
    changedItems,
    currentFingerprint: descriptionFingerprint(current.description),
    ...(plan.keptBlocks.length > 0 ? { keptBlocks: plan.keptBlocks } : {}),
  };

  if (descriptionFingerprint(current.description) === descriptionFingerprint(target)) {
    return {
      ...base,
      kind: "same",
      confirmed: true,
      summary: `Opis jest już taki jak w kopii z ${when}${plan.keptBlocks.length > 0 ? " (poza blokami z 07)" : ""} — nic do przywrócenia.`,
    };
  }

  const summary =
    `Kopia z ${when}${reasonLabel ? ` (przed: ${reasonLabel})` : ""}${plan.keptBlocks.length > 0 ? " — po przywróceniu z blokami z 07" : ""}: ` +
    `${counts.sections} sekcji, ${counts.textItems} tekst., ${counts.imageItems} obraz.` +
    (current.description ? ` Zmieni się elementów opisu: ${changedItems}.` : " Oferta nie ma dziś opisu.") +
    keptNote;

  if (opts.dryRun) {
    return { ...base, kind: "dry-run", confirmed: false, summary };
  }

  // Opis zmienił się od podglądu (np. dodany blok z 07, ręczna poprawka) → odmowa: przywrócenie
  // skasowałoby tę zmianę, a podgląd jej nie pokazywał (audyt 10.11, L17; ta sama bramka co zapis edycji).
  assertDescriptionUnchanged(current.description, opts.baseFingerprint);

  // Kopia stanu SPRZED przywrócenia — bez niej przywrócenie byłoby nieodwracalne.
  if (current.description) {
    await saveDescriptionBackup({
      offerId: current.offerId,
      accountId: opts.accountId,
      name: current.name,
      description: current.description,
      timestamp: Date.now(),
      reason: "before-restore",
    });
  }

  const outcome = await patchDescriptionConfirmed(
    opts.accountId,
    opts.offerId,
    target,
  );
  return { ...base, kind: "restored", summary, ...outcome };
}
