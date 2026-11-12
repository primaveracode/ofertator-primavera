/**
 * „Analiza zaśmieconych ofert" (04) — usuwanie zdjęć z galerii RAZEM z opisem.
 * WARSTWA SERWEROWA (Allegro, magazyn). Czysta logika: `lib/cleanup-description.ts`.
 *
 * Przyczyna (10.11, ~777 ofert „nie chce się usunąć”): Allegro trzyma w galerii każde
 * zdjęcie użyte w OPISIE i po zapisie samej galerii dokłada je z powrotem na koniec
 * (`docs/EAN_PHOTO_UPDATE.md` §4i). Zapis samej galerii nie mógł więc tych zdjęć usunąć.
 *
 * Przebieg jednej oferty:
 *  1. odczyt galerii; żadne z zaznaczonych zdjęć nie jest w opisie → DOKŁADNIE dotychczasowa
 *     ścieżka `removeOfferImages` (bez zmian w zachowaniu),
 *  2. inaczej: odczyt opisu i plan (`planDescriptionRemoval`); opis, którego nie wolno
 *     zmieniać → dotychczasowa ścieżka + uczciwy komunikat, że zdjęcie zostanie,
 *  3. te same zabezpieczenia co `removeOfferImages` (karta produktu, miniatura, min. 1 zdjęcie),
 *  4. kopia galerii (`remove`) i kopia opisu (`cleanup`, ten sam znacznik + odcisk zapisanego
 *     opisu) — bez kopii nic nie zapisujemy,
 *  5. PATCH `images` + `description` jednym zapisem (`patchGalleryWithDescription` z 09)
 *     i odczyt potwierdzający; o wyniku decyduje ODCZYT (zasada domu nr 1).
 *
 * Przywracanie (`restoreCleanupDescription`): po przywróceniu galerii opis wraca z kopii
 * `cleanup` — tylko gdy oferta ma nadal NASZ opis (odcisk), inaczej skasowalibyśmy
 * późniejszą zmianę.
 */
import {
  AllegroError,
  getOfferImages,
  removeOfferImages,
  type UpdateOfferImagesResult,
} from "@/lib/allegro";
import { splitCatalogLocked } from "@/lib/catalog-locked-images";
import {
  blockedDescriptionMessage,
  planDescriptionRemoval,
  plPhotos,
  selectedInDescription,
} from "@/lib/cleanup-description";
import { listOfferDescriptionBackups, saveDescriptionBackup } from "@/lib/description-backup-store";
import { imageId } from "@/lib/ean-index";
import { descFp, patchGalleryWithDescription } from "@/lib/ean-photo-apply";
import { sameGallery, verifyGallery } from "@/lib/ean-photo-publish";
import { saveImageBackup } from "@/lib/image-backup-store";
import { getOfferDescription, patchDescriptionConfirmed } from "@/lib/offer-description";

export interface CleanupRemovalResult extends UpdateOfferImagesResult {
  /** Ile obrazów usunięto z OPISU (0/brak = opisu nie zmieniano). */
  descriptionRemoved?: number;
  /** Zapis opisu potwierdzony odczytem. */
  descriptionConfirmed?: boolean;
  /** Uwaga o opisie do raportu (np. opisu nie wolno było zmienić). */
  descriptionNote?: string;
}

const fileKey = (u: string) => imageId(u) ?? u;

interface RemoveOpts {
  accountId: string;
  offerId: string;
  removeUrls: string[];
  allowThumbnailRemoval: boolean;
}

/** Podgląd (tryb próbny): ile zdjęć zniknie z opisu albo dlaczego opis zostaje. */
export async function previewDescriptionRemoval(
  accountId: string,
  offerId: string,
  freeSelected: string[],
  descriptionImages: string[],
): Promise<{ removed: number; note?: string }> {
  const fileIds = selectedInDescription(freeSelected, descriptionImages);
  if (fileIds.length === 0) return { removed: 0 };
  const desc = await getOfferDescription(accountId, offerId);
  const plan = planDescriptionRemoval(desc.description, desc.unsupported, fileIds);
  if (plan.kind === "edit") return { removed: plan.edit.removed.length };
  if (plan.kind === "blocked") return { removed: 0, note: blockedDescriptionMessage(plan.reason, fileIds.length) };
  return { removed: 0 };
}

/**
 * Usuwa zaznaczone zdjęcia z oferty; zdjęcia obecne w opisie — z galerii i opisu jednym
 * zapisem. Rzuca `AllegroError` w tych samych sytuacjach co `removeOfferImages`.
 */
