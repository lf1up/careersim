'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import React, { useState } from 'react';

import { LanguageMenu } from '@/components/layout/LanguageMenu';
import { BillingPanel } from '@/components/billing/BillingPanel';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/Button';
import { FormErrorAlert } from '@/components/ui/FormErrorAlert';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroInput } from '@/components/ui/RetroInput';
import { RetroAlert, RetroBadge } from '@/components/ui/RetroBadge';

export const ProfilePage: React.FC = () => {
  const t = useTranslate();
  const { user } = useAuth();

  if (!user) return null;

  return (
    <div className="space-y-6 pb-3 sm:pb-4 max-w-2xl mx-auto w-full retro-fade-in">
      <AccountSummaryCard />
      <section id="language" aria-label={t("Interface language")} className="scroll-mt-6">
        <RetroCard
          title={<span className="font-retro uppercase tracking-wider2">{t("Interface language")}</span>}
          titleAs="h2"
        >
          <LanguageMenu />
        </RetroCard>
      </section>
      <BillingPanel />
      <ChangeEmailCard />
      <PasswordCard />
    </div>
  );
};

// ---------------------------------------------------------------------
// Account summary

const AccountSummaryCard: React.FC = () => {
  const locale = useLocale();
  const t = useTranslate();
  const { user } = useAuth();
  if (!user) return null;

  return (
    <RetroCard
      title={<span className="font-retro tracking-wider2">{t("ACCOUNT")}</span>}
      subtitle={
        <span className="text-secondary-600 dark:text-secondary-400">
          {t("Your account identity and status.")}
        </span>
      }
    >
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-y-3 gap-x-6 text-sm">
        <div>
          <dt className="font-semibold text-retro-ink dark:text-retro-ink-dark">{t("Email")}</dt>
          <dd className="font-monoRetro text-retro-ink dark:text-retro-ink-dark">
            {user.email}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-retro-ink dark:text-retro-ink-dark">{t("Status")}</dt>
          <dd>
            {user.email_verified_at ? (
              <RetroBadge color="green">{t("Verified")}</RetroBadge>
            ) : (
              <RetroBadge color="yellow">{t("Unverified")}</RetroBadge>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-retro-ink dark:text-retro-ink-dark">{t("Password")}</dt>
          <dd>
            {user.has_password ? (
              <RetroBadge color="cyan">{t("Set")}</RetroBadge>
            ) : (
              <RetroBadge color="orange">{t("Not set")}</RetroBadge>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-retro-ink dark:text-retro-ink-dark">{t("Member since")}</dt>
          <dd className="font-monoRetro text-retro-ink dark:text-retro-ink-dark">
            {new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(user.created_at))}
          </dd>
        </div>
      </dl>
    </RetroCard>
  );
};

// ---------------------------------------------------------------------
// Change email

type EmailStep =
  | { kind: 'form' }
  | { kind: 'verify'; newEmail: string };

const ChangeEmailCard: React.FC = () => {
  const t = useTranslate();
  const { user, requestEmailChange, confirmEmailChange } = useAuth();
  const [step, setStep] = useState<EmailStep>({ kind: 'form' });

  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /** Raw thrown value so {@link FormErrorAlert} can detect `RATE_LIMITED`. */
  const [error, setError] = useState<unknown>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const [confirmError, setConfirmError] = useState<unknown>(null);

  if (!user) return null;

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (newEmail.trim().toLowerCase() === user.email.toLowerCase()) {
      setError(new Error(t("That is already your email.")));
      return;
    }
    if (user.has_password && !currentPassword) {
      setError(new Error(t("Enter your current password to authorize this change.")));
      return;
    }
    setSubmitting(true);
    try {
      await requestEmailChange(
        newEmail.trim(),
        user.has_password ? currentPassword : undefined,
      );
      setStep({ kind: 'verify', newEmail: newEmail.trim() });
      setCurrentPassword('');
    } catch (err) {
      setError(err ?? new Error(t("Could not start email change.")));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) {
      setConfirmError(new Error(t("Enter the 6-digit code we emailed you.")));
      return;
    }
    setConfirmSubmitting(true);
    setConfirmError(null);
    try {
      await confirmEmailChange(code);
      setStep({ kind: 'form' });
      setNewEmail('');
      setCode('');
      setSuccess(t("Email updated."));
    } catch (err) {
      setConfirmError(err ?? new Error(t("Invalid or expired code.")));
    } finally {
      setConfirmSubmitting(false);
    }
  };

  return (
    <RetroCard
      title={<span className="font-retro tracking-wider2">{t("CHANGE EMAIL")}</span>}
      subtitle={
        <span className="text-secondary-600 dark:text-secondary-400">
          {t("We'll email a 6-digit code to the new address to confirm you own it.")}
        </span>
      }
    >
      {step.kind === 'form' ? (
        <form className="space-y-4" onSubmit={handleRequest}>
          <RetroInput
            label={t("New email address")}
            name="newEmail"
            type="email"
            autoComplete="email"
            required
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
          />
          {user.has_password && (
            <RetroInput
              label={t("Current password")}
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          )}

          <FormErrorAlert error={error} fallbackTitle={t("Couldn't start change")} />
          {success && (
            <RetroAlert tone="success" title={t("Saved")}>
              {success}
            </RetroAlert>
          )}

          <Button type="submit" isLoading={submitting}>
            {t("Send confirmation code")}
          </Button>
        </form>
      ) : (
        <form className="space-y-4" onSubmit={handleConfirm}>
          <p className="text-sm text-retro-ink dark:text-retro-ink-dark">
            {t("Enter the code we emailed to")}{' '}
            <span className="font-monoRetro">{step.newEmail}</span>.
          </p>
          <RetroInput
            label={t("Confirmation code")}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
              setConfirmError(null);
            }}
            placeholder="123456"
            className="tracking-[0.5em] text-center"
          />

          <FormErrorAlert error={confirmError} fallbackTitle={t("Couldn't verify code")} />

          <div className="flex gap-3">
            <Button type="submit" isLoading={confirmSubmitting}>
              {t("Confirm new email")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setStep({ kind: 'form' });
                setCode('');
                setConfirmError(null);
              }}
            >
              {t("Cancel")}
            </Button>
          </div>
        </form>
      )}
    </RetroCard>
  );
};

