'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/contexts/LocaleContext';
import { localizedPath } from './locales';

export function useLocalizedRouter() {
  const router = useRouter();
  const locale = useLocale();
  return useMemo(() => ({
    ...router,
    push: (href: string, options?: Parameters<typeof router.push>[1]) =>
      router.push(localizedPath(href, locale), ...(options ? [options] : [])),
    replace: (href: string, options?: Parameters<typeof router.replace>[1]) =>
      router.replace(localizedPath(href, locale), ...(options ? [options] : [])),
  }), [router, locale]);
}
