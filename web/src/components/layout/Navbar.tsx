'use client';

import { useTranslate } from '@/contexts/LocaleContext';
import { LanguageMenu } from './LanguageMenu';
import { unlocalizedPath } from '@/lib/locales';
import { useLocalizedRouter } from '@/lib/use-localized-router';
import React, { useState } from 'react';
import Link from '@/components/layout/LocalizedLink';
import { usePathname } from 'next/navigation';
import clsx from 'clsx';
import { UserIcon } from '@heroicons/react/24/outline';

import { useAuth } from '@/contexts/AuthContext';
import { guestNavItems, signedInNavItems, type WebNavItem } from '@/extensions';
import { SITE_NAME } from '@/lib/seo';
import { isPricingEnabled } from '@/lib/pricing';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { GitHubLink } from '@/components/ui/GitHubLink';
import { RetroBadge } from '@/components/ui/RetroBadge';

// Nav items shown when the user is signed in.
const AUTH_NAV_ITEMS: WebNavItem[] = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/simulations', label: 'Simulations' },
  { href: '/sessions', label: 'Sessions' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/pricing', label: 'Pricing' },
];

// Host nav items shown to guests. Plugins can add their own guest-visible links.
// Blog lives in the landing-site header/footer, not the app chrome.
const GUEST_NAV_ITEMS: WebNavItem[] = [{ href: '/simulations', label: 'Simulations' }, { href: '/pricing', label: 'Pricing' }];
const HAS_LANDING_ORIGIN =
  process.env.NEXT_PUBLIC_HAS_LANDING_ORIGIN === 'true';

function isActive(pathname: string, href: string): boolean {
  if (pathname === href) return true;
  return pathname.startsWith(`${href}/`);
}

