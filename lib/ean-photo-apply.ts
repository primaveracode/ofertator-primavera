/**
 * „Zmiana zdjęć po EAN" — ETAP 4: zapis zdjęć w ofertach i cofanie.
 * WARSTWA SERWEROWA — jedyne miejsce zakładki 09, które ZAPISUJE w Allegro.
 *
 * Zapis jednej oferty (zasady domu nr 1, 2, 5):
 *  1. świeży odczyt oferty; galeria inna niż w podglądzie → `stale`, NIC nie zapisujemy
 *     (plan liczono na starej galerii — zapis skasowałby czyjąś zmianę),
 *  2. tryb próbny kończy się tutaj,
 *  3. kopia listy zdjęć (`image-backup.{konto}.{oferta}`, powód `ean-photo`) — bez niej nie ruszamy;
 *     przy zmianie opisu także kopia opisu (`description-backup…`, powód `image`),
 *  4. zapis:
 *     - galeria + OPIS jednym PATCH-em, gdy plan zmienia zdjęcia w opisie. Allegro trzyma w galerii
 *       każde zdjęcie z opisu (logi 09.11) — zapis samej galerii bez zdjęcia, które jest w opisie,
 *       Allegro przyjmuje, ale dokłada to zdjęcie z powrotem na koniec. Jeden zapis obu pól to
 *       jedyny sposób, żeby stare zdjęcie naprawdę zniknęło (i żeby nowe w opisie było w galerii),
 *     - sama galeria `patchOfferImages` (PATCH tylko `images` + odczyt potwierdzający), gdy opis
 *       zostaje bez zmian,
 *     a `ok` tylko przy zgodnym ZBIORZE i KOLEJNOŚCI (miniatura to pierwsze zdjęcie),
 *  5. odczyt końcowy: „inne pola bez zmian" (tytuł, cena, kategoria, parametry, opis),
 *  6. poprawka indeksu EAN.
 *
 * Cofnięcie: galeria (i opis, jeśli go zmieniliśmy) wraca DOKŁADNIE do kopii, ale tylko
 * wtedy, gdy oferta ma nadal stan z naszej publikacji — inaczej cofnięcie skasowałoby
 * późniejsze zmiany (`stale`).
 */
import {
  AllegroError,
  allegroFetchForAccount,
  getAllegroConfig,
  patchOfferImages,
  readAllegroError,
  restoreOfferImagesFromBackup,
} from "@/lib/allegro";
import { listOfferDescriptionBackups, saveDescriptionBackup } from "@/lib/description-backup-store";
import { descriptionFingerprint } from "@/lib/description-fingerprint";
import { extractIndexRecord, imageId, isIndexedStatus } from "@/lib/ean-index";
import { patchIndex } from "@/lib/ean-index-search";
import type { OpItem, OpItemDescription, OpItemUndo, OpRecord } from "@/lib/ean-photo-history";
import {
  applyDescriptionActions,
  changedFields,
  descriptionByFile,
  isAllegroImageUrl,
  offerFingerprint,
  sameGallery,
  undoCheck,
  verifyGallery,
  type DescriptionChangeInput,
  type DescriptionEdit,
  type OfferFingerprint,
} from "@/lib/ean-photo-publish";
import { offerTrustedPaths, trustBlocksImages } from "@/lib/ean-photo-plan";
import { saveImageBackup } from "@/lib/image-backup-store";
import { tryLock } from "@/lib/storage";
import { collectImageUrls, getOfferDescription, parseDescription, replaceDescriptionImage } from "@/lib/offer-description";
import { listAccounts } from "@/lib/token-store";
import { runWithConcurrency } from "@/lib/concurrency";
import { MAX_OFFER_IMAGES } from "@/lib/thumbnail-config";
import { thumbnailExclusionFor } from "@/lib/thumbnail-multipack";
import type { AllegroDescription } from "@/types";

/** Ile kont zapisujemy naraz w jednej paczce (oferty jednego konta — po kolei). */
const ACCOUNT_CONCURRENCY = 4;
/** Limit czasu jednego PATCH-a galerii z opisem (opis bywa duży). */
const COMBINED_PATCH_TIMEOUT_MS = 60_000;
/** Odstęp przed drugim odczytem, gdy pierwszy nie potwierdził zapisu (HTTP 202 bywa asynchroniczny). */
const VERIFY_RETRY_MS = 2_500;

