/**
 * Duplikaty ofert — ocena AI przypadków NIEPEWNYCH (D-32, 23.11.2026).
 *
 * Prośba użytkownika 23.11: „Jeżeli jest taka potrzeba, dodaj wsparcie sztucznej inteligencji
 * po API, jeżeli domyślny silnik nie daje rady”. Silnik reguł (`lib/dedup-detect.ts`) zostawia
 * część par jako „niepewne” (kolory, słabe oznaczenia typu »duo«, oferty bez EAN-u o różnych
 * tytułach). AI dzieli ofertę grupy na produkty; z jej odpowiedzi bierzemy WYŁĄCZNIE:
 *  - pary z pewnością „wysoka”,
 *  - pary, które reguły uznały za niepewne albo „ten sam” (AI może je rozdzielić — kierunek
 *    bezpieczny), NIGDY pary z twardą różnicą reguł (inna pojemność, zestaw obok pojedynczego,
 *    różne EAN-y) — tych AI nie nadpisze.
 *
 * CZYSTY moduł: polecenie, parsowanie, zamiana na rozstrzygnięcia par, szacunek kosztu,
 * źródło odcisku pary. Wywołanie API i zapis rozstrzygnięć: `lib/dedup-ai-server.ts`.
 * Testy: `tests/dedup-ai.test.js`.
 */
import { compareOffers, DEFAULT_DEDUP_CONFIG, normalizeEan, pairId } from "@/lib/dedup-detect";
import { ratesFor } from "@/lib/image-cost";
import { thinkingAlwaysOn } from "@/config/models";
import type { DedupOfferInput } from "@/types";

export const DEDUP_AI_LIMITS = {
  /** Grup w jednym żądaniu do serwera. */
  maxGroups: 40,
  /** Ofert w jednej grupie (większe grupy — tylko ręcznie). */
  maxOffersPerGroup: 20,
  /** Ofert w jednym żądaniu do serwera (pobieranie z Allegro + jedno wywołanie funkcji). */
  maxOffersTotal: 300,
  /** Znaków opisu oferty przekazywanych modelowi. */
  descriptionChars: 600,
  /** Grup w jednym wywołaniu modelu. */
  groupsPerCall: 8,
} as const;

export type DedupAiConfidence = "wysoka" | "srednia" | "niska";

export interface DedupAiGroupRequest {
  key: string;
  offerIds: string[];
}

export interface DedupAiPairVerdict {
  a: string;
  b: string;
  relation: "SAME" | "DIFFERENT";
  reason: string;
}

export interface DedupAiProduct {
  offerIds: string[];
  confidence: DedupAiConfidence;
  reason: string;
}

export interface DedupAiGroupResult {
  key: string;
  /** Rozstrzygnięcia par do nałożenia na raport (`pairOverrides`). */
  verdicts: DedupAiPairVerdict[];
  /** Podział na produkty wg AI — do pokazania użytkownikowi. */
  products: DedupAiProduct[];
  /** Grupa nieoceniona — dlaczego (np. za duża, brak par niepewnych, błąd odpowiedzi). */
  skipped?: string;
  /** Wszystkie rozstrzygnięcia z pamięci (bez kosztu). */
  fromCache?: boolean;
}

/** Odpowiedź `POST /api/dedup/ai`. */
export interface DedupAiResponse {
  groups: DedupAiGroupResult[];
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Oferty, których nie udało się pobrać z Allegro (grupa wtedy pominięta). */
  fetchErrors: Array<{ offerId: string; message: string }>;
  /** Ostrzeżenia niezatrzymujące (np. rozstrzygnięcia nie zapisały się na serwerze). */
  warnings: string[];
}

// ---- Polecenie -----------------------------------------------------------------------------

export const DEDUP_AI_SYSTEM_PROMPT = `Jesteś ekspertem katalogu produktów w sklepie internetowym na Allegro (kosmetyki, perfumy, drogeria).
Dostajesz grupy ofert JEDNEGO sprzedawcy. Oferty w grupie mają wspólny kod EAN albo wspólną kartę produktu, ale część z nich może być innym towarem.

Dla każdej grupy podziel oferty na PRODUKTY. Jeden produkt = dokładnie ten sam towar, który dostanie kupujący:
ta sama marka, linia, wariant, pojemność lub gramatura, odcień lub kolor, stężenie (EDT/EDP), liczba sztuk i ten sam skład zestawu.

INNY produkt to: zestaw lub oferta z gratisem obok pojedynczego produktu, tester, miniatura, próbka, inna pojemność,
inny odcień lub kolor, wielopak (np. 2 szt.) obok pojedynczej sztuki.

NIE czyni innym produktem: inna kolejność słów w tytule, słowa reklamowe („oryginał”, „bestseller”, „nowość”, „hit”),
skróty (EDT = woda toaletowa), wielkość liter, różna cena, różna długość opisu.

Uwagi reguł przy grupie mówią, co wzbudziło wątpliwość automatu — sprawdź je w tytułach i opisach.
Gdy danych nie wystarcza do pewnej oceny, ustaw "pewnosc": "niska". Nie zgaduj.

Odpowiedz WYŁĄCZNIE obiektem JSON, bez komentarzy i bez bloków kodu:
{"grupy":[{"klucz":"<klucz grupy>","produkty":[{"oferty":["<id>","<id>"],"pewnosc":"wysoka|srednia|niska","uzasadnienie":"<krótko, po polsku>"}]}]}
Każda oferta z grupy musi wystąpić dokładnie w jednym produkcie (także pojedyncza oferta jako osobny produkt).`;