// ---------------------------------------------------------------------
// Password

const PasswordCard: React.FC = () => {
  const t = useTranslate();
  const { user, changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  /** Raw thrown value so {@link FormErrorAlert} can detect `RATE_LIMITED`. */
  const [error, setError] = useState<unknown>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!user) return null;

  const hasPassword = user.has_password;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (newPassword !== confirmPassword) {
      setError(new Error(t("Passwords do not match.")));
      return;
    }
    if (newPassword.length < 8) {
      setError(new Error(t("Password must be at least 8 characters.")));
      return;
    }
    if (hasPassword && !currentPassword) {
      setError(new Error(t("Enter your current password.")));
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(
        newPassword,
        hasPassword ? currentPassword : undefined,
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess(t("Password updated."));
    } catch (err) {
      setError(err ?? new Error(t("Could not update password.")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RetroCard
      title={
        <span className="font-retro tracking-wider2">
          {hasPassword ? t("CHANGE PASSWORD") : t("SET A PASSWORD")}
        </span>
      }
      subtitle={
        <span className="text-secondary-600 dark:text-secondary-400">
          {hasPassword
            ? t("Rotate your password. You will stay signed in on this device.")
            : t("Your account uses passwordless sign-in. Setting a password is optional — you can still use email links afterwards.")}
        </span>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        {hasPassword && (
          <RetroInput
            label={t("Current password")}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        )}
        <RetroInput
          label={t("New password")}
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          hint={t("Minimum 8 characters")}
        />
        <RetroInput
          label={t("Confirm new password")}
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />

        <FormErrorAlert error={error} fallbackTitle={t("Couldn't update password")} />
        {success && (
          <RetroAlert tone="success" title={t("Saved")}>
            {success}
          </RetroAlert>
        )}

        <Button type="submit" isLoading={submitting}>
          {hasPassword ? t("Update password") : t("Set password")}
        </Button>
      </form>
    </RetroCard>
  );
};
