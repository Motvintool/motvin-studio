import { describe, expect, it } from 'vitest';
import { resizeArtboard, selectionBounds, setGrid, shapesWithin, translateNodes } from './edit';
import { makeSymbol, mastersOf, placeInstance, refreshSymbols } from './symbols';
import { applyEdits, attr, parseSvg, setAttrEdit } from './svgDoc';

const SVG =
  '<svg viewBox="0 0 100 100" width="100" height="100"><rect x="10" y="10" width="20" height="10"/><g transform="translate(5 60) scale(2)"><rect width="5" height="5"/></g><circle transform="rotate(30 50 50)" cx="70" cy="50" r="4"/></svg>';
const made = makeSymbol(SVG, [parseSvg(SVG).shapes[0].id]);

/** Where each layer shows, after a redraw. */
const boxes = (src: string, mains?: ReturnType<typeof mastersOf>) => {
  const d = parseSvg(refreshSymbols(src, mains));
  return d.nodes.filter((n) => n.parent === d.root!.id && n.tag !== 'defs').map((n) => selectionBounds(d, n.tag === 'g' ? shapesWithin(d, n) : [n.id])!);
};
const want = (was: number[][], k: number, dx: number, dy: number) => was.map((b) => b.map((v, i) => v * k + (i % 2 ? dy : dx)));
const near = (got: number[][], to: number[][]) => {
  expect(got).toHaveLength(to.length);
  got.forEach((b, i) => b.forEach((v, j) => expect(v).toBeCloseTo(to[i][j], 1)));
};

describe('a resized artboard takes everything along', () => {
  let src = placeInstance(placeInstance(made.source, made.select!, 30, 20).source, made.select!, 30, 50).source;
  const last = parseSvg(src)
    .nodes.filter((n) => attr(n, 'data-mvs-instance') !== undefined)
    .pop()!;
  src = refreshSymbols(applyEdits(src, [setAttrEdit(last, 'transform', 'translate(20 40) scale(1.5)')]));
  const was = boxes(src);

  it('its instances, groups with a transform and plain shapes', () => {
    near(boxes(setGrid(src, 200, 200)), want(was, 2, 0, 0));
    near(boxes(setGrid(src, 200, 100)), want(was, 1, 50, 0));
    near(boxes(resizeArtboard(src, 50, 10, 200, 120)), want(was, 1, 50, 10));
  });

  it('an instance whose main is on another artboard', () => {
    const mains = mastersOf(made.source);
    const d = parseSvg(src);
    const main = d.nodes.find((n) => attr(n, 'data-mvs-symbol') !== undefined)!;
    const away = src.slice(0, main.start) + src.slice(main.end);
    near(boxes(setGrid(away, 200, 200), mains), want(boxes(away, mains), 2, 0, 0));
    near(boxes(resizeArtboard(away, 50, 10, 200, 120), mains), want(boxes(away, mains), 1, 50, 10));
  });

  it('a component set’s box', () => {
    const d = parseSvg(src);
    const main = d.nodes.find((n) => attr(n, 'data-mvs-symbol') !== undefined)!;
    const set = applyEdits(src, [setAttrEdit(main, 'data-mvs-set-box', '5 5 30 20')]);
    expect(setGrid(set, 200, 200)).toContain('data-mvs-set-box="10 10 60 40"');
    expect(resizeArtboard(set, 50, 10, 200, 120)).toContain('data-mvs-set-box="55 15 30 20"');
  });

  it('a set picked whole with other layers moves box and all; its variants alone move inside it', () => {
    const d = parseSvg(src);
    const main = d.nodes.find((n) => attr(n, 'data-mvs-symbol') !== undefined)!;
    const set = applyEdits(src, [setAttrEdit(main, 'data-mvs-set-box', '5 5 30 20'), setAttrEdit(main, 'data-mvs-set', 's1')]);
    const now = parseSvg(set);
    const all = now.shapes.map((n) => n.id);
    const own = shapesWithin(
      now,
      now.nodes.find((n) => attr(n, 'data-mvs-symbol') !== undefined)!,
    );
    expect(translateNodes(set, all, 7, -2)).toContain('data-mvs-set-box="12 3 30 20"');
    expect(translateNodes(set, own, 7, -2)).toContain('data-mvs-set-box="5 5 30 20"');
  });
});
