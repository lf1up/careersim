import { getTranslate } from '@/lib/i18n';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';

import { SITE_NAME } from '@/lib/seo';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const title = getTranslate((await params).locale)('Session');
  return { title: `${title} | ${SITE_NAME}` };
}

export default function SessionDetailLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
