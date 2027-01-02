import { describe, expect, it } from 'vitest';
import { shapesWithin } from './edit';
import { attr, parseSvg } from './svgDoc';
import { detachSymbol, drawnOf, INSTANCE_ATTR, pushToMain, refreshSymbols, resetInstance, swapInstance } from './symbols';
import { refreshVariables, setNodeMode, type Variables } from './variables';

const model = {
  collections: [{ id: 'c', name: 'Theme', modes: [{ id: 'l', name: 'Light' }, { id: 'd', name: 'Dark' }] }], // prettier-ignore
  vars: [{ id: 'v', name: 'Ink', collection: 'c', values: { l: { color: '#ffffff' }, d: { color: '#111111' } } }],
} as unknown as Variables;
const main = (key: string, x: number) =>
  `<g data-mvs-symbol="${key}" data-name="${key}"><rect x="${x}" width="9" height="9" fill="#ffffff" data-mvs-fill-var="v"/></g>`;
const draw = (src: string) => refreshVariables(refreshSymbols(src), model);
const card = (src: string) => parseSvg(src).nodes.find((n) => attr(n, INSTANCE_ATTR) !== undefined)!;
const ids = (src: string) => shapesWithin(parseSvg(src), card(src));
const fills = (src: string) => parseSvg(src).shapes.map((n) => attr(n, 'fill'));
const file = draw(`<svg viewBox="0 0 99 99">${main('a', 0)}${main('b', 20)}<g data-mvs-instance="a" data-name="a"><g data-mvs-made="symbol"></g></g></svg>`);

describe.each([0, 1])('a theme set on an instance (on its group %i)', (inside) => {
  const dark = draw(setNodeMode(file, card(file).id + inside, 'c', 'd'));
  it('is kept by a reset, a swap and a detach', () => {
    expect(fills(dark)).toEqual(['#ffffff', '#ffffff', '#111111']);
    expect(fills(draw(resetInstance(dark, ids(dark))))).toEqual(fills(dark));
    expect(fills(draw(swapInstance(dark, ids(dark), 'b', 'b')))).toEqual(fills(dark));
    expect(fills(draw(detachSymbol(dark, ids(dark))))).toEqual(fills(dark));
  });
  it('stays the instance’s own when its changes are pushed to the main', () => {
    const mine = drawnOf(dark, ids(dark))!;
    const pushed = draw(pushToMain(dark, mine.key, mine.inner, mine.fx));
    expect(fills(draw(resetInstance(pushed, ids(pushed))))).toEqual(fills(dark));
  });
});