export interface ApplyItemInput {
  accountId: string;
  offerId: string;
  /** Galeria, na której liczono plan (z podglądu). */
  expected: string[];
  /** Galeria do wysłania (adresy wgrane na TO konto). */
  target: string[];
  /**
   * Zmiana zdjęć w OPISIE: identyfikator starego pliku → adres nowego (z `target`) albo
   * null (usunąć obraz z opisu). Puste = opis bez zmian.
   */
  description?: DescriptionChangeInput[];
}

export interface ApplyItemResult extends OpItem {
  dryRun: boolean;
}

interface RawRead {
  raw: unknown;
  images: string[];
  name: string;
  status: string;
  /** Opis (null — brak opisu albo struktura, której nie umiemy bezpiecznie zapisać). */
  description: AllegroDescription | null;
  /** Powód, dla którego opisu nie wolno edytować (nieznany typ elementu). */
  descriptionUnsupported?: string;
}

const toUrl = (img: unknown): string | null => {
  if (typeof img === "string") return img;
  const u = (img as { url?: unknown })?.url;
  return typeof u === "string" ? u : null;
};

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Odcisk opisu „po pliku” (adres z nazwą = ten sam plik). */
export const descFp = (d: AllegroDescription | null) => descriptionFingerprint(descriptionByFile(d));

