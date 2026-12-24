import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';

import { Providers } from '@/components/layout/Providers';
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/seo';

import { notFound } from 'next/navigation';
import { isSiteLocale, siteLocales } from '@/lib/locales';

import '../globals.css';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: `${SITE_NAME} | AI career simulation practice`,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  keywords: [
    'AI career simulations',
    'career coaching',
    'interview practice',
    'workplace communication',
    'professional development',
  ],
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: `${SITE_NAME} | AI career simulation practice`,
    description: SITE_DESCRIPTION,
    url: '/',
    siteName: SITE_NAME,
    type: 'website',
    locale: 'en_US',
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${SITE_NAME} preview`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${SITE_NAME} | AI career simulation practice`,
    description: SITE_DESCRIPTION,
    images: ['/opengraph-image'],
  },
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
  icons: {
    icon: '/favicon.svg',
    shortcut: '/favicon.svg',
  },
};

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
