import { siteLocale } from '@/lib/locales';
import type { Metadata } from 'next';
import Link from '@/components/layout/LocalizedLink';
import { notFound } from 'next/navigation';
import { isPricingEnabled } from '@/lib/pricing';
import { PricingPage } from '@/components/billing/PricingPage';
import { fetchPlanCatalog } from '@/lib/billing';
import { RetroAlert } from '@/components/ui/RetroBadge';
import { metadataFor } from '@/lib/seo';
const englishMetadata: Metadata = metadataFor({ title: 'Pricing', path: '/pricing', languages: true, description: 'Compare Free, Plus, and Pro practice allowances with monthly and yearly billing.' });
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  return siteLocale((await params).locale) === 'ru' ? metadataFor({
    title: 'Тарифы', description: 'Сравните тарифы и лимиты практики. Доступна оплата за месяц и за год.', path: '/pricing', locale: 'ru', languages: true,
  }) : englishMetadata;
}

export default async function Pricing({ searchParams, params: routeParams }: { params?: Promise<{ locale: string }>; searchParams: Promise<{ interval?: string }> }) {
  if (!isPricingEnabled()) notFound();
  const [catalog, params, route] = await Promise.all([fetchPlanCatalog().catch(() => null), searchParams, routeParams]);
  if (!catalog && route?.locale === 'ru') {
    return <div className="max-w-2xl mx-auto py-10"><h1 className="font-retro text-2xl mb-6">Тарифы</h1><RetroAlert tone="error" title="Тарифы недоступны">Не удалось загрузить тарифы. <Link href="/pricing" className="underline">Повторите попытку</Link> или <Link href="/contact" className="underline">свяжитесь с нами</Link>.</RetroAlert></div>;
  }
  if (!catalog) return <div className="max-w-2xl mx-auto py-10"><h1 className="font-retro text-2xl mb-6">Pricing</h1><RetroAlert tone="error" title="Pricing unavailable">We could not load the current plans. <Link href="/pricing" className="underline">Try again</Link> or <Link href="/contact" className="underline">contact us</Link>.</RetroAlert></div>;
  return <PricingPage catalog={catalog} initialInterval={params.interval === 'year' ? 'year' : 'month'} />;
}
