import { AppHeader } from "@/components/app-header";
import { AccountBar } from "@/components/account-bar";
import { TitleOptimizer } from "@/components/title-optimizer";

export default function Home() {
  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container max-w-6xl space-y-6 py-8">
        <AccountBar />
        <TitleOptimizer />
      </main>
    </div>
  );
}