async function readRaw(accountId: string, offerId: string): Promise<RawRead> {
  const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(offerId)}`, { method: "GET" });
  if (res.status === 404) throw new AllegroError("Oferty nie ma już w Allegro.", 404, "gone");
  if (res.status === 403) throw new AllegroError("Brak dostępu do oferty z tego konta.", 403, "denied");
  if (!res.ok) throw new AllegroError(`Nie udało się odczytać oferty: ${await readAllegroError(res)}`, res.status, "get_offer_failed");
  const raw = (await res.json()) as { images?: unknown; name?: unknown; publication?: { status?: unknown }; description?: unknown };
  const images = Array.isArray(raw?.images) ? (raw.images as unknown[]).map(toUrl).filter((u): u is string => !!u) : [];
  const parsed = parseDescription(raw?.description);
  return {
    raw,
    images,
    name: String(raw?.name ?? ""),
    status: String(raw?.publication?.status ?? ""),
    description: parsed.description,
    ...(parsed.unsupported ? { descriptionUnsupported: parsed.unsupported } : {}),
  };
}

async function labels(): Promise<Map<string, string>> {
  const accounts = await listAccounts(getAllegroConfig().env);
  return new Map(accounts.map((a) => [a.id, a.label]));
}

/** Błędy wejścia, przy których oferta w ogóle nie trafia do Allegro. */
export function validateApplyItem(it: ApplyItemInput): string | null {
  if (!/^\d{6,}$/.test(it.offerId)) return "Nieprawidłowy numer oferty.";
  if (!Array.isArray(it.target) || it.target.length === 0) return "Oferta musi mieć co najmniej jedno zdjęcie.";
  const bad = it.target.find((u) => typeof u !== "string" || !isAllegroImageUrl(u));
  if (bad !== undefined) return `Nieprawidłowy adres zdjęcia w galerii: ${String(bad).slice(0, 80)}`;
  if (new Set(it.target).size !== it.target.length) return "To samo zdjęcie dwa razy w galerii.";
  // Limit Allegro (pakiet P3c) — ta sama stała co w podglądzie 09 i publikacji 08.
  if (it.target.length > MAX_OFFER_IMAGES) {
    return `Galeria miałaby ${it.target.length} zdjęć — Allegro przyjmuje najwyżej ${MAX_OFFER_IMAGES}. Nic nie zapisano.`;
  }
  for (const d of it.description ?? []) {
    if (typeof d.oldId !== "string" || !d.oldId) return "Nieprawidłowe zdjęcie opisu do zmiany.";
    if (d.newUrl === null) continue;
    if (!isAllegroImageUrl(d.newUrl)) return "Nieprawidłowy adres zdjęcia do opisu.";
    // Allegro trzyma w galerii każde zdjęcie z opisu — nowe zdjęcie opisu spoza galerii dołożyłoby się do niej.
    if (!it.target.includes(d.newUrl)) return "Nowe zdjęcie do opisu musi być też w galerii oferty — nic nie zapisano.";
  }
  return null;
}

/**
 * Komunikat, gdy po zapisie w galerii są zdjęcia spoza wysyłki. 09.11 (logi + strony
 * ofert): to zdjęcia użyte w OPISIE — Allegro trzyma w galerii każde zdjęcie z opisu
 * i dokłada je na koniec. Dawny tekst „zwykle zdjęcie z karty produktu” był domysłem.
 */
export function extraMessage(extra: readonly string[], before: readonly string[], descImages: readonly string[] = []): string {
  const key = (u: string) => imageId(u) ?? u;
  const beforeIds = new Set(before.map(key));
  const descIds = new Set(descImages.map(key));
  const inDesc = extra.filter((u) => descIds.has(key(u))).length;
  const left = extra.filter((u) => beforeIds.has(key(u))).length;
  const head = "Zdjęcia zmienione (miniatura i kolejność potwierdzone)";
  if (inDesc > 0 && inDesc === extra.length) {
    return `${head}, ale Allegro zostawiło na końcu galerii ${inDesc} zdj. z OPISU oferty — Allegro trzyma w galerii każde zdjęcie użyte w opisie. Żeby zniknęło, trzeba je zmienić także w opisie (opcja „Zmień też zdjęcia w opisie”).`;
  }
  if (left === extra.length) {
    return `${head}. Allegro zostawiło poprzednie zdjęcie na końcu galerii (${left} zdj.) — nie ma go w opisie; może pochodzić z karty produktu.`;
  }
  return `${head}, ale Allegro dołożyło do galerii ${extra.length} zdj., których nie wysłaliśmy${left ? ` (w tym ${left} poprzednie)` : ""}${inDesc ? ` (w tym ${inDesc} z opisu oferty)` : ""}. Sprawdź galerię oferty.`;
}

interface CombinedOutcome {
  /** Odczyt po zapisie (null — nie udał się). */
  post: RawRead | null;
  patchStatus: number;
  /** Błąd 5xx albo brak odpowiedzi — o wyniku rozstrzyga odczyt. */
  failure: string | null;
}

/**
 * PATCH `images` + `description` RAZEM i odczyt potwierdzający (drugi po 2,5 s, gdy pierwszy
 * nie pokazał zmiany). Bez drugiego PATCH-a: opis to cała treść oferty, a powtórka w ciemno
 * mogłaby nadpisać zmianę zrobioną w międzyczasie (ta sama zasada co `patchDescriptionConfirmed`).
 * Odmowa 4xx = Allegro niczego nie zapisało → wyjątek.
 */
export async function patchGalleryWithDescription(
  accountId: string,
  offerId: string,
  images: string[],
  description: AllegroDescription,
): Promise<CombinedOutcome> {
  let patchStatus = 0;
  let failure: string | null = null;
  try {
    const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(offerId)}`, {
      method: "PATCH",
      body: JSON.stringify({ images, description }),
      signal: AbortSignal.timeout(COMBINED_PATCH_TIMEOUT_MS),
    });
    patchStatus = res.status;
    if (res.status >= 500) failure = `HTTP ${res.status}: ${await readAllegroError(res)}`;
    else if (res.status !== 200 && res.status !== 202) {
      throw new AllegroError(
        `Allegro odrzuciło zmianę zdjęć i opisu oferty ${offerId}: ${await readAllegroError(res)}`,
        res.status,
        "patch_failed",
      );
    }
  } catch (err) {
    if (err instanceof AllegroError) throw err;
    failure = `brak odpowiedzi Allegro (${err instanceof Error ? err.message : String(err)})`;
  }
  const want = descFp(description);
  const matches = (r: RawRead | null) => !!r && verifyGallery(images, r.images).kind !== "mismatch" && descFp(r.description) === want;
  let post = await readRaw(accountId, offerId).catch(() => null);
  if (!matches(post)) {
    await delay(VERIFY_RETRY_MS);
    post = (await readRaw(accountId, offerId).catch(() => null)) ?? post;
  }
  return { post, patchStatus, failure };
}

/** Zapis zdjęć jednej oferty. Nie rzuca — każdy wynik trafia do raportu. */
/**
 * `keepMultipacks` (04.11, zapis z zakładki 08): oferta z sygnałem zestawu w tytule (odczyt z Allegro,
 * nie z przeglądarki) zostaje bez zmian — zdjęcia zestawów zostają takie, jakie są (decyzja użytkownika).
 * Od 16.12 (audyt 10.12, W5) tak samo oferta NIVEA i oferta bez tytułu (`thumbnailExclusionFor`).
 */
/** Czas blokady zapisu jednej oferty (ms) — dłużej niż najdłuższy zapis (budżet trasy, audyt 07.12, M3/M12). */
const OFFER_LOCK_TTL_MS = 180_000;