export async function removeImagesWithDescription(opts: RemoveOpts): Promise<CleanupRemovalResult> {
  const info = await getOfferImages(opts.accountId, opts.offerId);
  const requested = Array.from(new Set(opts.removeUrls));
  const present = requested.filter((u) => info.images.includes(u));
  const { locked: catalogLocked, free } = splitCatalogLocked(present, info.catalogImages);
  const fileIds = selectedInDescription(free, info.descriptionImages);

  // 1. Żadne zaznaczone zdjęcie nie jest w opisie — dotychczasowa ścieżka, bez zmian.
  if (fileIds.length === 0 || info.usesCatalogImages || info.images.length === 0) {
    return removeOfferImages(opts);
  }

  // 2. Plan opisu na ŚWIEŻO odczytanym opisie.
  const desc = await getOfferDescription(opts.accountId, opts.offerId);
  const plan = planDescriptionRemoval(desc.description, desc.unsupported, fileIds);
  if (plan.kind !== "edit" || !desc.description) {
    const out = await removeOfferImages(opts);
    return plan.kind === "blocked"
      ? { ...out, descriptionNote: blockedDescriptionMessage(plan.reason, fileIds.length) }
      : out;
  }

  // 3. Te same zabezpieczenia co `removeOfferImages`.
  const toRemove = new Set(free);
  const notFound = requested.filter((u) => !info.images.includes(u));
  if (toRemove.has(info.images[0]) && !opts.allowThumbnailRemoval) {
    throw new AllegroError(
      "Pierwsze zdjęcie (miniatura) wymaga osobnego potwierdzenia — pominięto ofertę.",
      400,
      "thumbnail_protected",
    );
  }
  const keptUrls = info.images.filter((u) => !toRemove.has(u));
  if (keptUrls.length === 0) {
    throw new AllegroError(
      "Wszystkie zdjęcia oznaczono do usunięcia — wymagana ręczna weryfikacja. Oferta musi zachować co najmniej jedno zdjęcie.",
      400,
      "would_remove_all",
    );
  }

  // 4. Kopie PRZED zapisem — nieudany zapis kopii zatrzymuje tę ofertę (wyjątek).
  const backupTimestamp = await saveImageBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    images: info.images,
    timestamp: Date.now(),
    reason: "remove",
  });
  const writtenFp = descFp(plan.edit.next);
  await saveDescriptionBackup({
    offerId: info.offerId,
    accountId: opts.accountId,
    name: info.name,
    description: desc.description,
    timestamp: backupTimestamp,
    reason: "cleanup",
    after: writtenFp,
  });

  // 5. Galeria + opis jednym zapisem; o wyniku decyduje odczyt.
  const out = await patchGalleryWithDescription(opts.accountId, opts.offerId, keptUrls, plan.edit.next);
  const post = out.post;
  if (
    out.failure &&
    post &&
    sameGallery(post.images, info.images) &&
    descFp(post.description) === descFp(desc.description)
  ) {
    throw new AllegroError(
      `Allegro nie zapisało zmiany zdjęć i opisu oferty ${opts.offerId} (${out.failure}). Odczyt oferty potwierdza, że galeria i opis są bez zmian.`,
      502,
      "patch_images_failed",
    );
  }

  const after = post?.images ?? null;
  const afterKeys = after === null ? null : new Set(after.map(fileKey));
  const selectedPresent = [...toRemove];
  const stillPresent = afterKeys === null ? [] : selectedPresent.filter((u) => afterKeys.has(fileKey(u)));
  const removedUrls = afterKeys === null ? [] : selectedPresent.filter((u) => !afterKeys.has(fileKey(u)));
  const verdict = after ? verifyGallery(keptUrls, after) : null;
  const confirmed = !!verdict && verdict.kind !== "mismatch" && stillPresent.length === 0;
  const descriptionConfirmed = !!post && descFp(post.description) === writtenFp;

  let retryUseless = false;
  let warning: string | undefined;
  let note: string | undefined;
  if (!after) {
    note = `Allegro przyjęło zmianę${out.failure ? ` (${out.failure})` : ""}, ale odczytu oferty po zapisie nie udało się wykonać — stan zdjęć jest NIEZNANY. Wczytaj ofertę ponownie przed ponowieniem.`;
  } else if (stillPresent.length > 0) {
    // Zapis przetworzony (galeria inna niż przed nim), a zdjęcie i tak jest — trzyma je coś
    // poza galerią i opisem (np. karta produktu). Ponawianie nic nie da.
    const processed = !sameGallery(after.map(fileKey), info.images.map(fileKey));
    retryUseless = processed && verdict?.kind !== "mismatch";
  } else if (verdict?.kind === "extra") {
    warning = `Allegro dołożyło do galerii ${plPhotos(verdict.extra.length)}, których nie wysłaliśmy — sprawdź galerię oferty.`;
  } else if (verdict?.kind === "mismatch") {
    note = `Allegro przyjęło zmianę (HTTP ${out.patchStatus}), ale odczyt pokazuje inną galerię niż wysłana — sprawdź ofertę.`;
  }

  const log = {
    offerId: info.offerId,
    ocena: verdict?.kind ?? "brak odczytu",
    zOpisu: plan.edit.removed.length,
    opisOk: descriptionConfirmed,
    wrocilo: stillPresent,
    patchStatus: out.patchStatus,
    blad: out.failure ?? undefined,
  };
  if (confirmed && descriptionConfirmed && verdict?.kind === "exact") {
    console.log("[cleanup] usuwanie z opisem", log);
  } else {
    console.error("[cleanup] usuwanie z opisem: wynik inny niż wysłany", {
      ...log,
      przed: info.images,
      wyslano: keptUrls,
      poZapisie: after,
    });
  }

  return {
    offerId: info.offerId,
    removed: removedUrls.length,
    keptUrls,
    confirmed,
    stillPresent,
    notFound,
    removedUrls,
    backupTimestamp,
    note,
    actualImages: after ?? undefined,
    warning,
    retryUseless: retryUseless || undefined,
    catalogLocked,
    descriptionRemoved: plan.edit.removed.length,
    descriptionConfirmed,
  };
}

