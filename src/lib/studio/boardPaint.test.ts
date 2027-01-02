import { describe, expect, it } from 'vitest';
import { boardArt, boardPicture, groupBoard, strokedShapes, withBorder, withoutBorder } from './boardPaint';
import { addFillLayer, boardLayers, editBoardFill, emptyBoard, flatBoard, hideBoard, removeFillLayer, setFillLayer, stackBoard } from './fills';
import { DEFAULT_GRADIENT, gradientOf, setGradient } from './logo';
import { exportSvg } from './share';
import { makeSymbol } from './symbols';
import {
  applyColourStyle,
  applyEffectStyle,
  colourStyleOf,
  detachColourStyle,
  effectStyleOf,
  restyleColour,
  restyleGradient,
  styleEffectsOf,
  unlinkChangedStyles,
} from './styles';
import { attr, frameFillOf, parseSvg } from './svgDoc';
import { clickPick, deleteNodes, reorderNodes, ungroupNodes } from './edit';
import { addLive, liveGroupOf, refreshLive, removeLive } from './warp';
import {
  addCollection,
  addVariable,
  bindVariable,
  boundVariable,
  detachVariable,
  emptyVariables,
  layersUsing,
  refreshVariables,
  unlinkChanged,
} from './variables';

const SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="#111111"><path d="M2 2H10V10Z" fill="#f60"/><path d="M4 4L20 20"/></svg>';
const filled = SVG.replace('<svg ', '<svg data-mvs-fill="#ffffff" ');
const root = (s: string) => parseSvg(s).root!;
/** What every shape inherits or has: none of it may change with the artboard's Fill. */
const shapes = (s: string) => parseSvg(s).shapes.map((n) => [attr(n, 'd'), attr(n, 'fill')]);
const calm = (s: string) => {
  expect(attr(root(s), 'fill')).toBe('none');
  expect(attr(root(s), 'fill-opacity')).toBeUndefined();
  expect(shapes(s)).toEqual(shapes(SVG));
};
const model = (colour: string) => {
  const c = addCollection(emptyVariables());
  return addVariable(c.model, colour, { collection: c.id, name: 'Back' });
};

