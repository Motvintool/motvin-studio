/** The Pages list's own rules, like Figma's: dividers, moving pages about, and finding one by name. */
import type { StudioPage } from './files';

/** A canvas nothing was drawn on keeps one unseen blank artboard, marked with this. */
export const EMPTY_BOARD = 'data-mvs-empty';
export const isEmptyBoard = (source: string) => /^\s*<svg\b[^>]*\sdata-mvs-empty="1"/.test(source);

/**
 * Figma's page divider: a page with nothing on it, named with hyphens, dashes, asterisks or spaces only, is drawn as a
 * line between pages. Words after the dashes (`-- Icons`) are its title, in front of the line. (The open page's artboards aren't in the list: callers leave that one out.)
 */
export const isDivider = (p: Pick<StudioPage, 'name' | 'frames' | 'away'>) => LINE.test(p.name) && !p.away && p.frames.every((f) => isEmptyBoard(f.source));

const LINE = /^(?:[\s*\-–—]+$|\s*(?:[-–—]|\*+\s))/;
/** A divider's words, without the dashes around them ('' for a plain line). */
export const dividerTitle = (name: string) => name.replace(/^[\s*\-–—]+|[\s*\-–—]+$/g, '');
/** A divider given this title stays a divider. */
export const titled = (title: string) => (LINE.test(title) ? title : `-- ${title}`);

/** The pages `ids` put together, in the order they're in, before the page `before` (`null`: at the end). */
export function movePages<T extends { id: string }>(pages: T[], ids: string[], before: string | null): T[] {
  const at = before === null ? pages.length : pages.findIndex((p) => p.id === before);
  if (at < 0) return pages;
  const going = (p: T) => ids.includes(p.id);
  const stays = (p: T) => !going(p);
  return sameOrder(pages, [...pages.slice(0, at).filter(stays), ...pages.filter(going), ...pages.slice(at).filter(stays)]);
}

export type PageShift = 'up' | 'down' | 'top' | 'bottom';
/** Move up, Move down, Move to top, Move to bottom. The same list back when there's nowhere to go. */
export function shiftPages<T extends { id: string }>(pages: T[], ids: string[], how: PageShift): T[] {
  if (how === 'top') return movePages(pages, ids, pages[0]?.id ?? null);
  if (how === 'bottom') return movePages(pages, ids, null);
  const next = how === 'up' ? [...pages] : [...pages].reverse();
  for (let i = 1; i < next.length; i++) if (ids.includes(next[i].id) && !ids.includes(next[i - 1].id)) [next[i - 1], next[i]] = [next[i], next[i - 1]];
  return sameOrder(pages, how === 'up' ? next : next.reverse());
}
/** Where a shift puts them, as the row the line shows above (the number of pages: below the last). */
export function shiftPlace(pages: { id: string }[], ids: string[], how: PageShift): number {
  const places = pages.flatMap((p, i) => (ids.includes(p.id) ? [i] : []));
  if (how === 'top') return 0;
  if (how === 'bottom') return pages.length;
  return how === 'up' ? Math.max(0, places[0] - 1) : Math.min(pages.length, places[places.length - 1] + 2);
}
/** The moves worth offering, like Figma's: not one that changes nothing, nor To top or To bottom when one step does the same. */
export function shiftsFor(pages: { id: string }[], ids: string[]): PageShift[] {
  const order = (how: PageShift) =>
    shiftPages(pages, ids, how)
      .map((p) => p.id)
      .join();
  const now = pages.map((p) => p.id).join();
  return (['up', 'down', 'top', 'bottom'] as const).filter(
    (how) => order(how) !== now && !(how === 'top' && order('up') === order(how)) && !(how === 'bottom' && order('down') === order(how)),
  );
}
const sameOrder = <T>(was: T[], now: T[]) => (was.every((p, i) => p === now[i]) ? was : now);

/** ⇧-click: every page from one to the other, either way round. */
export function pageRun(pages: { id: string }[], from: string, to: string): string[] {
  const a = pages.findIndex((p) => p.id === from);
  const b = pages.findIndex((p) => p.id === to);
  if (a < 0 || b < 0) return [to];
  return pages.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.id);
}

