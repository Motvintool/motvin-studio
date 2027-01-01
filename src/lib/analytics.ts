/** The site's analytics (motvin-web/src/lib/analytics.ts) aren't on Studio; sign-in events reach gtag only if it's on the page. */
export function track(event: string, params?: Record<string, unknown>): void {
  const g = (window as { gtag?: (...a: unknown[]) => void }).gtag;
  if (typeof g === 'function') g('event', event, params ?? {});
}
