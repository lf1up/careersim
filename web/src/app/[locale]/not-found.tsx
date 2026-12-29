'use client';

import Link from '@/components/layout/LocalizedLink';
import { useTranslate } from '@/contexts/LocaleContext';

export default function NotFound() {
  const t = useTranslate();

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-5 px-6 text-center">
      <p className="font-monoRetro text-secondary-600 dark:text-secondary-400">404</p>
      <h1 className="text-2xl font-bold text-retro-ink dark:text-retro-ink-dark">{t("Page not found")}</h1>
      <p className="text-secondary-600 dark:text-secondary-400">{t("This page may have moved or the address may be incorrect.")}</p>
      <Link href="/simulations" className="retro-btn-base bg-retro-accent px-4 py-2 text-sm font-semibold text-black">
        {t("Browse simulations")}
      </Link>
    </main>
  );
}
