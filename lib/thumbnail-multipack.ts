/**
 * Zestawy w „Poprawie miniatur" (zakładka 08) — CZYSTY moduł (bez sieci).
 *
 * 🔴 DECYZJA UŻYTKOWNIKA (2026-11-04): „zdjęcia zestawów (np. 4x, Zestaw,
 * 4 sztuki) zostają takie, jakie są". Zespół zgłosił, że 08 zamieniało
 * miniaturę zestawu na zdjęcie POJEDYNCZEGO produktu: werdykt woli zdjęcie
 * z jedną sztuką (`multiple = 0`), więc przy niebiałej miniaturze zestawu
 * kandydatem zostawał packshot jednej sztuki z dalszej części galerii.
 *
 * Oferta z sygnałem zestawu w TYTULE nie trafia w 08 do oceny modelem ani do
 * poprawek (serwer oznacza ją jak zakaz NIVEA — `thumbnailExclusionFor`),
 * a zapis z 08 do takiej oferty jest odrzucany (`lib/ean-photo-apply.ts`).
 *
 * Słownik celowo SZEROKI: fałszywy alarm zostawia miniaturę bez zmian
 * (bezpieczna strona), przeoczenie podmienia zdjęcie zestawu.
 * Bez „2w1” / „3 w 1” (szampon 2w1 to jeden produkt) i bez „opakowanie”,
 * „karton”, „paleta” ze słownika Duplikatów (paleta cieni to jeden produkt).
 */
import { analysisExclusionFor } from "@/lib/analysis-exclusions";
import { DEFAULT_BONUS_WORDS, DEFAULT_SET_WORDS, detectSetSignals, type SetDetectionConfig } from "@/lib/dedup-detect";

const NOT_A_SET = new Set(["2w1", "3w1", "4w1", "2 w 1", "3 w 1"]);

export const MULTIPACK_CONFIG: SetDetectionConfig = {
  setWords: [
    ...DEFAULT_SET_WORDS.filter((w) => !NOT_A_SET.has(w)),
    "duo",
    "trio",
    "dwupack*",
    "multipak*",
  ],
  // Tekst po `foldText`: małe litery, bez polskich znaków, „2-pack” → „2 pack”.
  quantityPatterns: [
    "\\b\\d+\\s*x\\s*\\d+", // „2x50 ml”, „18x60”
    "\\b\\d+\\s*x\\b", // „4x”, „3 x”
    "\\bx\\s*\\d+\\b", // „x2”, „x 4”
    "\\b([2-9]|\\d{2,})\\s*szt\\b", // „3 szt” (ale nie „1 szt”)
    "\\b([2-9]|\\d{2,})\\s*sztuk\\w*\\b", // „4 sztuki”, „10 sztuk”
    "\\b\\d+\\s*(pak|pack|pac)\\b", // „2-pak”, „3 pack”
    // Audyt 07.12 (M6): ta lista ZASTĘPUJE domyślną z Duplikatów — dopisane wzorce, które
    // tam są, a tu ginęły. Bez „karton” (jak w nagłówku: opis opakowania, nie zestaw).
    "\\b([2-9]|\\d{2,})\\s*op(ak\\w*)?\\b", // „2 opakowania”, „2 op.”, „3op” (ale nie „1 opakowanie”)
    "\\bzgrzew[kc]\\w*\\b", // „zgrzewka”, „zgrzewki”, „w zgrzewce”
  ],
  bonusWords: DEFAULT_BONUS_WORDS,
  scanDescription: false,
  descriptionEanSignalCount: Number.POSITIVE_INFINITY,
};

/** Powód (sygnał zestawu w tytule) albo `null`, gdy tytuł nie wskazuje zestawu. */
export function multipackReason(title: string | null | undefined): string | null {
  const name = String(title ?? "");
  if (!name.trim()) return null;
  const signals = detectSetSignals({ id: "", name }, MULTIPACK_CONFIG);
  return signals.length > 0 ? signals[0].label : null;
}

/** Komunikat dla oferty-zestawu w 08 (raport, historia, odmowa zapisu). */
export function multipackMessage(reason: string): string {
  return `Pominięto: zestaw (${reason}) — zdjęcia zestawów zostają bez zmian (decyzja właściciela sklepu).`;
}

/**
 * Wykluczenie oferty z zakładki 08: zakaz NIVEA (analiza zdjęć) albo zestaw.
 * `null` = ofertę wolno oceniać i poprawiać.
 */
export function thumbnailExclusionFor(title: string | null | undefined): { reason: string } | null {
  // Audyt 07.12 (M13): bez tytułu nie sprawdzimy zakazu NIVEA ani zestawu — oferta nie idzie do modelu.
  if (!String(title ?? "").trim()) {
    return { reason: "Pominięto: oferta bez tytułu — nie da się sprawdzić zakazu analizy (NIVEA) ani zestawu." };
  }
  const nivea = analysisExclusionFor(title);
  if (nivea) return { reason: nivea.reason };
  const set = multipackReason(title);
  return set ? { reason: multipackMessage(set) } : null;
}
