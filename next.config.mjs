/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Tryb "standalone" — samodzielny serwer Node do obrazu Docker / własnego VPS.
  // Vercel ignoruje tę opcję i buduje po swojemu, więc jest bezpieczna wszędzie.
  output: "standalone",
};

export default nextConfig;
