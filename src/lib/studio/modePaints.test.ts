import { describe, expect, it } from 'vitest';
import { addFillLayer, fillLayers } from './fills';
import { gradientOf, setGradient } from './logo';
import { plainPaints } from './modePaints';
import { unlinkChangedStyles } from './styles';
import { attr, parseSvg, type SvgNode } from './svgDoc';
import { changedOn, duplicateOrInstance, makeSymbol, refreshSymbols } from './symbols';
import { bindVariable, refreshVariables, setNodeMode, unlinkChanged, variableUses, type Variables } from './variables';

const model = {
  collections: [
    {
      id: 'c',
      name: 'Theme',
      modes: [
        { id: 'l', name: 'Light' },
        { id: 'd', name: 'Dark' },
      ],
    },
  ],
  vars: [{ id: 'v', name: 'Brand', collection: 'c', values: { l: { color: '#ffffff' }, d: { color: '#111111' } } }],
} as unknown as Variables;
const g = {
  kind: 'linear' as const,
  angle: 0,
  stops: [
    { offset: 0, color: '#ffffff', var: 'v' },
    { offset: 1, color: '#ff0000' },
  ],
};
const shapes = (src: string) => parseSvg(src).shapes;
const first = (src: string, n: SvgNode) => gradientOf(parseSvg(src), n)!.stops[0].color;
const draw = (src: string) => refreshVariables(refreshSymbols(src), model);

/** A component and an instance of it, drawn in Dark. */
function inTwo(fill: string): string {
  const src = `<svg viewBox="0 0 48 24"><rect width="9" height="9"${fill}/></svg>`;
  const placed = duplicateOrInstance(makeSymbol(src, [shapes(src)[0].id]).source, [2]).source;
  return draw(setNodeMode(placed, parseSvg(placed).nodes.find((n) => attr(n, 'data-mvs-instance') !== undefined)!.id, 'c', 'd'));
}

describe('a gradient with variables in it', () => {
  const two = '<svg viewBox="0 0 24 24"><g><rect width="9" height="9"/></g><g data-mvs-modes="c:d"><rect x="9" width="9" height="9"/></g></svg>';
  const both = draw(setGradient(two, shapes(two).map((n) => n.id), g)); // prettier-ignore
  it('is drawn in the mode of each shape, and the same again when refreshed', () => {
    expect(shapes(both).map((n) => first(both, n))).toEqual(['#ffffff', '#111111']);
    expect(draw(both)).toBe(both);
    expect(variableUses([both]).get('v')).toBe(1);
  });
  it('goes back to one when the modes are the same', () => {
    const same = draw(setNodeMode(both, parseSvg(both).nodes.find((n) => attr(n, 'data-mvs-modes'))!.id, 'c', null));
    expect(same).not.toContain('-vm-');
    expect(same.match(/<linearGradient/g)).toHaveLength(1);
  });
  it('changed on both stays one; changed on one is its own', () => {
    const turned = { ...g, angle: 90 };
    const all = draw(setGradient(both, shapes(both).map((n) => n.id), turned)); // prettier-ignore
    expect(shapes(all).map((n) => gradientOf(parseSvg(all), n)!.angle)).toEqual([90, 90]);
    expect(shapes(all).map((n) => first(all, n))).toEqual(['#ffffff', '#111111']);
    const one = draw(setGradient(both, [shapes(both)[1].id], turned));
    expect(shapes(one).map((n) => gradientOf(parseSvg(one), n)!.angle)).toEqual([0, 90]);
    expect(first(one, shapes(one)[1])).toBe('#111111');
  });
  it('keeps its links and style while something else is edited', () => {
    const styled = both.replace(/<rect /g, '<rect data-mvs-fill-style="s" ');
    const moved = plainPaints(styled).replace('x="9"', 'x="8"');
    const out = unlinkChangedStyles(styled, unlinkChanged(styled, moved));
    expect(out.match(/data-mvs-fill-style/g)).toHaveLength(2);
    expect(out).toContain('data-mvs-stop-color-var="v"');
  });
  it('pasted where its first is another gradient, stays itself', () => {
    const other = both.replace(/x2="1"/, 'x2="0.5"');
    const out = draw(other);
    const [a, b] = shapes(out).map((n) => attr(n, 'fill'));
    expect(plainPaints(out).match(/<linearGradient/g)).toHaveLength(2);
    expect(a).not.toBe(b);
    expect(first(out, shapes(out)[1])).toBe('#111111');
  });
  it('in a component follows each instance, which has changed nothing', () => {
    const src = inTwo('');
    const main = draw(setGradient(draw(src), [shapes(src)[0].id], g));
    const own = shapes(main)[1];
    expect(shapes(main).map((n) => first(main, n))).toEqual(['#ffffff', '#111111']);
    expect(changedOn(own)).toEqual([]);
    const next = draw(setGradient(main, [shapes(main)[0].id], { ...g, angle: 90 }));
    expect(shapes(next).map((n) => gradientOf(parseSvg(next), n)!.angle)).toEqual([90, 90]);
    expect(changedOn(shapes(next)[1])).toEqual([]);
    expect(draw(next)).toBe(next);
  });
  it('a stack of fills is drawn in the mode of each shape too', () => {
    const src = inTwo(' fill="#00ff00"');
    const stack = addFillLayer(src, shapes(src)[0].id);
    const d = parseSvg(stack);
    const top = fillLayers(d, d.shapes[0])!.at(-1)!;
    const out = draw(bindVariable(stack, [top.id], 'v', 'fill', model));
    const colours = [...out.matchAll(/<pattern id="([^"]+)"[\s\S]*?<\/pattern>/g)].map((m) => [m[1].includes('-vm-'), m[0].includes('#111111')]);
    expect(colours).toEqual([[false, false], [true, true]]); // prettier-ignore
    expect(fillLayers(parseSvg(out), shapes(out)[1])).toHaveLength(2);
    expect(draw(out)).toBe(out);
  });
});
