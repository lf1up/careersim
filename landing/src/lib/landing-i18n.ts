import { russianCopy } from './landing-ru';

export type LandingLocale = 'en' | 'ru';

export function landingTranslation(locale: LandingLocale) {
  return (english: keyof typeof russianCopy) => locale === 'ru' ? russianCopy[english] : english;
}

export function landingPath(path: string, locale: LandingLocale) {
  if (locale === 'en') return path;
  return path === '/' ? '/ru' : `/ru${path}`;
}

export function landingAppLink(value: string, locale: LandingLocale, siteUrl: string) {
  if (locale === 'en') return value;
  const url = new URL(value, siteUrl);
  if (!/^\/ru(?:\/|$)/.test(url.pathname)) url.pathname = landingPath(url.pathname, locale);
  return url.href;
}