export const Navbar: React.FC = () => {
  const t = useTranslate();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { user, logout, isAuthenticated, isLoading } = useAuth();
  const router = useLocalizedRouter();
  const pathname = unlocalizedPath(usePathname() || '/');

  const handleLogout = () => {
    logout();
    router.push('/login');
  };

  // While the auth bootstrap is running we can't know yet which variant of
  // the bar to show; render a minimal neutral header so the page doesn't
  // flash "guest → auth" or vice-versa.
  const navItems = (isAuthenticated ? signedInNavItems(AUTH_NAV_ITEMS) : guestNavItems(GUEST_NAV_ITEMS))
    .filter(item => isPricingEnabled() || item.href !== '/pricing');

  const desktopNavLinkClass = (active: boolean) =>
    clsx(
      'inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-2 text-sm font-semibold border-2 border-black dark:border-retro-ink-dark transition-transform',
      active
        ? 'bg-primary-300 dark:bg-primary-600 text-black dark:text-white translate-x-[1px] translate-y-[1px] shadow-retro-1 dark:shadow-retro-dark-1'
        : 'bg-white dark:bg-retro-surface-dark shadow-retro-2 dark:shadow-retro-dark-2 hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-retro-1 dark:hover:shadow-retro-dark-1',
    );

  const mobileMenuItemBase =
    'flex w-full items-center justify-between px-3 py-2 text-base font-semibold border-2 border-black dark:border-retro-ink-dark transition-[transform,box-shadow] duration-150 ease-out hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-retro-1 dark:hover:shadow-retro-dark-1 active:translate-x-[2px] active:translate-y-[2px] active:shadow-retro-1 dark:active:shadow-retro-dark-1';

  const mobileNavLinkClass = (active: boolean) =>
    clsx(
      mobileMenuItemBase,
      active
        ? 'bg-primary-300 dark:bg-primary-600 text-black dark:text-white shadow-retro-1 dark:shadow-retro-dark-1'
        : 'bg-white dark:bg-retro-surface-dark shadow-retro-2 dark:shadow-retro-dark-2',
    );

  const mobileActionClass = (variant: 'neutral' | 'primary' = 'neutral') =>
    clsx(
      mobileMenuItemBase,
      'text-left shadow-retro-2 dark:shadow-retro-dark-2',
      variant === 'primary'
        ? 'bg-primary-300 dark:bg-primary-600 text-black dark:text-white'
        : 'bg-white dark:bg-retro-surface-dark text-retro-ink dark:text-retro-ink-dark',
    );

  const authButtonClass =
    'px-3 py-2 text-sm font-semibold border-2 border-black dark:border-retro-ink-dark shadow-retro-2 dark:shadow-retro-dark-2 transition-[transform,box-shadow] duration-150 ease-out hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-retro-1 dark:hover:shadow-retro-dark-1 active:translate-x-[2px] active:translate-y-[2px] active:shadow-retro-1 dark:active:shadow-retro-dark-1';

  const homeHref = HAS_LANDING_ORIGIN
    ? '/'
    : isAuthenticated
      ? '/dashboard'
      : '/simulations';

  return (
    <nav className="bg-retro-paper dark:bg-retro-paper-dark border-b-2 border-black dark:border-retro-ink-dark shadow-retro-y-4 dark:shadow-retro-dark-y-4 relative z-50 transition-colors">
      <div className="max-w-7xl mx-auto pl-4 pr-6 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16 gap-2">
          <div className="flex min-w-0 flex-1 items-center">
            <div className="min-w-0 flex-shrink xl:shrink-0">
              <Link
                href={homeHref}
                className="block truncate text-base max-[400px]:text-sm max-[350px]:text-xs max-[350px]:tracking-wide sm:text-xl font-bold tracking-wider2 font-retro text-retro-ink dark:text-retro-ink-dark"
              >
                {SITE_NAME}
              </Link>
            </div>
            {/* Full nav only from `xl` up: at `lg` widths the nav
                items + icon controls overflow the 1024px row and crop
                the brand, so 1024-1279px stays on the burger menu. */}
            <div className="hidden xl:ml-6 xl:flex xl:min-w-0 xl:gap-5 xl:items-center xl:overflow-x-auto xl:p-1">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={desktopNavLinkClass(isActive(pathname, item.href))}
                >
                  {t(item.label)}
                  {item.badge ? (
                    <RetroBadge color="yellow" className="px-1.5 py-0 text-[10px] leading-4 shadow-none">
                      {item.badge}
                    </RetroBadge>
                  ) : null}
                </Link>
              ))}
            </div>
          </div>

          <LanguageMenu />
          <div className="hidden xl:flex xl:shrink-0 xl:items-center">
            <div className="flex items-center space-x-4">
              {isAuthenticated ? (
                <>
                  <GitHubLink />
                  <ThemeToggle />
                  <Link
                    href="/profile"
                    aria-label={t("Profile and billing")}
                    title={user?.email ? `${t("Profile and billing")} (${user.email})` : t("Profile and billing")}
                    className="inline-flex h-10 w-10 items-center justify-center border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark shadow-retro-2 dark:shadow-retro-dark-2 transition-[transform,box-shadow] duration-150 ease-out hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-retro-1 dark:hover:shadow-retro-dark-1 active:translate-x-[2px] active:translate-y-[2px] active:shadow-retro-1 dark:active:shadow-retro-dark-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-retro-ink-dark focus-visible:ring-offset-2"
                  >
                    <UserIcon className="h-5 w-5 text-retro-ink dark:text-retro-ink-dark" aria-hidden="true" />
                  </Link>
                  <button
                    onClick={handleLogout}
                    className={clsx(
                      authButtonClass,
                      'bg-white dark:bg-retro-surface-dark text-retro-ink dark:text-retro-ink-dark',
                    )}
                  >
                    {t("Sign out")}
                  </button>
                </>
              ) : (
                <>
                  <GitHubLink />
                  <ThemeToggle />
                  {!isLoading && (
                    <>
                      <Link
                        href="/login"
                        className={clsx(
                          authButtonClass,
                          'bg-white dark:bg-retro-surface-dark text-retro-ink dark:text-retro-ink-dark',
                        )}
                      >
                        {t("Sign in")}
                      </Link>
                      <Link
                        href="/register"
                        className={clsx(
                          authButtonClass,
                          'bg-primary-300 dark:bg-primary-600 text-black dark:text-white',
                        )}
                      >
                        {t("Sign up")}
                      </Link>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="xl:hidden flex flex-none items-center gap-1.5">
            <GitHubLink className="!h-9 !w-9" />
            <ThemeToggle className="!h-9 !w-9" />
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen((v) => !v)}
              aria-expanded={isMobileMenuOpen}
              aria-controls="mobile-menu"
              aria-label={isMobileMenuOpen ? t("Close main menu") : t("Open main menu")}
              className="inline-flex h-9 w-9 items-center justify-center border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark shadow-retro-2 dark:shadow-retro-dark-2 transition-[transform,box-shadow] duration-150 ease-out hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-retro-1 dark:hover:shadow-retro-dark-1 active:translate-x-[2px] active:translate-y-[2px] active:shadow-retro-1 dark:active:shadow-retro-dark-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-retro-ink-dark focus-visible:ring-offset-2"
            >
              <svg
                className="h-5 w-5 text-retro-ink dark:text-retro-ink-dark"
                stroke="currentColor"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d={
                    isMobileMenuOpen
                      ? 'M6 18L18 6M6 6l12 12'
                      : 'M4 6h16M4 12h16M4 18h16'
                  }
                />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {isMobileMenuOpen && (
        <div id="mobile-menu" className="xl:hidden relative z-50">
          <div className="bg-retro-paper dark:bg-retro-paper-dark border-t-2 border-black dark:border-retro-ink-dark">
            <div className="max-w-7xl mx-auto pl-4 pr-6 sm:px-6 pt-3 pb-4 space-y-2">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={mobileNavLinkClass(isActive(pathname, item.href))}
                  onClick={() => setIsMobileMenuOpen(false)}
                >
                  {t(item.label)}
                  {item.badge ? (
                    <RetroBadge color="yellow" className="px-1.5 py-0 text-[10px] leading-4 shadow-none">
                      {item.badge}
                    </RetroBadge>
                  ) : null}
                </Link>
              ))}
              <div className="border-t-2 border-black dark:border-retro-ink-dark mt-3 pt-3 space-y-2">
                {isAuthenticated ? (
                  <>
                    <Link
                      href="/profile"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className={mobileActionClass()}
                    >
                      {t("Profile & billing")}
                    </Link>
                    <button
                      onClick={() => {
                        setIsMobileMenuOpen(false);
                        handleLogout();
                      }}
                      className={mobileActionClass()}
                    >
                      {t("Sign out")}
                    </button>
                  </>
                ) : !isLoading ? (
                  <>
                    <Link
                      href="/login"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className={mobileActionClass()}
                    >
                      {t("Sign in")}
                    </Link>
                    <Link
                      href="/register"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className={mobileActionClass('primary')}
                    >
                      {t("Sign up")}
                    </Link>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}
    </nav>
  );
};
