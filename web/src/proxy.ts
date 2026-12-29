import { type NextRequest, NextResponse } from 'next/server';

import { defaultLocale, localizedPath, pathLocale, unlocalizedPath } from '@/lib/locales';

import {
  buildLandingOriginUrl,
  headersForApexFromLanding,
  isLandingProxyPath,
  requestHeadersForLanding,
} from '@/lib/landing-proxy';

export async function proxy(request: NextRequest) {
  const origin = process.env.LANDING_ORIGIN?.replace(/\/$/, '');
  const { pathname, search } = request.nextUrl;
  if (!origin || !isLandingProxyPath(pathname) || !['GET', 'HEAD'].includes(request.method)) {
    if (pathname === '/favicon.svg' || pathname.startsWith('/_astro/') || pathname.startsWith('/avatars/')) {
      return NextResponse.next();
    }
    const locale = pathLocale(pathname);
    const url = request.nextUrl.clone();
    if (locale) {
      const path = unlocalizedPath(pathname);
      if (locale === defaultLocale || localizedPath(path, locale) === path) {
        url.pathname = path;
        return NextResponse.redirect(url, 308);
      }
      return NextResponse.next();
    }
    url.pathname = pathname === '/' ? `/${defaultLocale}` : `/${defaultLocale}${pathname}`;
    return NextResponse.rewrite(url);
  }

  const dest = buildLandingOriginUrl(origin, pathname, search);

  let upstream: Response;
  try {
    upstream = await fetch(dest, {
      method: request.method,
      headers: requestHeadersForLanding(
        request.headers,
        process.env.LANDING_BYPASS_SECRET,
      ),
      redirect: 'manual',
    });
  } catch {
    return new NextResponse('Landing origin unreachable', { status: 502 });
  }

  return new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: headersForApexFromLanding(upstream.headers),
  });
}

// Keep in sync with `isLandingProxyPath` in `@/lib/landing-proxy`.
export const config = {
  matcher: [
    '/((?!api(?:/|$)|_next(?:/|$)|_vercel(?:/|$)|_astro(?:/|$)|avatars(?:/|$)|og(?:/|$)|opengraph-image(?:/|$)|[^/]+\\.[^/]+$).*)',
    '/favicon.svg',
    '/_astro/:path*',
    '/avatars/:path*',
  ],
};
