/**
 * Zakładka 08 · Poprawa miniatur — ETAP 4: publikacja poprawek. CZYSTY moduł
 * (bez sieci): co wolno opublikować i jaką galerię wysłać.
 *
 * Sam zapis NIE jest tu nowy — idzie sprawdzoną na produkcji ścieżką zakładki 09
 * (`/api/ean-photos/upload` + `/api/ean-photos/apply`): świeży odczyt oferty,
 * odmowa przy galerii zmienionej od skanu (`stale`), kopia listy zdjęć, PATCH
 * wyłącznie `images`, odczyt potwierdzający ZBIÓR i KOLEJNOŚĆ, kontrola „inne pola
 * bez zmian”, wpis w historii z „Cofnij”. Ten moduł tylko składa dane wejściowe.
 * Wyjątek (audyt 07.12, M1): pełna galeria — nowa wersja ZASTĘPUJE oryginał; gdy oryginał
 * jest też w OPISIE, podmieniamy go tam w tym samym PATCH-u (inaczej Allegro dołoży go
 * z powrotem do galerii). Plik spoza opisu = opis bez zmian (serwer sprawdza świeży opis).
 *
 * Zasady (decyzje użytkownika z `docs/THUMBNAIL_FIX.md` §8 i §15.1):
 *  - do publikacji trafia WYŁĄCZNIE poprawka „gotowe do akceptacji” (READY),
 *    zaznaczona ręcznie — nic nie publikuje się samo,
 *  - P-4 A: oryginał zostaje w galerii; kolejność liczy etap 2 (`fix.order`),
 *  - P-3 A: bez oznaczenia „AI” (trasa wgrywania nie wysyła `isAiCoCreated`),
 *  - zakaz NIVEA: oferta wykluczona nie ma poprawki i nie przejdzie.
 */
import { imageId } from "@/lib/ean-index";
import { UPLOAD_MAX_BYTES, type DescriptionChangeInput } from "@/lib/ean-photo-publish";
import { MAX_OFFER_IMAGES } from "@/lib/thumbnail-config";
import { NEW_IMAGE, type FixPath } from "@/lib/thumbnail-fix-plan";
import type { ScanOffer } from "@/lib/thumbnail-report";

/**
 * Allegro: najwięcej zdjęć w galerii oferty (konto firmowe). Jedna stała dla
 * podglądu 09, publikacji 08 i serwera (`validateApplyItem`) — pakiet P3c.
 */
export const MAX_GALLERY_IMAGES = MAX_OFFER_IMAGES;

/** Adres zastępczy nowego zdjęcia w trybie próbnym (nic nie jest wgrywane ani zapisywane). */
export const DRY_RUN_PLACEHOLDER = "https://a.allegroimg.com/original/00/proba-nowej-miniatury";

export type PublishBlock =
  | "not_ready"
  | "excluded"
  | "no_gallery"
  | "no_order"
  | "no_processed"
  | "too_many"
  | "duplicate";

export const PUBLISH_BLOCK_LABEL: Record<PublishBlock, string> = {
  not_ready: "poprawka nie jest „gotowa do akceptacji”",
  excluded: "oferta pominięta (zakaz analizy)",
  no_gallery: "brak galerii ze skanu — przeskanuj ofertę ponownie",
  no_order: "brak proponowanej kolejności zdjęć",
  no_processed: "obrobione zdjęcie zniknęło z tej karty przeglądarki — przygotuj poprawkę ponownie",
  too_many: `galeria miałaby ponad ${MAX_GALLERY_IMAGES} zdjęć`,
  duplicate: "to samo zdjęcie dwa razy w galerii",
};

/** Czy poprawkę wolno opublikować; `null` = wolno, inaczej powód. */
export function publishBlock(o: ScanOffer): PublishBlock | null {
  if (o.excluded) return "excluded";
  const fix = o.fix;
  if (!fix || fix.status !== "READY") return "not_ready";
  if (!o.gallery || o.gallery.images.length === 0) return "no_gallery";
  if (!fix.order || fix.order.length === 0) return "no_order";
  const needsUpload = fix.order.includes(NEW_IMAGE);
  if (needsUpload && !fix.processed?.previewUrl) return "no_processed";
  if (fix.order.length > MAX_GALLERY_IMAGES) return "too_many";
  if (new Set(fix.order).size !== fix.order.length) return "duplicate";
  return null;
}

/** Czy poprawka wymaga wgrania nowego pliku (ścieżka B albo C z obróbką). */
export function needsUpload(o: ScanOffer): boolean {
  return !!o.fix?.order?.includes(NEW_IMAGE);
}

/**
 * Klucz pliku do wgrania na konto: ten sam obrobiony plik (np. kopie tej samej
 * oferty) wgrywamy na dane konto RAZ. Plik z konta A nie jest używany na koncie B.
 */
export function uploadKey(o: ScanOffer): string | null {
  return needsUpload(o) && o.fix?.processed ? `${o.accountId}|${o.fix.processed.previewUrl}` : null;
}

