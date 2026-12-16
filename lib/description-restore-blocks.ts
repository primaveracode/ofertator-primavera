/**
 * „Przywróć poprzednie opisy” (05 i 04) a bloki z 07 — audyt 10.12.2026, W1.
 *
 * Kopia opisu powstaje PRZED edycją w 05 / podmianą w 04. Jeśli później dodano blok w 07,
 * przywrócenie kopii po cichu wycinało blok, a ewidencja 07 dalej mówiła „dodany” (wycofanie
 * trafiało w pustkę). Teraz przywracamy kopię Z ZACHOWANIEM sekcji bloków, które są dziś
 * w opisie, a w kopii ich nie ma — blok usuwa się w 07 („Wycofaj”), nie przy okazji przywracania.
 *
 * Bloki szukamy tą samą kaskadą co wycofywanie (`locateBlockSection`). Gdy blok jest w ewidencji
 * jako aktywny, a kaskada nie umie go jednoznacznie wskazać — przywrócenie tej oferty jest
 * WSTRZYMANE (mogłoby wyciąć blok albo cudzą sekcję). Żelazna zasada 07: przy niejednoznaczności
 * opis nietknięty.
 */
import { buildBlockSection, sectionFingerprint } from "@/lib/content-blocks";
import { locateBlockSection } from "@/lib/content-blocks-locate";
import { getApplication, isActiveApplication, listBlocks } from "@/lib/content-blocks-store";
import type { AllegroDescription, DescriptionSection } from "@/types";

export interface KeptBlockSection {
  blockId: string;
  name: string;
  /** Pozycja sekcji w BIEŻĄCYM opisie (0 = pierwsza). */
  currentIndex: number;
  section: DescriptionSection;
}

export interface BlockKeepPlan {
  /** Sekcje bloków do zachowania (rosnąco po pozycji w bieżącym opisie). */
  keep: KeptBlockSection[];
  /** Powód wstrzymania przywrócenia tej oferty (blok nie do jednoznacznego wskazania). */
  blocked?: string;
}

/**
 * Opis do zapisu: kopia + sekcje zachowanych bloków wstawione na ich dzisiejsze pozycje
 * (rosnąco; pozycja poza końcem = na koniec). Czysta funkcja.
 */
export function mergeKeptBlocks(
  backup: AllegroDescription,
  keep: readonly KeptBlockSection[],
): AllegroDescription {
  const sections = [...(backup?.sections ?? [])];
  for (const k of [...keep].sort((a, b) => a.currentIndex - b.currentIndex)) {
    sections.splice(Math.min(k.currentIndex, sections.length), 0, k.section);
  }
  return { ...backup, sections };
}

/**
 * Które sekcje bloków z 07 przywrócenie kopii by usunęło — i czy wolno przywracać.
 * Sam odczyt magazynu (ewidencja 07), zero zapisów.
 */
export async function planBlockKeep(
  accountId: string,
  offerId: string,
  current: AllegroDescription | null,
  backup: AllegroDescription,
): Promise<BlockKeepPlan> {
  const keep: KeptBlockSection[] = [];
  const currentSections = current?.sections ?? [];
  if (currentSections.length === 0) return { keep };
  const backupFingerprints = new Set((backup?.sections ?? []).map((s) => sectionFingerprint(s)));

  // Kaskada odmawia wskazania bloku, gdy jest on JEDYNĄ sekcją (wycięcie dałoby pusty opis).
  // Tu niczego nie wycinamy, więc przy jednej sekcji dokładamy na końcu sekcję-wartownika,
  // która nie pasuje do żadnego bloku — kaskada działa wtedy normalnie na prawdziwej sekcji.
  const probe: AllegroDescription =
    currentSections.length === 1
      ? { ...current, sections: [...currentSections, { items: [{ type: "TEXT", content: "<p>⁣</p>" }] }] }
      : (current as AllegroDescription);

  const blocks = await listBlocks(accountId, { includeArchived: true });
  for (const block of blocks) {
    const record = await getApplication(block.id, offerId, accountId);
    if (!record || !isActiveApplication(record.status)) continue;
    const found = locateBlockSection({
      description: probe,
      expectedFingerprint: record.sectionFingerprint,
      recordedIndex: record.sectionIndex,
      imageUrl: record.anchorImageUrl,
      contentHtml: record.anchorText,
      blockItemCount: buildBlockSection(block).items.length,
    });
    if (found.manual || found.index < 0) {
      // Bloku nie ma w opisie (nikt go nie wskaże, nic do zachowania) — przywracaj spokojnie.
      if (found.strategy === "none" && found.extraMatches.length === 0) continue;
      return {
        keep,
        blocked: `Opis zawiera blok „${block.name}” z zakładki 07, którego nie da się jednoznacznie wskazać (${found.note}) — przywrócenie mogłoby go usunąć. Najpierw rozstrzygnij ten blok w 07.`,
      };
    }
    const section = currentSections[found.index];
    if (!section) continue; // trafiony wartownik (nie powinno się zdarzyć) — nie ma czego zachować
    if (backupFingerprints.has(sectionFingerprint(section))) continue; // blok był już w kopii
    keep.push({ blockId: block.id, name: block.name, currentIndex: found.index, section });
  }
  keep.sort((a, b) => a.currentIndex - b.currentIndex);
  return { keep };
}
