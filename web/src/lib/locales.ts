export const defaultLocale = 'en';
export const localeSettings = {
  en: { name: 'English', openGraph: 'en_US', voice: true },
  ru: { name: 'Русский', openGraph: 'ru_RU', voice: false },
} as const;
export type SiteLocale = keyof typeof localeSettings;
export const siteLocales = Object.keys(localeSettings) as SiteLocale[];

export function isSiteLocale(value: string): value is SiteLocale {
  return Object.hasOwn(localeSettings, value);
}

export const siteLocale = (value?: string): SiteLocale => value && isSiteLocale(value) ? value : defaultLocale;

const localePrefix = /^\/([^/?#]+)(?=\/|[?#]|$)/;

export function pathLocale(path: string): SiteLocale | undefined {
  const value = localePrefix.exec(path)?.[1];
  return value && isSiteLocale(value) ? value : undefined;
}

export function unlocalizedPath(path: string): string {
  const locale = pathLocale(path);
  if (!locale) return path;
  return '/' + path.slice(locale.length + 1).replace(/^\/+/, '');
}

export function prefixLocale(path: string, locale: SiteLocale): string {
  if (locale === defaultLocale) return path;
  return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

export function localizedPath(path: string, locale: SiteLocale): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path;
  const normalized = unlocalizedPath(path);
  if (/^\/(?:blog|privacy|terms|security|business)(?=\/|[?#]|$)/.test(normalized)) return normalized;
  return prefixLocale(normalized, locale);
}

export function localeSearch(locale: SiteLocale): string {
  return locale === defaultLocale ? '' : `?locale=${locale}`;
}

const countNouns: Record<SiteLocale, Record<'goal' | 'message', Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }>> = {
  en: { goal: { one: 'goal', other: 'goals' }, message: { one: 'message', other: 'messages' } },
  ru: {
    goal: { one: 'цель', few: 'цели', many: 'целей', other: 'цели' },
    message: { one: 'сообщение', few: 'сообщения', many: 'сообщений', other: 'сообщения' },
  },
};

export function formatCount(count: number, locale: SiteLocale, nouns: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }): string {
  const category = new Intl.PluralRules(locale).select(count);
  return `${count.toLocaleString(locale)} ${nouns[category] ?? nouns.other}`;
}

export function goalCountLabel(count: number, locale: SiteLocale): string {
  return formatCount(count, locale, countNouns[locale].goal);
}

export function messageCountLabel(count: number, locale: SiteLocale): string {
  return formatCount(count, locale, countNouns[locale].message);
}

export function formatMessage(
  template: string,
  values: Record<string, string | number>,
  locale: SiteLocale,
): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
    if (!Object.hasOwn(values, key)) return placeholder;
    const value = values[key];
    return typeof value === 'number' ? value.toLocaleString(locale) : value;
  });
}
