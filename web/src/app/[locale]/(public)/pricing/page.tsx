import { getTranslate } from '@/lib/i18n';
import { siteLocale } from '@/lib/locales';
import type { Metadata } from 'next';
import Link from '@/components/layout/LocalizedLink';
import { notFound } from 'next/navigation';
import { isPricingEnabled } from '@/lib/pricing';
import { PricingPage } from '@/components/billing/PricingPage';
import { fetchPlanCatalog } from '@/lib/billing';
import { RetroAlert } from '@/components/ui/RetroBadge';
import { metadataFor } from '@/lib/seo';
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = siteLocale((await params).locale);
  const t = getTranslate(locale);
  return metadataFor({
    title: t('Pricing'),
    description: t('Compare Free, Plus, and Pro practice allowances with monthly and yearly billing.'),
    path: '/pricing',
    locale,
    languages: true,
  });
}

export default async function Pricing({ searchParams, params: routeParams }: { params?: Promise<{ locale: string }>; searchParams: Promise<{ interval?: string }> }) {
  if (!isPricingEnabled()) notFound();
  const [catalog, params, route] = await Promise.all([fetchPlanCatalog().catch(() => null), searchParams, routeParams]);
  const t = getTranslate(route?.locale);
  if (!catalog) return (
    <div className="max-w-2xl mx-auto py-10">
      <h1 className="font-retro text-2xl mb-6">{t('Pricing')}</h1>
      <RetroAlert tone="error" title={t('Pricing unavailable')}>
        {t('We could not load the current plans.')}{' '}
        <Link href="/pricing" className="underline">{t('Try again')}</Link>{' '}
        {t('or')}{' '}<Link href="/contact" className="underline">{t('contact us')}</Link>.
      </RetroAlert>
    </div>
  );
  return <PricingPage catalog={catalog} initialInterval={params.interval === 'year' ? 'year' : 'month'} />;
}
