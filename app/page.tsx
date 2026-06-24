import { AppHeader } from "@/components/app-header";
import { AccountBar } from "@/components/account-bar";
import { MainTabs } from "@/components/main-tabs";

export default function Home() {
  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <main className="container max-w-6xl space-y-6 py-8">
        <AccountBar />
        <MainTabs />
      </main>
    </div>
  );
}
