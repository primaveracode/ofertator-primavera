/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Bez nagłówka `X-Powered-By: Next.js` (audyt bezpieczeństwa 08.12.2026, S9).
  poweredByHeader: false,
  // Tryb "standalone" — samodzielny serwer Node do obrazu Docker / własnego VPS.
  // Vercel ignoruje tę opcję i buduje po swojemu, więc jest bezpieczna wszędzie.
  output: "standalone",

  /*
   * CSP dla stron ustawia WYŁĄCZNIE proxy (lib/page-policy.ts). Drugi nagłówek CSP w regule obejmującej strony
   * zasłaniał na Vercelu ten, z którego Next odczytuje nonce — skrypty zostawały bez nonce, więc
   * `CSP_MODE=enforce` zablokowałby całą aplikację (wdrożenie 22.12.2026; `next start` tego nie pokazuje).
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" }],
      },
    ];
  },
};

export default nextConfig;
