import type { Metadata } from 'next';

import { localizedPath, siteLocale } from '@/lib/locales';
import { listPublicSimulations } from '@/lib/public-api';
import { absoluteUrl, metadataFor, SITE_NAME } from '@/lib/seo';

import { SimulationsClient } from './SimulationsClient';
import { B2BBanner } from './B2BBanner';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = siteLocale((await params).locale);
  if (locale === 'en') return metadataFor({
    title: 'AI career simulations',
    description: 'Browse AI career simulations for interview preparation, workplace communication, conflict resolution, and professional coaching practice.',
    path: '/simulations',
    languages: true,
  });
  return metadataFor({
    title: 'Карьерные симуляции с ИИ',
    description: 'Подготовьтесь к собеседованию, переговорам и сложным рабочим разговорам.',
    path: '/simulations',
    locale,
    languages: true,
  });
}

export default async function SimulationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = siteLocale((await params).locale);
  const simulations = await listPublicSimulations(locale).catch(() => []);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: `${SITE_NAME} AI career simulations`,
            itemListElement: simulations.map((simulation, index) => ({
              '@type': 'ListItem',
              position: index + 1,
              url: absoluteUrl(localizedPath(`/simulations/${simulation.slug}`, locale)),
              name: simulation.title,
              description: simulation.description,
            })),
          }),
        }}
      />
      <SimulationsClient initialSimulations={simulations} />
      {locale === 'en' && <B2BBanner />}
    </>
  );
}
