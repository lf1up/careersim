import { getTranslate } from '@/lib/i18n';
import { ProfilePage } from '@/components/auth/ProfilePage';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  return { title: getTranslate((await params).locale)('Profile') };
}

export default function Profile() {
  return <ProfilePage />;
}
