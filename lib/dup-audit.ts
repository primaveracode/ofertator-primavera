/**
 * Duble na wszystkich kontach — CZYSTA logika raportu z indeksu ofert 09
 * (`docs/DUPLICATES_AUDIT.md`, Etap 0: definicja przyjęta 2026-11-03, D1–D3 = A).
 *
 * Wejście: wiersze indeksu (`EanIndexRow`) wszystkich kont. Wyjście: grupy dubli
 * (twarde / prawdopodobne) w obrębie konta i osobno EAN-y z ≥ 3 żywymi ofertami
 * na różnych kontach (ryzyko limitu Allegro — limit liczony na sprzedającego).
 *
 * Grupowanie po kluczu przez `Map` — O(n). Porównania par tylko wewnątrz grup
 * (zwykle 2–4 oferty) i wewnątrz kubełka tej samej miniatury bez EAN-u.
 *
 * Indeks nie ma opisu, więc zestaw rozpoznajemy WYŁĄCZNIE z tytułu — raport jest
 * pomiarem, nie podstawą do zamykania ofert (to robi 06 na świeżych danych).
 */
import {
  DEFAULT_DEDUP_CONFIG,
  detectSetSignals,
  findVariantDifferences,
  isLiveOffer,
  titleSimilarity,
  type SetDetectionConfig,
} from "@/lib/dedup-detect";
import type { EanIndexRow } from "@/lib/ean-index";
import { eanKey } from "@/lib/ean-search";

/** Wiersz indeksu z kontem (to, czego raport potrzebuje). */
export type AuditRow = Pick<EanIndexRow, "id" | "t" | "s" | "ean" | "pid" | "ext" | "th"> & {
  accountId: string;
  accountLabel: string;
};

/** Podstawa grupy: EAN (twardy) albo powód „prawdopodobnego”. */
export type AuditBasis = "ean" | "set" | "variant" | "product" | "signature" | "thumb";

export interface AuditGroup {
  /** Stabilny klucz grupy (konto + rodzaj + oferty). */
  key: string;
  accountId: string;
  accountLabel: string;
  kind: "hard" | "probable";
  basis: AuditBasis[];
  /** Wspólny EAN (GTIN bez dopełnienia), jeśli jest. */
  ean: string | null;
  offers: AuditRow[];
  /** Uzasadnienie po polsku, gotowe do pokazania. */
  reasons: string[];
}

export interface CrossAccountGroup {
  ean: string;
  total: number;
  accounts: Array<{ accountId: string; accountLabel: string; count: number }>;
}

export interface AccountAuditSummary {
  accountId: string;
  accountLabel: string;
  /** Wiersze indeksu konta (ACTIVE, ACTIVATING, INACTIVE). */
  indexed: number;
  /** Oferty żywe (ACTIVE / ACTIVATING / bez statusu). */
  live: number;
  hardGroups: number;
  hardOffers: number;
  /** Oferty ponad jedną w każdej grupie twardej — tyle byłoby do zakończenia. */
  hardSurplus: number;
  probableGroups: number;
  probableOffers: number;
}

export interface DupAuditReport {
  accounts: AccountAuditSummary[];
  groups: AuditGroup[];
  cross: CrossAccountGroup[];
  /** Kubełki tej samej miniatury pominięte w porównaniu tytułów (za duże). */
  skippedThumbBuckets: number;
}

/** Próg podobieństwa tytułów dla dubla prawdopodobnego (c) — miara z 06. */
export const AUDIT_TITLE_THRESHOLD = 0.9;
/** Ryzyko limitu Allegro: tyle żywych ofert tego samego EAN-u na różnych kontach. */
export const CROSS_ACCOUNT_MIN_OFFERS = 3;
/** Powyżej tylu ofert z tą samą miniaturą nie porównujemy par (zdjęcie zastępcze). */
export const THUMB_BUCKET_MAX = 300;

/** Słownik zestawów z 06, tylko tytuł (indeks nie ma opisu). Jeden obiekt — słownik kompiluje się raz. */
const TITLE_SET_CONFIG: SetDetectionConfig = { ...DEFAULT_DEDUP_CONFIG.set, scanDescription: false };

/** Klucz EAN do grupowania: GTIN-14; EAN z samych zer nie jest kodem produktu. */
export function auditEanKey(ean: string | null | undefined): string | null {
  const key = eanKey(ean);
  if (!key || /^0+$/.test(key)) return null;
  return key;
}

