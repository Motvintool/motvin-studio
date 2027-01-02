import { forwardRef, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { BASE } from './base';
import { strip } from './navigation';

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children?: ReactNode; prefetch?: boolean; scroll?: boolean };

/** Next's <Link>, on react-router. Studio's own pages route inside the app; the site's pages are plain links. */
const Link = forwardRef<HTMLAnchorElement, Props>(function Link({ href, prefetch: _p, scroll: _s, children, ...rest }, ref) {
  if (href.startsWith(BASE + '/') || href === BASE || href.startsWith(BASE + '?') || href.startsWith(BASE + '#'))
    return (
      <RouterLink ref={ref} to={strip(href)} {...rest}>
        {children}
      </RouterLink>
    );
  return (
    <a ref={ref} href={href} {...rest}>
      {children}
    </a>
  );
});
export default Link;