/**
 * Zapis zdjęć jednej oferty pod blokadą per oferta (audyt 07.12, M12): dwie karty / dwa żądania na tej
 * samej ofercie nie zapisują naraz — wcześniej wygrywał ostatni zapis, a historia miała dwie kopie.
 * Tryb próbny niczego nie zapisuje, więc bez blokady.
 */
export async function applyOfferPhotos(
  it: ApplyItemInput,
  opts: { dryRun: boolean; label?: string; keepMultipacks?: boolean },
): Promise<ApplyItemResult> {
  if (opts.dryRun) return applyOfferPhotosUnlocked(it, opts);
  const refused = (message: string): ApplyItemResult => ({
    accountId: it.accountId,
    accountLabel: opts.label ?? it.accountId,
    offerId: it.offerId,
    title: "",
    status: "skipped",
    message,
    before: [],
    target: it.target,
    actual: null,
    backupTimestamp: null,
    at: Date.now(),
    dryRun: false,
  });
  let release: (() => Promise<void>) | null;
  try {
    release = await tryLock(`ean-photo-apply.${it.accountId}.${it.offerId}`, OFFER_LOCK_TTL_MS);
  } catch {
    return refused("Nie udało się sprawdzić, czy ta oferta nie jest właśnie zapisywana gdzie indziej — nic nie zapisano. Spróbuj ponownie.");
  }
  if (!release) {
    return refused("Ta oferta jest właśnie zapisywana w innym oknie albo żądaniu — nic nie zapisano. Sprawdź ją za chwilę.");
  }
  try {
    return await applyOfferPhotosUnlocked(it, opts);
  } finally {
    await release();
  }
}

