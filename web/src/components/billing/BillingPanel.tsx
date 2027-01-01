'use client';

import { defaultLocale } from '@/lib/locales';
import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from '@/components/layout/LocalizedLink';
import { ApiError } from '@/lib/api';
import { isPricingEnabled } from '@/lib/pricing';
import type { SiteLocale } from '@/lib/locales';
import { getBillingAccount, refreshBillingAccount, createBillingPortal, scheduleBillingChange, getProAccess, fetchPlanCatalog, money, windowLabel, resumeFreemiusActivation, type BillingAccount, type BillingChoice, type PlanCatalogResponse } from '@/lib/billing';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroAlert } from '@/components/ui/RetroBadge';
import { Button } from '@/components/ui/Button';
import { RetroInput } from '@/components/ui/RetroInput';

const proBenefits = ['Guidance and support from the development team', 'Chat directly with the developers', "Help decide the project's future together", 'Early access to upcoming features, including MCP and API access'];
function dateLabel(value: string, locale: SiteLocale): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value));
}
function statusLabel(account: BillingAccount): string {
  if (account.billingConflict) return 'Billing needs review.';
  if (account.confirmationPending || account.pendingCheckout) return 'Pending payment confirmation. Returning from checkout does not activate a subscription.';
  if (account.reason === 'grace') return 'Payment failed. Grace access is temporary; update your payment method in the billing portal.';
  if (account.reason === 'revoked') return 'Paid access revoked. Your saved content is retained.';
  if (account.reason === 'disputed') return 'Paid access suspended while the current payment dispute is reviewed.';
  if (account.reason === 'expired') return 'Paid access ended. Your saved content is retained.';
  if (account.cancelAtPeriodEnd) return 'Renewal canceled. You retain access through your paid period.';
  return account.reason === 'paid' ? 'Subscription active' : 'Free practice access';
}