export interface CleanupDescriptionRestore {
  /** `none` = ta kopia galerii nie ma powiązanej kopii opisu (zwykłe usunięcie). */
  status: "none" | "dry-run" | "ok" | "same" | "pending" | "stale" | "error";
  message?: string;
}

/**
 * Cofnięcie zmiany OPISU z usunięcia w 04 (wołane PO przywróceniu galerii). Opis wraca
 * tylko wtedy, gdy oferta ma nadal opis, który zapisaliśmy (odcisk `after`).
 */
export async function restoreCleanupDescription(opts: {
  accountId: string;
  offerId: string;
  imageBackupTimestamp: number | undefined;
  dryRun: boolean;
}): Promise<CleanupDescriptionRestore> {
  if (typeof opts.imageBackupTimestamp !== "number") return { status: "none" };
  const ts = opts.imageBackupTimestamp;
  /*
   * Kopie opisu z usunięć w 04 zrobione OD chwili przywracanej kopii galerii. Karta
   * przeglądarki pamięta znacznik PIERWSZEJ kopii galerii w sesji (np. z wcześniejszej
   * próby samej galerii), a opis mógł zmienić dopiero późniejszy zapis — dlatego nie
   * tylko równy znacznik. Opis wraca do NAJSTARSZEJ z nich (stan sprzed pierwszej zmiany),
   * a „nasz opis teraz” to odcisk zapisany przy NAJNOWSZEJ.
   */
  const backups = await listOfferDescriptionBackups(opts.offerId, opts.accountId);
  const ours = backups
    .filter((b) => b.reason === "cleanup" && b.timestamp >= ts && !!b.description)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (ours.length === 0) return { status: "none" };
  const entry = ours[0];
  const expectedNow = ours[ours.length - 1].after;

  const current = await getOfferDescription(opts.accountId, opts.offerId);
  const now = descFp(current.description);
  if (now === descFp(entry.description)) {
    return { status: "same", message: "Opis jest już taki jak przed usunięciem." };
  }
  if (current.unsupported || (expectedNow && now !== expectedNow)) {
    return {
      status: "stale",
      message: "Opisu NIE przywrócono — zmienił się po usunięciu zdjęć (przywrócenie skasowałoby tę zmianę). Zdjęcia w opisie trzeba wstawić ręcznie.",
    };
  }
  if (opts.dryRun) return { status: "dry-run", message: "Opis też wróci do stanu sprzed usunięcia (ze zdjęciami)." };

  if (current.description) {
    await saveDescriptionBackup({
      offerId: opts.offerId,
      accountId: opts.accountId,
      name: current.name,
      description: current.description,
      timestamp: Date.now(),
      reason: "before-restore",
    });
  }
  const outcome = await patchDescriptionConfirmed(opts.accountId, opts.offerId, entry.description);
  return outcome.confirmed
    ? { status: "ok", message: "Opis przywrócony — potwierdzone odczytem." }
    : { status: "pending", message: `Opisu nie potwierdzono: ${outcome.note ?? ""}`.trim() };
}
