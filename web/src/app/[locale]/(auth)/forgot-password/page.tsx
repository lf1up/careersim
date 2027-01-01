import { getTranslate } from '@/lib/i18n';
import { Suspense } from 'react';

import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { ForgotPasswordForm } from '@/components/auth/ForgotPasswordForm';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  return { title: getTranslate((await params).locale)('Forgot password') };
}

export default function ForgotPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-full flex items-center justify-center">
          <LoadingSpinner size="lg" />
        </div>
      }
    >
      <ForgotPasswordForm />
    </Suspense>
  );
}
