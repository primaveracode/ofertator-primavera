/**
 * „Zmiana zdjęć po EAN" — ETAP 4: zapis zdjęć w ofertach i cofanie.
 * WARSTWA SERWEROWA — jedyne miejsce zakładki 09, które ZAPISUJE w Allegro.
 *
 * Zapis jednej oferty (zasady domu nr 1, 2, 5):
 *  1. świeży odczyt oferty; galeria inna niż w podglądzie → `stale`, NIC nie zapisujemy
 *     (plan liczono na starej galerii — zapis skasowałby czyjąś zmianę),
 *  2. tryb próbny kończy się tutaj,
 *  3. kopia listy zdjęć (`image-backup.{konto}.{oferta}`, powód `ean-photo`) — bez niej nie ruszamy,
 *  4. `patchOfferImages` (PATCH tylko `images` + odczyt potwierdzający + idempotentna powtórka),
 *     a `ok` tylko przy zgodnym ZBIORZE i KOLEJNOŚCI (miniatura to pierwsze zdjęcie),
 *  5. opcjonalnie podmiana tego samego zdjęcia w OPISIE (decyzja 6.2-2 A) — po potwierdzeniu galerii,
 *     z własnym odczytem potwierdzającym; jej porażka nie unieważnia zmiany galerii,
 *  6. odczyt końcowy: „inne pola bez zmian" (tytuł, cena, kategoria, parametry, opis),
 *  7. poprawka indeksu EAN.
 *
 * Cofnięcie: galeria wraca DOKŁADNIE do kopii (`restoreOfferImagesFromBackup`),
 * ale tylko wtedy, gdy oferta ma nadal galerię z naszej publikacji — inaczej
 * cofnięcie skasowałoby późniejsze zmiany (`stale`).
 */
import {
  AllegroError,
  allegroFetchForAccount,
  getAllegroConfig,
  patchOfferImages,
  readAllegroError,
  restoreOfferImagesFromBackup,
} from "@/lib/allegro";
import { extractIndexRecord, imageId, isIndexedStatus } from "@/lib/ean-index";
import { patchIndex } from "@/lib/ean-index-search";
import type { OpItem, OpItemDescription, OpItemUndo, OpRecord } from "@/lib/ean-photo-history";
import {
  changedFields,
  descriptionReplacements,
  isAllegroImageUrl,
  offerFingerprint,
  sameGallery,
  undoCheck,
  verifyGallery,
  type DescriptionReplacement,
  type OfferFingerprint,
} from "@/lib/ean-photo-publish";
import { saveImageBackup } from "@/lib/image-backup-store";
import { collectImageUrls, getOfferDescription, replaceDescriptionImage } from "@/lib/offer-description";
import { listAccounts } from "@/lib/token-store";
import { runWithConcurrency } from "@/lib/concurrency";
import { MAX_OFFER_IMAGES } from "@/lib/thumbnail-config";
import { multipackMessage, multipackReason } from "@/lib/thumbnail-multipack";

/** Ile kont zapisujemy naraz w jednej paczce (oferty jednego konta — po kolei). */
const ACCOUNT_CONCURRENCY = 4;

export interface ApplyItemInput {
  accountId: string;
  offerId: string;
  /** Galeria, na której liczono plan (z podglądu). */
  expected: string[];
  /** Galeria do wysłania (adresy wgrane na TO konto). */
  target: string[];
  /** Podmiana w opisie: identyfikator starego pliku → adres nowego (puste = bez opisu). */
  description?: Array<{ oldId: string; newUrl: string }>;
}

export interface ApplyItemResult extends OpItem {
  dryRun: boolean;
}

interface RawRead {
  raw: unknown;
  images: string[];
  name: string;
  status: string;
}

const toUrl = (img: unknown): string | null => {
  if (typeof img === "string") return img;
  const u = (img as { url?: unknown })?.url;
  return typeof u === "string" ? u : null;
};

async function readRaw(accountId: string, offerId: string): Promise<RawRead> {
  const res = await allegroFetchForAccount(accountId, `/sale/product-offers/${encodeURIComponent(offerId)}`, { method: "GET" });
  if (res.status === 404) throw new AllegroError("Oferty nie ma już w Allegro.", 404, "gone");
  if (res.status === 403) throw new AllegroError("Brak dostępu do oferty z tego konta.", 403, "denied");
  if (!res.ok) throw new AllegroError(`Nie udało się odczytać oferty: ${await readAllegroError(res)}`, res.status, "get_offer_failed");
  const raw = (await res.json()) as { images?: unknown; name?: unknown; publication?: { status?: unknown } };
  const images = Array.isArray(raw?.images) ? (raw.images as unknown[]).map(toUrl).filter((u): u is string => !!u) : [];
  return { raw, images, name: String(raw?.name ?? ""), status: String(raw?.publication?.status ?? "") };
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
  if (it.description?.some((d) => !isAllegroImageUrl(d.newUrl))) return "Nieprawidłowy adres zdjęcia do opisu.";
  return null;
}

