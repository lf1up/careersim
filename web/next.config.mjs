import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const landingOrigin = process.env.LANDING_ORIGIN?.replace(/\/$/, '');

const pluginsInstalled = fileURLToPath(
  new URL('./src/extensions/installed/index.ts', import.meta.url),
);
// Turbopack rejects an absolute alias (`/app/src/...`) as a server-relative
// import. These paths are relative to the project directory.
const pluginsEntry = existsSync(pluginsInstalled)
  ? './src/extensions/installed/index.ts'
  : './src/extensions/empty.ts';

// Public API base URL — used by `next/image` so the optimizer is allowed
// to fetch persona avatars from the API service. We accept both the
// browser-visible URL (`NEXT_PUBLIC_API_URL`) and an optional internal one
// (`API_INTERNAL_URL`, used by Docker compose) so the same URL passed to
// `<Image src="...">` can be reached from the Next server when it streams
// the original through the optimizer at `/_next/image`. The env vars are
// FULL base URLs — version path included when the API runs with a prefix
// (e.g. `http://localhost:8000/v1`) — and the allowed avatar path is
// derived from that same path below.
const apiUrls = [process.env.NEXT_PUBLIC_API_URL, process.env.API_INTERNAL_URL]
  .filter(Boolean)
  // Always allow the local default (API under /v1) when no envs are set.
  .concat('http://localhost:8000/v1');

// Ghost Content API / asset origin. Include both the compose-internal URL
// (`http://ghost:2368`) and the browser-facing URL (`http://localhost:2368`
// or prod `https://ghost.careersim.ai`) so `next/image` can optimize feature
// images regardless of which host Ghost stamps into `feature_image`.
const ghostUrls = [process.env.GHOST_API_URL, process.env.GHOST_PUBLIC_URL]
  .filter(Boolean)
  .concat('http://localhost:2368');

/** @type {import('next').RemotePattern[]} */
const avatarRemotePatterns = Array.from(
  new Map(
    apiUrls
      .map((raw) => {
        try {
          const url = new URL(raw);
          // Avatars live under the API's version prefix when it has one:
          // `http://host:8000/v1` allows `/v1/personas/**`, a bare origin
          // allows `/personas/**`.
          const basePath = url.pathname.replace(/\/+$/, '');
          return {
            protocol: url.protocol.replace(':', ''),
            hostname: url.hostname,
            port: url.port || '',
            pathname: `${basePath}/personas/**`,
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .map((p) => [`${p.protocol}://${p.hostname}:${p.port}${p.pathname}`, p]),
  ).values(),
);

/** @type {import('next').RemotePattern[]} */
const ghostImageRemotePatterns = Array.from(
  new Map(
    ghostUrls
      .map((raw) => {
        try {
          const url = new URL(raw);
          return {
            protocol: url.protocol.replace(':', ''),
            hostname: url.hostname,
            port: url.port || '',
            pathname: '/content/images/**',
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .map((p) => [`${p.protocol}://${p.hostname}:${p.port}${p.pathname}`, p]),
  ).values(),
);

// Ghost's starter posts (e.g. "Coming soon") use feature images hosted on
// Ghost's static CDN, not the local Ghost content volume.
const ghostCdnRemotePatterns = [
  {
    protocol: 'https',
    hostname: 'static.ghost.org',
    port: '',
    pathname: '/**',
  },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // DOMPurify uses jsdom's on-disk browser stylesheet when rendering Ghost posts.
  serverExternalPackages: ['isomorphic-dompurify'],
  typescript: {
    tsconfigPath: 'tsconfig.build.json',
  },
  turbopack: {
    resolveAlias: {
      '@careersim/plugins': pluginsEntry,
    },
  },
  env: {
    NEXT_PUBLIC_HAS_LANDING_ORIGIN: landingOrigin ? 'true' : 'false',
  },
  images: {
    // AVIF first (smallest), WebP fallback, original PNG as last resort.
    formats: ['image/avif', 'image/webp'],
    // Tighter set tuned for our retina-ish avatar use case (32–256 logical px).
    // The full default set is overkill and inflates the build manifest.
    imageSizes: [16, 32, 48, 64, 96, 128, 192, 256, 384],
    deviceSizes: [320, 480, 640, 750, 828, 1080, 1200, 1920],
    remotePatterns: [
      ...avatarRemotePatterns,
      ...ghostImageRemotePatterns,
      ...ghostCdnRemotePatterns,
    ],
    // Compose/dev: Ghost and API resolve to private/Docker IPs. Next 16 blocks
    // those by default; keep that protection on in production.
    dangerouslyAllowLocalIP: process.env.NODE_ENV !== 'production',
    // Cache optimized variants on the Next server for a day; the upstream
    // `Cache-Control` from the API still controls browser caching.
    minimumCacheTTL: 60 * 60 * 24,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Voice mode needs the mic on our own origin; nothing else does.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          // Full CSP needs an inline-script nonce story first; frame-ancestors
          // alone is the cheap high-value clickjacking guard.
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
  // Marketing pages (`/`, `/business`, legal, `/_astro/*`, `/favicon.svg`)
  // are proxied in `src/proxy.ts` rather than `rewrites()`, so we can
  // strip the landing project's `x-robots-tag: noindex` before it reaches
  // the apex. Contact form APIs stay on this Next app.
};

export default nextConfig;
