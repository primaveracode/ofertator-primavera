/**
 * Dodawanie i wycofywanie bloku na POJEDYNCZEJ ofercie — WYŁĄCZNIE PO STRONIE
 * SERWERA. Warstwa wsadowa (trasy `/api/blocks/*`) wywołuje to w pętli.
 *
 * Korzysta z ISTNIEJĄCEJ integracji Allegro (`lib/offer-description.ts`,
 * `lib/allegro.ts`) — te same tokeny, to samo odświeżanie, to samo ponawianie
 * przy 429. Nie ma tu drugiego klienta HTTP.
 *
 * 🔴 CZTERY RZECZY, KTÓRYCH NIE WOLNO TU ZEPSUĆ:
 *
 *  1. **Opis czytamy ZAWSZE świeżo**, tuż przed modyfikacją. Nigdy z podglądu
 *     sprzed minuty — w międzyczasie ktoś mógł opis zmienić, a wtedy zapisalibyśmy
 *     jego starą wersję i skasowali cudzą pracę.
 *  2. **Bramka `verifyOnlyChange`** — zapis wychodzi tylko wtedy, gdy różnica
 *     wobec świeżo odczytanego opisu to DOKŁADNIE jedna sekcja na wskazanej
 *     pozycji. To odpowiednik reguły „obrazy muszą zostać identyczne", której
 *     pilnuje `applyOfferDescription`; tamtej NIE rozluźniamy (blok ze zdjęciem
 *     obrazy dodaje, więc idzie własną, równie wąską ścieżką).
 *  3. **Odczyt potwierdzający po PATCH-u.** Kod HTTP 200/202 nie jest dowodem
 *     zapisu — 202 znaczy „przyjęto do przetworzenia". Ta sama pułapka („awaria
 *     udaje wynik") wystąpiła w tym projekcie TRZY razy: analiza zdjęć, Duplikaty,
 *     usuwanie zdjęć. Brak potwierdzenia = status `pending`, nigdy `ok`.
 *  4. **Kopia opisu PRZED zmianą** — ale wyłącznie do diagnostyki i ręcznego
 *     ratunku. Jej zapis NIGDY nie jest metodą wycofywania bloku (skasowałby
 *     wszystko, co zrobiono po jego dodaniu).
 */
import {
  AllegroError,
  isAllegroImageType,
  uploadOfferImageBinary,
  // Sprzątanie zdjęcia bloku z GALERII oferty — istniejące, sprawdzone funkcje
  // z bramką „odczyt potwierdzający po PATCH-u" (CLAUDE.md sekcja 11).
  getOfferImages,
  removeOfferImages,
  type AllegroImageType,
} from "@/lib/allegro";
import {
  buildBlockSection,
  blockNeedsImage,
  canonicalImageUrl,
  describeDescriptionSize,
  describeReadBackDiff,
  insertBlockSection,
  removeSectionAt,
  replaceSectionAt,
  sectionFingerprint,
  verifyOnlyChange,
} from "@/lib/content-blocks";
import { locateBlockSection } from "@/lib/content-blocks-locate";
import {
  blocksReapply,
  getApplication,
  isActiveApplication,
  getBlockSource,
  saveBlockSnapshot,
  upsertApplications,
} from "@/lib/content-blocks-store";
import {
  collectImageUrls,
  getOfferDescription,
  patchOfferDescriptionOrUnknown,
  validateDescriptionPayload,
} from "@/lib/offer-description";
import type {
  AllegroDescription,
  BlockGalleryOutcome,
  BlockApplication,
  BlockLocateStrategy,
  BlockOperationResult,
  BlockPosition,
  ContentBlock,
  DescriptionSection,
} from "@/types";

/** Odczekanie przed drugą próbą potwierdzenia zapisu (Allegro bywa asynchroniczne). */
const CONFIRM_RETRY_MS = 2_500;