export interface PublishItem {
  key: string;
  accountId: string;
  offerId: string;
  path: FixPath;
  /** Galeria ze skanu — serwer porówna ją ze świeżym odczytem (`stale`). */
  expected: string[];
  /** Galeria do wysłania. */
  target: string[];
  /**
   * Zmiana zdjęcia w OPISIE (audyt 07.12, M1): tylko gdy nowa wersja zastępuje oryginał
   * (pełna galeria) — oryginał w opisie zostaje podmieniony na nową wersję.
   */
  description?: DescriptionChangeInput[];
}

/**
 * Pozycja zapisu dla trasy `/api/ean-photos/apply`. `newUrl` — adres nowego
 * pliku na koncie oferty (albo `DRY_RUN_PLACEHOLDER` w trybie próbnym).
 * Zwraca powód odmowy zamiast pozycji, gdy czegoś brakuje.
 */
export function buildPublishItem(
  o: ScanOffer,
  newUrl: string | null,
): { ok: true; item: PublishItem } | { ok: false; reason: string } {
  const block = publishBlock(o);
  if (block) return { ok: false, reason: PUBLISH_BLOCK_LABEL[block] };
  const fix = o.fix!;
  const order = fix.order!;
  if (order.includes(NEW_IMAGE) && !newUrl) {
    return { ok: false, reason: "brak adresu nowego zdjęcia na tym koncie — nic nie zapisano" };
  }
  const target = order.map((u) => (u === NEW_IMAGE ? (newUrl as string) : u));
  if (new Set(target).size !== target.length) return { ok: false, reason: PUBLISH_BLOCK_LABEL.duplicate };
  const expected = o.gallery!.images.map((img) => img.url);
  if (target.length === expected.length && target.every((u, i) => u === expected[i])) {
    return { ok: false, reason: "proponowana galeria jest identyczna z obecną — nie ma czego zapisać" };
  }
  // M1: oryginał usunięty z galerii, a użyty w opisie, wróciłby do galerii (Allegro trzyma
  // w niej każde zdjęcie z opisu) — 17 zdjęć = odmowa albo „opublikowano z ostrzeżeniem”.
  const description: DescriptionChangeInput[] | undefined =
    fix.replaced && order.includes(NEW_IMAGE)
      ? [{ oldId: imageId(fix.replaced) ?? fix.replaced, newUrl: newUrl as string }]
      : undefined;
  return {
    ok: true,
    item: {
      key: o.key,
      accountId: o.accountId,
      offerId: o.offerId,
      path: fix.path,
      expected,
      target,
      ...(description ? { description } : {}),
    },
  };
}

/**
 * Czy obrobiony plik przekracza limit wgrywania i zostanie zmniejszony przed
 * wysłaniem (`lib/upload-blob.ts`, jak w zakładce 09) — pakiet P3c. Wcześniej
 * taki plik kończył się odmową dopiero przy wgrywaniu.
 */
export function willShrinkUpload(o: ScanOffer): boolean {
  return needsUpload(o) && (o.fix?.processed?.bytes ?? 0) > UPLOAD_MAX_BYTES;
}

/** Podsumowanie do dialogu: liczby wg ścieżki, kont i plików do wgrania. */
export function publishSummary(offers: ScanOffer[]): {
  total: number;
  byPath: Record<FixPath, number>;
  accounts: number;
  uploads: number;
  /** Ile plików do wgrania zostanie zmniejszonych (ponad limit rozmiaru). */
  shrink: number;
  /** Ile ofert z pełną galerią: nowa wersja zastępuje oryginał (także w opisie) — M1. */
  replaced: number;
  /** Ile poprawek zatwierdzono ręcznie mimo nieudanej kontroli jakości. */
  manual: number;
} {
  const byPath: Record<FixPath, number> = { A: 0, B: 0, C: 0 };
  const accounts = new Set<string>();
  const uploads = new Set<string>();
  const shrink = new Set<string>();
  let replaced = 0;
  let manual = 0;
  for (const o of offers) {
    if (o.fix?.replaced && needsUpload(o)) replaced++;
    if (o.fix?.manualApproval) manual++;
    if (o.fix) byPath[o.fix.path]++;
    accounts.add(o.accountId);
    const k = uploadKey(o);
    if (k) uploads.add(k);
    if (k && willShrinkUpload(o)) shrink.add(k);
  }
  return { total: offers.length, byPath, accounts: accounts.size, uploads: uploads.size, shrink: shrink.size, replaced, manual };
}

/** Identyfikator operacji w historii (wspólnej z zakładką 09). */
export function newPublishOpId(now: number, random: number): string {
  return `miniatury-${now.toString(36)}-${Math.floor(random * 1e8).toString(36)}`;
}

/** Tryb operacji w historii — po nim historia rozpoznaje publikację z zakładki 08. */
export const THUMBNAIL_OP_MODE = "Poprawa miniatur (zakładka 08)";
