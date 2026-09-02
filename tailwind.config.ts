import type { Config } from "tailwindcss";

/**
 * Konfiguracja pod system „Atelier Noir" (opis metafory i warstw powierzchni
 * jest w nagłówku `app/globals.css` — to tam żyją same wartości).
 *
 * Wszystkie kolory są mapowane przez `hsl(var(--token) / <alpha-value>)`, więc
 * działają zarówno klasy pełne (`bg-surface`), jak i przygaszone
 * (`bg-success/12`) — a przygaszone tła to podstawa pieczątek statusów.
 */
const config: Config = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./app/**/*.{ts,tsx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "ui-serif", "Georgia", "serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      colors: {
        border: "hsl(var(--border))",
        hairline: "hsl(var(--hairline) / <alpha-value>)",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",

        /* Warstwy powierzchni — od płótna do elementu wyniesionego. */
        surface: {
          DEFAULT: "hsl(var(--surface) / <alpha-value>)",
          2: "hsl(var(--surface-2) / <alpha-value>)",
          3: "hsl(var(--surface-3) / <alpha-value>)",
        },

        primary: {
          DEFAULT: "hsl(var(--primary) / <alpha-value>)",
          foreground: "hsl(var(--primary-foreground))",
          ink: "hsl(var(--primary-ink) / <alpha-value>)",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary) / <alpha-value>)",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive) / <alpha-value>)",
          foreground: "hsl(var(--destructive-foreground))",
          ink: "hsl(var(--destructive-ink) / <alpha-value>)",
        },
        muted: {
          DEFAULT: "hsl(var(--muted) / <alpha-value>)",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent) / <alpha-value>)",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover) / <alpha-value>)",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card) / <alpha-value>)",
          foreground: "hsl(var(--card-foreground))",
        },
        success: {
          DEFAULT: "hsl(var(--success) / <alpha-value>)",
          foreground: "hsl(var(--success-foreground))",
          ink: "hsl(var(--success-ink) / <alpha-value>)",
        },
        warning: {
          DEFAULT: "hsl(var(--warning) / <alpha-value>)",
          foreground: "hsl(var(--warning-foreground))",
          ink: "hsl(var(--warning-ink) / <alpha-value>)",
        },
        champagne: {
          DEFAULT: "hsl(var(--champagne) / <alpha-value>)",
          foreground: "hsl(var(--champagne-foreground))",
          ink: "hsl(var(--champagne-ink) / <alpha-value>)",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        panel: "1rem",
      },
      /* Cienie „atelier": zamiast jednego rozmycia — twardy styk + głęboka
         poświata. Dzięki temu panele na ciemnym tle mają masę, a nie aureolę. */
      boxShadow: {
        soft: "0 1px 2px -1px hsl(315 30% 4% / 0.28), 0 4px 14px -6px hsl(315 30% 4% / 0.22)",
        card: "0 1px 3px hsl(315 30% 4% / 0.22), 0 12px 34px -14px hsl(315 30% 4% / 0.34)",
        panel:
          "0 1px 0 hsl(var(--hairline) / 0.55), 0 2px 6px -2px hsl(315 30% 4% / 0.30), 0 24px 60px -28px hsl(315 30% 4% / 0.55)",
        lift: "0 4px 10px -4px hsl(322 40% 20% / 0.32), 0 20px 46px -14px hsl(322 40% 20% / 0.42)",
        foil: "0 0 0 1px hsl(var(--champagne) / 0.32), 0 6px 22px -8px hsl(var(--champagne) / 0.38)",
        /* Poświata pod aktywną pozycją nawigacji. */
        rail: "inset 2px 0 0 hsl(var(--champagne)), 0 0 34px -12px hsl(var(--champagne) / 0.5)",
      },
      transitionTimingFunction: {
        atelier: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        /* Przetarcie folią po powierzchni przycisku przy najechaniu. */
        "foil-sweep": {
          from: { transform: "translateX(-120%)" },
          to: { transform: "translateX(120%)" },
        },
        /* Wejście zawartości zakładki — delikatne, 220 ms. */
        "rise-in": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "slide-in-rail": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        /* Wolne tętno wskaźnika „na żywo" / trwającej operacji. */
        breathe: {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.45" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "foil-sweep": "foil-sweep 0.9s cubic-bezier(0.22, 1, 0.36, 1)",
        "rise-in": "rise-in 0.22s cubic-bezier(0.22, 1, 0.36, 1)",
        "slide-in-rail": "slide-in-rail 0.24s cubic-bezier(0.22, 1, 0.36, 1)",
        breathe: "breathe 2.4s ease-in-out infinite",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
