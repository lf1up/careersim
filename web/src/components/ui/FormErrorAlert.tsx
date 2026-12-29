'use client';

import React from 'react';

import { QuotaNotice, isQuotaError } from '@/components/billing/QuotaNotice';
import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { RetroAlert } from './RetroBadge';
import { isRateLimitError, rateLimitRetryAfterSeconds } from '@/lib/api';
import { defaultLocale, type SiteLocale } from '@/lib/locales';

export interface FormErrorAlertProps {
  /**
   * The caught error (or a plain string). When null/undefined the
   * component renders nothing so forms can render it unconditionally.
   */
  error: unknown;
  /**
   * Title used for generic / unknown errors. Rate-limit and
   * `ApiError`s with a known code override this to surface intent
   * (e.g. "Too many requests").
   */
  fallbackTitle?: string;
  /**
   * Title used for the 429 variant. Defaults to "Too many requests"
   * which fits the auth brute-force framing; callers whose endpoint
   * represents a *quota* (e.g. session creation) can pass something
   * more specific like "Session limit reached".
   */
  rateLimitTitle?: string;
  /**
   * Body for the 429 variant. Defaults to the auth-flavoured
   * "slow down … brute-force" copy. Quota endpoints should supply
   * their own explanation — the `waitHint` already carries the
   * human-readable retry-after window so callers can slot it into
   * whatever sentence reads right.
   */
  rateLimitMessage?: (waitHint: string) => React.ReactNode;
  className?: string;
}

/**
 * Thin wrapper around {@link RetroAlert} that understands our {@link
 * ApiError} envelope. Used by every auth form so the UX for 429
 * (`RATE_LIMITED`) is consistent: a warning-toned alert whose body
 * surfaces the server-provided `retryAfter` window without the form
 * needing to do the formatting itself.
 */
export const FormErrorAlert: React.FC<FormErrorAlertProps> = ({
  error,
  fallbackTitle = 'Something went wrong',
  rateLimitTitle = 'Too many requests',
  rateLimitMessage,
  className,
}) => {
  const t = useTranslate();
  const locale = useLocale();
  if (error == null) return null;
  if (isQuotaError(error)) return <QuotaNotice error={error} />;

  if (isRateLimitError(error)) {
    const seconds = rateLimitRetryAfterSeconds(error);
    const waitHint = seconds
      ? formatRetryWindow(seconds, locale)
      : t("in a little while");
    const body = rateLimitMessage ? (
      rateLimitMessage(waitHint)
    ) : (
      t("You're hitting our rate limit — slow down and try again {wait}.")
        .replace('{wait}', waitHint) + ' ' + t("This protects accounts from brute-force attempts.")
    );
    return (
      <RetroAlert tone="warning" title={t(rateLimitTitle)} className={className}>
        {body}
      </RetroAlert>
    );
  }

  // Surface the server-provided message when available, otherwise fall
  // back to the caller-supplied title + a generic string.
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : fallbackTitle;
  return (
    <RetroAlert tone="error" title={t(fallbackTitle)} className={className}>
      {t(message)}
    </RetroAlert>
  );
};

/**
 * Render "in about 45s" / "in about 2 minutes" / "in about 6 hours" for
 * the retry hint. We round aggressively because the retry-after window
 * is already approximate (bucket TTL), and a "5 hours 59 minutes"
 * message reads worse than a rounded "about 6 hours".
 */
function formatRetryWindow(seconds: number, locale: SiteLocale): string {
  if (locale !== defaultLocale) {
    const retryWindow = new Intl.RelativeTimeFormat(locale);
    if (seconds < 60) return retryWindow.format(seconds, 'second');
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return retryWindow.format(minutes, 'minute');
    return retryWindow.format(Math.round(minutes / 60), 'hour');
  }
  if (seconds < 60) return `in about ${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return minutes === 1 ? 'in about a minute' : `in about ${minutes} minutes`;
  }
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'in about an hour' : `in about ${hours} hours`;
}