/** The page to go to when those in `gone` go: the nearest one above `from`, else the nearest below. Dividers aren't pages to go to. */
export function pageBeside<T extends StudioPage>(pages: T[], from: string, gone: string[]): T | null {
  const at = pages.findIndex((p) => p.id === from);
  const real = (p: T) => p.id !== from && !gone.includes(p.id) && !isDivider(p);
  return pages.slice(0, at).reverse().find(real) ?? pages.slice(at + 1).find(real) ?? null;
}

/* ---- sections: a divider and the pages under it, down to the next divider (beyond Figma's, whose dividers are only lines) */

type Row = Pick<StudioPage, 'id' | 'name' | 'frames' | 'away'>;
/** (The open page is never a divider, whatever its name.) */
const isLine = (p: Row, open: string) => p.id !== open && isDivider(p);
/** The pages under this divider. */
export function sectionOf<T extends Row>(pages: T[], divider: string, open: string): T[] {
  const from = pages.findIndex((p) => p.id === divider) + 1;
  if (!from) return [];
  const to = pages.findIndex((p, i) => i >= from && isLine(p, open));
  return pages.slice(from, to < 0 ? pages.length : to);
}
/** The row after a section's last page, where something put at its end goes before (`null`: the list's end). */
export function sectionEnd(pages: Row[], divider: string, open: string): string | null {
  return pages[pages.findIndex((p) => p.id === divider) + 1 + sectionOf(pages, divider, open).length]?.id ?? null;
}
/** The row a whole section goes before when it moves past its neighbour (`null`: the end). Undefined: it can't go that way. */
export function sectionMove(pages: Row[], divider: string, open: string, how: 'up' | 'down'): string | null | undefined {
  const at = pages.findIndex((p) => p.id === divider);
  if (how === 'down') {
    const next = sectionEnd(pages, divider, open);
    return next === null ? undefined : sectionEnd(pages, next, open);
  }
  if (at <= 0) return undefined;
  return (
    pages
      .slice(0, at)
      .reverse()
      .find((p) => isLine(p, open)) ?? pages[0]
  ).id;
}
/** A section's pages from A to Z (Page 2 before Page 10). */
export function sortSection<T extends Row>(pages: T[], divider: string, open: string): T[] {
  const inside = sectionOf(pages, divider, open);
  const from = pages.findIndex((p) => p.id === divider) + 1;
  const sorted = [...inside].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return sameOrder(pages, [...pages.slice(0, from), ...sorted, ...pages.slice(from + inside.length)]);
}
/** The rows to draw: a folded divider's pages are left out, but for those in `keep` (the open one, one being named). */
export function shownPages<T extends Row>(pages: T[], folded: string[], open: string, keep: (string | null)[]): T[] {
  let hide = false;
  return pages.filter((p) => {
    if (isLine(p, open)) {
      hide = folded.includes(p.id);
      return true;
    }
    return !hide || p.id === open || keep.includes(p.id);
  });
}
export const DIVIDER_COLOURS: Record<string, string> = {
  Red: '#e5484d',
  Orange: '#e5762b',
  Yellow: '#c99a1a',
  Green: '#30a46c',
  Blue: '#3e8ef7',
  Purple: '#8b7cff',
  Pink: '#d6409f',
};
export const tintOf = (p: Pick<StudioPage, 'tint'>): string | undefined =>
  p.tint && Object.hasOwn(DIVIDER_COLOURS, p.tint) ? DIVIDER_COLOURS[p.tint] : undefined;

/** How far a page is, and its dot's colour. */
export const PAGE_STATUSES: Record<string, string> = { 'To do': '#8b8d98', 'In progress': '#e0a526', 'In review': '#8b7cff', Done: '#30a46c' };
/** (One a newer Studio might know and this one doesn't: no dot.) */
export const statusOf = (p: Pick<StudioPage, 'status'>): string | undefined => (p.status && Object.hasOwn(PAGE_STATUSES, p.status) ? p.status : undefined);

/** The Pages search: the pages with these words in their name (a divider isn't one to find). */
export function pagesNamed<T extends Pick<StudioPage, 'name' | 'frames' | 'away'>>(pages: T[], words: string): T[] {
  const q = words.trim().toLowerCase();
  return q ? pages.filter((p) => p.name.toLowerCase().includes(q) && !isDivider(p)) : pages;
}