async function applyOfferPhotosUnlocked(
  it: ApplyItemInput,
  opts: { dryRun: boolean; label?: string; keepMultipacks?: boolean },
): Promise<ApplyItemResult> {
  const base: ApplyItemResult = {
    accountId: it.accountId,
    accountLabel: opts.label ?? it.accountId,
    offerId: it.offerId,
    title: "",
    status: "error",
    message: "",
    before: [],
    target: it.target,
    actual: null,
    backupTimestamp: null,
    at: Date.now(),
    dryRun: opts.dryRun,
  };
  const invalid = validateApplyItem(it);
  if (invalid) return { ...base, message: invalid };

  let pre: RawRead;
  try {
    pre = await readRaw(it.accountId, it.offerId);
  } catch (err) {
    return { ...base, message: err instanceof Error ? err.message : String(err) };
  }
  const withPre = { ...base, title: pre.name, before: pre.images };
  // Tryb 08: te same wykluczenia co w zakładce, ale z tytułu ODCZYTANEGO z Allegro, nie z przeglądarki —
  // zestaw (04.11) i zakaz NIVEA (audyt 10.12, W5: wcześniej NIVEA pilnowała tylko przeglądarka).
  const excluded = opts.keepMultipacks ? thumbnailExclusionFor(pre.name) : null;
  if (excluded) return { ...withPre, status: "skipped", actual: pre.images, message: excluded.reason };
  // Audyt 07.12 (M2): karta produktu z zaufanymi zdjęciami (`trustedContent` ∋ `images`) — Allegro i tak nie
  // przyjmie zdjęć oferty; nie robimy kopii ani PATCH-a, wynik mówi dlaczego.
  if (trustBlocksImages(offerTrustedPaths(pre.raw))) {
    return {
      ...withPre,
      status: "skipped",
      actual: pre.images,
      message: "Karta produktu Allegro wymusza swoje zdjęcia (zaufane wartości karty obejmują zdjęcia) — nic nie zapisano.",
    };
  }
  if (!sameGallery(pre.images, it.expected)) {
    return {
      ...withPre,
      status: "stale",
      message: "Galeria tej oferty zmieniła się od podglądu — nic nie zapisano. Odśwież z Allegro i sprawdź podgląd jeszcze raz.",
    };
  }

  // Zmiana OPISU na świeżo odczytanym opisie (po plikach, nie po pozycjach z podglądu).
  let edit: DescriptionEdit | null = null;
  let descSkip: OpItemDescription | undefined;
  if (it.description && it.description.length > 0) {
    if (pre.descriptionUnsupported) {
      descSkip = { status: "error", replaced: [], message: `Opisu nie zmieniono: ${pre.descriptionUnsupported}` };
    } else {
      const fallback = it.description.find((d) => d.newUrl)?.newUrl ?? it.target[0];
      edit = applyDescriptionActions(pre.description, it.description, fallback);
    }
  }

  if (sameGallery(pre.images, it.target) && !edit) {
    return { ...withPre, status: "skipped", actual: pre.images, message: "Galeria jest już taka jak docelowa — nic do zmiany." };
  }
  const descCounts = edit ? ` W opisie: podmienione zdjęcia — ${edit.replaced.length}, usunięte — ${edit.removed.length}.` : "";
  if (opts.dryRun) {
    return { ...withPre, status: "dry-run", message: `Tryb próbny — nic nie zapisano.${descCounts}` };
  }

  let backupTimestamp: number;
  let descBackupTimestamp: number | undefined;
  try {
    // Znacznik z magazynu — przy ponowieniu identycznej zmiany to znacznik ISTNIEJĄCEJ kopii.
    backupTimestamp = await saveImageBackup({
      offerId: it.offerId,
      accountId: it.accountId,
      name: pre.name,
      images: pre.images,
      timestamp: Date.now(),
      reason: "ean-photo",
    });
    if (edit && pre.description) {
      descBackupTimestamp = Date.now();
      await saveDescriptionBackup({
        offerId: it.offerId,
        accountId: it.accountId,
        name: pre.name,
        description: pre.description,
        timestamp: descBackupTimestamp,
        reason: "image",
      });
    }
  } catch (err) {
    return { ...withPre, message: `Nie udało się zapisać kopii — zmiana wstrzymana: ${err instanceof Error ? err.message : String(err)}` };
  }
  const withBackup = { ...withPre, backupTimestamp };

  let actual: string[] | null;
  let post: RawRead | null = null;
  let description: OpItemDescription | undefined = descSkip;
  let note: string | undefined;
  let patchStatus = 0;
  if (edit) {
    let out: CombinedOutcome;
    try {
      out = await patchGalleryWithDescription(it.accountId, it.offerId, it.target, edit.next);
    } catch (err) {
      return { ...withBackup, message: err instanceof Error ? err.message : String(err) };
    }
    post = out.post;
    patchStatus = out.patchStatus;
    actual = post?.images ?? null;
    const unchanged = !!post && sameGallery(post.images, pre.images) && descFp(post.description) === descFp(pre.description);
    if (out.failure && unchanged) {
      return {
        ...withBackup,
        actual,
        message: `Allegro nie zapisało zmiany (${out.failure}). Odczyt oferty potwierdza, że galeria i opis są bez zmian.`,
      };
    }
    const descOk = !!post && descFp(post.description) === descFp(edit.next);
    description = {
      status: descOk ? "ok" : "pending",
      replaced: edit.replaced,
      removed: edit.removed,
      backupTimestamp: descBackupTimestamp,
      fingerprint: descFp(edit.next),
      ...(descOk ? {} : { message: "Allegro przyjęło zmianę opisu, ale odczyt jej nie potwierdził — sprawdź opis oferty." }),
    };
    if (!post) note = `Allegro przyjęło zmianę${out.failure ? ` (${out.failure})` : ""}, ale odczytu po zapisie nie udało się wykonać — sprawdź ofertę.`;
  } else {
    let outcome;
    try {
      outcome = await patchOfferImages(it.accountId, it.offerId, it.target, pre.images);
    } catch (err) {
      return { ...withBackup, message: err instanceof Error ? err.message : String(err) };
    }
    actual = outcome.actualImages ?? null;
    patchStatus = outcome.patchStatus;
    note = outcome.note;
  }

  // Ocena PO IDENTYFIKATORACH PLIKÓW (`verifyGallery`), nie po pełnych adresach — 12.10 na
  // produkcji Allegro oddało wgrany plik pod innym adresem, a porównanie adresów co do znaku
  // meldowało „niepotwierdzone” przy udanym zapisie.
  const verdict = actual ? verifyGallery(it.target, actual) : null;
  const confirmed = verdict !== null && verdict.kind !== "mismatch";

  // Odczyt końcowy (dowód dodatkowy): inne pola + opis do komunikatu o dołożonych zdjęciach.
  if (!post) post = await readRaw(it.accountId, it.offerId).catch(() => null);
  const postDescImages = collectImageUrls(post?.description ?? null);

  if (!verdict || verdict.kind !== "exact") {
    console.error("[ean-photos] galeria po zapisie inna niż wysłana", {
      offerId: it.offerId,
      konto: it.accountId,
      ocena: verdict?.kind ?? "brak odczytu",
      przed: pre.images,
      wyslano: it.target,
      poZapisie: actual,
      wOpisie: postDescImages,
      opisZmieniany: !!edit,
      patchStatus,
    });
  }
  const result: ApplyItemResult = {
    ...withBackup,
    actual,
    status: confirmed ? "ok" : "pending",
    message: !verdict
      ? note ?? "Allegro przyjęło zmianę, ale odczytu po zapisie nie udało się wykonać."
      : verdict.kind === "exact"
        ? `Zdjęcia zmienione — potwierdzone odczytem z Allegro.${edit ? " Opis zmieniony razem z galerią." : ""}`
        : verdict.kind === "extra"
          ? extraMessage(verdict.extra, pre.images, postDescImages)
          : !verdict.mainOk
            ? "Allegro przyjęło zmianę, ale miniatura po zapisie jest inna niż wysłana — sprawdź ofertę."
            : verdict.missing.length > 0
              ? `Allegro przyjęło zmianę, ale po zapisie brakuje ${verdict.missing.length} z wysłanych zdjęć — sprawdź ofertę.`
              : "Allegro przyjęło zmianę, ale ułożyło zdjęcia w innej kolejności niż wysłana — sprawdź ofertę.",
    ...(description ? { description } : {}),
  };

  if (post) {
    const ignore: (keyof OfferFingerprint)[] = edit ? ["description"] : [];
    const changed = changedFields(offerFingerprint(pre.raw), offerFingerprint(post.raw), ignore);
    if (changed.length > 0) {
      result.otherChanged = changed;
      console.error("[ean-photos] inne pola oferty zmieniły się w trakcie", { offerId: it.offerId, pola: changed });
    }
    try {
      const rec = extractIndexRecord(post.raw, it.accountId, Date.now());
      await patchIndex(it.accountId, isIndexedStatus(rec.s) ? [rec] : [], isIndexedStatus(rec.s) ? [] : [rec.id]);
    } catch {
      // Poprawka indeksu to dodatek — wynik zapisu jest już ustalony wyżej.
    }
  }
  return result;
}

