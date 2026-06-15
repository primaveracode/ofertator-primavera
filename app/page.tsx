import { AppHeader } from "@/components/app-header";
import { TitleOptimizer } from "@/components/title-optimizer";

export default function Home() {
  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container max-w-6xl py-8">
        <TitleOptimizer />
      </main>
    </div>
  );
}
