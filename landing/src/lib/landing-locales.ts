export const defaultLandingLocale = 'en';
export const landingLocales = {
  en: { name: 'English', openGraph: 'en_US' },
  ru: { name: 'Русский', openGraph: 'ru_RU' },
} as const;
export type LandingLocale = keyof typeof landingLocales;
export const supportedLandingLocales = Object.keys(landingLocales) as LandingLocale[];

export function isLandingLocale(value: string): value is LandingLocale {
  return Object.hasOwn(landingLocales, value);
}

export function landingPath(path: string, locale: LandingLocale) {
  if (locale === defaultLandingLocale) return path;
  return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

export function landingAppLink(value: string, locale: LandingLocale, siteUrl: string) {
  if (locale === defaultLandingLocale) return value;
  const url = new URL(value, siteUrl);
  const [, firstSegment] = url.pathname.split('/');
  if (!isLandingLocale(firstSegment)) url.pathname = landingPath(url.pathname, locale);
  return url.href;
}