export interface DedupAiPromptGroup {
  key: string;
  offers: DedupOfferInput[];
}

function excerpt(text: string | null | undefined, max: number): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** Uwagi reguł dla par niepewnych/rozdzielonych — wskazówka, na co patrzeć. */
export function ruleNotes(offers: DedupOfferInput[]): string[] {
  const notes: string[] = [];
  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      const r = compareOffers(offers[i], offers[j], DEFAULT_DEDUP_CONFIG);
      if (r.relation === "SAME") continue;
      notes.push(`${offers[i].id} / ${offers[j].id}: ${r.hard ? "RÓŻNE wg reguł" : "niepewne"} — ${r.reasons.join("; ")}`);
    }
  }
  return notes.slice(0, 40);
}

/** Treść wiadomości użytkownika dla jednego wywołania modelu. */
export function buildDedupAiUserMessage(groups: DedupAiPromptGroup[]): string {
  const payload = groups.map((g) => ({
    klucz: g.key,
    oferty: g.offers.map((o) => {
      const ean = normalizeEan(o.rawEan);
      return {
        id: o.id,
        tytul: o.name,
        ean: ean.valid ? ean.ean : null,
        cena: typeof o.price === "number" ? o.price : null,
        sygnatura: o.externalId ?? null,
        opis: excerpt(o.descriptionText, DEDUP_AI_LIMITS.descriptionChars) || null,
      };
    }),
    uwagi_regul: ruleNotes(g.offers),
  }));
  return `GRUPY OFERT (JSON):\n${JSON.stringify(payload, null, 1)}\n\nZwróć wyłącznie obiekt JSON w ustalonym formacie.`;
}

// ---- Odpowiedź ---------------------------------------------------------------------------

const CONFIDENCE = new Set<DedupAiConfidence>(["wysoka", "srednia", "niska"]);

