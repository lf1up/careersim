import { getTranslate } from '@/lib/i18n';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';

import { Footer } from '@/components/layout/Footer';
import { SITE_NAME } from '@/lib/seo';

// Auth routes read `?next=` / `?token=` via useSearchParams and call
// into useAuth, so they can't be statically prerendered — force dynamic
// rendering for all (auth) pages.
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const t = getTranslate((await params).locale);
  return {
    title: {
      template: `%s | ${SITE_NAME}`,
      default: t('Account access'),
    },
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <main className="min-h-0 flex-1">
        {children}
        <Footer />
      </main>
    </div>
  );
}
