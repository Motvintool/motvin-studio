import { describe, expect, it } from 'vitest';
import { gradientOf, setGradient, withKind, type Gradient } from './logo';
import { attr, parseSvg } from './svgDoc';
import { shapesWithin } from './edit';
import { layersUsing, refreshVariables, setNodeMode, variableUses, type Variables } from './variables';

const model = (light = '#111111') =>
  ({
    collections: [{ id: 'c', name: 'Theme', modes: [{ id: 'a', name: 'Light' }, { id: 'b', name: 'Dark' }] }], // prettier-ignore
    vars: [{ id: 'v', name: 'Ink', collection: 'c', values: { a: { color: light }, b: { color: '#eeeeee80' } } }],
  }) as unknown as Variables;
const g: Gradient = { kind: 'linear', angle: 90, stops: [{ offset: 0, color: '#111111', var: 'v' }, { offset: 1, color: '#ff0000' }] }; // prettier-ignore
const plain = '<svg viewBox="0 0 40 20"><rect width="10" height="10"/><g><rect x="20" width="10" height="10"/></g></svg>';
const rects = (src: string) => shapesWithin(parseSvg(src), parseSvg(src).root!);
const read = (src: string, k: number) => {
  const d = parseSvg(src);
  return gradientOf(d, d.nodes[rects(src)[k]])!;
};
const drawn = (src: string, k: number) => {
  const d = parseSvg(src);
  const id = attr(d.nodes[rects(src)[k]], 'fill')!.slice(5, -1);
  const p = d.nodes.find((n) => attr(n, 'id') === id)!;
  return src.slice(p.start, p.end);
};

describe.each(['angular', 'diamond'] as const)('a variable in a stop of a %s gradient', (kind) => {
  const src = refreshVariables(setGradient(plain, rects(plain), withKind(g, kind)), model());
  it('stays when the kind changes, both ways', () => {
    expect(read(src, 0).kind).toBe(kind);
    expect(read(src, 0).stops.map((s) => s.var)).toEqual(['v', undefined]);
    const back = setGradient(src, rects(src), withKind(read(src, 0), 'linear'));
    expect(read(back, 0).stops[0].var).toBe('v');
  });
  it('is drawn again when the variable changes', () => {
    const next = refreshVariables(src, model('#00ff00'));
    expect(read(next, 0).stops[0].color).toBe('#00ff00');
    expect(drawn(src, 0)).toMatch(/rgb\(1\d,1\d,1\d\)|rgb\(1\d,17,17\)|rgb\(1\d,16,16\)/);
    expect(drawn(next, 0)).toMatch(/rgb\(\d,25\d,0\)/);
    expect(refreshVariables(next, model('#00ff00'))).toBe(next);
  });
  it('is drawn in each shape’s own mode, and goes back', () => {
    const group = parseSvg(src).nodes.find((n) => n.tag === 'g' && n.parent === 0)!;
    const dark = refreshVariables(setNodeMode(src, group.id, 'c', 'b'), model());
    expect(read(dark, 0).stops[0].color).toBe('#111111');
    expect(read(dark, 1).stops[0]).toMatchObject({ color: '#eeeeee', var: 'v' });
    expect(drawn(dark, 1)).toMatch(/opacity="0\.\d/);
    expect(refreshVariables(dark, model())).toBe(dark);
    const ids = [...dark.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const back = refreshVariables(setNodeMode(dark, group.id, 'c', null), model());
    expect(back).toBe(src);
  });
  it('counts as a use, and picks the shapes it paints', () => {
    expect(variableUses([src]).get('v')).toBe(1);
    expect(layersUsing(src, 'v')).toEqual(rects(src));
  });
  it('lets go when the variable is gone, keeping its colour', () => {
    const gone = refreshVariables(src, { ...model(), vars: [] } as unknown as Variables);
    expect(read(gone, 0).stops).toEqual([{ offset: 0, color: '#111111' }, { offset: 1, color: '#ff0000' }]); // prettier-ignore
    expect(gone).not.toContain('data-mvs-grad-stops');
  });
});
