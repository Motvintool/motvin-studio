import { expect, it } from 'vitest';
import {
  dividerTitle,
  isDivider,
  movePages,
  pageBeside,
  pageRun,
  pagesNamed,
  shiftPages,
  shiftPlace,
  shiftsFor,
  sectionEnd,
  sectionMove,
  sectionOf,
  shownPages,
  sortSection,
  statusOf,
  tintOf,
  titled,
} from './pageList';
import type { StudioPage } from './files';

const page = (id: string, name = id, source?: string): StudioPage => ({
  id,
  name,
  frames: source ? [{ id: `${id}-1`, name: 'Board', source, x: 0, y: 0 }] : [],
});
const list = ['a', 'b', 'c', 'd', 'e'].map((id) => page(id));
const order = (pages: { id: string }[]) => pages.map((p) => p.id).join('');
const EMPTY = '<svg viewBox="0 0 24 24" data-mvs-empty="1"></svg>';

it('a page named with hyphens, dashes, asterisks or spaces only is a divider, when nothing is on it', () => {
  for (const name of ['-', '---', '–', '—', '***', '   ', '- - -']) expect(isDivider(page('x', name))).toBe(true);
  for (const name of ['', 'Page 1', 'Icons - old', '*new']) expect(isDivider(page('x', name))).toBe(false);
  for (const name of ['-- Icons', '-Icons', '* Icons', '--- FOUNDATION ---']) expect(isDivider(page('x', name))).toBe(true);
  expect(isDivider(page('x', '---', EMPTY))).toBe(true);
  expect(isDivider(page('x', '---', '<svg><path d="M0 0H1"/></svg>'))).toBe(false);
  // (What's on it is still in Drive.)
  expect(isDivider({ ...page('x', '---'), away: [0, 10] })).toBe(false);
});

it('a divider’s title is its words, and giving it one keeps it a divider', () => {
  expect(['---', '-- Icons', '--- UI kit 2 ---', '- a-b -'].map(dividerTitle)).toEqual(['', 'Icons', 'UI kit 2', 'a-b']);
  expect(titled('Icons')).toBe('-- Icons');
  expect(titled('— Icons')).toBe('— Icons');
});

it('pages move together, in the order they are in, to any place', () => {
  expect(order(movePages(list, ['d', 'b'], 'a'))).toBe('bdace');
  expect(order(movePages(list, ['a'], null))).toBe('bcdea');
  expect(order(movePages(list, ['a', 'c'], 'e'))).toBe('bdace');
  // Dropped where they are: nothing changed, so there's nothing to undo.
  expect(movePages(list, ['b'], 'b')).toBe(list);
  expect(movePages(list, ['b'], 'c')).toBe(list);
  expect(movePages(list, ['b'], 'gone')).toBe(list);
});

it('Move up, down, to top and to bottom', () => {
  expect(order(shiftPages(list, ['c'], 'up'))).toBe('acbde');
  expect(order(shiftPages(list, ['c'], 'down'))).toBe('abdce');
  expect(order(shiftPages(list, ['b', 'c'], 'down'))).toBe('adbce');
  expect(order(shiftPages(list, ['b', 'd'], 'up'))).toBe('badce');
  expect(order(shiftPages(list, ['c', 'd'], 'top'))).toBe('cdabe');
  expect(order(shiftPages(list, ['a'], 'bottom'))).toBe('bcdea');
  expect(shiftPages(list, ['a'], 'up')).toBe(list);
  expect(shiftPages(list, ['a', 'b'], 'up')).toBe(list);
  expect(shiftPages(list, ['e'], 'down')).toBe(list);
  expect(shiftPages(list, ['a'], 'top')).toBe(list);
});

it('offers only the moves that do something, and says where they go', () => {
  expect(shiftsFor(list, ['a'])).toEqual(['down', 'bottom']);
  expect(shiftsFor(list, ['b'])).toEqual(['up', 'down', 'bottom']);
  expect(shiftsFor(list, ['c'])).toEqual(['up', 'down', 'top', 'bottom']);
  expect(shiftsFor(list, ['d'])).toEqual(['up', 'down', 'top']);
  expect(shiftsFor(list, ['e'])).toEqual(['up', 'top']);
  expect(shiftsFor([page('a')], ['a'])).toEqual([]);
  expect((['up', 'down', 'top', 'bottom'] as const).map((how) => shiftPlace(list, ['c'], how))).toEqual([1, 4, 0, 5]);
});

it('a run of pages, and the page beside one that goes', () => {
  expect(pageRun(list, 'd', 'b')).toEqual(['b', 'c', 'd']);
  const pages = [page('a'), page('line', '---'), page('b'), page('c')];
  expect(pageBeside(pages, 'b', ['b'])?.id).toBe('a');
  expect(pageBeside(pages, 'a', ['a'])?.id).toBe('b');
  expect(pageBeside(pages, 'b', ['a', 'b'])?.id).toBe('c');
  expect(pageBeside(pages, 'b', ['a', 'b', 'c'])).toBeNull();
});

it('a section is a divider and the pages down to the next one', () => {
  const pages = [page('a'), page('1', '-- One'), page('b', 'Page 10'), page('c', 'page 2'), page('2', '---'), page('d'), page('3', '-- Three')];
  const ids = (list: { id: string }[]) => list.map((p) => p.id).join('');
  expect(ids(sectionOf(pages, '1', 'a'))).toBe('bc');
  expect(ids(sectionOf(pages, '3', 'a'))).toBe('');
  // (Open, it's a page like any other.)
  expect(ids(sectionOf(pages, '1', '2'))).toBe('bc2d');
  expect(sectionEnd(pages, '1', 'a')).toBe('2');
  expect(sectionEnd(pages, '3', 'a')).toBeNull();
  const go = (id: string, how: 'up' | 'down') => {
    const before = sectionMove(pages, id, 'a', how);
    return before === undefined ? null : ids(movePages(pages, [id, ...sectionOf(pages, id, 'a').map((p) => p.id)], before));
  };
  expect(go('1', 'up')).toBe('1bca2d3');
  expect(go('1', 'down')).toBe('a2d1bc3');
  expect(go('2', 'up')).toBe('a2d1bc3');
  expect(go('2', 'down')).toBe('a1bc32d');
  expect(go('3', 'down')).toBeNull();
  expect(ids(sortSection(pages, '1', 'a'))).toBe('a1cb2d3');
  expect(sortSection(pages, '2', 'a')).toBe(pages);
  expect(ids(shownPages(pages, ['1'], 'a', []))).toBe('a12d3');
  expect(ids(shownPages(pages, ['1', '2'], 'c', ['d']))).toBe('a1c2d3');
  expect(tintOf({ tint: 'Blue' })).toBe('#3e8ef7');
  expect(tintOf({ tint: 'constructor' })).toBeUndefined();
  expect(statusOf({ status: 'Done' })).toBe('Done');
  expect(statusOf({ status: 'toString' })).toBeUndefined();
});

it('finds pages by their own name, not by what is on them', () => {
  const pages = [page('1', 'Page 1', '<svg><path data-name="Path 2" d="M0 0H1"/></svg>'), page('2', 'Page 2'), page('3', '- -'), page('4', 'Logos')];
  expect(order(pagesNamed(pages, ' 2 '))).toBe('2');
  expect(order(pagesNamed(pages, 'PAGE'))).toBe('12');
  expect(pagesNamed(pages, '-')).toEqual([]);
  expect(pagesNamed(pages, ' ')).toBe(pages);
});
