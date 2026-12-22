import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";

import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { SettingsProvider } from "@/components/settings-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

// Jeden krój na cały interfejs (Ofertator 2.0, styl „Framed sheet”): grotesk
// z prawdziwymi cyframi tabelarycznymi, pełne polskie znaki.
const plexSans = IBM_Plex_Sans({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

// Drugi krój ma jedno zadanie: numery ofert, EAN-y i identyfikatory.
const plexMono = IBM_Plex_Mono({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Ofertator Primavera — pracownia ofert Allegro",
  description:
    "Wewnętrzne narzędzie do ofert Allegro: tytuły, kopiowanie, wyłączanie, zdjęcia, opisy, duplikaty, bloki treści, miniatury i zdjęcia po EAN.",
};

// Kolor paska adresu dopasowany do płótna w obu motywach.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0C0C0C" },
    { media: "(prefers-color-scheme: light)", color: "#F5F4F2" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="pl"
      suppressHydrationWarning
      className={`${plexSans.variable} ${plexMono.variable}`}
    >
      <body className="min-h-screen font-sans antialiased">
        {/*
          Motyw JASNY jest domyślny (Ofertator 2.0, decyzja użytkownika 27.10).
          `storageKey` jest NOWY celowo: stary klucz „theme" pamiętał wybór
          z czasów ciemnego „Atelier Noir", a zmiana ma objąć wszystkich.
          Przełącznik w górnym pasku działa jak dotąd i zapamiętuje wybór.
          `enableSystem` wyłączone — motyw nie zależy od ustawień systemu.
        */}
        <ThemeProvider
          nonce={nonce}
          attribute="class"
          defaultTheme="light"
          storageKey="op-theme-2"
          enableSystem={false}
          disableTransitionOnChange
        >
          <SettingsProvider>
            <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
          </SettingsProvider>
          <Toaster richColors position="top-center" />
        </ThemeProvider>
      </body>
    </html>
  );
}
