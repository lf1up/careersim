import { getTranslate } from '@/lib/i18n';
import { siteLocale } from '@/lib/locales';
import type { Metadata } from 'next';
import { ContactForm, type ContactReason } from '@/components/contact/ContactForm';
import { ContactScrollReset } from '@/components/contact/ContactScrollReset';
import { RetroCard } from '@/components/ui/RetroCard';
import { metadataFor, SITE_NAME } from '@/lib/seo';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = siteLocale((await params).locale);
  const t = getTranslate(locale);
  return metadataFor({
    title: t('Contact us'),
    description: t('Ask a question or discuss higher practice limits with the {site} team.', { site: SITE_NAME }),
    path: '/contact',
    locale,
    languages: true,
  });
}

export default async function ContactPage({ searchParams, params: routeParams }: { params?: Promise<{ locale: string }>; searchParams: Promise<{ reason?: string }> }) {
  const [params, route] = await Promise.all([searchParams, routeParams]);
  const t = getTranslate(route?.locale);
  const reason: ContactReason = params.reason === 'higher-limits' || params.reason === 'pro' ? params.reason : 'general';
  return (
    <div className="max-w-2xl mx-auto space-y-6 pt-2 pb-3 sm:pt-0 sm:pb-4 retro-fade-in">
      <ContactScrollReset />
      <RetroCard title={t('CONTACT US')} subtitle={t('Questions, support, or higher limits. No company required.')}>
        <ContactForm reason={reason} />
      </RetroCard>
    </div>
  );
}