function foldConfidence(v: unknown): DedupAiConfidence | null {
  const s = String(v ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
  return CONFIDENCE.has(s as DedupAiConfidence) ? (s as DedupAiConfidence) : null;
}

/** Wyciąga obiekt JSON z tekstu modelu (także owinięty w blok kodu). `null` = brak poprawnego JSON-a. */
export function extractJson(text: string): unknown {
  const t = String(text ?? "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Sprawdza odpowiedź modelu dla grup wysłanych w jednym wywołaniu. Grupa z odpowiedzią
 * niespójną (brakująca lub powtórzona oferta, obca oferta) jest pomijana — nie zgadujemy.
 */
export function parseDedupAiResponse(
  text: string,
  groups: DedupAiPromptGroup[],
): Map<string, { products: DedupAiProduct[] } | { error: string }> {
  const out = new Map<string, { products: DedupAiProduct[] } | { error: string }>();
  const json = extractJson(text) as { grupy?: unknown } | null;
  const list = Array.isArray(json?.grupy) ? (json!.grupy as unknown[]) : null;
  for (const g of groups) {
    if (!list) {
      out.set(g.key, { error: "AI nie zwróciło poprawnego JSON-a" });
      continue;
    }
    const entry = list.find((x) => String((x as { klucz?: unknown })?.klucz ?? "") === g.key) as
      | { produkty?: unknown }
      | undefined;
    if (!entry || !Array.isArray(entry.produkty)) {
      out.set(g.key, { error: "AI pominęło tę grupę" });
      continue;
    }
    const wanted = new Set(g.offers.map((o) => o.id));
    const seen = new Set<string>();
    const products: DedupAiProduct[] = [];
    let error: string | null = null;
    for (const p of entry.produkty as unknown[]) {
      const ids = Array.isArray((p as { oferty?: unknown })?.oferty)
        ? ((p as { oferty: unknown[] }).oferty.map((x) => String(x ?? "").trim()) as string[])
        : [];
      const confidence = foldConfidence((p as { pewnosc?: unknown })?.pewnosc);
      if (ids.length === 0 || !confidence) {
        error = "AI zwróciło produkt bez ofert albo bez pewności";
        break;
      }
      for (const id of ids) {
        if (!wanted.has(id)) error = `AI wskazało ofertę spoza grupy (${id})`;
        else if (seen.has(id)) error = `AI przypisało ofertę ${id} do dwóch produktów`;
        seen.add(id);
      }
      if (error) break;
      products.push({
        offerIds: ids,
        confidence,
        reason: excerpt(String((p as { uzasadnienie?: unknown })?.uzasadnienie ?? ""), 300),
      });
    }
    if (!error && seen.size !== wanted.size) error = "AI nie przypisało wszystkich ofert grupy";
    out.set(g.key, error ? { error } : { products });
  }
  return out;
}

/**
 * Podział na produkty → rozstrzygnięcia par. Tylko produkty z pewnością „wysoka”:
 *  - w jednym produkcie → SAME, gdy reguły nie widzą twardej różnicy;
 *  - w dwóch różnych (oba „wysoka”) → DIFFERENT, gdy reguły nie mówią już tego samego twardo.
 * Pary, w których AI tylko potwierdza reguły (SAME = SAME), pomijamy — nic nie zmieniają.
 */
export function verdictsFromProducts(products: DedupAiProduct[], offers: DedupOfferInput[]): DedupAiPairVerdict[] {
  const byId = new Map(offers.map((o) => [o.id, o]));
  const productOf = new Map<string, number>();
  products.forEach((p, i) => p.offerIds.forEach((id) => productOf.set(id, i)));
  const verdicts: DedupAiPairVerdict[] = [];
  const ids = offers.map((o) => o.id);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const pa = productOf.get(ids[i]);
      const pb = productOf.get(ids[j]);
      if (pa === undefined || pb === undefined) continue;
      if (products[pa].confidence !== "wysoka" || products[pb].confidence !== "wysoka") continue;
      const a = byId.get(ids[i])!;
      const b = byId.get(ids[j])!;
      const rules = compareOffers(a, b, DEFAULT_DEDUP_CONFIG);
      if (rules.hard || !rules.link) continue;
      const relation: "SAME" | "DIFFERENT" = pa === pb ? "SAME" : "DIFFERENT";
      if (relation === rules.relation) continue;
      const [x, y] = pairId(a.id, b.id).split("|");
      verdicts.push({
        a: x,
        b: y,
        relation,
        reason: relation === "SAME" ? products[pa].reason : `${products[pa].reason} / ${products[pb].reason}`,
      });
    }
  }
  return verdicts;
}

/** Czy w grupie jest para, którą AI może rozstrzygnąć (niepewna wg reguł). */
export function hasAiDecidablePair(offers: DedupOfferInput[]): boolean {
  for (let i = 0; i < offers.length; i++) {
    for (let j = i + 1; j < offers.length; j++) {
      const r = compareOffers(offers[i], offers[j], DEFAULT_DEDUP_CONFIG);
      if (r.relation === "UNSURE" && r.link) return true;
    }
  }
  return false;
}

/**
 * Źródło odcisku pary: rozstrzygnięcie AI obowiązuje tylko dla tych samych danych ofert.
 * Zmiana tytułu, EAN-u albo karty produktu którejkolwiek oferty unieważnia je.
 */
export function pairFingerprintSource(a: DedupOfferInput, b: DedupOfferInput): string {
  const part = (o: DedupOfferInput) =>
    [o.id, String(o.name ?? "").trim(), normalizeEan(o.rawEan).key ?? "", String(o.productId ?? "")].join("\u0001");
  return [a, b]
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    .map(part)
    .join("\u0002");
}

// ---- Koszt ---------------------------------------------------------------------------------

/** Znaków na token (polski tekst, nowy tokenizer liczy więcej tokenów — zaokrąglamy w górę). */
const CHARS_PER_TOKEN = 2.8;
/** Znaków na ofertę w poleceniu: tytuł + obudowa JSON + wycinek opisu + uwagi reguł. */
const CHARS_PER_OFFER = 260 + DEDUP_AI_LIMITS.descriptionChars;
const OUTPUT_TOKENS_PER_OFFER = 25;
const OUTPUT_TOKENS_PER_GROUP = 60;
const OUTPUT_TOKENS_THINKING_PER_CALL = 1500;

export interface DedupAiCostEstimate {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalUsd: number;
}

/** Szacunek kosztu oceny grup (rząd wielkości do decyzji, nie faktura). */
export function estimateDedupAiCost(model: string, groupSizes: number[]): DedupAiCostEstimate {
  const groups = groupSizes.filter((n) => n >= 2);
  const calls = Math.ceil(groups.length / DEDUP_AI_LIMITS.groupsPerCall);
  const offers = groups.reduce((s, n) => s + n, 0);
  const inputTokens = Math.ceil(
    (calls * DEDUP_AI_SYSTEM_PROMPT.length + offers * CHARS_PER_OFFER) / CHARS_PER_TOKEN,
  );
  const outputTokens =
    offers * OUTPUT_TOKENS_PER_OFFER +
    groups.length * OUTPUT_TOKENS_PER_GROUP +
    (thinkingAlwaysOn(model) ? calls * OUTPUT_TOKENS_THINKING_PER_CALL : 0);
  const rates = ratesFor(model);
  const totalUsd = (inputTokens * rates.inputPerMTok + outputTokens * rates.outputPerMTok) / 1_000_000;
  return { calls, inputTokens, outputTokens, totalUsd };
}

/** Rzeczywisty koszt z liczników API. */
export function actualDedupAiCost(model: string, inputTokens: number, outputTokens: number): number {
  const rates = ratesFor(model);
  return (inputTokens * rates.inputPerMTok + outputTokens * rates.outputPerMTok) / 1_000_000;
}
