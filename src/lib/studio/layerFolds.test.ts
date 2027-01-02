import { describe, expect, it } from 'vitest';
import { moveFolds } from '@/components/studio/LayersPanel';
import { parseSvg } from './svgDoc';

const g = (name: string, inner = '') => `<g data-name="${name}"><rect width="1" height="1"/>${inner}</g>`;
const svg = (inner: string) => parseSvg(`<svg viewBox="0 0 10 10">${inner}</svg>`);
const named = (d: ReturnType<typeof parseSvg>, ids: Set<number>) =>
  [...ids].map((id) => d.nodes[id < 0 ? -id - 1 : id].attrs.find((a) => a.name === 'data-name')?.value);

describe('folded groups when layers are added', () => {
  const was = svg(g('Star') + g('Card', g('Badge')) + g('Switch'));
  const card = was.nodes.find((n) => n.attrs.some((a) => a.value === 'Card'))!.id;
  const kit = was.nodes.find((n) => n.attrs.some((a) => a.value === 'Switch'))!.id;

  it('stay with their own group', () => {
    const now = svg(g('Star') + g('New', g('In')) + g('Card', g('Badge')) + g('Switch'));
    expect(named(now, moveFolds(was, now, new Set([card, -kit - 1])))).toEqual(['Card', 'Switch']);
  });
  it('go with a removed group, and nothing changes when the groups stay put', () => {
    const now = svg(g('Star') + g('Switch'));
    expect(named(now, moveFolds(was, now, new Set([card])))).toEqual([]);
    const folds = new Set([card]);
    expect(moveFolds(was, svg(g('Star') + g('Card', g('Badge')) + g('Switch')), folds)).toBe(folds);
  });
});
