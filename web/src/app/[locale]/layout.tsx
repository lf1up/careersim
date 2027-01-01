import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';

import { Providers } from '@/components/layout/Providers';
import { getTranslate } from '@/lib/i18n';
import { metadataFor, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/seo';

import { notFound } from 'next/navigation';
import { defaultLocale, isSiteLocale, siteLocale, siteLocales } from '@/lib/locales';

import '../globals.css';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = siteLocale((await params).locale);
  const t = getTranslate(locale);
  const title = `${SITE_NAME} | ${t('AI career simulation practice')}`;
  return {
    ...metadataFor({
      title,
      description: locale === defaultLocale ? SITE_DESCRIPTION : t('Practice career conversations with AI simulations for interviews, workplace scenarios, feedback, and professional growth.'),
      locale,
      keywords: ['AI career simulations', 'career coaching', 'interview practice', 'workplace communication', 'professional development'].map(word => t(word)),
      robots: {
        index: true,
        follow: true,
        googleBot: {
          index: true,
          follow: true,
          'max-image-preview': 'large',
          'max-snippet': -1,
          'max-video-preview': -1,
        },
      },
    }),
    metadataBase: new URL(SITE_URL),
    applicationName: SITE_NAME,
    title: { default: title, template: `%s | ${SITE_NAME}` },
    icons: { icon: '/favicon.svg', shortcut: '/favicon.svg' },
  };
}

export function generateStaticParams() {
  return siteLocales.map(locale => ({ locale }));
}

export default async function RootLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isSiteLocale(locale)) notFound();
  return (
    <html lang={locale} suppressHydrationWarning>
      {/* suppressHydrationWarning is shallow (this element's attributes
          only): browser extensions like Grammarly inject data-* attrs
          into <body> before React hydrates. Real mismatches in page
          content below are still reported. */}
      <body suppressHydrationWarning>
        <Providers locale={locale}>{children}</Providers>
        <Analytics />
      </body>
    </html>
  );
}