/** Sygnatura do porównań: bez wielkości liter i odstępów, min. 3 znaki (jak 09). */
export function signatureKey(ext: string | null | undefined): string | null {
  const s = String(ext ?? "").replace(/\s+/g, "").toLowerCase();
  return s.length >= 3 ? s : null;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const byId = (a: AuditRow, b: AuditRow) => a.id.localeCompare(b.id);

/** Sygnały zestawu i sprzeczne warianty w tytułach grupy (powody „prawdopodobnego”). */
function titleConflicts(offers: AuditRow[]): { basis: AuditBasis[]; reasons: string[] } {
  const basis: AuditBasis[] = [];
  const reasons: string[] = [];
  const sets = offers.filter((o) => detectSetSignals({ id: o.id, name: o.t }, TITLE_SET_CONFIG).length > 0);
  if (sets.length > 0) {
    basis.push("set");
    reasons.push(`zestaw w tytule: ${sets.map((o) => o.id).join(", ")}`);
  }
  const variant = new Set<string>();
  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      for (const d of findVariantDifferences(offers[i].t, offers[j].t)) variant.add(d.token);
    }
  }
  if (variant.size > 0) {
    basis.push("variant");
    reasons.push(`sprzeczny wariant w tytułach (${[...variant].slice(0, 6).join(", ")})`);
  }
  return { basis, reasons };
}

/** Grupy jednego konta (wiersze tylko żywe). */
function accountGroups(live: AuditRow[], skipped: { thumb: number }): AuditGroup[] {
  const groups: AuditGroup[] = [];
  const seen = new Map<string, AuditGroup>();
  const add = (g: Omit<AuditGroup, "key">) => {
    const ids = g.offers.map((o) => o.id).sort();
    const key = `${g.accountId}|${g.kind}|${ids.join(",")}`;
    const prev = seen.get(key);
    if (prev) {
      for (const b of g.basis) if (!prev.basis.includes(b)) prev.basis.push(b);
      for (const r of g.reasons) if (!prev.reasons.includes(r)) prev.reasons.push(r);
      return;
    }
    const group = { ...g, key, offers: [...g.offers].sort(byId) };
    seen.set(key, group);
    groups.push(group);
  };
  if (live.length < 2) return groups;
  const { accountId, accountLabel } = live[0];

  // ---- Ten sam EAN: twardy albo prawdopodobny (a) ----
  const byEan = new Map<string, AuditRow[]>();
  for (const o of live) {
    const k = auditEanKey(o.ean);
    if (k) push(byEan, k, o);
  }
  for (const offers of byEan.values()) {
    if (offers.length < 2) continue;
    const { basis, reasons } = titleConflicts(offers);
    add({
      accountId,
      accountLabel,
      kind: basis.length === 0 ? "hard" : "probable",
      basis: basis.length === 0 ? ["ean"] : basis,
      ean: offers[0].ean,
      offers,
      reasons: basis.length === 0 ? ["ten sam EAN, bez zestawu i bez sprzecznego wariantu w tytułach"] : reasons,
    });
  }

  // ---- (b) brak EAN-u + ta sama karta produktu albo sygnatura ----
  const byPid = new Map<string, AuditRow[]>();
  const bySig = new Map<string, AuditRow[]>();
  for (const o of live) {
    if (o.pid) push(byPid, o.pid, o);
    const s = signatureKey(o.ext);
    if (s) push(bySig, s, o);
  }
  const fromBucket = (offers: AuditRow[], basis: "product" | "signature", label: string) => {
    if (offers.length < 2) return;
    const keys = new Set(offers.map((o) => auditEanKey(o.ean)).filter((k): k is string => !!k));
    // Różne poprawne EAN-y = różne produkty (inny odcień dzieli kartę i sygnaturę).
    if (keys.size > 1) return;
    if (!offers.some((o) => !auditEanKey(o.ean))) return; // wszystkie z EAN-em = grupa po EAN-ie
    add({
      accountId,
      accountLabel,
      kind: "probable",
      basis: [basis],
      ean: offers.find((o) => auditEanKey(o.ean))?.ean ?? null,
      offers,
      reasons: [`brak EAN-u, ${label}`],
    });
  };
  for (const offers of byPid.values()) fromBucket(offers, "product", "ta sama karta produktu");
  for (const offers of bySig.values()) fromBucket(offers, "signature", "ta sama sygnatura");

  // ---- (c) brak EAN-u u obu + ta sama miniatura + podobny tytuł ----
  const byThumb = new Map<string, AuditRow[]>();
  for (const o of live) if (!auditEanKey(o.ean) && o.th) push(byThumb, o.th, o);
  for (const offers of byThumb.values()) {
    if (offers.length < 2) continue;
    if (offers.length > THUMB_BUCKET_MAX) {
      skipped.thumb++;
      continue;
    }
    // Spójne składowe par o podobnym tytule (union-find).
    const parent = offers.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < offers.length; i++) {
      for (let j = i + 1; j < offers.length; j++) {
        if (titleSimilarity(offers[i].t, offers[j].t) >= AUDIT_TITLE_THRESHOLD) parent[find(i)] = find(j);
      }
    }
    const parts = new Map<number, AuditRow[]>();
    offers.forEach((o, i) => push(parts, find(i), o));
    for (const part of parts.values()) {
      if (part.length < 2) continue;
      add({
        accountId,
        accountLabel,
        kind: "probable",
        basis: ["thumb"],
        ean: null,
        offers: part,
        reasons: ["brak EAN-u, ta sama miniatura i podobny tytuł"],
      });
    }
  }
  return groups;
}

