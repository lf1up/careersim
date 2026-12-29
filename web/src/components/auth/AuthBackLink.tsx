'use client';

import Link from '@/components/layout/LocalizedLink';
import { Button } from '@/components/ui/Button';
import { useTranslate } from '@/contexts/LocaleContext';

export function AuthBackLink() {
  const t = useTranslate();
  return (
    <Link href="/simulations" className="inline-block pb-6 pt-4">
      <Button variant="ghost" size="sm">
        {t("← All simulations")}
      </Button>
    </Link>
  );
}
