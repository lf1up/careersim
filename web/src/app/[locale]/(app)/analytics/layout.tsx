import { getTranslate } from '@/lib/i18n';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  return { title: getTranslate((await params).locale)('Analytics') };
}

export default function AnalyticsLayout({ children }: { children: ReactNode }) {
  return children;
}
