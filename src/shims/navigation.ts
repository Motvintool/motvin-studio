import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate, useSearchParams as useRouterSearchParams } from 'react-router-dom';
import { BASE } from './base';

/** Inside the app when it starts with /studio; the site's pages (/icons, /terms…) are a full page load. */
const inApp = (href: string) => href === BASE || href.startsWith(BASE + '/') || href.startsWith(BASE + '?') || href.startsWith(BASE + '#');
// (Always from the top: "?project=…" alone would stay on the page that is open.)
export const strip = (href: string) => '/' + href.slice(BASE.length).replace(/^\//, '');

/** Next's useRouter(), on react-router: push and replace. */
export function useRouter() {
  const navigate = useNavigate();
  const go = useCallback(
    (href: string, replace: boolean) => {
      if (inApp(href)) navigate(strip(href), { replace });
      else if (replace) location.replace(href);
      else location.assign(href);
    },
    [navigate],
  );
  return useMemo(
    () => ({
      push: (href: string) => go(href, false),
      replace: (href: string) => go(href, true),
      back: () => history.back(),
      refresh: () => location.reload(),
      prefetch: () => {},
    }),
    [go],
  );
}

export function usePathname() {
  return BASE + useLocation().pathname;
}

export function useSearchParams() {
  return useRouterSearchParams()[0];
}
