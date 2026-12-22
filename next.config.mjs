/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Bez nagłówka `X-Powered-By: Next.js` (audyt bezpieczeństwa 08.12.2026, S9).
  poweredByHeader: false,
  // Tryb "standalone" — samodzielny serwer Node do obrazu Docker / własnego VPS.
  // Vercel ignoruje tę opcję i buduje po swojemu, więc jest bezpieczna wszędzie.
  output: "standalone",

  // Minimum także dla zasobów statycznych i trybu obserwacji.
  // Polityka z jednorazowym nonce dla HTML powstaje w lib/page-policy.ts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
