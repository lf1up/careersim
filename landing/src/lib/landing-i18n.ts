import { russianCopy } from './landing-ru';
import type { LandingLocale } from './landing-locales';

export * from './landing-locales';

const catalogs: Partial<Record<LandingLocale, Readonly<Record<string, string>>>> = {
  ru: russianCopy,
};

export function landingTranslation(locale: LandingLocale) {
  const catalog = catalogs[locale];
  return (message: string, values?: Record<string, string>) => {
    const translation = catalog && Object.hasOwn(catalog, message) ? catalog[message] : message;
    return values ? translation.replace(/\{(\w+)\}/g, (token, key: string) => Object.hasOwn(values, key) ? values[key] : token) : translation;
  };
}