describe("the artboard's Fill", () => {
  it('is see-through, hidden and shown again, without touching the shapes', () => {
    const half = editBoardFill(filled, 0, (s, l) => setFillLayer(s, l, { opacity: 0.5 }));
    expect(attr(root(half), 'data-mvs-fill')).toBe('#ffffff80');
    expect(boardLayers(parseSvg(half))[0]).toMatchObject({ fill: '#ffffff', opacity: 0.5 });
    const off = hideBoard(half, true);
    expect(boardLayers(parseSvg(off))).toMatchObject([{ hidden: true, opacity: 0.5 }]);
    expect(hideBoard(off, false)).toBe(half);
    [half, off].forEach(calm);
    expect(flatBoard(stackBoard(half))).toBe(half);
  });

  it('is a gradient, drawn and exported', () => {
    const out = editBoardFill(filled, 0, (s, l) => setGradient(s, [l], DEFAULT_GRADIENT));
    const d = parseSvg(out);
    expect(gradientOf(d, d.nodes[boardLayers(d)[0].id])?.kind).toBe('linear');
    expect(frameFillOf(d)).toMatch(/^url/);
    expect(exportSvg(d)).toMatch(/<rect x="0" y="0" width="24" height="24" fill="url\(#mvs-fills-1\)"/);
    expect(exportSvg(d)).toContain('<linearGradient');
    calm(out);
    // On the open canvas: its definitions with it, under ids of its own, and nothing but drawing.
    const drawn = boardPicture(d, frameFillOf(d)!);
    for (const [, id] of drawn.matchAll(/url\(#([\w-]+)\)/g)) expect(drawn).toContain(` id="${id}"`);
    expect(drawn).toContain('url(#mvs-board-mvs-fills-1)');
    expect(boardPicture(parseSvg(out.replace('<stop ', '<script>1</script><stop onload="1" ')), frameFillOf(d)!)).not.toMatch(/script|onload/);
    // A colour on top taken off leaves the gradient there.
    const two = addFillLayer(out, 0);
    const top = boardLayers(parseSvg(two))[1];
    const back = parseSvg(removeFillLayer(two, 0, top.id));
    expect(boardLayers(back)).toHaveLength(1);
    expect(frameFillOf(back)).toMatch(/^url\(#mvs-fills/);
    expect(emptyBoard(out)).not.toContain('mvs-fills');
  });

  it('follows a colour style, and a changed one', () => {
    const style = { id: 'st1', name: 'Back', color: '#aa0000' };
    const on = applyColourStyle(filled, [0], style, 'fill');
    expect(frameFillOf(parseSvg(on))).toBe('#aa0000');
    expect(colourStyleOf(parseSvg(on), [0], 'fill')).toBe('st1');
    expect(unlinkChangedStyles(filled, on)).toBe(on);
    const now = restyleColour(on, { ...style, color: '#00bb00' }, '#aa0000');
    expect(frameFillOf(parseSvg(now))).toBe('#00bb00');
    // Hidden, it stays hidden and linked.
    const off = hideBoard(on, true);
    expect(colourStyleOf(parseSvg(unlinkChangedStyles(on, off)), [0], 'fill')).toBe('st1');
    expect(boardLayers(parseSvg(restyleColour(off, { ...style, color: '#00bb00' }, '#aa0000')))).toMatchObject([{ fill: '#00bb00', hidden: true }]);
    // Changed by hand, it leaves the style.
    const hand = editBoardFill(on, 0, (s, l) => setFillLayer(s, l, { fill: '#123456' }));
    expect(colourStyleOf(parseSvg(unlinkChangedStyles(on, hand)), [0], 'fill')).toBeNull();
    expect(frameFillOf(parseSvg(detachColourStyle(on, [0], 'fill')))).toBe('#aa0000');
    [on, now, off, hand].forEach(calm);
  });

  it('follows gradient and several-fill styles', () => {
    const grad = { id: 'st2', name: 'G', color: '#000000', gradient: DEFAULT_GRADIENT };
    const on = applyColourStyle(SVG, [0], grad, 'fill');
    const now = parseSvg(restyleGradient(on, { ...grad, gradient: { ...DEFAULT_GRADIENT, kind: 'radial' } }));
    expect(gradientOf(now, now.nodes[boardLayers(now)[0].id])?.kind).toBe('radial');
    expect(colourStyleOf(now, [0], 'fill')).toBe('st2');
    const fills = [
      { fill: '#ffffff', opacity: 1 },
      { fill: '#ff0000', opacity: 0.2 },
    ];
    const two = applyColourStyle(on, [0], { id: 'st3', name: 'F', color: '#ff0000', fills }, 'fill');
    expect(boardLayers(parseSvg(two)).map((l) => [l.fill, l.opacity])).toEqual([['#ffffff', 1], ['#ff0000', 0.2]]); // prettier-ignore
    [on, two].forEach(calm);
  });

  it('follows a variable, see-through ones too', () => {
    const m = model('#0044ff80');
    const on = bindVariable(filled, [0], m.id, 'fill', m.model);
    expect(frameFillOf(parseSvg(on))).toBe('#0044ff80');
    expect(boundVariable(parseSvg(on), [0], 'fill')).toBe(m.id);
    const red = {
      ...m.model,
      vars: m.model.vars.map((v) => ({ ...v, values: Object.fromEntries(Object.keys(v.values).map((k) => [k, { color: '#ff0000' }])) })),
    };
    expect(frameFillOf(parseSvg(refreshVariables(on, red)))).toBe('#ff0000');
    // Hidden, the link goes with the colour, and comes back.
    const off = refreshVariables(hideBoard(on, true), red);
    expect(boardLayers(parseSvg(off))).toMatchObject([{ fill: '#ff0000', hidden: true }]);
    expect(layersUsing(off, m.id)).not.toContain(boardLayers(parseSvg(off))[0].id);
    const shown = hideBoard(off, false);
    expect(frameFillOf(parseSvg(shown))).toBe('#ff0000');
    expect(boundVariable(parseSvg(shown), [0], 'fill')).toBe(m.id);
    // Another colour by hand unlinks it; so does a gradient.
    const hand = editBoardFill(on, 0, (s, l) => setFillLayer(s, l, { fill: '#123456' }));
    expect(refreshVariables(unlinkChanged(on, hand), red)).not.toContain('-var=');
    const grad = refreshVariables(
      editBoardFill(on, 0, (s, l) => setGradient(s, [l], DEFAULT_GRADIENT)),
      red,
    );
    expect(gradientOf(parseSvg(grad), parseSvg(grad).nodes[boardLayers(parseSvg(grad))[0].id])?.kind).toBe('linear');
    expect(grad).not.toContain('-var=');
    // Over a gradient, it takes its place.
    expect(frameFillOf(parseSvg(bindVariable(grad, [0], m.id, 'fill', red)))).toBe('#ff0000');
    expect(detachVariable(on, [0], 'fill')).not.toContain('-var=');
    [on, off, shown, hand, grad].forEach(calm);
  });
});

describe("the artboard's Stroke and Effects", () => {
  it('are every stroke in it, and one group for the effects', () => {
    const doc = parseSvg('<svg viewBox="0 0 9 9"><path d="M0 0H9" stroke="#111"/><path d="M0 0H9V9Z" fill="#f00"/></svg>');
    expect(strokedShapes(doc)).toEqual([1]);
    expect(strokedShapes(parseSvg('<svg viewBox="0 0 9 9"><path d="M0 0H9V9Z"/></svg>'))).toEqual([1]);
    const g = groupBoard(editBoardFill(filled, 0, (s, l) => setFillLayer(s, l, { hidden: true })));
    expect(g.ids).toHaveLength(1);
    const style = { id: 'e1', name: 'sha', effects: [{ kind: 'blur' as const, r: 2 }] };
    const on = applyEffectStyle(g.source, g.ids, style);
    const d = parseSvg(on);
    expect(effectStyleOf(d, boardArt(d))).toBe('e1');
    expect(boardLayers(d)).toHaveLength(1);
  });
});

describe('an artboard with nothing drawn in it keeps its own stroke and effects, like a Figma frame', () => {
  const soft = { kind: 'soft', dx: 0, dy: 1, r: 1, color: '#000000', opacity: 0.25, under: false } as const;
  const blank = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"></svg>';
  const fxOf = (src: string) => {
    const d = parseSvg(src);
    return styleEffectsOf(d, boardArt(d)).length;
  };
  const draw = (src: string) => refreshLive(src.replace(/<\/svg>\s*$/, '<path d="M1 1L9 9" stroke="#f00"/></svg>'));

  it('effects wait for what is drawn, which then goes under them', () => {
    const at = groupBoard(blank);
    const given = addLive(at.source, at.ids, soft).source;
    expect(fxOf(given)).toBe(1);
    expect(refreshLive(given)).toBe(given);
    expect(exportSvg(parseSvg(given))).not.toContain('data-mvs');
    const ids = parseSvg(given).nodes.length;
    const drawn = draw(given);
    expect(fxOf(drawn)).toBe(1);
    expect(drawn).toContain('<filter');
    // The new shape is where it was put (it stays picked).
    expect(parseSvg(drawn).nodes[ids].tag).toBe('path');
    expect(refreshLive(drawn)).toBe(drawn);
  });
  it('a style can be applied to it', () => {
    const at = groupBoard(blank);
    expect(fxOf(applyEffectStyle(at.source, at.ids, { id: 's', name: 'sha', effects: [soft, soft] }))).toBe(2);
  });
  it('a stroke is a line inside its edge, keeping its size, until it is taken off', () => {
    const lined = withBorder(blank);
    expect(strokedShapes(parseSvg(lined))).toHaveLength(1);
    expect(withBorder(lined)).toBe(lined);
    expect(refreshLive(lined.replace('0 0 24 24', '0 0 48 30'))).toContain('width="48" height="30"');
    expect(withoutBorder(lined)).toBe(lined);
    expect(parseSvg(withoutBorder(lined.replace('stroke="currentColor"', 'stroke="none"'))).shapes).toHaveLength(0);
  });
  it('effects given with only a border take the border and what comes after', () => {
    const at = groupBoard(withBorder(blank));
    const given = addLive(at.source, at.ids, soft).source;
    const drawn = draw(given);
    expect(fxOf(given)).toBe(1);
    expect(fxOf(drawn)).toBe(1);
    expect(boardArt(parseSvg(drawn))).toHaveLength(1);
    // Its stroke taken off again: the effects stay.
    expect(fxOf(refreshLive(withoutBorder(given.replace('stroke="currentColor"', 'stroke="none"'))))).toBe(1);
  });
  it('effects taken off and given again use the same group', () => {
    const two = blank.replace('</svg>', '<path d="M1 1L9 9"/><path d="M2 2L8 9"/></svg>');
    const give = (src: string) => {
      const at = groupBoard(src);
      return addLive(at.source, at.ids, soft).source;
    };
    const once = give(two);
    const off = removeLive(once, boardArt(parseSvg(once)), 0).source;
    expect(fxOf(off)).toBe(0);
    const again = give(off);
    expect(fxOf(again)).toBe(1);
    expect(again.match(/<g /g)).toHaveLength(1);
  });
  it('its effects are the artboard’s alone: layers in it have none of them, and emptied it keeps them', () => {
    const two = blank.replace('</svg>', '<path d="M1 1L9 9"/><path d="M2 2L8 9"/></svg>');
    const at = groupBoard(two);
    const given = addLive(at.source, at.ids, soft).source;
    const d = parseSvg(given);
    const one = d.shapes[0].id;
    // A click picks the shape, not all of them; its own effects are its own.
    expect(clickPick(d, [], one)).toEqual([one]);
    expect(liveGroupOf(d, [one])).toBeNull();
    const own = addLive(given, [one], soft).source;
    expect(liveGroupOf(parseSvg(own), [one])?.id).toBe(one);
    expect(fxOf(own)).toBe(1);
    const emptied = refreshLive(
      deleteNodes(
        given,
        d.shapes.map((n) => n.id),
      ),
    );
    expect(parseSvg(emptied).shapes).toHaveLength(0);
    expect(fxOf(emptied)).toBe(1);
    const again = draw(emptied);
    expect(fxOf(again)).toBe(1);
    expect(boardArt(parseSvg(again))).toHaveLength(1);
    // One drawn behind the rest stays behind.
    const behind = refreshLive(given.replace(/(<svg[^>]*>)/, '$1<path d="M0 0L5 5"/>'));
    expect(behind.indexOf('M0 0L5 5')).toBeLessThan(behind.indexOf('M1 1L9 9'));
    expect(boardArt(parseSvg(behind))).toHaveLength(1);
  });
});

it('layers on neighbouring lines, before something on the last one’s line, all go when deleted together', () => {
  const src = '<svg viewBox="0 0 24 24">\n  <g>\n    <path d="M1 1L9 9"/>\n    <path d="M2 2L8 9"/><path d="M3 3L9 4"/>\n  </g>\n</svg>';
  const d = parseSvg(src);
  const left = deleteNodes(src, [d.shapes[0].id, d.shapes[1].id]);
  expect(parseSvg(left).shapes.map((n) => attr(n, 'd'))).toEqual(['M3 3L9 4']);
});

describe('layers in an artboard with its own effects act like any other artboard’s', () => {
  const soft = { kind: 'soft', dx: 0, dy: 1, r: 1, color: '#000000', opacity: 0.25, under: false } as const;
  const at = groupBoard('<svg viewBox="0 0 24 24"><path d="M1 1L9 9"/><path d="M2 2L8 9"/><path d="M3 3L9 4"/></svg>');
  const given = addLive(at.source, at.ids, soft).source;
  const ids = parseSvg(given).shapes.map((n) => n.id);
  const d = (src: string, list: number[] = []) => list.map((id) => attr(parseSvg(src).nodes[id], 'd'));

  it('moved in front or behind, the layer stays picked', () => {
    for (const order of ['front', 'back'] as const) {
      const r = reorderNodes(given, [ids[1]], order);
      expect(d(r.source, r.select)).toEqual(['M2 2L8 9']);
      const next = refreshLive(r.source);
      expect(d(next, r.select)).toEqual(['M2 2L8 9']);
      const all = parseSvg(next).shapes.map((n) => attr(n, 'd'));
      expect(order === 'front' ? all.at(-1) : all[0]).toBe('M2 2L8 9');
    }
  });
  it('one layer becomes a component alone, and Ungroup leaves the artboard’s effects', () => {
    const made = makeSymbol(given, [ids[0]]);
    expect(d(made.source, made.select)).toEqual(['M1 1L9 9']);
    expect(ungroupNodes(given, ids).source).toBe(given);
  });
  it('pasted in another artboard it is a plain group, with its effects', () => {
    const g = /<g [\s\S]*<\/g>/.exec(given)![0];
    const other = refreshLive(given.replace('</svg>', `${g}</svg>`));
    expect(other.match(/data-mvs-holder/g)).toHaveLength(1);
    expect(other.match(/data-mvs-live/g)).toHaveLength(2);
    expect(boardArt(parseSvg(other))).toHaveLength(1);
  });
});
