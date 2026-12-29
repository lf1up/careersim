'use client';

import { useLocale } from '@/contexts/LocaleContext';
import { getTranslate } from '@/lib/i18n';
import { defaultLocale, localeSettings, localizedPath, prefixLocale, siteLocales, type SiteLocale } from '@/lib/locales';

function savePreference(locale: SiteLocale) {
  try {
    window.localStorage.setItem('careersim-language', locale);
  } catch {
    // The link still switches the interface when storage is unavailable.
  }
}

export function LanguageMenu({ pathname, variant = 'inline' }: { pathname?: string; variant?: 'inline' | 'list' }) {
  const locale = useLocale();
  const path = pathname ?? '/profile#language';

  return (
    <ul className={variant === 'inline' ? 'flex flex-wrap gap-3' : undefined}>
      {siteLocales.map(value => {
        const href = localizedPath(path, value);
        const useLocalizedHome = value !== defaultLocale && href === path;
        const current = value === locale;
        const className = variant === 'list'
          ? `block px-2 py-1 underline hover:bg-retro-muted dark:hover:bg-retro-paper-dark ${current ? 'font-bold' : ''}`
          : `inline-block border-2 border-current px-3 py-2 text-sm font-semibold ${current ? 'bg-primary-300 text-black' : 'underline'}`;

        return (
          <li key={value}>
            <a
              className={className}
              href={useLocalizedHome ? prefixLocale('/', value) : href}
              hrefLang={value}
              lang={value}
              aria-current={current ? 'true' : undefined}
              onClick={event => {
                savePreference(value);
                if (pathname && !useLocalizedHome) {
                  event.currentTarget.href = href + window.location.search + window.location.hash;
                }
              }}
            >
              {useLocalizedHome ? getTranslate(value)('{language} · Home', { language: localeSettings[value].name }) : localeSettings[value].name}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
