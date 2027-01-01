import { getTranslate } from '@/lib/i18n';
import type { Metadata } from 'next';

import { RegisterForm } from '@/components/auth/RegisterForm';
import { siteLocale } from '@/lib/locales';
import { metadataFor } from '@/lib/seo';

// The auth layout noindexes every account route. Signup is a public
// entry point, so this page opts back into indexing. robots.txt must
// allow /register as well, or Google never sees this tag.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = siteLocale((await params).locale);
  const t = getTranslate(locale);
  return metadataFor({
    title: t('Create account'),
    description: t('Create a careersim account to practice interviews, workplace conversations, and professional scenarios with AI simulations.'),
    path: '/register',
    locale,
    languages: true,
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        'max-image-preview': 'large',
        'max-snippet': -1,
        'max-video-preview': -1,
      },
    },
  });
}

export default function RegisterPage() {
  return <RegisterForm />;
}
