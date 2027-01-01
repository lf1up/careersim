import { redirect } from 'next/navigation';
import { localizedPath, siteLocale } from '@/lib/locales';

// `/simulations` is the shared home for both guests (public catalogue)
// and authenticated users (the signed-in Navbar still exposes the
// Dashboard link). Redirecting everyone here avoids bouncing guests
// through `/dashboard` → `/login`.
export default async function RootPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  redirect(localizedPath('/simulations', siteLocale(locale)));
}
