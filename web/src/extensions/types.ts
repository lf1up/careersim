/**
 * Host contract for build-time web plugins.
 *
 * Plugin pages are copied into `src/app/[locale]/(app)/(plugins)/` and
 * `src/app/[locale]/(public)/(plugins)/` before `next build`. Those nested route
 * groups inherit the signed-in and public layouts, so the host does not
 * register their URLs itself. The registry module (`@careersim/plugins`)
 * only carries data: nav items, link overrides, and robots rules. It must
 * not import client components.
 */

export interface WebNavItem {
  href: string;
  label: string;
  badge?: string;
  /** Also show this link to signed-out visitors. The route can still require sign-in. */
  showToGuests?: boolean;
}

export interface WebPlugin {
  id: string;
  /** Appended to the navbar; guest visibility is opt-in on each item. */
  navItems: WebNavItem[];
  /**
   * Override the link for a simulation slug. Return null to keep the host
   * catalogue URL (`/simulations/<slug>`).
   */
  simulationHref?: (slug: string) => string | null;
  /** Paths added to `robots.txt` disallow. Plugin pages are not public catalogue. */
  robotsDisallow?: string[];
}
