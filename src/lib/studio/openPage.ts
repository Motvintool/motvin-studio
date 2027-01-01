/**
 * Which page a file opens on: the one a link to a page asks for, else its first, like Figma's; a refresh (or a newer copy coming in while it's open) stays on
 * the page you were on. Kept for this browser tab only.
 */
import { firstPageOf } from './firstPage';
import type { StudioFile } from './files';

const KEY = 'mvs-open-page';
let leaving: ReturnType<typeof setTimeout> | undefined;
let looked = false;

/** What's kept from before this page load counts only when it was a refresh (or the browser's Back). */
function kept(): { file: string; page: string } | null {
  try {
    if (!looked) {
      looked = true;
      const how = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
      if (how !== 'reload' && how !== 'back_forward') sessionStorage.removeItem(KEY);
    }
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { file?: unknown; page?: unknown } | null;
    return typeof v?.file === 'string' && typeof v.page === 'string' ? { file: v.file, page: v.page } : null;
  } catch {
    return null;
  }
}

/** `?page=` in a link to a page (Copy link to page). */
const ASKED = 'page';
export const pageLink = (fileAddress: string, page: string) => `${fileAddress}?${ASKED}=${encodeURIComponent(page)}`;
const asked = () => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get(ASKED));

/** The editor is on this page of the file now. */
export function noteOpenPage(file: string, page: string) {
  kept();
  // A link's page is open: from here the address is the file's own, so a refresh stays on the page you went on to.
  if (asked() !== null) {
    const to = new URL(window.location.href);
    to.searchParams.delete(ASKED);
    window.history.replaceState(window.history.state, '', to);
  }
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ file, page }));
  } catch {
    /* no storage: a refresh opens the first page */
  }
}

/** A file is being opened. Returns what to call when it's left: the next time it opens on its first page again. */
export function enterFile(file: string): () => void {
  clearTimeout(leaving);
  if (kept()?.file !== file) forget();
  return () => {
    clearTimeout(leaving);
    // (React may take the page away and put it straight back.)
    leaving = setTimeout(forget, 0);
  };
}
function forget() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}

export function pageToOpen(f: Pick<StudioFile, 'id' | 'pages' | 'pageId'>): string | undefined {
  const last = kept();
  const link = asked();
  if (link !== null && f.pages?.some((p) => p.id === link)) return link;
  if (last?.file === f.id && f.pages?.some((p) => p.id === last.page)) return last.page;
  return firstPageOf(f)?.id;
}