/** Statusy publikacji, przy których edycja opisu ma sens. */
const EDITABLE_STATUSES = new Set(["ACTIVE", "ACTIVATING", "INACTIVE"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Kontrakt wyniku mieszka w `types` — dzielą go warstwa serwisowa, trasy i UI. */
export type BlockOperationOutcome = BlockOperationResult;

// ---- Zdjęcie bloku ----------------------------------------------------------

/**
 * Sprawdza, czy adres zdjęcia jeszcze żyje.
 *
 * Tylko 404/410 uznajemy za „nie ma". Każdy inny wynik — łącznie z błędem sieci
 * — traktujemy jako „żyje", bo niepotrzebny ponowny upload zmienia adres
 * zdjęcia i niepotrzebnie rozjeżdża bibliotekę z tym, co już wisi w ofertach.
 */
async function imageIsAlive(url: string): Promise<boolean> {
  try {
    // Limit czasu: zawieszony serwer zdjęć nie może trzymać całego przebiegu.
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    return res.status !== 404 && res.status !== 410;
  } catch {
    return true;
  }
}

export interface EnsureImageOutcome {
  block: ContentBlock;
  reuploaded: boolean;
  warning?: string;
}

/**
 * Gwarantuje, że blok ma ŻYWY adres zdjęcia w Allegro — wołane RAZ na job,
 * nie na ofertę.
 *
 * Allegro kasuje wgrany plik, który nie trafił do żadnej oferty (`expiresAt`
 * z `POST /sale/images`), a blok potrafi leżeć w bibliotece tygodniami. Dlatego
 * trzymamy oryginał (`content-block-source:{blockId}`) i w razie potrzeby
 * wgrywamy go ponownie.
 *
 * ⚠️ Ponowny upload ZMIENIA fingerprint bloku, ale NIE psuje wycofywania
 * wcześniejszych zastosowań — każde z nich ma własną kotwicę `anchorImageUrl`
 * zapisaną w chwili zastosowania.
 */
export async function ensureBlockImage(
  accountId: string,
  block: ContentBlock,
): Promise<EnsureImageOutcome> {
  if (!blockNeedsImage(block.type)) return { block, reuploaded: false };

  if (block.imageUrl && (await imageIsAlive(block.imageUrl))) {
    return { block, reuploaded: false };
  }

  const source = await getBlockSource(block.id);
  if (!source?.data) {
    throw new AllegroError(
      block.imageUrl
        ? "Zdjęcia bloku nie ma już w Allegro, a w magazynie brakuje oryginału pliku. Wgraj zdjęcie ponownie w edytorze bloku."
        : "Blok wymaga zdjęcia, a żadne nie zostało wgrane.",
      400,
      "block_image_missing",
    );
  }
  if (!isAllegroImageType(source.contentType)) {
    throw new AllegroError(
      `Zapisany oryginał ma typ „${source.contentType}", którego Allegro nie przyjmuje.`,
      400,
      "image_unsupported_type",
    );
  }

  const bytes = Buffer.from(source.data, "base64");
  const uploaded = await uploadOfferImageBinary({
    accountId,
    data: bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
    contentType: source.contentType as AllegroImageType,
  });

  const next: ContentBlock = {
    ...block,
    imageUrl: uploaded.url,
    updatedAt: Date.now(),
  };
  next.fingerprint = sectionFingerprint(buildBlockSection(next));

  return {
    block: next,
    reuploaded: true,
    warning:
      "Zdjęcia bloku nie było już w Allegro — wgrano je ponownie z zapisanego oryginału.",
  };
}

// ---- Wspólne ----------------------------------------------------------------

function statusProblem(status: string): string | null {
  const upper = String(status ?? "").toUpperCase();
  if (!upper) return null; // brak statusu nie wyklucza — jak przy duplikatach
  if (EDITABLE_STATUSES.has(upper)) return null;
  if (upper === "ENDED") {
    return "Oferta jest zakończona — opisu zakończonej oferty nie zmieniamy.";
  }
  return `Oferta ma status „${upper}", przy którym nie edytujemy opisu.`;
}

/**
 * Zapis + POTWIERDZENIE. Zwraca `true`, gdy odczyt po zapisie pokazał
 * oczekiwany układ sekcji.
 *
 * Przy braku zgodności czekamy `CONFIRM_RETRY_MS` i czytamy DRUGI raz —
 * polecenia Allegro bywają przetwarzane asynchronicznie, a zgłaszanie
 * „niepotwierdzone" dla operacji, która właśnie się kończy, byłoby fałszywym
 * alarmem. Dopiero druga niezgodność jest wynikiem.
 */
async function patchAndConfirm(
  accountId: string,
  offerId: string,
  next: AllegroDescription,
  expects: (description: AllegroDescription | null) => boolean,
): Promise<{ confirmed: boolean; note?: string }> {
  // Poza warunkiem operacji (blok jest / zniknął) odczyt musi pokazać CAŁY wysłany opis
  // (audyt 10.12, W10) — inaczej zgubiona cudza sekcja kończyła się raportem „ok”.
  let readDiff: string | null = null;
  // 5xx / brak odpowiedzi = stan nieznany: NIE rzucamy przed odczytem — wywołujący zapisze
  // wpis PENDING, więc blok, który mógł wejść do oferty, da się potem sprawdzić i wycofać
  // (audyt 10.11, H4). Odmowa 4xx nadal jest wyjątkiem (zapisu nie było).
  const sendNote = await patchOfferDescriptionOrUnknown(accountId, offerId, next);

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await sleep(CONFIRM_RETRY_MS);
    try {
      const after = await getOfferDescription(accountId, offerId);
      if (expects(after.description)) {
        readDiff = describeReadBackDiff(next, after.description);
        if (!readDiff) return { confirmed: true };
      } else {
        readDiff = null;
      }
    } catch (err) {
      if (attempt === 2) {
        const msg = err instanceof Error ? `Nie udało się odczytać oferty po zapisie: ${err.message}` : "Nie udało się odczytać oferty po zapisie.";
        return { confirmed: false, note: sendNote ? `${sendNote} ${msg}` : msg };
      }
    }
  }
  if (readDiff) {
    return {
      confirmed: false,
      note: `Zmiana bloku jest w opisie, ale reszta opisu różni się od wysłanej (${readDiff}) — mogła go równolegle zmienić inna osoba albo Allegro. Nie potwierdzam.`,
    };
  }
  return {
    confirmed: false,
    note: sendNote
      ? `${sendNote} Odczyt oferty nie pokazuje zmiany — mogła nie dojść.`
      : "Allegro przyjęło zmianę, ale odczyt oferty jej nie potwierdził.",
  };
}

function countSectionsWithFingerprint(
  description: AllegroDescription | null,
  fingerprint: string,
): number {
  return (description?.sections ?? []).filter(
    (s) => sectionFingerprint(s) === fingerprint,
  ).length;
}

export function anchorsFor(
  block: ContentBlock,
  section: DescriptionSection,
): Pick<BlockApplication, "anchorImageUrl" | "anchorText"> {
  if (blockNeedsImage(block.type)) {
    return { anchorImageUrl: block.imageUrl };
  }
  const textItem = section.items.find((i) => i.type === "TEXT");
  return { anchorText: textItem?.type === "TEXT" ? textItem.content : undefined };
}

// ---- Dodawanie bloku ---------------------------------------------------------

export interface ApplyBlockOptions {
  accountId: string;
  block: ContentBlock;
  offerId: string;
  position: BlockPosition;
  dryRun: boolean;
}

/**
 * Dodaje blok do JEDNEJ oferty. Kolejność kroków jest istotna i wynika
 * z zasad domu — patrz nagłówek pliku.
 */
export async function applyBlockToOffer(
  opts: ApplyBlockOptions,
): Promise<BlockOperationOutcome> {
  const { accountId, block, offerId, position, dryRun } = opts;
  const warnings: string[] = [];

  // 1. Świeży odczyt oferty — nigdy z cache'u.
  const current = await getOfferDescription(accountId, offerId);
  const base: BlockOperationOutcome = {
    offerId: current.offerId,
    offerName: current.name,
    result: "skipped",
    warnings,
  };

  if (current.unsupported) {
    return { ...base, message: current.unsupported };
  }
  const badStatus = statusProblem(current.status);
  if (badStatus) return { ...base, message: badStatus };

  // 2. Idempotencja wobec EWIDENCJI.
  const existing = await getApplication(block.id, offerId, accountId);
  if (existing && blocksReapply(existing.status)) {
    return {
      ...base,
      message:
        existing.status === "ORPHANED" || existing.status === "MANUAL_REVIEW"
          ? "Blok ma w tej ofercie wpis wymagający ręcznej decyzji — dopóki go nie rozstrzygniesz, nie dodaję bloku ponownie."
          : "Blok jest już zastosowany w tej ofercie — pomijam, żeby go nie zdublować.",
    };
  }

  // 3. Idempotencja wobec RZECZYWISTOŚCI — zabezpieczenie na wypadek rozjazdu
  //    ewidencji (np. blok dodany ręcznie albo wpis skasowany).
  const section = buildBlockSection(block);
  const fingerprint = sectionFingerprint(section);
  if (countSectionsWithFingerprint(current.description, fingerprint) > 0) {
    return {
      ...base,
      message:
        "Identyczna sekcja jest już w opisie tej oferty (choć nie ma jej w ewidencji) — pomijam, żeby nie zdublować treści.",
    };
  }

  // 4. Budowa i BRAMKA.
  const { description: next, sectionIndex } = insertBlockSection(
    current.description,
    section,
    position,
  );
  const gate = verifyOnlyChange(current.description, next, {
    kind: "insert",
    index: sectionIndex,
    fingerprint,
  });
  if (gate) return { ...base, result: "error", message: gate };

  // 5. Walidacja formatu Allegro — PRZED wysyłką, nie po odmowie.
  const problems = validateDescriptionPayload(next, [
    ...collectImageUrls(current.description),
    ...(block.imageUrl ? [block.imageUrl] : []),
  ]);
  if (problems.length > 0) {
    return {
      ...base,
      result: "error",
      message: `Opis nie przeszedłby walidacji Allegro: ${problems.slice(0, 3).join(" • ")}`,
    };
  }
  warnings.push(...describeDescriptionSize(next));

  if (dryRun) {
    return {
      ...base,
      result: "dry-run",
      sectionIndex,
      before: current.description,
      after: next,
      message: `PATCH /sale/product-offers/${offerId} → opis: ${current.description?.sections.length ?? 0} → ${next.sections.length} sekcji, blok na pozycji ${sectionIndex + 1}.`,
    };
  }

  // 6. Kopia PRZED zmianą (best-effort — brak kopii nie blokuje operacji).
  const hasSnapshot = await saveBlockSnapshot({
    blockId: block.id,
    offerId: current.offerId,
    accountId,
    before: current.description,
    after: next,
    timestamp: Date.now(),
  });
  if (!hasSnapshot) {
    warnings.push(
      "Nie udało się zapisać kopii opisu — zmiana poszła, ale nie będzie jej podglądu w historii.",
    );
  }

  // 7. Zapis + POTWIERDZENIE.
  const { confirmed, note } = await patchAndConfirm(
    accountId,
    offerId,
    next,
    (after) => countSectionsWithFingerprint(after, fingerprint) > 0,
  );

  const record: BlockApplication = {
    blockId: block.id,
    offerId: current.offerId,
    accountId,
    offerName: current.name,
    position,
    sectionIndex,
    sectionFingerprint: fingerprint,
    ...anchorsFor(block, section),
    status: confirmed ? "APPLIED" : "PENDING",
    appliedAt: Date.now(),
    hasSnapshot,
    lastError: confirmed ? undefined : note,
  };
  await upsertApplications(block.id, [record]);

  if (!confirmed) {
    console.error("[blocks] PATCH opisu bez potwierdzenia", {
      offerId,
      blockId: block.id,
      note,
    });
  }

  return {
    ...base,
    result: confirmed ? "ok" : "pending",
    sectionIndex,
    message: confirmed
      ? `Blok dodany na pozycji ${sectionIndex + 1} z ${next.sections.length}.`
      : `${note ?? "Brak potwierdzenia zapisu."} Sprawdź ofertę przed ponowieniem.`,
  };
}

// ---- Aktualizacja bloku w ofertach (D-12) -----------------------------------

export interface UpdateBlockOptions {
  accountId: string;
  /** Blok z AKTUALNĄ treścią (po edycji w bibliotece). */
  block: ContentBlock;
  offerId: string;
  dryRun: boolean;
}

/**
 * Podmienia w opisie JEDNEJ oferty starą wersję bloku na aktualną (D-12, 21.10).
 *
 * Do tej pory po edycji bloku, który już wisiał w ofertach, zostawało „wycofaj
 * wszędzie i dodaj ponownie” (`block_stale`). Teraz sekcja jest odnajdywana TĄ
 * SAMĄ kaskadą co przy wycofywaniu (fingerprint ze zastosowania → kotwica
 * zdjęcia/tekstu), a zapis przechodzi przez bramkę `replace`: ta sama liczba
 * sekcji, zmieniona DOKŁADNIE ta jedna, wszystkie inne bez zmian.
 *
 * Zasady jak w całym module:
 *  - opis czytany świeżo; niejednoznaczne odnalezienie = opis NIETKNIĘTY,
 *    oferta do ręcznej decyzji (status ewidencji BEZ zmian — dalej rozjechany),
 *  - zapis potwierdzany odczytem; brak potwierdzenia = PENDING ze STARYM
 *    odciskiem (ponowienie znajdzie którąkolwiek wersję i dokończy),
 *  - galerii (pole `images`) nie ruszamy — dodawanie bloku też jej nie rusza.
 */
export async function updateBlockInOffer(opts: UpdateBlockOptions): Promise<BlockOperationOutcome> {
  const { accountId, block, offerId, dryRun } = opts;
  const warnings: string[] = [];

  const record = await getApplication(block.id, offerId, accountId);
  if (!record || !isActiveApplication(record.status)) {
    return {
      offerId,
      offerName: record?.offerName,
      result: "skipped",
      warnings,
      message: "Blok nie jest aktywny w tej ofercie — nie ma czego aktualizować.",
    };
  }
  if (record.sectionFingerprint === block.fingerprint) {
    return {
      offerId,
      offerName: record.offerName,
      result: "skipped",
      warnings,
      message: "Oferta ma już aktualną wersję bloku.",
    };
  }

  const current = await getOfferDescription(accountId, offerId);
  const base: BlockOperationOutcome = {
    offerId: current.offerId,
    offerName: current.name || record.offerName,
    result: "skipped",
    warnings,
  };
  if (current.unsupported) return { ...base, message: current.unsupported };
  const badStatus = statusProblem(current.status);
  if (badStatus) return { ...base, message: badStatus };

  const section = buildBlockSection(block);
  const fingerprint = sectionFingerprint(section);
  const newAlready = countSectionsWithFingerprint(current.description, fingerprint);

  const found = locateBlockSection({
    description: current.description,
    expectedFingerprint: record.sectionFingerprint,
    recordedIndex: record.sectionIndex,
    imageUrl: record.anchorImageUrl,
    contentHtml: record.anchorText,
    blockItemCount: section.items.length,
  });

  // Ponowienie po niepotwierdzonym zapisie: starej wersji (po odcisku) już nie
  // ma, a nowa jest w opisie — wystarczy poprawić ewidencję, bez zapisu do Allegro.
  // Sprawdzane PRZED kaskadą wyniku: podobieństwo tekstu (≥ 0,9) uznałoby nową
  // wersję za „zmodyfikowaną starą” i próbowało ją podmienić na samą siebie.
  const oldStill = countSectionsWithFingerprint(current.description, record.sectionFingerprint);
  const foundIsNew =
    !found.manual && found.index >= 0 &&
    sectionFingerprint((current.description?.sections ?? [])[found.index]) === fingerprint;
  const foundOther = !found.manual && found.index >= 0 && !foundIsNew;
  if (newAlready >= 1 && foundOther) {
    // W opisie jest już nowa wersja ORAZ inna sekcja wyglądająca na starą —
    // podmiana dałaby dwie kopie nowej wersji. Opisu nie ruszamy.
    return {
      ...base,
      result: "manual",
      strategy: found.strategy,
      message: `W opisie jest już aktualna wersja bloku, a sekcja nr ${found.index + 1} wygląda na jego starszą wersję — przejrzyj ofertę ręcznie.`,
    };
  }
  if (newAlready === 1 && (oldStill === 0 || foundIsNew)) {
    const index = (current.description?.sections ?? []).findIndex((s) => sectionFingerprint(s) === fingerprint);
    if (!dryRun) {
      await upsertApplications(block.id, [
        {
          ...record,
          sectionIndex: index,
          sectionFingerprint: fingerprint,
          ...anchorsFor(block, section),
          status: "APPLIED",
          lastError: undefined,
        },
      ]);
    }
    return {
      ...base,
      result: dryRun ? "dry-run" : "ok",
      sectionIndex: index,
      message: "Oferta ma już nową wersję bloku (np. po wcześniejszym, niepotwierdzonym zapisie) — poprawiono tylko ewidencję.",
    };
  }

  if (found.manual || found.index < 0) {
    // 🔴 OPISU NIE RUSZAMY — jak przy wycofywaniu.
    return { ...base, result: "manual", strategy: found.strategy, message: found.note };
  }
  if (found.extraMatches.length > 0) {
    warnings.push(
      `W opisie są jeszcze ${found.extraMatches.length} sekcje o treści starej wersji (pozycje ${found.extraMatches.map((i) => i + 1).join(", ")}) — aktualizuję tylko jedną, przejrzyj ofertę.`,
    );
  }

  const next = replaceSectionAt(current.description!, found.index, section);
  const gate = verifyOnlyChange(current.description, next, { kind: "replace", index: found.index, fingerprint });
  if (gate) return { ...base, result: "error", message: gate };

  const problems = validateDescriptionPayload(next, [
    ...collectImageUrls(current.description),
    ...(block.imageUrl ? [block.imageUrl] : []),
  ]);
  if (problems.length > 0) {
    return {
      ...base,
      result: "error",
      message: `Opis nie przeszedłby walidacji Allegro: ${problems.slice(0, 3).join(" • ")}`,
    };
  }

  if (dryRun) {
    return {
      ...base,
      result: "dry-run",
      strategy: found.strategy,
      sectionIndex: found.index,
      before: current.description,
      after: next,
      message: `${found.note} PATCH podmieniłby sekcję nr ${found.index + 1} na aktualną wersję bloku (${next.sections.length} sekcji bez zmian liczby).`,
    };
  }

  const hasSnapshot = await saveBlockSnapshot({
    blockId: block.id,
    offerId: current.offerId,
    accountId,
    before: current.description,
    after: next,
    timestamp: Date.now(),
  });

  const { confirmed, note } = await patchAndConfirm(
    accountId,
    offerId,
    next,
    (after) =>
      (after?.sections.length ?? -1) === next.sections.length &&
      countSectionsWithFingerprint(after, fingerprint) === newAlready + 1,
  );

  await upsertApplications(block.id, [
    confirmed
      ? {
          ...record,
          sectionIndex: found.index,
          sectionFingerprint: fingerprint,
          ...anchorsFor(block, section),
          status: "APPLIED",
          hasSnapshot: hasSnapshot || record.hasSnapshot,
          lastError: undefined,
        }
      : { ...record, status: "PENDING", hasSnapshot: hasSnapshot || record.hasSnapshot, lastError: note },
  ]);
  if (!confirmed) {
    console.error("[blocks] PATCH opisu bez potwierdzenia (aktualizacja)", { offerId, blockId: block.id, note });
  }

  return {
    ...base,
    result: confirmed ? "ok" : "pending",
    strategy: found.strategy,
    sectionIndex: found.index,
    message: confirmed
      ? `Blok zaktualizowany (sekcja nr ${found.index + 1}). ${found.note}`
      : `${note ?? "Brak potwierdzenia zapisu."} Sprawdź ofertę przed ponowieniem.`,
  };
}

// ---- Wycofywanie bloku -------------------------------------------------------

export interface RemoveBlockOptions {
  accountId: string;
  block: ContentBlock;
  offerId: string;
  dryRun: boolean;
  /**
   * Czy zdjąć zdjęcie bloku także z GALERII oferty (pole `images`).
   * Domyślnie `false` — krok jest destrukcyjny i musi być poproszony wprost.
   */
  removeGalleryImage?: boolean;
}

/**
 * Sprząta zdjęcie bloku z GALERII oferty (`images`).
 *
 * 🔴 DLACZEGO TO OSOBNY KROK: galeria i opis to DWA NIEZALEŻNE pola oferty
 * (CLAUDE.md sekcja 5 — „trzy niezależne źródła zdjęć"). `applyBlockToOffer`
 * i `removeBlockFromOffer` patchują WYŁĄCZNIE `description`, więc zdjęcie,
 * które trafiło do galerii, zostaje tam po wycofaniu bloku. Zgłoszone przez
 * użytkownika: „wycofuję zmianę graficzną, a ona zostaje w galerii".
 *
 * 🔴 CZEGO TA FUNKCJA NIE ROBI — i nie ma robić:
 *  - nie zgaduje. Usuwa WYŁĄCZNIE adresy identyczne (po kanonizacji) z adresem
 *    zdjęcia bloku zapisanym w ewidencji albo w samym bloku. Zdjęcie „podobne"
 *    zostaje nietknięte;
 *  - nie rusza MINIATURY (pozycja 1). Zdjęcie bloku nie ma prawa być główną
 *    fotografią produktu, a gdyby nią było, skasowanie go zmieniłoby wygląd
 *    oferty na liście wyników Allegro;
 *  - nie zostawia oferty BEZ zdjęć — Allegro takiej oferty nie przyjmie;
 *  - **NIGDY nie przerywa wycofywania bloku.** Wycofanie z opisu jest
 *    operacją nadrzędną; nieudane sprzątnięcie galerii jest raportowane,
 *    nie rzucane. Ta sama zasada co przy kopii stanów w HARD_END.
 */
async function removeBlockImageFromGallery(opts: {
  accountId: string;
  offerId: string;
  /** Adresy uznane za „zdjęcie tego bloku" (ewidencja + bieżący blok). */
  candidateUrls: string[];
  dryRun: boolean;
}): Promise<BlockGalleryOutcome> {
  const wanted = new Set(
    opts.candidateUrls.filter(Boolean).map((u) => canonicalImageUrl(u)),
  );
  if (wanted.size === 0) {
    return { state: "skipped", message: "Blok nie ma zdjęcia — galerii nie ruszam." };
  }

  try {
    const info = await getOfferImages(opts.accountId, opts.offerId);

    if (info.usesCatalogImages) {
      return {
        state: "skipped",
        message:
          "Oferta korzysta ze zdjęć z KARTY PRODUKTU — galerii nie da się zmienić z poziomu oferty.",
      };
    }

    const matched = info.images.filter((url) => wanted.has(canonicalImageUrl(url)));
    if (matched.length === 0) {
      return {
        state: "not-present",
        message: "Zdjęcia bloku nie było w galerii oferty — nie było czego usuwać.",
      };
    }
    if (matched.length >= info.images.length) {
      return {
        state: "skipped",
        urls: matched,
        message:
          "Zdjęcie bloku jest JEDYNYM zdjęciem w galerii — usunięcie zostawiłoby ofertę bez zdjęć. Pomijam.",
      };
    }
    if (matched.includes(info.images[0])) {
      return {
        state: "skipped",
        urls: matched,
        message:
          "Zdjęcie bloku stoi na pozycji 1 (MINIATURA oferty) — nie usuwam go automatycznie. Zdejmij je ręcznie w zakładce „Analiza zaśmieconych ofert”.",
      };
    }

    if (opts.dryRun) {
      return {
        state: "would-remove",
        urls: matched,
        message: `Z galerii ubyłoby ${matched.length} ${matched.length === 1 ? "zdjęcie" : "zdjęcia"} (zostałoby ${info.images.length - matched.length}).`,
      };
    }

    const res = await removeOfferImages({
      accountId: opts.accountId,
      offerId: opts.offerId,
      removeUrls: matched,
      // Miniatura jest już odsiana wyżej; ta flaga zostaje na „nie" jako
      // druga, niezależna bariera po stronie `lib/allegro.ts`.
      allowThumbnailRemoval: false,
    });

    if (!res.confirmed) {
      console.error("[blocks] zdjęcie bloku NIE zniknęło z galerii", {
        offerId: opts.offerId,
        stillPresent: res.stillPresent,
        note: res.note,
      });
      return {
        state: "unconfirmed",
        urls: matched,
        message: `Allegro NIE potwierdziło usunięcia zdjęcia z galerii${res.note ? `: ${res.note}` : ""}. Sprawdź ofertę.`,
      };
    }
    return {
      state: "removed",
      urls: matched,
      message: `Z galerii usunięto ${res.removed} ${res.removed === 1 ? "zdjęcie" : "zdjęcia"} — potwierdzone odczytem.`,
    };
  } catch (err) {
    return {
      state: "failed",
      message: `Nie udało się posprzątać galerii: ${
        err instanceof Error ? err.message : "nieznany błąd"
      }. Blok został wycofany z OPISU — zdjęcie zdejmij ręcznie.`,
    };
  }
}

/**
 * Wycofuje blok z JEDNEJ oferty.
 *
 * Kotwice bierzemy Z EWIDENCJI (`anchorImageUrl` / `anchorText`), a nie
 * z bieżącej treści bloku — dzięki temu wycofanie działa także wtedy, gdy blok
 * po opublikowaniu edytowano albo gdy jego zdjęcie wgrano do Allegro ponownie.
 */
export async function removeBlockFromOffer(
  opts: RemoveBlockOptions,
): Promise<BlockOperationOutcome> {
  const { accountId, block, offerId, dryRun } = opts;
  const warnings: string[] = [];

  const record = await getApplication(block.id, offerId, accountId);
  if (!record) {
    return {
      offerId,
      result: "skipped",
      warnings,
      message: "Ten blok nie jest zapisany jako zastosowany w tej ofercie.",
    };
  }
  if (record.status === "REMOVED") {
    return {
      offerId,
      offerName: record.offerName,
      result: "skipped",
      warnings,
      message: "Blok został już wcześniej wycofany z tej oferty.",
    };
  }

  const current = await getOfferDescription(accountId, offerId);
  const base: BlockOperationOutcome = {
    offerId: current.offerId,
    offerName: current.name || record.offerName,
    result: "skipped",
    warnings,
  };

  if (current.unsupported) return { ...base, message: current.unsupported };
  const badStatus = statusProblem(current.status);
  if (badStatus) return { ...base, message: badStatus };

  // Kaskada — czysta funkcja, cztery ścieżki.
  const found = locateBlockSection({
    description: current.description,
    expectedFingerprint: record.sectionFingerprint,
    recordedIndex: record.sectionIndex,
    imageUrl: record.anchorImageUrl,
    contentHtml: record.anchorText,
    // Kształt AKTUALNEGO bloku: sekcja ze zdjęciem bloku i większą liczbą elementów
    // = treść dopisana ręcznie → do decyzji człowieka (audyt 10.11, L32).
    blockItemCount: buildBlockSection(block).items.length,
  });

  if (found.manual || found.index < 0) {
    // 🔴 OPISU NIE RUSZAMY. Lepiej zostawić jeden blok za dużo niż skasować
    //    komuś treść oferty.
    if (!dryRun) {
      await upsertApplications(block.id, [
        {
          ...record,
          status: found.strategy === "none" && found.extraMatches.length === 0
            ? "ORPHANED"
            : "MANUAL_REVIEW",
          removalStrategy: found.strategy,
          lastError: found.note,
        },
      ]);
    }
    return {
      ...base,
      result: "manual",
      strategy: found.strategy,
      message: found.note,
    };
  }

  if (found.extraMatches.length > 0) {
    warnings.push(
      `W opisie zostają jeszcze ${found.extraMatches.length} sekcje o tej samej treści (pozycje ${found.extraMatches.map((i) => i + 1).join(", ")}) — przejrzyj ofertę.`,
    );
  }

  const next = removeSectionAt(current.description!, found.index);
  const gate = verifyOnlyChange(current.description, next, {
    kind: "remove",
    index: found.index,
  });
  if (gate) return { ...base, result: "error", message: gate };

  const problems = validateDescriptionPayload(
    next,
    collectImageUrls(current.description),
  );
  if (problems.length > 0) {
    return {
      ...base,
      result: "error",
      message: `Opis po usunięciu bloku nie przeszedłby walidacji Allegro: ${problems.slice(0, 3).join(" • ")}`,
    };
  }

  // Adresy uznane za „zdjęcie tego bloku". KOTWICA Z EWIDENCJI ma pierwszeństwo
  // — blok mógł być po zastosowaniu edytowany albo jego zdjęcie wgrane do
  // Allegro ponownie (wtedy `block.imageUrl` wskazuje już inny plik).
  const blockImageUrls = [record.anchorImageUrl, block.imageUrl].filter(
    (u): u is string => Boolean(u),
  );
  const wantsGalleryCleanup =
    opts.removeGalleryImage === true && blockImageUrls.length > 0;

  if (dryRun) {
    const gallery = wantsGalleryCleanup
      ? await removeBlockImageFromGallery({
          accountId,
          offerId,
          candidateUrls: blockImageUrls,
          dryRun: true,
        })
      : undefined;
    return {
      ...base,
      result: "dry-run",
      strategy: found.strategy,
      sectionIndex: found.index,
      before: current.description,
      after: next,
      gallery,
      message: `${found.note} PATCH usunąłby sekcję nr ${found.index + 1}; zostałoby ${next.sections.length} sekcji.`,
    };
  }

  const hasSnapshot = await saveBlockSnapshot({
    blockId: block.id,
    offerId: current.offerId,
    accountId,
    before: current.description,
    after: next,
    timestamp: Date.now(),
  });

  // Potwierdzeniem jest ZNIKNIĘCIE sekcji o tym fingerprincie… ale tylko gdy
  // wycięliśmy ją po fingerprincie. Przy wariancie zmodyfikowanym (kotwica
  // zdjęcia / tekstu) fingerprintu w opisie i tak nie było, więc sprawdzamy
  // liczbę sekcji.
  const expectedCount = next.sections.length;
  const byFingerprint =
    found.strategy === "fingerprint" || found.strategy === "fingerprint-multi";
  const expectedFingerprintCount = byFingerprint
    ? countSectionsWithFingerprint(current.description, record.sectionFingerprint) - 1
    : 0;

  const { confirmed, note } = await patchAndConfirm(
    accountId,
    offerId,
    next,
    (after) =>
      (after?.sections.length ?? -1) === expectedCount &&
      countSectionsWithFingerprint(after, record.sectionFingerprint) ===
        expectedFingerprintCount,
  );

  await upsertApplications(block.id, [
    {
      ...record,
      status: confirmed ? "REMOVED" : "PENDING",
      removedAt: confirmed ? Date.now() : undefined,
      removalStrategy: found.strategy,
      hasSnapshot: hasSnapshot || record.hasSnapshot,
      lastError: confirmed ? undefined : note,
    },
  ]);

  if (!confirmed) {
    console.error("[blocks] PATCH opisu bez potwierdzenia (wycofywanie)", {
      offerId,
      blockId: block.id,
      strategy: found.strategy,
      note,
    });
  }

  // 🔴 GALERIĘ sprzątamy DOPIERO po POTWIERDZONYM wycofaniu z opisu.
  // Gdyby opis się nie zmienił, a zdjęcie zniknęło z galerii, oferta zostałaby
  // z sekcją opisu wskazującą na nieistniejący plik — czyli w stanie gorszym
  // niż przed operacją. Kolejność „najpierw opis, potem galeria" jest wiążąca.
  let gallery: BlockGalleryOutcome | undefined;
  if (wantsGalleryCleanup) {
    if (!confirmed) {
      gallery = {
        state: "skipped",
        message:
          "Galerii nie ruszam, bo wycofanie z OPISU nie zostało potwierdzone — najpierw musi zniknąć sekcja.",
      };
    } else {
      gallery = await removeBlockImageFromGallery({
        accountId,
        offerId,
        candidateUrls: blockImageUrls,
        dryRun: false,
      });
      if (gallery.state !== "removed" && gallery.state !== "not-present") {
        warnings.push(`Galeria: ${gallery.message}`);
      }
    }
  }

  return {
    ...base,
    result: confirmed ? "ok" : "pending",
    strategy: found.strategy,
    sectionIndex: found.index,
    gallery,
    message: confirmed
      ? `${found.note} Zostało ${next.sections.length} sekcji.` +
        (gallery?.state === "removed" ? ` ${gallery.message}` : "")
      : `${note ?? "Brak potwierdzenia zapisu."} Sprawdź ofertę przed ponowieniem.`,
  };
}
