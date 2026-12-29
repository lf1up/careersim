import russianMessages from '@/messages/ru.json';
import { formatMessage, siteLocale, type SiteLocale } from './locales';

export type Messages = Readonly<Record<string, string>>;
export type Translate = (message: string, values?: Record<string, string | number>) => string;

const catalogs: Partial<Record<SiteLocale, Messages>> = { ru: russianMessages };

export function createTranslator(locale: SiteLocale, messages?: Messages): Translate {
  const catalog = catalogs[locale];
  return (message, values) => {
    const translated = messages && Object.hasOwn(messages, message) ? messages[message]
      : catalog && Object.hasOwn(catalog, message) ? catalog[message]
      : message;
    return values ? formatMessage(translated, values, locale) : translated;
  };
}

const translators = new Map<SiteLocale, Translate>();

/** Shared by server-rendered pages, metadata and the client locale context. */
export function getTranslate(value?: string): Translate {
  const locale = siteLocale(value);
  const existing = translators.get(locale);
  if (existing) return existing;
  const translate = createTranslator(locale);
  translators.set(locale, translate);
  return translate;
}
