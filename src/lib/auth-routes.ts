const PUBLIC_PAGES = ["/login", "/register", "/forgot-password", "/reset-password"];
const PUBLIC_FILES = ["/manifest.webmanifest", "/icon.png", "/favicon.ico", "/robots.txt"];
const STATIC_EXT = /\.(?:png|jpe?g|gif|svg|ico|webp|avif|webmanifest|txt|xml|woff2?)$/i;

/** Paths the proxy must never redirect to /login (auth pages, API, static assets). */
export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true;
  if (PUBLIC_FILES.includes(pathname)) return true;
  if (pathname === "/api" || pathname.startsWith("/api/")) return true;
  if (pathname.startsWith("/_next/") || pathname.startsWith("/icons/")) return true;
  return STATIC_EXT.test(pathname);
}

/** Returns a safe same-origin relative path for ?next=, or null (rejects //evil.com, https://..., backslashes). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  if (/[\u0000-\u001f]/.test(next)) return null;
  return next;
}
