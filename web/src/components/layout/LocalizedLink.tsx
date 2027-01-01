'use client';

import Link from 'next/link';
import type { ComponentProps } from 'react';
import { useLocale } from '@/contexts/LocaleContext';
import { localizedPath } from '@/lib/locales';

export default function LocalizedLink({ href, ...props }: ComponentProps<typeof Link>) {
  const locale = useLocale();
  return <Link {...props} href={typeof href === 'string' ? localizedPath(href, locale) : href} />;
}
