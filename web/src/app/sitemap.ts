import type { MetadataRoute } from 'next';

import { isBlogEnabled } from '@/lib/blog';
import { crawlableSimulations, publicCrawlPages } from '@/lib/crawl-pages';
import { getAllPosts, type GhostPost } from '@/lib/ghost';
import { listPublicSimulations } from '@/lib/public-api';
import { localizedPath } from '@/lib/locales';
import { absoluteUrl } from '@/lib/seo';

export const revalidate = 300;

function postLastModified(post: GhostPost): Date | undefined {
  for (const value of [post.updated_at, post.published_at]) {
    if (!value) continue;
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date;
  }
}

function translatedEntries(path: string, priority: number, changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency'] = 'weekly'): MetadataRoute.Sitemap {
  const en = absoluteUrl(path);
  const ru = absoluteUrl(localizedPath(path, 'ru'));
  const languages = { en, ru, 'x-default': en };
  return [en, ru].map(url => ({
    url, priority, changeFrequency, alternates: { languages },
  }));
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [simulations, posts] = await Promise.all([
    listPublicSimulations().catch(() => []),
    isBlogEnabled() ? getAllPosts() : Promise.resolve([]),
  ]);

  const entries: MetadataRoute.Sitemap = [
    ...publicCrawlPages().flatMap(({ path, changeFrequency, priority }) =>
      ['/', '/simulations', '/contact', '/pricing'].includes(path)
        ? translatedEntries(path, priority, changeFrequency)
        : [{ url: absoluteUrl(path), changeFrequency, priority }],
    ),
    ...crawlableSimulations(simulations).flatMap(simulation =>
      translatedEntries(`/simulations/${encodeURIComponent(simulation.slug)}`, 0.7),
    ),
    ...posts.flatMap(post => post.slug ? [{
      url: absoluteUrl(`/blog/${encodeURIComponent(post.slug)}`),
      lastModified: postLastModified(post),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }] : []),
  ];
  return [...new Map(entries.map(entry => [entry.url, entry])).values()];
}
