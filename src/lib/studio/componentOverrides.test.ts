import { describe, expect, it } from 'vitest';
import { shapesWithin } from './edit';
import { changesOn, resetChanges } from './instanceEdits';
import { attr, parseSvg } from './svgDoc';
import { duplicateOrInstance, drawnOf, makeSymbol, pushToMain, refreshSymbols } from './symbols';

const card =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g data-name="Card"><rect data-name="Back" x="0" y="0" width="40" height="40" fill="#f00"/><g data-name="Mark"><circle data-name="Dot" cx="20" cy="20" r="5" fill="#0f0"/><rect data-name="Bar" x="5" y="30" width="20" height="4" fill="#00f"/></g></g></svg>';
const named = (src: string, name: string) => parseSvg(src).nodes.filter((n) => attr(n, 'data-name') === name);
const within = (src: string, name: string, at = 0) => shapesWithin(parseSvg(src), named(src, name)[at]);
/** A main (first) and its instance (second). */
const pair = () => {
  const made = makeSymbol(card, within(card, 'Card'));
  return duplicateOrInstance(made.source, made.select!).source;
};
const inst = (src: string) => src.slice(src.indexOf('data-mvs-instance'));
const main = (src: string) => src.slice(0, src.indexOf('data-mvs-instance'));
/** Changes the instance's part of the file only. */
const onInst = (src: string, from: string, to: string) => {
  expect(inst(src)).toContain(from);
  return refreshSymbols(main(src) + inst(src).replace(from, to));
};
const onMain = (src: string, from: string, to: string) => {
  expect(main(src)).toContain(from);
  return refreshSymbols(main(src).replace(from, to) + inst(src));
};

describe('what an instance keeps of its own, like Figma', () => {
  const orange = () => onInst(pair(), 'fill="#0f0"', 'fill="#fa0"');
  const dot = '<circle data-name="Dot" cx="20" cy="20" r="5" fill="#0f0"/>';
  const bar = '<rect data-name="Bar" x="5" y="30" width="20" height="4" fill="#00f"/>';

  it('stays on its layer when the main gets, loses or reorders layers', () => {
    const more = onMain(orange(), '<g data-name="Mark">', '<g data-name="Mark"><circle data-name="New" cx="1" cy="1" r="1" fill="#123"/>');
    expect(inst(more)).toMatch(/data-name="New"[^>]*fill="#123"/);
    expect(inst(more)).toMatch(/data-name="Dot"[^>]*fill="#fa0"/);
    const less = onMain(orange(), bar, '');
    expect(inst(less)).not.toContain('data-name="Bar"');
    expect(inst(less)).toMatch(/data-name="Dot"[^>]*fill="#fa0"/);
    const turned = onMain(orange(), dot + bar, bar + dot);
    expect(inst(turned).indexOf('"Bar"')).toBeLessThan(inst(turned).indexOf('"Dot"'));
    expect(inst(turned)).toMatch(/data-name="Dot"[^>]*fill="#fa0"/);
    expect(inst(turned)).toMatch(/data-name="Bar"[^>]*fill="#00f"/);
  });

  it('stays when the layer is renamed or becomes a path in the main', () => {
    const renamed = onMain(orange(), 'data-name="Dot"', 'data-name="Eye"');
    expect(inst(renamed)).toMatch(/data-name="Eye"[^>]*fill="#fa0"/);
    const path = onMain(orange(), dot, '<path data-name="Dot" d="M0 0H9V9Z" fill="#0f0"/>');
    expect(inst(path)).toMatch(/<path[^>]*data-name="Dot"[^>]*fill="#fa0"/);
    expect(inst(path)).not.toContain(' cx=');
  });

  it('follows the opacity and blend of its main, or keeps its own', () => {
    const src = onMain(pair(), 'data-name="Card"', 'data-name="Card" opacity="0.5" style="mix-blend-mode:multiply"');
    const g = (s: string) => parseSvg(s).nodes.find((n) => attr(n, 'data-mvs-instance') !== undefined)!;
    expect([attr(g(src), 'opacity'), attr(g(src), 'style')]).toEqual(['0.5', 'mix-blend-mode:multiply']);
    const own = onMain(onInst(src, 'opacity="0.5"', 'opacity="0.8"'), 'opacity="0.5"', 'opacity="0.2"');
    expect(attr(g(own), 'opacity')).toBe('0.8');
    const ids = shapesWithin(parseSvg(own), g(own));
    expect(changesOn(own, ids)).toEqual(['opacity']);
    expect(attr(g(resetChanges(own, ids, 'opacity')), 'opacity')).toBe('0.2');
  });

  it('keeps a group’s opacity, visibility and name, each put back alone', () => {
    const src = onInst(pair(), 'data-name="Mark"', 'data-name="Mine" opacity="0.4" visibility="hidden"');
    expect(inst(src)).toMatch(/<g[^>]*data-name="Mine"[^>]*opacity="0.4"/);
    const ids = within(src, 'Mine');
    expect(changesOn(src, ids)).toEqual(['opacity', 'visible', 'name']);
    const back = resetChanges(src, ids, 'name');
    expect(inst(back)).toMatch(/<g[^>]*data-name="Mark"[^>]*opacity="0.4"/);
    expect(inst(resetChanges(src, ids, null))).not.toContain('0.4');
    // Pushed: the main has them, with no notes about them.
    const mine = drawnOf(src, within(src, 'Card', 1))!;
    const pushed = pushToMain(src, mine.key, mine.inner, mine.fx);
    expect(main(pushed)).toContain('data-name="Mine"');
    expect(main(pushed)).not.toContain('data-mvs-m=');
  });
});

describe('Create component and copies, like Figma', () => {
  it('takes only the layers picked, where the top one is', () => {
    const inner = makeSymbol(card, within(card, 'Mark')).source;
    expect(named(inner, 'Card')).toHaveLength(1);
    expect(attr(named(inner, 'Card')[0], 'data-mvs-symbol')).toBeUndefined();
    expect(attr(named(inner, 'Mark')[0], 'data-mvs-symbol')).toBeDefined();
    const two = makeSymbol(card, [named(card, 'Back')[0].id, named(card, 'Dot')[0].id]).source;
    const made = named(two, 'Component 1')[0];
    expect(shapesWithin(parseSvg(two), made)).toHaveLength(2);
    expect(two.indexOf('Component 1')).toBeGreaterThan(two.indexOf('"Mark"'));
    expect(named(two, 'Bar')).toHaveLength(1);
  });

  it('makes no main inside a main', () => {
    const src = makeSymbol(card, within(card, 'Card')).source;
    expect(makeSymbol(src, within(src, 'Mark')).source).toBe(src);
  });

  it('a copied group that holds a main has an instance of it', () => {
    const src = makeSymbol(card, within(card, 'Mark')).source;
    const copy = refreshSymbols(duplicateOrInstance(src, within(src, 'Card')).source);
    expect(copy.match(/data-mvs-symbol="/g)).toHaveLength(1);
    expect(copy.match(/data-mvs-instance="/g)).toHaveLength(1);
  });
});
