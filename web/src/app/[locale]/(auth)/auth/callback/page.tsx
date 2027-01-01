import { getTranslate } from '@/lib/i18n';
import { Suspense } from 'react';

import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { MagicLinkCallback } from '@/components/auth/MagicLinkCallback';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  return { title: getTranslate((await params).locale)('Signing in') };
}

export default function AuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-full flex items-center justify-center">
          <LoadingSpinner size="lg" />
        </div>
      }
    >
      <MagicLinkCallback />
    </Suspense>
  );
}
