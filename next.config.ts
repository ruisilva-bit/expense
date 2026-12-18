import type { NextConfig } from "next";

// Origens (hostnames, sem esquema nem porta) que podem pedir o dev server.
// Por omissão mantém o IP de LAN já usado no repositório (T108).
const envDevOrigins = process.env.NEXT_ALLOWED_DEV_ORIGINS?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const contentSecurityPolicy = [
  "default-src 'self'",
  "connect-src 'self' https://*.supabase.co",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  // 'unsafe-inline' necessário por agora: script de tema inline em src/app/layout.tsx.
  "script-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // CSP apenas em modo report-only (não bloqueia). Ver T108 para o enforcing (fora de âmbito).
  { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  // Gera .next/standalone (servidor mínimo) para a imagem Docker.
  output: "standalone",
  allowedDevOrigins:
    envDevOrigins && envDevOrigins.length > 0 ? envDevOrigins : ["192.168.1.35"],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
