import { MainTabs } from "@/components/main-tabs";

/**
 * Płótno pracowni — trzy warstwy atmosfery pod interfejsem:
 *
 *  1. `mesh`  — mgławica perfumeryjna u góry kadru (szampan z lewej,
 *               orchidea z prawej). Panele ze szkła rozmywają ją pod sobą,
 *               więc kolor delikatnie przebija przez treść.
 *  2. `rules` — pionowe linie łamu, jak siatka drukarska; wygaszają się
 *               ku dołowi, żeby nie konkurowały z danymi.
 *  3. `grain` — ziarno kliszy na wszystkim; to ono odbiera interfejsowi
 *               płaskość „strony internetowej".
 *
 * Wszystkie trzy są `fixed` (nie rosną z długością raportu),
 * `pointer-events-none` (nie przechwytują kliknięć) i `aria-hidden`.
 */
export default function Home() {
  return (
    <div className="relative min-h-screen overflow-x-hidden bg-background">
      <div
        className="mesh pointer-events-none fixed inset-x-0 top-0 h-[38rem]"
        aria-hidden
      />
      <div
        className="rules pointer-events-none fixed inset-0 opacity-60"
        aria-hidden
      />
      <div
        className="grain pointer-events-none fixed inset-0 z-[1]"
        aria-hidden
      />
      <MainTabs />
    </div>
  );
}