export async function applyOfferPhotosBatch(
  items: ApplyItemInput[],
  opts: { dryRun: boolean; deadline: number; keepMultipacks?: boolean },
): Promise<ApplyItemResult[]> {
  const labelOf = await labels();
  /*
   * KONTA RÓWNOLEGLE, oferty jednego konta po kolei. Typowa publikacja to ten sam
   * EAN na kilku kontach — wcześniej konta szły jedno po drugim. W obrębie konta
   * zostajemy sekwencyjnie: każda oferta aktualizuje indeks konta pod blokadą
   * „spróbuj zająć” (`patchIndex`), więc równoległe oferty jednego konta gubiłyby
   * te aktualizacje. Wynik wraca w kolejności z żądania.
   */
  const slots: ApplyItemResult[][] = items.map(() => []);
  const groups = new Map<string, number[]>();
  items.forEach((it, i) => groups.set(it.accountId, [...(groups.get(it.accountId) ?? []), i]));
  await runWithConcurrency([...groups.values()], ACCOUNT_CONCURRENCY, async (indexes) => {
    for (const idx of indexes) await applyOne(items[idx], slots[idx]);
  });
  return slots.flat();

  async function applyOne(it: ApplyItemInput, out: ApplyItemResult[]): Promise<void> {
    if (!labelOf.has(it.accountId)) {
      out.push({
        accountId: it.accountId,
        accountLabel: it.accountId,
        offerId: it.offerId,
        title: "",
        status: "error",
        message: "Nieznane konto.",
        before: [],
        target: it.target,
        actual: null,
        backupTimestamp: null,
        at: Date.now(),
        dryRun: opts.dryRun,
      });
      return;
    }
    if (Date.now() > opts.deadline) {
      out.push({
        accountId: it.accountId,
        accountLabel: labelOf.get(it.accountId) ?? it.accountId,
        offerId: it.offerId,
        title: "",
        status: "skipped",
        message: "Nie podjęto próby (limit czasu żądania).",
        before: [],
        target: it.target,
        actual: null,
        backupTimestamp: null,
        at: Date.now(),
        dryRun: opts.dryRun,
      });
      return;
    }
    out.push(
      await applyOfferPhotos(it, { dryRun: opts.dryRun, label: labelOf.get(it.accountId), keepMultipacks: opts.keepMultipacks }),
    );
  }
}

