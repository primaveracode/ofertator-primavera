import type { Config } from "tailwindcss";

/**
 * Konfiguracja pod system „Framed sheet” (Ofertator 2.0; opis ramy, arkusza
 * i tokenów jest w nagłówku `app/globals.css` — to tam żyją same wartości).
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
        // Jeden krój na cały interfejs; dawne „display" (szeryf) to dziś ten sam krój.
        display: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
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
        /* Pary tło/tekst pieczątek statusu (globals.css, ≥ 6:1). */
        pill: {
          "positive-bg": "hsl(var(--pill-positive-bg))",
          "positive-ink": "hsl(var(--pill-positive-ink))",
          "negative-bg": "hsl(var(--pill-negative-bg))",
          "negative-ink": "hsl(var(--pill-negative-ink))",
          "warning-bg": "hsl(var(--pill-warning-bg))",
          "warning-ink": "hsl(var(--pill-warning-ink))",
          "warning-edge": "hsl(var(--pill-warning-edge))",
          "neutral-bg": "hsl(var(--pill-neutral-bg))",
          "neutral-ink": "hsl(var(--pill-neutral-ink))",
          "brand-bg": "hsl(var(--pill-brand-bg))",
          "brand-ink": "hsl(var(--pill-brand-ink))",
        },
        /* Kolory znaku marki (z ikony aplikacji) — tylko znak, nie interfejs. */
        brand: "hsl(var(--brand) / <alpha-value>)",
        leaf: "hsl(var(--leaf) / <alpha-value>)",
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
        // Arkusz roboczy i okna dialogowe (rzeczy „na wierzchu").
        panel: "1rem",
        sheet: "1rem",
      },
      /* Bez cieni na rzeczach w spoczynku: dawne nazwy zostają (używa ich kod
         zakładek), ale nic nie rysują. Cień ma tylko to, co naprawdę unosi się
         nad ekranem: `shadow-panel` (okno, menu, podpowiedź, powiadomienie). */
      boxShadow: {
        soft: "none",
        card: "none",
        panel: "0 1px 2px rgb(0 0 0 / 0.06), 0 12px 32px -8px rgb(0 0 0 / 0.14)",
        lift: "none",
        foil: "none",
        rail: "none",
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
