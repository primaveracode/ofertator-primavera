import { AppHeader } from "@/components/app-header";
import { AccountBar } from "@/components/account-bar";
import { MainTabs } from "@/components/main-tabs";

export default function Home() {
  return (
    <div className="relative min-h-screen bg-background">
      {/* Sygnaturowa poświata perfumeryjna u góry — subtelna atmosfera */}
      <div
        className="aura pointer-events-none absolute inset-x-0 top-0 h-[22rem]"
        aria-hidden
      />
      <AppHeader />
      <main className="container relative max-w-6xl space-y-6 py-8">
        <AccountBar />
        <MainTabs />
      </main>
    </div>
  );
}