/** Raport ze wszystkich kont. `rows` mogą być w dowolnej kolejności. */
export function buildDupAudit(rows: readonly AuditRow[]): DupAuditReport {
  const byAccount = new Map<string, AuditRow[]>();
  for (const r of rows) push(byAccount, r.accountId, r);

  const accounts: AccountAuditSummary[] = [];
  const groups: AuditGroup[] = [];
  const skipped = { thumb: 0 };
  const crossByEan = new Map<string, AuditRow[]>();

  for (const [accountId, list] of byAccount) {
    const live = list.filter((r) => isLiveOffer(r.s));
    for (const o of live) {
      const k = auditEanKey(o.ean);
      if (k) push(crossByEan, k, o);
    }
    const own = accountGroups(live, skipped);
    groups.push(...own);
    const hard = own.filter((g) => g.kind === "hard");
    const probable = own.filter((g) => g.kind === "probable");
    accounts.push({
      accountId,
      accountLabel: list[0].accountLabel,
      indexed: list.length,
      live: live.length,
      hardGroups: hard.length,
      hardOffers: hard.reduce((n, g) => n + g.offers.length, 0),
      hardSurplus: hard.reduce((n, g) => n + g.offers.length - 1, 0),
      probableGroups: probable.length,
      probableOffers: probable.reduce((n, g) => n + g.offers.length, 0),
    });
  }

  const cross: CrossAccountGroup[] = [];
  for (const offers of crossByEan.values()) {
    if (offers.length < CROSS_ACCOUNT_MIN_OFFERS) continue;
    const per = new Map<string, { accountId: string; accountLabel: string; count: number }>();
    for (const o of offers) {
      const p = per.get(o.accountId);
      if (p) p.count++;
      else per.set(o.accountId, { accountId: o.accountId, accountLabel: o.accountLabel, count: 1 });
    }
    if (per.size < 2) continue;
    cross.push({
      ean: offers[0].ean ?? "",
      total: offers.length,
      accounts: [...per.values()].sort((a, b) => b.count - a.count || a.accountLabel.localeCompare(b.accountLabel, "pl")),
    });
  }
  cross.sort((a, b) => b.total - a.total || a.ean.localeCompare(b.ean));

  accounts.sort((a, b) => a.accountLabel.localeCompare(b.accountLabel, "pl"));
  // Twarde na górze, potem większe grupy.
  groups.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === "hard" ? -1 : 1) ||
      b.offers.length - a.offers.length ||
      a.accountLabel.localeCompare(b.accountLabel, "pl") ||
      a.key.localeCompare(b.key),
  );
  return { accounts, groups, cross, skippedThumbBuckets: skipped.thumb };
}

// ---- Szczegóły ofert (świeży odczyt) i czas powstania ----------------------------------------

/** Dane z `GET /sale/product-offers/{id}` potrzebne do audytu przyczyn. */
export interface OfferDetail {
  id: string;
  createdAt: string | null;
  status: string;
  /** Sygnatura `external.id` (kopie z 02 jej nie mają). */
  ext: string | null;
  /** Ile produktów w `productSet` (> 1 = oferta wieloproduktowa). */
  products: number;
}

export function parseOfferDetail(raw: unknown): OfferDetail | null {
  const o = raw as {
    id?: unknown;
    createdAt?: unknown;
    publication?: { status?: unknown };
    external?: { id?: unknown };
    productSet?: unknown;
  } | null;
  const id = o?.id == null ? "" : String(o.id);
  if (!id) return null;
  const ext = o?.external?.id == null ? "" : String(o.external.id).trim();
  return {
    id,
    createdAt: typeof o?.createdAt === "string" && o.createdAt ? o.createdAt : null,
    status: String(o?.publication?.status ?? "").toUpperCase(),
    ext: ext || null,
    products: Array.isArray(o?.productSet) ? o.productSet.length : 0,
  };
}

/** Przedziały najkrótszego odstępu między ofertami grupy. */
export type GapBucket = "lt1m" | "lt1h" | "lt1d" | "ge1d" | "unknown";

export const GAP_LABEL: Record<GapBucket, string> = {
  lt1m: "do 1 min (ponowienie / podwójne kliknięcie)",
  lt1h: "1–60 min",
  lt1d: "1–24 h",
  ge1d: "ponad dobę (zgubiony ID / synchronizacja / ręcznie)",
  unknown: "brak dat",
};