// ---- Cofnięcie ------------------------------------------------------------------------------

export interface UndoItemResult {
  accountId: string;
  offerId: string;
  undo: OpItemUndo;
}

/**
 * Cofa podmianę w opisie (nowe zdjęcie → stare), tylko tam, gdzie opis ma nadal nasze zdjęcie.
 * Dotyczy zapisów sprzed 09.11 (podmiana w opisie osobnym PATCH-em, bez kopii opisu w historii).
 */
async function undoDescription(accountId: string, offerId: string, d: OpItemDescription | undefined): Promise<string> {
  if (!d || d.replaced.length === 0) return "";
  try {
    const current = await getOfferDescription(accountId, offerId);
    const urls = collectImageUrls(current.description);
    let done = 0;
    let skipped = 0;
    let unconfirmed = 0;
    for (const r of d.replaced) {
      if (urls[r.index - 1] !== r.newUrl) {
        skipped++;
        continue;
      }
      // `replaceDescriptionImage` czyta opis po zapisie — brak potwierdzenia liczymy osobno.
      const out = await replaceDescriptionImage({ accountId, offerId, index: r.index, newUrl: r.oldUrl });
      if (out.confirmed) done++;
      else unconfirmed++;
    }
    return (
      ` Opis: przywrócone zdjęcia — ${done}` +
      (unconfirmed ? `, NIEPOTWIERDZONE odczytem — ${unconfirmed} (sprawdź opis oferty)` : "") +
      (skipped ? `, pominięte (opis zmieniony później) — ${skipped}` : "") +
      "."
    );
  } catch (err) {
    return ` Opis: nie udało się przywrócić (${err instanceof Error ? err.message : String(err)}).`;
  }
}

type UndoReply = (status: OpItemUndo["status"], message: string) => UndoItemResult;

/**
 * Cofnięcie zapisu „galeria + opis” (od 09.11): oba pola wracają do kopii RAZEM, jednym
 * PATCH-em — osobno się nie da, bo Allegro trzyma w galerii każde zdjęcie z opisu (przywrócona
 * sama galeria dostałaby z powrotem nowe zdjęcie z opisu). Tylko gdy galeria i opis są nadal
 * takie, jak po naszej publikacji.
 */
async function undoGalleryWithDescription(
  item: OpItem,
  d: OpItemDescription,
  current: RawRead,
  ref: { accountId: string; offerId: string },
  dryRun: boolean,
  res: UndoReply,
): Promise<UndoItemResult> {
  const check = undoCheck(current.images, item.actual ?? item.target, item.before);
  const backup =
    (await listOfferDescriptionBackups(ref.offerId, ref.accountId)).find((e) => e.timestamp === d.backupTimestamp) ?? null;
  const nowFp = descFp(current.description);
  if (check === "already" && backup && nowFp === descFp(backup.description)) {
    return res("skipped", "Galeria i opis są już takie jak przed zmianą.");
  }
  if (check !== "ok" || (d.fingerprint && nowFp !== d.fingerprint)) {
    return res(
      "stale",
      "Galeria albo opis zmieniły się po publikacji — cofnięcie skasowałoby późniejsze zmiany, więc nic nie zrobiono. Sprawdź ofertę ręcznie (kopia galerii jest w zakładce 04, kopia opisu w zakładce 05).",
    );
  }
  if (!backup) {
    return res("error", "Nie znaleziono kopii opisu sprzed zmiany (mogła wypaść z magazynu) — galerii i opisu nie ruszono.");
  }
  if (dryRun) {
    return res("dry-run", `Tryb próbny — galeria wróciłaby do ${item.before.length} zdjęć sprzed zmiany, a opis do stanu sprzed zmiany.`);
  }
  try {
    // Kopie stanu sprzed cofnięcia — samo cofnięcie też da się odwrócić (jak w `restoreOfferImagesFromBackup`).
    await saveImageBackup({
      offerId: ref.offerId,
      accountId: ref.accountId,
      name: current.name,
      images: current.images,
      timestamp: Date.now(),
      reason: "before-restore",
    });
    if (current.description) {
      await saveDescriptionBackup({
        offerId: ref.offerId,
        accountId: ref.accountId,
        name: current.name,
        description: current.description,
        timestamp: Date.now(),
        reason: "before-restore",
      });
    }
  } catch (err) {
    return res("error", `Nie udało się zapisać kopii stanu przed cofnięciem — nic nie zmieniono: ${err instanceof Error ? err.message : String(err)}`);
  }
  let out: CombinedOutcome;
  try {
    out = await patchGalleryWithDescription(ref.accountId, ref.offerId, item.before, backup.description);
  } catch (err) {
    return res("error", err instanceof Error ? err.message : String(err));
  }
  const post = out.post;
  if (!post) return res("pending", "Allegro przyjęło cofnięcie, ale odczytu po zapisie nie udało się wykonać — sprawdź ofertę.");
  const galleryBack = verifyGallery(item.before, post.images).kind === "exact";
  const descBack = descFp(post.description) === descFp(backup.description);
  if (galleryBack && descBack) return res("ok", "Przywrócono galerię i opis sprzed zmiany — potwierdzone odczytem z Allegro.");
  if (out.failure && sameGallery(post.images, current.images) && descFp(post.description) === nowFp) {
    return res("error", `Allegro nie zapisało cofnięcia (${out.failure}). Odczyt potwierdza, że galeria i opis są bez zmian.`);
  }
  console.error("[ean-photos] cofnięcie niepotwierdzone", {
    offerId: ref.offerId,
    konto: ref.accountId,
    wyslano: item.before,
    poZapisie: post.images,
    opisWrocil: descBack,
  });
  return res(
    "pending",
    galleryBack
      ? "Allegro przyjęło cofnięcie, ale odczyt nie potwierdził opisu — sprawdź opis oferty."
      : "Allegro przyjęło cofnięcie, ale galeria po zapisie jest inna niż sprzed zmiany — sprawdź ofertę.",
  );
}

