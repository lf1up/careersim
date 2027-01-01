// @vitest-environment node
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { afterEach, expect, it, vi } from 'vitest';
import { config, proxy } from './proxy';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('rewrites only legacy URLs to English and never selects a locale from browser preferences', async () => {
  vi.stubEnv('LANDING_ORIGIN', '');
  const response = await proxy(new NextRequest('https://careersim.local/simulations/brenda?from=home', {
    headers: { 'accept-language': 'ru-RU' },
  }));
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('x-middleware-rewrite')).toBe(
    'https://careersim.local/en/simulations/brenda?from=home',
  );
  const russian = await proxy(new NextRequest('https://careersim.local/ru/simulations/brenda'));
  expect(russian.headers.get('x-middleware-rewrite')).toBeNull();
});

it.each(['/ru', '/ru/business', '/ru/business/', '/ru/privacy', '/ru/terms', '/ru/security/'])('serves %s through Astro and preserves its query', async (path) => {
  vi.stubEnv('LANDING_ORIGIN', 'https://landing.example');
  const upstream = vi.fn(async () => new Response('<html lang="ru">', { headers: { 'x-robots-tag': 'noindex' } }));
  vi.stubGlobal('fetch', upstream);
  const response = await proxy(new NextRequest(`https://careersim.local${path}?from=app`));
  expect(upstream.mock.calls).toHaveLength(1);
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe(`https://landing.example${path}?from=app`);
  expect(response.headers.get('x-robots-tag')).toBeNull();
  expect(await response.text()).toContain('lang="ru"');
});

it.each(['/api/contact', '/sitemap.xml', '/llms.txt', '/robots.txt', '/_next/static/chunk.js', '/og/business'])(
  'leaves %s on its normal route',
  url => expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false),
);

it('matches existing deep links even when their slug contains dots', () => {
  expect(unstable_doesMiddlewareMatch({ config, url: '/simulations/example.v2' })).toBe(true);
});
