'use client';

import { useId, useState } from 'react';
import { usePathname } from 'next/navigation';

import { LanguageMenu } from '@/components/layout/LanguageMenu';
import { useTranslate } from '@/contexts/LocaleContext';
import Link from '@/components/layout/LocalizedLink';
import { Button } from '@/components/ui/Button';
import { unlocalizedPath } from '@/lib/locales';
import { CONTACT_EMAIL } from '@/lib/seo';

export function Footer() {
  const t = useTranslate();
  const pathname = unlocalizedPath(usePathname() || '/');
  const isSessionChatPage = /^\/sessions\/[^/]+$/.test(pathname);
  const [languageOpen, setLanguageOpen] = useState(false);
  const languageOptionsId = useId();

  if (isSessionChatPage) return null;

  return (
    <footer className="pb-10 pt-1 text-center text-xs leading-5 text-secondary-600 dark:text-secondary-400">
      {t("Have questions?")}{' '}
      <Link href="/contact" className="underline">{t("Contact")}</Link>
      {' '}{t("us or send an email to")}{' '}
      <a
        href={`mailto:${CONTACT_EMAIL}`}
        className="font-semibold text-retro-ink underline decoration-retro-accent decoration-2 underline-offset-4 dark:text-retro-accent-dark dark:decoration-retro-accent2-dark"
      >
        {CONTACT_EMAIL}
      </a>
      <div className="mt-3 flex justify-center">
        <div className="relative">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={languageOpen}
            aria-controls={languageOptionsId}
            onClick={() => setLanguageOpen(open => !open)}
          >
            <span
              aria-hidden="true"
              className={languageOpen ? 'rotate-90' : undefined}
              style={{ inlineSize: '1em', lineHeight: 1, marginInlineEnd: '0.5rem' }}
            >
              ▶
            </span>{' '}
            <span>{t("Language")}</span>
          </Button>
          <div
            id={languageOptionsId}
            hidden={!languageOpen}
            className="absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 border-2 border-black bg-retro-paper p-1 text-left text-retro-ink shadow-retro-2 dark:border-retro-ink-dark dark:bg-retro-surface-dark dark:text-retro-ink-dark dark:shadow-retro-dark-2"
            style={{ width: 'max-content', minWidth: '100%' }}
          >
            <LanguageMenu pathname={pathname} variant="list" />
          </div>
        </div>
      </div>
    </footer>
  );
}
