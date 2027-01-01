'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { useLocalizedRouter } from '@/lib/use-localized-router';
import { useState } from 'react';

import Link from '@/components/layout/LocalizedLink';
import { useAuth } from '@/contexts/AuthContext';
import { ApiError } from '@/lib/api';
import { billingCountries, isBillingCountry } from '@/lib/billing-countries';
import { durationLabel, fetchPlanCatalog, startCheckout, windowLabel, money, type PlanCatalogResponse, type BillingChoice, type BillingInterval } from '@/lib/billing';
import { Button } from '@/components/ui/Button';
import { RetroAlert } from '@/components/ui/RetroBadge';

export function PricingPage({ catalog: initialCatalog, initialInterval = 'month' }: { catalog: PlanCatalogResponse; initialInterval?: BillingInterval }) {
  const locale = useLocale();
  const t = useTranslate();
  const router = useLocalizedRouter();
  const [catalog, setCatalog] = useState(initialCatalog);
  const [interval, setInterval] = useState<BillingInterval>(initialInterval);
  const [billingCountry, setBillingCountry] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { isAuthenticated, isLoading } = useAuth();

  async function buy(selected: BillingChoice) {
    setBusy(selected.tier);
    setError(null);
    try {
      const current = await fetchPlanCatalog(true);
      setCatalog(current);
      if (current.plans.find(plan => plan.tier === selected.tier)?.availability !== 'available') throw new Error(t("This plan is currently unavailable. Please check again later."));
      if (current.billingCountryRequired && !isBillingCountry(billingCountry)) throw new Error(t("Select your billing country before checkout."));
      const checkout = await startCheckout(current.billingCountryRequired ? { ...selected, billingCountry } : selected);
      window.location.assign(checkout.url);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        router.push(`/login?next=${encodeURIComponent(`/pricing?tier=${selected.tier}&interval=${selected.interval}`)}`);
        return;
      }
      setError(t(failure instanceof Error ? failure.message : "Could not open checkout. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  return <div className="space-y-8 pb-8 retro-fade-in">
    <header className="max-w-3xl mx-auto text-center space-y-4">
      <p className="font-monoRetro text-sm uppercase tracking-wider2">{t("More room to practice")}</p>
      <h1 className="font-retro text-2xl sm:text-3xl leading-relaxed">{t("Choose your plan")}</h1>
      <p>{t("Core scenarios, feedback, and your practice history on every plan.")}</p>
      <fieldset className="flex justify-center gap-4 border-0 p-0">
        <legend className="sr-only">{t("Billing interval")}</legend>
        {(['month', 'year'] as const).map(value => <label key={value} className={`cursor-pointer border-2 border-black dark:border-retro-ink-dark px-4 py-3 shadow-retro-2 focus-within:ring-2 focus-within:ring-retro-accent ${interval === value ? 'bg-retro-accent dark:bg-retro-accent-dark text-black' : 'bg-white dark:bg-retro-surface-dark'}`}><input className="mr-2 accent-black" type="radio" name="billing-interval" value={value} checked={interval === value} onChange={() => setInterval(value)} />{value === 'month' ? t("Monthly") : t("Yearly")}</label>)}
      </fieldset>
    </header>
    {catalog.billingCountryRequired && <div className="max-w-md mx-auto space-y-2">
      <label htmlFor="billing-country" className="block font-semibold">{t("Billing country")}</label>
      <select id="billing-country" required aria-describedby="billing-country-help" className="block w-full p-3 border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark text-retro-ink dark:text-retro-ink-dark" value={billingCountry} onChange={event => { setBillingCountry(event.target.value); setError(null); }}>
        <option value="">{t("Select your billing country")}</option>
        {billingCountries[locale].map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
      </select>
      <p id="billing-country-help" className="text-sm">{t("Choose the country of your billing address.")}</p>
    </div>}
    {error && <RetroAlert tone="error" title={t("Checkout unavailable")}>{error} <Link href="/profile#billing" className="underline">{t("Manage existing billing")}</Link></RetroAlert>}
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
      {catalog.plans.map(plan => {
        const free = plan.tier === 'free';
        const price = plan.prices.find(price => price.interval === interval);
        const titleId = `plan-${plan.tier}`;
        const limits = plan.limits;
        return <section aria-labelledby={titleId} key={plan.tier} className={`retro-card flex flex-col min-w-0 ${plan.tier === 'plus' ? 'ring-4 ring-retro-accent dark:ring-retro-accent-dark' : ''}`}>
          <div className="p-6 border-b-2 border-black dark:border-retro-ink-dark space-y-3">
            <h2 id={titleId} className="font-retro text-xl">{t(plan.name)}</h2>
            {plan.tier === 'plus' && <p className="text-sm font-semibold">{t("For regular practice")}</p>}
            {plan.tier === 'pro' && <p className="text-sm font-semibold">{t("For maximum tinkering")}</p>}
            <p className="font-monoRetro text-4xl font-bold">{money(price?.amountCents ?? 0, locale)}</p>
            <p>{free ? t("Free to practice") : t(interval === 'year' ? "billed yearly" : "billed monthly")}</p>
            {price && interval === 'year' && <>
              <p className="text-sm">{t(plan.tier === 'pro' ? "About {price} monthly equivalent" : "{price} monthly equivalent").replace('{price}', money(price.amountCents / 12, locale, 2))}</p>
              {price.discountLabel && <p className="inline-block px-2 py-1 bg-retro-accent dark:bg-retro-accent-dark text-black font-semibold text-sm">{t(price.discountLabel)}</p>}
            </>}
          </div>
          <div className="p-6 flex flex-col flex-1 gap-5">
            <ul className="list-disc pl-5 space-y-3 text-sm leading-relaxed">
              <li>{t("{count} new sessions per {window}").replace('{count}', limits.sessionsCreateMax.toLocaleString(locale)).replace('{window}', windowLabel(limits.sessionsWindowMs, locale))}</li>
              <li>{t("{count} text messages per {window}").replace('{count}', limits.chatMessagesMax.toLocaleString(locale)).replace('{window}', windowLabel(limits.chatWindowMs, locale))}</li>
              <li>{t("{count} saved custom simulations").replace('{count}', limits.customSimulationsMax.toLocaleString(locale))}</li>
              <li>{t("{count} saved custom personas").replace('{count}', limits.customPersonasMax.toLocaleString(locale))}</li>
              <li>{limits.voiceDailyMinutes === 0 ? t("Voice quota disabled") : t("{minutes} voice minutes / day ({hours})")
                .replace('{minutes}', limits.voiceDailyMinutes.toLocaleString(locale))
                .replace('{hours}', durationLabel(limits.voiceDailyMinutes / 60, 'hour', locale))}</li>
            </ul>
            <ul className="list-disc pl-5 space-y-3 text-sm border-t-2 border-black/20 dark:border-white/20 pt-5">{plan.benefits.map(benefit => <li key={benefit}>{t(benefit)}</li>)}</ul>
            <div className="mt-auto pt-2">
              {free ? <Link href={isAuthenticated ? '/simulations' : '/register'} className="retro-btn-base inline-flex px-4 py-2 w-full justify-center bg-white dark:bg-retro-surface-dark">{isAuthenticated ? t("Keep practicing") : t("Start free")}</Link> : plan.availability !== 'available' ? <Button className="w-full" disabled>{t("Checkout unavailable")}</Button> : isAuthenticated ? <Button className="w-full" variant={plan.tier === 'plus' ? 'secondary' : 'outline'} disabled={busy !== null || isLoading} isLoading={busy === plan.tier} onClick={() => buy({ tier: plan.tier as BillingChoice['tier'], interval })}>{t("Choose")} {plan.name}</Button> : <Link href={`/login?next=${encodeURIComponent(`/pricing?tier=${plan.tier}&interval=${interval}`)}`} className={`retro-btn-base inline-flex px-4 py-2 w-full justify-center ${plan.tier === 'plus' ? 'bg-retro-accent text-black' : 'bg-white dark:bg-retro-surface-dark'}`}>{t("Sign in for")} {plan.name}</Link>}
            </div>
          </div>
        </section>;
      })}
    </div>
    <div className="max-w-3xl mx-auto text-center space-y-3 text-sm leading-relaxed">
      <p>{t("All prices in USD, before applicable checkout taxes. Cancel renewal anytime in your billing portal; access continues through your paid period.")}</p>
      <p>{interval === 'year' ? t("Yearly subscriptions auto-renew at the full yearly price. The full year is charged upfront, not in monthly installments.") : t("Monthly subscriptions auto-renew at the monthly price.")}</p>
      <p>{t("Yearly billing changes payment timing only. Usage allowances stay the same. Voice resets at midnight UTC. Saved custom items are totals you keep, not monthly creation credits. Deleting an item frees a slot.")}</p>
      <p><Link href="/contact?reason=higher-limits" className="font-semibold underline underline-offset-4">{t(catalog.higherLimitsMessage)}</Link></p>
    </div>
  </div>;
}
