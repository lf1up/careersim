'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { getTranslate } from '@/lib/i18n';
import { defaultLocale, type SiteLocale } from '@/lib/locales';

const LocaleContext = createContext<SiteLocale>(defaultLocale);

export function LocaleProvider({ locale, children }: { locale: SiteLocale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = () => useContext(LocaleContext);

export function useTranslate() {
  return getTranslate(useLocale());
}