/** Podmiana zdjęć w opisie z odczytem potwierdzającym. Nie rzuca — wynik do raportu. */
async function replaceInDescription(
  accountId: string,
  offerId: string,
  pairs: Array<{ oldId: string; newUrl: string }>,
): Promise<OpItemDescription | undefined> {
  if (pairs.length === 0) return undefined;
  let replaced: DescriptionReplacement[] = [];
  try {
    const desc = await getOfferDescription(accountId, offerId);
    replaced = descriptionReplacements(collectImageUrls(desc.description), pairs);
    if (replaced.length === 0) return undefined; // w opisie nie było tego zdjęcia
    for (const r of replaced) {
      await replaceDescriptionImage({ accountId, offerId, index: r.index, newUrl: r.newUrl });
    }
    const after = collectImageUrls((await getOfferDescription(accountId, offerId)).description);
    const confirmed = replaced.every((r) => after[r.index - 1] === r.newUrl);
    return confirmed
      ? { status: "ok", replaced }
      : { status: "pending", replaced, message: "Allegro przyjęło zmianę opisu, ale odczyt jej nie potwierdził — sprawdź opis oferty." };
  } catch (err) {
    return { status: "error", replaced, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Komunikat, gdy Allegro dołożyło do galerii zdjęcia spoza wysyłki. Logi 13.10
 * i 14.10: to zwykle POPRZEDNIE zdjęcie, które Allegro zostawia na końcu galerii
 * (najpewniej zdjęcie z karty produktu), a nie kopia nowego pliku — dawny tekst
 * „zwykle to samo zdjęcie było już w bazie” wprowadzał w błąd.
 */
export function extraMessage(extra: readonly string[], before: readonly string[]): string {
  const beforeIds = new Set(before.map((u) => imageId(u) ?? u));
  const left = extra.filter((u) => beforeIds.has(imageId(u) ?? u)).length;
  if (left === extra.length) {
    return `Zdjęcia zmienione (miniatura i kolejność potwierdzone). Allegro zostawiło poprzednie zdjęcie na końcu galerii (${left} zdj.) — zwykle to zdjęcie z karty produktu, którego z oferty nie da się usunąć.`;
  }
  return `Zdjęcia zmienione (miniatura i kolejność potwierdzone), ale Allegro dołożyło do galerii ${extra.length} zdj., których nie wysłaliśmy${left ? ` (w tym ${left} poprzednie — zwykle z karty produktu)` : ""}. Sprawdź galerię oferty.`;
}

/** Zapis zdjęć jednej oferty. Nie rzuca — każdy wynik trafia do raportu. */
/**
 * `keepMultipacks` (04.11, zapis z zakładki 08): oferta z sygnałem zestawu w tytule (odczyt z Allegro,
 * nie z przeglądarki) zostaje bez zmian — zdjęcia zestawów zostają takie, jakie są (decyzja użytkownika).
 */
export async function applyOfferPhotos(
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
  const set = opts.keepMultipacks ? multipackReason(pre.name) : null;
  if (set) return { ...withPre, status: "skipped", actual: pre.images, message: multipackMessage(set) };
  if (!sameGallery(pre.images, it.expected)) {
    return {
      ...withPre,
      status: "stale",
      message: "Galeria tej oferty zmieniła się od podglądu — nic nie zapisano. Odśwież z Allegro i sprawdź podgląd jeszcze raz.",
    };
  }
  if (sameGallery(pre.images, it.target)) {
    return { ...withPre, status: "skipped", actual: pre.images, message: "Galeria jest już taka jak docelowa — nic do zmiany." };
  }
  if (opts.dryRun) {
    return { ...withPre, status: "dry-run", message: "Tryb próbny — nic nie zapisano." };
  }

  let backupTimestamp: number;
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
  } catch (err) {
    return { ...withPre, message: `Nie udało się zapisać kopii zdjęć — zmiana wstrzymana: ${err instanceof Error ? err.message : String(err)}` };
  }
  const withBackup = { ...withPre, backupTimestamp };

  let outcome;
  try {
    outcome = await patchOfferImages(it.accountId, it.offerId, it.target, pre.images);
  } catch (err) {
    return { ...withBackup, message: err instanceof Error ? err.message : String(err) };
  }
  // Ocena PO IDENTYFIKATORACH PLIKÓW (`verifyGallery`), nie po pełnych adresach — 12.10 na
  // produkcji Allegro oddało wgrany plik (który był już w jego bazie) pod innym adresem i dołożyło
  // kopię, a porównanie adresów co do znaku meldowało „niepotwierdzone” przy udanym zapisie.
  const verdict = outcome.actualImages ? verifyGallery(it.target, outcome.actualImages) : null;
  const confirmed = verdict !== null && verdict.kind !== "mismatch";
  if (!verdict || verdict.kind !== "exact") {
    console.error("[ean-photos] galeria po zapisie inna niż wysłana", {
      offerId: it.offerId,
      konto: it.accountId,
      ocena: verdict?.kind ?? "brak odczytu",
      przed: pre.images,
      wyslano: it.target,
      poZapisie: outcome.actualImages,
      patchStatus: outcome.patchStatus,
    });
  }
  let result: ApplyItemResult = {
    ...withBackup,
    actual: outcome.actualImages,
    status: confirmed ? "ok" : "pending",
    message: !verdict
      ? outcome.note ?? "Allegro przyjęło zmianę, ale odczytu po zapisie nie udało się wykonać."
      : verdict.kind === "exact"
        ? "Zdjęcia zmienione — potwierdzone odczytem z Allegro."
        : verdict.kind === "extra"
          ? extraMessage(verdict.extra, pre.images)
          : !verdict.mainOk
            ? "Allegro przyjęło zmianę, ale miniatura po zapisie jest inna niż wysłana — sprawdź ofertę."
            : verdict.missing.length > 0
              ? `Allegro przyjęło zmianę, ale po zapisie brakuje ${verdict.missing.length} z wysłanych zdjęć — sprawdź ofertę.`
              : "Allegro przyjęło zmianę, ale ułożyło zdjęcia w innej kolejności niż wysłana — sprawdź ofertę.",
  };

  if (confirmed && it.description && it.description.length > 0) {
    const d = await replaceInDescription(it.accountId, it.offerId, it.description);
    if (d) result = { ...result, description: d };
  }

  try {
    const post = await readRaw(it.accountId, it.offerId);
    const ignore: (keyof OfferFingerprint)[] = result.description && result.description.replaced.length > 0 ? ["description"] : [];
    const changed = changedFields(offerFingerprint(pre.raw), offerFingerprint(post.raw), ignore);
    if (changed.length > 0) {
      result.otherChanged = changed;
      console.error("[ean-photos] inne pola oferty zmieniły się w trakcie", { offerId: it.offerId, pola: changed });
    }
    const rec = extractIndexRecord(post.raw, it.accountId, Date.now());
    await patchIndex(it.accountId, isIndexedStatus(rec.s) ? [rec] : [], isIndexedStatus(rec.s) ? [] : [rec.id]).catch(() => undefined);
  } catch {
    // Odczyt końcowy to dowód dodatkowy — wynik galerii jest już potwierdzony (albo nie) wyżej.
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

/** Cofa podmianę w opisie (nowe zdjęcie → stare), tylko tam, gdzie opis ma nadal nasze zdjęcie. */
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

export async function undoOfferPhotos(op: OpRecord, ref: { accountId: string; offerId: string }, dryRun: boolean): Promise<UndoItemResult> {
  const at = Date.now();
  const res = (status: OpItemUndo["status"], message: string): UndoItemResult => ({ ...ref, undo: { status, at, message } });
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
    const r = await restoreOfferImagesFromBackup({
      accountId: ref.accountId,
      offerId: ref.offerId,
      backupTimestamp: item.backupTimestamp,
      dryRun: false,
    });
    const desc = r.status === "ok" ? await undoDescription(ref.accountId, ref.offerId, item.description) : "";
    if (r.status === "ok") return res("ok", `Przywrócono galerię sprzed zmiany — potwierdzone odczytem z Allegro.${desc}`);
    if (r.status === "pending") return res("pending", r.message ?? "Allegro nie potwierdziło przywrócenia.");
    if (r.status === "error") return res("error", r.message ?? "Przywrócenie nie powiodło się.");
    return res("skipped", r.message ?? "Nic do przywrócenia.");
  } catch (err) {
    return res("error", err instanceof Error ? err.message : String(err));
  }
}
