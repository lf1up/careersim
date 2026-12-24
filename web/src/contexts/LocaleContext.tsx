'use client';

import { createContext, useContext, type ReactNode } from 'react';
import russianMessages from '@/messages/ru.json';
import type { SiteLocale } from '@/lib/locales';

const LocaleContext = createContext<SiteLocale>('en');

export function LocaleProvider({ locale, children }: { locale: SiteLocale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);

const messages: Readonly<Record<string, string>> = russianMessages;
const russianText = (message: string) => Object.hasOwn(messages, message) ? messages[message] : message;
const englishText = (message: string) => message;

export function useTranslate(): (message: string) => string {
  return useLocale() === 'ru' ? russianText : englishText;
}
