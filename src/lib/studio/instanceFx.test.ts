import { describe, expect, it } from 'vitest';
import { shapesWithin } from './edit';
import { changesOn, resetChanges } from './instanceEdits';
import { applyEffectStyle, effectStyleOf, restyleEffects, styleEffectsOf, type EffectStyle } from './styles';
import { attr, parseSvg } from './svgDoc';
import { detachSymbol, drawnOf, INSTANCE_ATTR, mastersOf, pushToMain, refreshSymbols, resetInstance, restoreMain, swapInstance, SYMBOL_ATTR } from './symbols';
import { addLive, LIVE_ATTR, parseLive, refreshLive, removeLive, type LiveEffect } from './warp';

const soft: LiveEffect = { kind: 'soft', dx: 0, dy: 4, r: 2, color: '#000000', opacity: 0.25, under: false };
const blur: LiveEffect = { kind: 'blur', r: 1 };
const style = (id: string, ...effects: LiveEffect[]): EffectStyle => ({ id, name: id, effects });
const svg = (body: string) => `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const ONE = '<path data-name="S" d="M0 0L9 9" stroke="#fff"/>';
const TWO = `${ONE}<rect data-name="R" x="1" y="1" width="5" height="5" fill="#f00"/>`;
const main = (body: string, key = 'a') => `<g ${SYMBOL_ATTR}="${key}" data-name="C ${key}">${body}</g>`;
const inst = (key = 'a') => `<g ${INSTANCE_ATTR}="${key}" transform="translate(40 0)" data-name="C ${key}"><g data-mvs-made="symbol"></g></g>`;

const ids = (src: string, which: string) => {
  const d = parseSvg(src);
  return shapesWithin(
    d,
    d.nodes.find((n) => attr(n, which) !== undefined)!,
  );
};
const of = (src: string, which: string) => {
  const d = parseSvg(src);
  return styleEffectsOf(d, ids(src, which));
};
/** One edit, as the editor commits it: everything redrawn, and redrawing again changes nothing. */
const settle = (src: string, ext?: ReturnType<typeof mastersOf>) => {
  const out = refreshSymbols(refreshLive(src), ext);
  expect(refreshSymbols(refreshLive(out), ext)).toBe(out);
  // Every filter asked for is there, once.
  for (const [, id] of out.matchAll(/url\(#(fx-[^)]+)\)/g)) expect(out.split(`id="${id}"`).length, id).toBe(2);
  return out;
};

describe.each([
  ['one layer', ONE],
  ['several layers', TWO],
  ['a group', `<g data-name="G">${TWO}</g>${ONE}`],
])("an instance's effects (%s), like Figma's", (_, body) => {
  const start = settle(svg(main(body) + inst()));
  const withStyle = settle(applyEffectStyle(start, ids(start, SYMBOL_ATTR), style('sha', soft, { ...soft, dx: 9 })));

  it('shows the effects and the style its main has', () => {
    expect(of(withStyle, SYMBOL_ATTR)).toHaveLength(2);
    expect(of(withStyle, INSTANCE_ATTR)).toEqual(of(withStyle, SYMBOL_ATTR));
    expect(effectStyleOf(parseSvg(withStyle), ids(withStyle, INSTANCE_ATTR))).toBe('sha');
    expect(changesOn(withStyle, ids(withStyle, INSTANCE_ATTR))).toEqual([]);
  });

  it('follows the style and the main', () => {
    const next = settle(restyleEffects(withStyle, style('sha', blur)));
    expect(of(next, INSTANCE_ATTR)).toEqual([blur]);
    expect(changesOn(next, ids(next, INSTANCE_ATTR))).toEqual([]);
    const gone = settle(removeLive(next, ids(next, SYMBOL_ATTR), 0).source);
    expect(of(gone, INSTANCE_ATTR)).toEqual([]);
    expect(gone).not.toContain('<filter');
  });

  it('keeps an effect added, and one taken off, on the instance', () => {
    const mine = settle(addLive(start, ids(start, INSTANCE_ATTR), blur).source);
    expect(of(mine, INSTANCE_ATTR)).toEqual([blur]);
    expect(of(mine, SYMBOL_ATTR)).toEqual([]);
    expect(changesOn(mine, ids(mine, INSTANCE_ATTR))).toEqual(['effect']);
    const both = settle(applyEffectStyle(mine, ids(mine, SYMBOL_ATTR), style('sha', soft)));
    expect(of(both, INSTANCE_ATTR)).toEqual([blur]);

    let off = settle(removeLive(withStyle, ids(withStyle, INSTANCE_ATTR), 0).source);
    off = settle(removeLive(off, ids(off, INSTANCE_ATTR), 0).source);
    expect(of(off, INSTANCE_ATTR)).toEqual([]);
    expect(of(off, SYMBOL_ATTR)).toHaveLength(2);
    expect(of(settle(resetInstance(off, ids(off, INSTANCE_ATTR))), INSTANCE_ATTR)).toHaveLength(2);
    expect(of(settle(resetChanges(off, ids(off, INSTANCE_ATTR), 'effect')), INSTANCE_ATTR)).toHaveLength(2);
    expect(of(settle(resetChanges(mine, ids(mine, INSTANCE_ATTR), 'effect')), INSTANCE_ATTR)).toEqual([]);
  });

  it('pushes its effects to the main', () => {
    const mine = settle(addLive(start, ids(start, INSTANCE_ATTR), blur).source);
    const d = drawnOf(mine, ids(mine, INSTANCE_ATTR))!;
    const pushed = pushToMain(mine, d.key, d.inner, d.fx);
    const next = settle(resetInstance(pushed, ids(pushed, INSTANCE_ATTR)));
    expect(of(next, SYMBOL_ATTR)).toEqual([blur]);
    expect(of(next, INSTANCE_ATTR)).toEqual([blur]);
  });

  it('keeps them when detached, and brings them back with its main', () => {
    const loose = settle(detachSymbol(withStyle, ids(withStyle, INSTANCE_ATTR)));
    expect(loose).not.toContain(INSTANCE_ATTR);
    expect(loose.match(/<filter/g)?.length).toBe(withStyle.match(/<filter/g)?.length);
    const alone = settle(svg(inst()), mastersOf(withStyle));
    const back = settle(restoreMain(alone, ids(alone, INSTANCE_ATTR)).source);
    expect(of(back, SYMBOL_ATTR)).toHaveLength(2);
  });

  it('works on another artboard, with no stray filters', () => {
    const away = settle(svg(inst()), mastersOf(withStyle));
    expect(of(away, INSTANCE_ATTR)).toHaveLength(2);
    expect(away.match(/<filter/g)?.length).toBe(1);
  });

  it('takes the new main’s effects when swapped, keeping its own', () => {
    const two = settle(withStyle.replace('</svg>', main('<circle data-name="O" cx="5" cy="5" r="4"/>', 'b') + '</svg>'));
    const swapped = settle(swapInstance(two, ids(two, INSTANCE_ATTR), 'b', 'C b'));
    expect(of(swapped, INSTANCE_ATTR)).toEqual([]);
  });
});

it('reads files from before: the same look, now as effects', () => {
  const now = settle(applyEffectStyle(svg(main(ONE) + inst()), [2], style('sha', soft)));
  const id = attr(parseSvg(now).nodes[2], 'data-mvs-fx');
  const at = now.indexOf(INSTANCE_ATTR);
  const old =
    now.slice(0, at) +
    now.slice(at).replace(/ data-mvs-(live|fx|effect-style)="[^"]*"/g, '').replace(/filter="url\(#fx-[^"]*"/, `filter="url(#fx-${id})"`).replace(/data-mvs-m="[^"]*"/, ''); // prettier-ignore
  const next = settle(old);
  expect(of(next, INSTANCE_ATTR)).toMatchObject([soft]);
  expect(parseLive(attr(parseSvg(next).nodes[2], LIVE_ATTR))).toMatchObject([soft]);
});
