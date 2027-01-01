'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { useEffect, useState } from 'react';
import Link from '@/components/layout/LocalizedLink';
import { getBillingAccount } from '@/lib/billing';
import { defaultLocale } from '@/lib/locales';
import { isPricingEnabled } from '@/lib/pricing';
import { RetroAlert } from '@/components/ui/RetroBadge';

const quotaMessages = {
  sessions: 'Session limit reached. Please try again later.',
  messages: 'Text message limit reached. Please try again later.',
  voice_quota_exhausted: 'Daily voice limit reached.',
  CUSTOM_SIMULATIONS_LIMIT: 'Saved custom simulation limit reached.',
  CUSTOM_PERSONAS_LIMIT: 'Saved custom persona limit reached.',
};
type QuotaPayload = { kind: keyof typeof quotaMessages; message?: string; tier?: 'free' | 'plus' | 'pro'; resetsAt?: string };
function quotaPayload(error: unknown): QuotaPayload | null {
  if (!error || typeof error !== 'object') return null;
  const payload = 'payload' in error ? error.payload : error;
  if (!payload || typeof payload !== 'object') return null;
  const code = 'error' in payload ? payload.error : 'code' in payload ? payload.code : undefined;
  const quotaKind = 'quotaKind' in payload ? payload.quotaKind : undefined;
  const knownCode = code === 'voice_quota_exhausted' || code === 'CUSTOM_SIMULATIONS_LIMIT' || code === 'CUSTOM_PERSONAS_LIMIT';
  const kind = quotaKind === 'sessions' || quotaKind === 'messages' ? quotaKind : knownCode ? code : undefined;
  if (!kind) return null;
  const tier = 'tier' in payload && (payload.tier === 'free' || payload.tier === 'plus' || payload.tier === 'pro') ? payload.tier : undefined;
  const resetAt = 'resetsAt' in payload ? payload.resetsAt : 'resetAt' in payload ? payload.resetAt : undefined;
  return { kind: kind as QuotaPayload['kind'], tier, message: 'message' in payload && typeof payload.message === 'string' ? payload.message : undefined, resetsAt: typeof resetAt === 'string' && Number.isFinite(Date.parse(resetAt)) ? resetAt : undefined };
}
export function QuotaNotice({ error }: { error: unknown }) {
  const locale = useLocale();
  const t = useTranslate();
  const payload = quotaPayload(error);
  const [verifiedTier, setVerifiedTier] = useState<'free' | 'plus' | 'pro' | null>(null);
  const needsTier = payload !== null && !payload.tier;
  useEffect(() => {
    let canceled = false;
    if (needsTier) void getBillingAccount().then(account => { if (!canceled) setVerifiedTier(account.tier); }).catch(() => {});
    return () => { canceled = true; };
  }, [needsTier]);
  if (!payload) return null;
  const tier = payload.tier ?? verifiedTier;
  const pricingEnabled = isPricingEnabled();
  return <RetroAlert tone="warning" title={t("Practice allowance reached")}>
    <div className="space-y-2 text-sm">
      <p>{locale === defaultLocale && payload.message ? payload.message : t(quotaMessages[payload.kind])}</p>
      {payload.resetsAt && <p>{t("Resets {date} UTC.").replace('{date}', new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(payload.resetsAt)))}</p>}
      {tier === 'free' && <p>{pricingEnabled ? <><Link href="/pricing?tier=plus" className="font-semibold underline">{t("Explore Plus")}</Link>{t(" for higher allowances, or wait for timed usage to reset.")}</> : t("Wait for timed usage to reset.")} {t("Delete saved custom items to free inventory slots.")}</p>}
      {(tier !== 'free' || !pricingEnabled) && <p><Link href="/contact?reason=higher-limits" className="font-semibold underline">{t("Need higher limits? Contact us to discuss your needs.")}</Link></p>}
    </div>
  </RetroAlert>;
}
export function isQuotaError(error: unknown): boolean { return quotaPayload(error) !== null; }
