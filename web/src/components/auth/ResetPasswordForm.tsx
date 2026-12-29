'use client';

import { useTranslate } from '@/contexts/LocaleContext';
import { useLocalizedRouter } from '@/lib/use-localized-router';
import React, { useState } from 'react';
import Link from '@/components/layout/LocalizedLink';
import { useSearchParams } from 'next/navigation';

import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/Button';
import { FormErrorAlert } from '@/components/ui/FormErrorAlert';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroInput } from '@/components/ui/RetroInput';
import { RetroAlert } from '@/components/ui/RetroBadge';

export const ResetPasswordForm: React.FC = () => {
  const t = useTranslate();
  const router = useLocalizedRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** Raw thrown value so {@link FormErrorAlert} can detect `RATE_LIMITED`. */
  const [error, setError] = useState<unknown>(null);

  const { resetPassword } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setPasswordError(t("Passwords do not match"));
      return;
    }
    if (password.length < 8) {
      setPasswordError(t("Password must be at least 8 characters"));
      return;
    }
    setPasswordError(null);

    setSubmitting(true);
    try {
      await resetPassword(token, password);
      router.push('/dashboard');
    } catch (err) {
      setError(err ?? new Error(t("Could not reset password")));
    } finally {
      setSubmitting(false);
    }
  };

  if (!token) {
    return (
      <div className="min-h-full flex items-center justify-center p-4">
        <div className="w-full max-w-md">
          <RetroCard
            title={
              <span className="font-retro tracking-wider2">{t("LINK INVALID")}</span>
            }
            subtitle={
              <span className="text-secondary-600 dark:text-secondary-400">
                {t("This reset link is missing or malformed.")}
              </span>
            }
          >
            <RetroAlert tone="error" title={t("Missing token")}>
              {t("Try requesting a fresh reset email from the forgot-password page.")}
            </RetroAlert>
            <div className="flex gap-3 mt-4">
              <Link href="/forgot-password" className="flex-1">
                <Button className="w-full">{t("Request new link")}</Button>
              </Link>
              <Link href="/login" className="flex-1">
                <Button variant="outline" className="w-full">
                  {t("Back to sign in")}
                </Button>
              </Link>
            </div>
          </RetroCard>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <RetroCard
          title={<span className="font-retro tracking-wider2">{t("SET A NEW PASSWORD")}</span>}
          subtitle={
            <span className="text-secondary-600 dark:text-secondary-400">
              {t("Choose a new password to finish the reset. You'll be signed in automatically.")}
            </span>
          }
        >
          <form className="space-y-4" onSubmit={handleSubmit}>
            <RetroInput
              label={t("New password")}
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordError(null);
              }}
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
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                setPasswordError(null);
              }}
              error={passwordError || undefined}
            />

            <FormErrorAlert error={error} fallbackTitle={t("Couldn't reset password")} />

            <Button type="submit" className="w-full" isLoading={submitting}>
              {t("Update password")}
            </Button>
          </form>
        </RetroCard>
      </div>
    </div>
  );
};
