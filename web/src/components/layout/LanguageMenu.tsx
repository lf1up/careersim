'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useLocale } from '@/contexts/LocaleContext';
import { localizedPath, siteLocales, type SiteLocale } from '@/lib/locales';

const preferenceKey = 'careersim-language';
const dismissalKey = 'careersim-language-suggestion-dismissed';
const names: Record<SiteLocale, string> = { en: 'English', ru: 'Русский' };

export function LanguageMenu() {
  const locale = useLocale();
  const pathname = usePathname() || '/';
  const suggestion = useRef<HTMLDivElement>(null);
  const currentEnglishPath = localizedPath(pathname, 'en');
  const destination = (value: SiteLocale) => {
    const path = localizedPath(pathname, value);
    return value === 'ru' && path === currentEnglishPath ? '/ru' : path;
  };
  const russianPageAvailable = localizedPath(pathname, 'ru') !== currentEnglishPath;

  useEffect(() => {
    try {
      const preferred = window.localStorage.getItem(preferenceKey);
      const browserPrefersRussian = navigator.languages
        .map(language => language.toLowerCase().split('-')[0])
        .find(language => language === 'en' || language === 'ru') === 'ru';
      if (suggestion.current) {
        suggestion.current.hidden = locale !== 'en' || !russianPageAvailable ||
          window.localStorage.getItem(dismissalKey) === 'ru' ||
          !(preferred === 'ru' || (preferred === null && browserPrefersRussian));
      }
    } catch {
      // Locale links remain available if browser storage is disabled.
    }
  }, [locale, russianPageAvailable]);

  const select = (link: HTMLAnchorElement, selected: SiteLocale) => {
    try {
      window.localStorage.setItem(preferenceKey, selected);
      window.localStorage.removeItem(dismissalKey);
    } catch {
      // A browser can still navigate with storage disabled.
    }
    link.href = destination(selected) + (russianPageAvailable ? location.search + location.hash : '');
  };

  const dismiss = () => {
    if (suggestion.current) suggestion.current.hidden = true;
    try {
      window.localStorage.setItem(dismissalKey, 'ru');
    } catch {
      // The current suggestion is already hidden.
    }
  };

  return (
    <div className="relative shrink-0">
      <details className="relative">
        <summary className="cursor-pointer border-2 border-current bg-retro-paper px-2 py-1 text-sm text-retro-ink dark:bg-retro-paper-dark dark:text-retro-ink-dark">
          {locale === 'ru' ? 'Язык' : 'Language'}
        </summary>
        <ul className="absolute right-0 z-50 min-w-28 border-2 border-current bg-retro-paper p-2 text-retro-ink shadow-retro-2 dark:bg-retro-paper-dark dark:text-retro-ink-dark">
          {siteLocales.map(value => (
            <li key={value}>
              <a
                className="block px-2 py-1 underline"
                href={destination(value)}
                hrefLang={value}
                lang={value}
                aria-current={value === locale ? 'true' : undefined}
                onClick={event => select(event.currentTarget, value)}
              >
                {value === 'ru' && !russianPageAvailable ? 'Русский · Главная' : names[value]}
              </a>
            </li>
          ))}
        </ul>
      </details>
      <div ref={suggestion} hidden lang="ru" className="absolute right-0 z-50 w-52 border-2 border-current bg-retro-paper p-3 text-sm text-retro-ink shadow-retro-2 dark:bg-retro-paper-dark dark:text-retro-ink-dark">
        <p>Хотите читать сайт по-русски?</p>
        <div className="mt-2 flex justify-between gap-2">
          <a className="underline" href={localizedPath(pathname, 'ru')} hrefLang="ru" onClick={event => select(event.currentTarget, 'ru')}>
            Русский
          </a>
          <button type="button" className="underline" onClick={dismiss}>Нет, спасибо</button>
        </div>
      </div>
    </div>
  );
}