export function BillingPanel() {
  const locale = useLocale();
  const t = useTranslate();
  const [account, setAccount] = useState<BillingAccount | null>(null);
  const [catalog, setCatalog] = useState<PlanCatalogResponse | null>(null);
  const [channel, setChannel] = useState<Awaited<ReturnType<typeof getProAccess>> | null>(null);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lostAuth, setLostAuth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nextChoice, setNextChoice] = useState<BillingChoice>({ tier: 'plus', interval: 'month' });
  const [notice, setNotice] = useState<string | null>(null);
  const [showActivation, setShowActivation] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const attempts = useRef(0);
  const mounted = useRef(true);
  const currentTier = useRef<BillingAccount['tier'] | null>(null);

  const handleFailure = useCallback((failure: unknown) => {
    if (!mounted.current) return;
    if (failure instanceof ApiError && failure.status === 401) {
      setLostAuth(true);
      setAccount(null);
      setChannel(null);
    } else setError(t(failure instanceof ApiError || failure instanceof Error && failure.name !== 'ZodError' ? failure.message : "Billing is temporarily unavailable. Please try again."));
  }, [t]);
  const accept = useCallback(async (result: BillingAccount) => {
    // A verified change refetches all current counters and entitlement facts.
    const changed = currentTier.current !== null && currentTier.current !== result.tier;
    const latest = changed ? await getBillingAccount() : result;
    if (!mounted.current) return;
    currentTier.current = latest.tier;
    setAccount(latest);
    if (!latest.proAccess || latest.tier !== 'pro') {
      setChannel(null);
      setChannelError(null);
    }
    setLostAuth(false);
    if (changed) window.dispatchEvent(new Event('billing:updated'));
  }, []);

  useEffect(() => {
    mounted.current = true;
    void getBillingAccount().then(result => {
      if (!mounted.current) return;
      const url = new URL(window.location.href);
      if (url.searchParams.get('billingActivation') === 'resume') setShowActivation(true);
      setNextChoice({ tier: result.tier === 'pro' ? 'pro' : 'plus', interval: result.interval ?? 'month' });
      return accept(result);
    }).catch(handleFailure);
    void fetchPlanCatalog().then(value => { if (mounted.current) setCatalog(value); }).catch(() => {});
    return () => { mounted.current = false; };
  }, [accept, handleFailure]);

  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await accept(await resumeFreemiusActivation(licenseKey.trim()));
      setLicenseKey('');
      setShowActivation(false);
      const url = new URL(window.location.href);
      url.searchParams.delete('billingActivation');
      window.history.replaceState(window.history.state, '', url.href);
    } catch (failure) {
      handleFailure(failure);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const refresh = useCallback(async () => {
    setError(null);
    setBusy(true);
    try { await accept(await refreshBillingAccount()); } catch (failure) { handleFailure(failure); }
    finally { if (mounted.current) setBusy(false); }
  }, [accept, handleFailure]);

  useEffect(() => {
    if (!account || !(account.confirmationPending || account.pendingCheckout) || attempts.current >= 5 || busy || lostAuth) return;
    const timer = setTimeout(() => { attempts.current += 1; void refresh(); }, 2000);
    return () => clearTimeout(timer);
  }, [account, busy, lostAuth, refresh]);

  useEffect(() => {
    let canceled = false;
    if (account?.proAccess && account.tier === 'pro') {
      void getProAccess().then(value => { if (!canceled) { setChannel(value); setChannelError(null); } }).catch(failure => {
        if (canceled) return;
        if (failure instanceof ApiError && failure.status === 401) handleFailure(failure);
        else setChannelError(t("Pro access could not be verified. Refresh billing or contact us for help."));
      });
    }
    return () => { canceled = true; };
  }, [account, handleFailure, t]);

  async function portal() {
    setBusy(true); setError(null);
    try { const result = await createBillingPortal(); window.location.assign(result.url); }
    catch (failure) { handleFailure(failure); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function change() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await scheduleBillingChange(nextChoice);
      setNotice(t("Change scheduled for {date} UTC.").replace('{date}', dateLabel(result.effectiveAt, locale)));
      await accept(await getBillingAccount());
    } catch (failure) { handleFailure(failure); }
    finally { if (mounted.current) setBusy(false); }
  }

  const chosenPlan = catalog?.plans.find(plan => plan.tier === nextChoice.tier);
  const chosenPrice = chosenPlan?.prices.find(price => price.interval === nextChoice.interval);
  const nextInterval = t(nextChoice.interval === 'year' ? "yearly" : "monthly");
  const usageLabels = { sessions: 'New sessions', chatMessages: 'Text messages', customSimulations: 'Saved custom simulations', customPersonas: 'Saved custom personas', voice: 'Voice minutes today' };
  const canChange = !account?.billingConflict && !!account?.planChangesAvailable && chosenPlan?.availability === 'available' && chosenPrice && account.paidThrough && (nextChoice.tier !== account.tier || nextChoice.interval !== account.interval);
  return <section id="billing" aria-label={t("Billing")} className="scroll-mt-6">
    <RetroCard
      title={<span className="font-retro uppercase tracking-wider2">{t("BILLING")}</span>}
      titleAs="h2"
      subtitle={t("Your verified access, allowances, and payment settings.")}
    >
    <div className="space-y-5">
      {lostAuth ? <Link className="underline" href="/login?next=%2Fprofile%23billing">{t("Sign in to view billing")}</Link> : !account && !error ? <p role="status">{t("Loading billing…")}</p> : null}
      {error && <RetroAlert tone="error" title={t("Billing unavailable")}>{error}{account && <> <Link href={account.contactUrl} className="underline">{t("Contact billing support")}</Link></>}</RetroAlert>}
      {notice && <p role="status">{notice}</p>}
      {account && !lostAuth && <>
        {account.billingConflict && <RetroAlert tone="warning" title={t("Billing needs review")}>
          {t("We found conflicting subscription records. Contact us before starting another subscription.")}{' '}
          <Link href={account.contactUrl} className="underline">{t("Contact billing support")}</Link>
        </RetroAlert>}
        <div className="space-y-2" aria-live="polite">
          <p className="font-retro text-lg">{account.tier === 'free' ? t("Free") : account.tier === 'plus' ? 'Plus' : 'Pro'}</p>
          <p>{t(statusLabel(account))}</p>
          <ul className="list-disc pl-5 text-sm"><li>{t("Creator plugin access for custom personas and simulations")}</li></ul>
          {account.interval && <p>{t("Current billing:")} {account.interval === 'year' ? t("Yearly") : t("Monthly")}</p>}
          {account.accessThrough && <p>{t(account.reason === 'grace' ? "Grace access through {date} UTC." : "Paid access through {date} UTC.").replace('{date}', dateLabel(account.accessThrough, locale))}{account.reason === 'paid' && account.renews && !account.cancelAtPeriodEnd && <> {t("Renewal is automatic.")}</>}</p>}
          {account.pendingChange && <p>{t("Scheduled: {plan}, {interval} on {date} UTC.")
            .replace('{plan}', account.pendingChange.choice.tier === 'plus' ? 'Plus' : 'Pro')
            .replace('{interval}', t(account.pendingChange.choice.interval === 'year' ? "yearly" : "monthly"))
            .replace('{date}', dateLabel(account.pendingChange.effectiveAt, locale))}</p>}
        </div>
        <section aria-label={t("Practice allowances")} className="space-y-3 border-y-2 border-black/20 dark:border-white/20 py-4">
          <h3 className="font-semibold">{t("Practice allowances")}</h3>
          <p className="text-sm">{t("Sessions reset per {sessions}; text messages per {messages}. Voice resets at midnight UTC. Saved items are owned totals, not monthly credits.")
            .replace('{sessions}', windowLabel(account.limits.sessionsWindowMs, locale))
            .replace('{messages}', windowLabel(account.limits.chatWindowMs, locale))}</p>
          <dl className="space-y-3 text-sm">
            {(Object.keys(usageLabels) as Array<keyof typeof usageLabels>).map(key => {
              const metric = account.usage[key];
              const limit = key === 'sessions' ? account.limits.sessionsCreateMax : key === 'chatMessages' ? account.limits.chatMessagesMax : key === 'customSimulations' ? account.limits.customSimulationsMax : key === 'customPersonas' ? account.limits.customPersonasMax : account.limits.voiceDailyMinutes;
              return <div key={key} className="flex justify-between gap-3 flex-wrap">
                <dt>{t(usageLabels[key])}</dt>
                <dd className="font-monoRetro text-right">
                  {metric ? `${Number(metric.used.toFixed(2)).toLocaleString(locale)} / ${metric.limit.toLocaleString(locale)}` : t("Usage temporarily unavailable / {limit}").replace('{limit}', limit.toLocaleString(locale))}
                  {metric?.resetAt && <span className="block text-xs font-sans">{t("Resets {date} UTC").replace('{date}', new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(metric.resetAt)))}</span>}
                </dd>
              </div>;
            })}
          </dl>
          <p className="text-sm">{t("Changes to your plan keep existing usage. Saved content stays available after a downgrade; delete saved items to free inventory slots.")}</p>
        </section>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" disabled={busy} onClick={() => { attempts.current = 0; void refresh(); }}>{t("Refresh billing")}</Button>
          {account.freemiusActivationAvailable && account.tier === 'free' && !showActivation &&
            <Button variant="outline" onClick={() => setShowActivation(true)}>{t("Resume activation")}</Button>}
          {(account.interval || account.paidThrough) && <Button disabled={busy || account.billingConflict} onClick={portal}>{t("Manage payments and cancellation")}</Button>}
          {isPricingEnabled() && !account.billingConflict && <Link className="retro-btn-base inline-flex px-4 py-2 bg-retro-accent dark:bg-retro-accent-dark text-black" href="/pricing">{account.tier === 'free' ? t("Explore Plus") : t("Compare plans")}</Link>}
        </div>
        {account.freemiusActivationAvailable && account.tier === 'free' && showActivation &&
          <form onSubmit={activate} className="space-y-2">
            <RetroInput label={t("License key from your Freemius receipt")}
              type="password" autoComplete="off" required maxLength={256} containerClassName="max-w-md"
              value={licenseKey} onChange={event => setLicenseKey(event.target.value)} />
            <Button type="submit" disabled={busy || !licenseKey.trim()}>{t("Activate purchase")}</Button>
          </form>}
        {!account.billingConflict && account.interval && (account.planChangesAvailable && catalog ? <section aria-label={t("Change plan")} className="space-y-3">
          <h3 className="font-semibold">{t("Next renewal")}</h3>
          <label className="block text-sm">{t("Next plan")}<select className="block w-full p-2 border-2 border-black bg-white text-black" value={nextChoice.tier} onChange={event => setNextChoice({ ...nextChoice, tier: event.target.value === 'pro' ? 'pro' : 'plus' })}>{catalog.plans.filter(plan => plan.tier !== 'free').map(plan => <option key={plan.tier} value={plan.tier} disabled={plan.availability !== 'available'}>{plan.availability === 'available' ? plan.name : t("{plan} (unavailable)").replace('{plan}', plan.name)}</option>)}</select></label>
          <label className="block text-sm">{t("Next billing interval")}<select className="block w-full p-2 border-2 border-black bg-white text-black" value={nextChoice.interval} onChange={event => setNextChoice({ ...nextChoice, interval: event.target.value === 'year' ? 'year' : 'month' })}><option value="month">{t("Monthly")}</option><option value="year">{t("Yearly")}</option></select></label>
          {account.paidThrough && chosenPrice && <p className="text-sm">{t("Changes take effect on {date} UTC. Your next full charge is {price} USD, before applicable taxes, {renewal}. Current benefits continue until then.")
            .replace('{date}', dateLabel(account.paidThrough, locale))
            .replace('{price}', money(chosenPrice.amountCents, locale))
            .replace('{renewal}', t(nextChoice.interval === 'year' ? "billed yearly and auto-renewing each year" : "billed monthly and auto-renewing each month"))}</p>}
          <Button disabled={!canChange || busy} onClick={change}>{t("Schedule {plan} {interval} for {price}")
            .replace('{plan}', chosenPlan?.name ?? t("plan"))
            .replace('{interval}', nextInterval)
            .replace('{price}', money(chosenPrice?.amountCents ?? 0, locale))}</Button>
        </section> : <p className="text-sm">{t("For tier or billing interval changes,")} <Link href="/contact?reason=general" className="underline">{t("contact us")}</Link>. {t("Your current paid period stays in place.")}</p>)}
        <section aria-label={t("Pro benefits")} className="space-y-3 border-t-2 border-black/20 dark:border-white/20 pt-5">
          <h3 className="font-semibold">Pro</h3>
          <ul className="list-disc pl-5 text-sm space-y-2">{proBenefits.map(benefit => <li key={benefit}>{t(benefit)}</li>)}</ul>
          {channel && account.proAccess ? <><p className="text-sm whitespace-pre-line">{locale !== defaultLocale ? t("Contact the development team through the private channel to verify your membership. Membership is checked against your current Pro access.") : channel.instructions}</p><a className="font-semibold underline" href={channel.channelUrl} target="_blank" rel="noopener noreferrer">{t("Open Pro channel")}</a></> : <p className="text-sm">{t("The private channel is available after Pro membership is verified.")}</p>}
          {channelError && <p role="alert" className="text-sm">{channelError} <Link href="/contact?reason=pro" className="underline">{t("Contact the team")}</Link></p>}
        </section>
        <p className="text-sm"><Link href="/contact?reason=higher-limits" className="font-semibold underline">{t("Need higher limits? Contact us to discuss your needs.")}</Link></p>
      </>}
      {!account && error && !lostAuth && <Button onClick={refresh} disabled={busy}>{t("Retry billing")}</Button>}
    </div>
  </RetroCard></section>;
}