export interface GroupTiming {
  /** Najkrótszy odstęp między kolejno utworzonymi ofertami (ms) albo null. */
  minGapMs: number | null;
  bucket: GapBucket;
  /** Najnowsza oferta grupy (zwykle ta „nadmiarowa”). */
  newestId: string | null;
  /** Czy najnowsza oferta nie ma sygnatury (ślad kopii z 02). */
  newestWithoutSignature: boolean | null;
}

export function gapBucket(ms: number | null): GapBucket {
  if (ms == null) return "unknown";
  if (ms < 60_000) return "lt1m";
  if (ms < 3_600_000) return "lt1h";
  if (ms < 86_400_000) return "lt1d";
  return "ge1d";
}

export function groupTiming(offerIds: readonly string[], details: ReadonlyMap<string, OfferDetail>): GroupTiming {
  const dated = offerIds
    .map((id) => details.get(id))
    .filter((d): d is OfferDetail => !!d && !!d.createdAt && Number.isFinite(Date.parse(d.createdAt)))
    .map((d) => ({ d, t: Date.parse(d.createdAt as string) }))
    .sort((a, b) => a.t - b.t);
  if (dated.length < 2) return { minGapMs: null, bucket: "unknown", newestId: null, newestWithoutSignature: null };
  let min = Number.POSITIVE_INFINITY;
  for (let i = 1; i < dated.length; i++) min = Math.min(min, dated[i].t - dated[i - 1].t);
  const newest = dated[dated.length - 1].d;
  return { minGapMs: min, bucket: gapBucket(min), newestId: newest.id, newestWithoutSignature: !newest.ext };
}

export interface TimingSummary {
  groups: number;
  byBucket: Record<GapBucket, number>;
  /** Grupy, w których najnowsza oferta nie ma sygnatury / ma ją. */
  newestWithoutSignature: number;
  newestWithSignature: number;
}

export function summarizeTiming(groups: readonly AuditGroup[], details: ReadonlyMap<string, OfferDetail>): TimingSummary {
  const out: TimingSummary = {
    groups: groups.length,
    byBucket: { lt1m: 0, lt1h: 0, lt1d: 0, ge1d: 0, unknown: 0 },
    newestWithoutSignature: 0,
    newestWithSignature: 0,
  };
  for (const g of groups) {
    const t = groupTiming(g.offers.map((o) => o.id), details);
    out.byBucket[t.bucket]++;
    if (t.newestWithoutSignature === true) out.newestWithoutSignature++;
    else if (t.newestWithoutSignature === false) out.newestWithSignature++;
  }
  return out;
}

// ---- Eksport -----------------------------------------------------------------------------------

export const BASIS_LABEL: Record<AuditBasis, string> = {
  ean: "ten sam EAN",
  set: "zestaw w tytule",
  variant: "sprzeczny wariant",
  product: "ta sama karta produktu",
  signature: "ta sama sygnatura",
  thumb: "ta sama miniatura",
};

export const AUDIT_CSV_HEADERS = [
  "Rodzaj",
  "Podstawa",
  "Konto",
  "EAN",
  "ID oferty",
  "Tytuł",
  "Status (indeks)",
  "Utworzona",
  "Sygnatura",
  "Najkrótszy odstęp w grupie (min)",
  "Uzasadnienie",
] as const;

/** Wiersze CSV: jedna oferta = jeden wiersz (sortowanie i filtry w Excelu). */
export function auditCsvRows(groups: readonly AuditGroup[], details: ReadonlyMap<string, OfferDetail>): string[][] {
  const rows: string[][] = [];
  for (const g of groups) {
    const timing = groupTiming(g.offers.map((o) => o.id), details);
    const gap = timing.minGapMs == null ? "" : (timing.minGapMs / 60_000).toFixed(1).replace(".", ",");
    for (const o of g.offers) {
      const d = details.get(o.id);
      rows.push([
        g.kind === "hard" ? "twardy" : "prawdopodobny",
        g.basis.map((b) => BASIS_LABEL[b]).join(", "),
        g.accountLabel,
        g.ean ?? o.ean ?? "",
        o.id,
        o.t,
        o.s,
        d?.createdAt ?? "",
        d ? (d.ext ?? "") : (o.ext ?? ""),
        gap,
        g.reasons.join("; "),
      ]);
    }
  }
  return rows;
}

function csvCell(value: string): string {
  return /[";\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV z separatorem `;` i BOM — Excel PL otwiera go poprawnie (jak `lib/export-duplicates.ts`). */
export function auditCsv(groups: readonly AuditGroup[], details: ReadonlyMap<string, OfferDetail>): string {
  const lines = [AUDIT_CSV_HEADERS.join(";"), ...auditCsvRows(groups, details).map((r) => r.map(csvCell).join(";"))];
  return "\uFEFF" + lines.join("\r\n");
}
