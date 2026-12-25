import { siteLocale } from '@/lib/locales';
import type { Metadata } from 'next';
import { ContactForm, type ContactReason } from '@/components/contact/ContactForm';
import { ContactScrollReset } from '@/components/contact/ContactScrollReset';
import { RetroCard } from '@/components/ui/RetroCard';
import { metadataFor, SITE_NAME } from '@/lib/seo';

const englishMetadata: Metadata = metadataFor({ title: 'Contact us', path: '/contact', languages: true, description: `Ask a question or discuss higher practice limits with the ${SITE_NAME} team.` });
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  return siteLocale((await params).locale) === 'ru' ? metadataFor({
    title: 'Связаться с нами', description: 'Задайте вопрос команде или обсудите увеличение лимитов практики.', path: '/contact', locale: 'ru', languages: true,
  }) : englishMetadata;
}

export default async function ContactPage({ searchParams, params: routeParams }: { params?: Promise<{ locale: string }>; searchParams: Promise<{ reason?: string }> }) {
  const [params, route] = await Promise.all([searchParams, routeParams]);
  const russian = route?.locale === 'ru';
  const reason: ContactReason = params.reason === 'higher-limits' || params.reason === 'pro' ? params.reason : 'general';
  return (
    <div className="max-w-2xl mx-auto space-y-6 pt-2 pb-3 sm:pt-0 sm:pb-4 retro-fade-in">
      <ContactScrollReset />
      <RetroCard title={russian ? 'СВЯЗАТЬСЯ С НАМИ' : 'CONTACT US'} subtitle={russian ? 'Задайте вопрос, обратитесь в поддержку или обсудите увеличение лимитов.' : 'Questions, support, or higher limits. No company required.'}>
        <ContactForm reason={reason} />
      </RetroCard>
    </div>
  );
}
