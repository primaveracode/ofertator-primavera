/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Bez nagłówka `X-Powered-By: Next.js` (audyt bezpieczeństwa 08.12.2026, S9).
  poweredByHeader: false,
  // Tryb "standalone" — samodzielny serwer Node do obrazu Docker / własnego VPS.
  // Vercel ignoruje tę opcję i buduje po swojemu, więc jest bezpieczna wszędzie.
  output: "standalone",

  /*
   * Nagłówki bezpieczeństwa (pakiet P4b, 21.10). Świadomie BEZ pełnego CSP —
   * zakładki 08/09 ładują silnik ONNX (wasm, Worker, `import()` z /ort/),
   * a zdjęcia idą z allegroimg.com; pełna polityka wymagałaby osobnego testu
   * każdej ścieżki. `frame-ancestors 'none'` + `X-Frame-Options` blokują
   * osadzenie aplikacji w cudzej ramce (clickjacking).
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
