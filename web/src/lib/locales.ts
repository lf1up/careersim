export const siteLocales = ['en', 'ru'] as const;
export type SiteLocale = (typeof siteLocales)[number];

export function isSiteLocale(value: string): value is SiteLocale {
  return siteLocales.some(locale => locale === value);
}

export const siteLocale = (value?: string): SiteLocale => value === 'ru' ? 'ru' : 'en';

export function unlocalizedPath(path: string): string {
  const match = /^\/(en|ru)(?=\/|[?#]|$)/.exec(path);
  if (!match) return path;
  const rest = path.slice(match[0].length);
  return '/' + rest.replace(/^\/+/, '');
}

export function localizedPath(path: string, locale: SiteLocale): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path;
  const normalized = unlocalizedPath(path);
  if (locale === 'en' || /^\/(?:blog|privacy|terms|security|business)(?=\/|[?#]|$)/.test(normalized)) return normalized;
  if (normalized === '/') return '/ru';
  return '/ru' + normalized;
}

export function localeSearch(locale: SiteLocale): string {
  return locale === 'en' ? '' : `?locale=${locale}`;
}

const russianPlurals = new Intl.PluralRules('ru');

export function goalCountLabel(count: number, locale: SiteLocale): string {
  if (locale === 'en') return `${count} goal${count === 1 ? '' : 's'}`;
  const plural = russianPlurals.select(count);
  const noun = plural === 'one' ? 'цель' : plural === 'few' ? 'цели' : 'целей';
  return `${count} ${noun}`;
}
