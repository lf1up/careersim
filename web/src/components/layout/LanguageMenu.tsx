'use client';

import { useLocale } from '@/contexts/LocaleContext';
import { localizedPath, siteLocales, type SiteLocale } from '@/lib/locales';

const names: Record<SiteLocale, string> = { en: 'English', ru: 'Русский' };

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
        const useRussianHome = value === 'ru' && href === path;
        const current = value === locale;
        const className = variant === 'list'
          ? `block px-2 py-1 underline hover:bg-retro-muted dark:hover:bg-retro-paper-dark ${current ? 'font-bold' : ''}`
          : `inline-block border-2 border-current px-3 py-2 text-sm font-semibold ${current ? 'bg-primary-300 text-black' : 'underline'}`;

        return (
          <li key={value}>
            <a
              className={className}
              href={useRussianHome ? '/ru' : href}
              hrefLang={value}
              lang={value}
              aria-current={current ? 'true' : undefined}
              onClick={event => {
                savePreference(value);
                if (pathname && !useRussianHome) {
                  event.currentTarget.href = href + window.location.search + window.location.hash;
                }
              }}
            >
              {useRussianHome ? 'Русский · Главная' : names[value]}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