export async function undoOfferPhotos(op: OpRecord, ref: { accountId: string; offerId: string }, dryRun: boolean): Promise<UndoItemResult> {
  const at = Date.now();
  const res: UndoReply = (status, message) => ({ ...ref, undo: { status, at, message } });
  const item = op.items.find((i) => i.accountId === ref.accountId && i.offerId === ref.offerId);
  if (!item) return res("error", "Tej oferty nie ma w operacji.");
  if (typeof item.backupTimestamp !== "number" || (item.status !== "ok" && item.status !== "pending")) {
    return res("skipped", "Ta oferta nie została zmieniona w tej operacji — nie ma czego cofać.");
  }
  if (item.undo?.status === "ok") return res("skipped", "Już cofnięte.");

  let current: RawRead;
  try {
    current = await readRaw(ref.accountId, ref.offerId);
  } catch (err) {
    return res("error", err instanceof Error ? err.message : String(err));
  }
  const d = item.description;
  if (d && typeof d.backupTimestamp === "number" && d.status !== "error") {
    return undoGalleryWithDescription(item, d, current, ref, dryRun, res);
  }

  const check = undoCheck(current.images, item.actual ?? item.target, item.before);
  if (check === "already") return res("skipped", "Galeria jest już taka jak przed zmianą.");
  if (check === "changed") {
    return res(
      "stale",
      "Galeria zmieniła się po publikacji — cofnięcie skasowałoby późniejsze zmiany, więc nic nie zrobiono. Sprawdź ofertę ręcznie (kopia sprzed zmiany jest w zakładce 04).",
    );
  }
  if (dryRun) return res("dry-run", `Tryb próbny — galeria wróciłaby do ${item.before.length} zdjęć sprzed zmiany.`);

  try {
    // Opis NAJPIERW (zapisy sprzed 09.11 z podmianą w opisie): dopóki opis ma nowe zdjęcie,
    // Allegro dokładałoby je z powrotem na koniec przywróconej galerii.
    const desc = await undoDescription(ref.accountId, ref.offerId, item.description);
    const r = await restoreOfferImagesFromBackup({
      accountId: ref.accountId,
      offerId: ref.offerId,
      backupTimestamp: item.backupTimestamp,
      dryRun: false,
    });
    if (r.status === "ok") return res("ok", `Przywrócono galerię sprzed zmiany — potwierdzone odczytem z Allegro.${desc}`);
    if (r.status === "pending") return res("pending", `${r.message ?? "Allegro nie potwierdziło przywrócenia."}${desc}`);
    if (r.status === "error") return res("error", `${r.message ?? "Przywrócenie nie powiodło się."}${desc}`);
    return res("skipped", `${r.message ?? "Nic do przywrócenia."}${desc}`);
  } catch (err) {
    return res("error", err instanceof Error ? err.message : String(err));
  }
}
