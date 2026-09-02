import type { Metadata, Viewport } from "next";
import { Fraunces, JetBrains_Mono, Manrope } from "next/font/google";

import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { SettingsProvider } from "@/components/settings-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

// Editorialowa szeryfowa na nagłówki i cyfry porządkowe — dusza „beauty".
const fraunces = Fraunces({
  subsets: ["latin", "latin-ext"],
  variable: "--font-display",
  display: "swap",
});

// Czysta grotesk na cały interfejs.
const manrope = Manrope({
  subsets: ["latin", "latin-ext"],
  variable: "--font-sans",
  display: "swap",
});

// Mono na ID ofert i dane techniczne.
const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin", "latin-ext"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Ofertator Primavera — pracownia ofert Allegro",
  description:
    "Wewnętrzna pracownia ofert Allegro: tytuły SEO, kopiowanie, wyłączanie, zdjęcia, opisy i duplikaty.",
};

// Kolor paska adresu dopasowany do płótna w obu motywach.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#100A12" },
    { media: "(prefers-color-scheme: light)", color: "#F8F4F1" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="pl"
      suppressHydrationWarning
      className={`${fraunces.variable} ${manrope.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen font-sans antialiased">
        {/*
          Motyw CIEMNY jest domyślny — to baza systemu „Atelier Noir", nie
          wariant nocny. `enableSystem` jest wyłączone celowo: przy włączonym
          jasna preferencja systemu wygrywałaby z domyślną i nowy użytkownik
          zobaczyłby wersję jasną. Przełącznik w stopce szyny działa normalnie
          i zapamiętuje wybór.
        */}
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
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
