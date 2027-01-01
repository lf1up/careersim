import { getTranslate } from '@/lib/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return { title: getTranslate(locale)('Page not found') };
}

export default function MissingPage(): never {
  notFound();
}
