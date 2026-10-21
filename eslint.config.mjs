import coreWebVitals from "eslint-config-next/core-web-vitals";

/**
 * ESLint (konfiguracja „flat”) — Next 16 usunął `next lint`, więc lint
 * uruchamia `npm run lint` (ESLint wprost). Zakres jak dawniej w `next lint`:
 * kod aplikacji, bez skryptów, testów i ich skompilowanych katalogów.
 */
const config = [
  {
    ignores: [".next/**", "node_modules/**", "public/**", "scripts/**", "tests/**", "next-env.d.ts"],
  },
  ...coreWebVitals,
  {
    rules: {
      "react/no-unescaped-entities": "off",
      /*
       * Reguły z `eslint-plugin-react-hooks` 7 pisane pod React Compiler (nie
       * włączamy go). Dawny lint (Next 14) ich nie miał; kod przeszedł migrację
       * bez zmian zachowania — ich wdrożenie to osobny refaktor (31 miejsc,
       * m.in. edytor opisów z udokumentowanymi pułapkami), nie część migracji.
       */
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/purity": "off",
      // Przekierowanie na stałą ścieżkę własnej aplikacji (`/login`) — świadome.
      "@next/next/no-location-assign-relative-destination": "off",
    },
  },
];

export default config;
