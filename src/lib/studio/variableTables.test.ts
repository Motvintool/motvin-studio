import { describe, expect, it } from 'vitest';
import { applyColourStyle, applyEffectStyle, effectStyleOf, settleStyles, unlinkChangedStyles } from './styles';
import { attr, parseSvg } from './svgDoc';
import {
  addMode,
  addVariable,
  addCollection,
  bindEffect,
  bindProp,
  bindVariable,
  emptyVariables,
  extendCollection,
  modesIn,
  pickable,
  refreshVariables,
  removeCollection,
  removeVariables,
  resolveValue,
  setArtboardMode,
  setPageMode,
  setValueIn,
  unlinkChanged,
  type Variables,
} from './variables';
import { adoptVariables, copyVariables, duplicateGroup, exportMode, importMode, importModes, matches, modeNameOf, moveCollection, moveMode, nestGroup, pasteVariables, readTokens, sortCollections } from './variableTables'; // prettier-ignore
import { parseLive } from './warp';

const RECT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="50" height="50" rx="4" fill="#ff0000"/></svg>';
/** A collection with Light and Dark, a colour, a number, a string and a boolean in it. */
function sample() {
  let m: Variables = emptyVariables();
  const c = addCollection(m, 'Theme');
  m = c.model;
  const dark = addMode(m, c.id);
  m = dark.model;
  const light = m.collections[0].modes[0].id;
  const add = (v: string | number | boolean, name: string, type: 'color' | 'number' | 'string' | 'boolean') => {
    const made = addVariable(m, v, { collection: c.id, name, type });
    m = made.model;
    return made.id;
  };
  const bg = add('#ffffff', 'Brand/Background', 'color');
  const size = add(8, 'Size/Gap', 'number');
  const word = add('Save', 'Label', 'string');
  const on = add(true, 'Shown', 'boolean');
  m = setValueIn(m, bg, dark.id, { color: '#111111' });
  m = setValueIn(m, size, dark.id, { number: 20 });
  return { m, c: c.id, light, dark: dark.id, bg, size, word, on };
}
const rect = (src: string) => parseSvg(src).shapes[0];

describe('extended collections', () => {
  it('follow the parent until a value is changed, and go with it', () => {
    const s = sample();
    const made = extendCollection(s.m, s.c);
    const ext = made.model.collections.find((c) => c.id === made.id)!;
    const [, dark] = modesIn(made.model, ext);
    expect(resolveValue(made.model, s.bg, { [s.c]: dark.id })).toBe('#111111');
    const m = setValueIn(made.model, s.bg, dark.id, { color: '#00ff00' });
    expect(resolveValue(m, s.bg, { [s.c]: dark.id })).toBe('#00ff00');
    expect(resolveValue(m, s.bg, { [s.c]: s.dark })).toBe('#111111');
    // Drawn on a layer, and kept through a refresh.
    const src = setArtboardMode(bindVariable(RECT, [parseSvg(RECT).shapes[0].id], s.bg, 'fill', m), s.c, dark.id);
    expect(attr(rect(refreshVariables(src, m)), 'fill')).toBe('#00ff00');
    expect(resolveValue(setValueIn(m, s.bg, dark.id, null), s.bg, { [s.c]: dark.id })).toBe('#111111');
    expect(removeCollection(m, s.c).collections).toHaveLength(0);
  });
});

describe('colour opacity', () => {
  it('follows a number, kept between 0 and 100', () => {
    const s = sample();
    let m = setValueIn(s.m, s.bg, s.light, { color: '#ffffff', fade: s.size });
    expect(resolveValue(m, s.bg)).toMatch(/^#ffffff14$/i);
    m = setValueIn(m, s.size, s.light, { number: 400 });
    expect(resolveValue(m, s.bg)).toBe('#ffffff');
    expect(resolveValue(removeVariables(setValueIn(m, s.size, s.light, { number: 50 }), [s.size]), s.bg)).toMatch(/^#ffffff80$/i);
  });
});

describe('page modes', () => {
  it('sit between the collection default and the artboard', () => {
    const s = sample();
    const m = { ...setPageMode(s.m, 'p1', s.c, s.dark), page: 'p1' };
    expect(resolveValue(m, s.bg)).toBe('#111111');
    expect(resolveValue(m, s.bg, { [s.c]: s.light })).toBe('#ffffff');
    expect(resolveValue({ ...m, page: 'p2' }, s.bg)).toBe('#ffffff');
  });
});

describe('single corners', () => {
  it('follow numbers of their own, and a hand change lets go', () => {
    const s = sample();
    const id = rect(RECT).id;
    const src = bindProp(RECT, [id], 'corner-tl', s.size, s.m);
    expect(attr(rect(src), 'data-mvs-corners')).toBe('8 4 4 4');
    const hand = src.replace('"8 4 4 4"', '"9 4 4 4"');
    expect(attr(rect(unlinkChanged(src, hand)), 'data-mvs-corner-tl-var')).toBeUndefined();
    const all = bindProp(src, [id], 'rx', s.size, s.m);
    expect(attr(rect(all), 'data-mvs-corners')).toBeUndefined();
    expect(attr(rect(all), 'rx')).toBe('8');
  });
});

describe('effect sizes', () => {
  it('follow numbers', () => {
    const s = sample();
    const style = { id: 'e', name: 'Shadow', effects: [{ kind: 'soft' as const, dx: 0, dy: 4, r: 2, color: '#000000', opacity: 0.25 }] };
    const src = applyEffectStyle(RECT, [rect(RECT).id], style);
    const owner = parseSvg(src).nodes.find((n) => attr(n, 'data-mvs-live'))!;
    const out = bindEffect(bindEffect(src, owner.id, 0, s.size, s.m, 'y'), owner.id, 0, s.size, s.m, 'blur');
    const e = parseLive(attr(parseSvg(out).nodes[owner.id], 'data-mvs-live'))[0] as { dy: number; r: number };
    expect([e.dy, e.r]).toEqual([8, 4]);
  });
});

describe('styles that follow variables', () => {
  it('draw a layer in its own mode and stay linked', () => {
    const s = sample();
    const style = settleStyles({ colour: [{ id: 'c', name: 'Paper', color: '#000000', var: s.bg }], text: [], effect: [] }, s.m).colour[0];
    expect(style.color).toBe('#ffffff');
    const src = refreshVariables(applyColourStyle(RECT, [rect(RECT).id], style, 'fill'), s.m);
    const dark = setArtboardMode(src, s.c, s.dark);
    const out = refreshVariables(unlinkChangedStyles(src, dark), s.m);
    expect(attr(rect(out), 'fill')).toBe('#111111');
    expect(attr(rect(out), 'data-mvs-fill-style')).toBe('c');
  });
  it('give effects their sizes', () => {
    const s = sample();
    const style = {
      id: 'e',
      name: 'S',
      effects: [{ kind: 'soft' as const, dx: 0, dy: 4, r: 2, color: '#000000', opacity: 0.25 }],
      links: { '0': s.bg, '0.y': s.size },
    };
    const src = refreshVariables(applyEffectStyle(RECT, [rect(RECT).id], style), s.m);
    const doc = parseSvg(src);
    const owner = doc.nodes.find((n) => attr(n, 'data-mvs-live'))!;
    expect(parseLive(attr(owner, 'data-mvs-live'))[0]).toMatchObject({ dy: 8, color: '#ffffff' });
    expect(effectStyleOf(doc, [owner.id])).toBe('e');
  });
});

describe('the table', () => {
  it('copies variables with what they follow', () => {
    const s = sample();
    const link = addVariable(s.m, '#000000', { collection: s.c, name: 'Link' });
    const m = setValueIn(link.model, link.id, s.light, { alias: s.bg });
    const both = pasteVariables(m, copyVariables(m, [s.bg, link.id])!, s.c);
    expect(both.model.vars.find((v) => v.id === both.ids.get(link.id))!.values[s.light]).toEqual({ alias: both.ids.get(s.bg) });
    // Into an empty file: a collection of its own with the same modes, the alias spelled out.
    const away = pasteVariables(emptyVariables(), copyVariables(m, [link.id])!);
    expect(away.model.collections[0].modes.map((x) => x.name)).toEqual(['Mode 1', 'Mode 2']);
    expect(resolveValue(away.model, [...away.ids.values()][0])).toBe('#ffffff');
    // The same name here already: used as it is.
    const here = adoptVariables(m, [copyVariables(m, [s.bg])!]);
    expect([here.made, here.ids.get(s.bg)]).toEqual([0, s.bg]);
  });
  it('moves collections, modes and groups', () => {
    const s = sample();
    const two = addCollection(s.m, 'Alpha');
    expect(sortCollections(two.model).collections.map((c) => c.name)).toEqual(['Alpha', 'Theme']);
    expect(moveCollection(two.model, two.id, s.c).collections[0].id).toBe(two.id);
    expect(moveMode(s.m, s.c, s.dark, 0).collections[0].modes[0].id).toBe(s.dark);
    const dup = duplicateGroup(s.m, s.c, 'Brand');
    expect(dup.model.vars.map((v) => v.name)).toContain('Brand copy/Background');
    expect(nestGroup(s.m, s.c, 'Size', 'Brand').model.vars.find((v) => v.id === s.size)!.name).toBe('Brand/Size/Gap');
    expect([matches(s.m, s.m.vars[0], '#111'), matches(s.m, s.m.vars[0], 'zzz')]).toEqual([true, false]);
  });
  it('writes and reads design tokens', () => {
    const s = sample();
    const text = exportMode(s.m, s.c, s.dark);
    const json = JSON.parse(text);
    expect(json.Brand.Background.$value).toMatchObject({ colorSpace: 'srgb', hex: '#111111', alpha: 1 });
    expect(json.Shown).toMatchObject({ $type: 'number', $value: 1, $extensions: { 'com.figma.type': 'boolean' } });
    const tokens = readTokens(text)!;
    const back = importMode(s.m, s.light, s.c, tokens);
    expect(back.changed).toBe(2);
    expect(resolveValue(back.model, s.bg)).toBe('#111111');
    const fresh = addCollection(emptyVariables(), 'New');
    const made = importModes(fresh.model, fresh.id, [
      { name: modeNameOf('Theme.Light.tokens.json'), tokens: readTokens(exportMode(s.m, s.c, s.light))! },
      { name: modeNameOf('Theme.Dark.tokens.json'), tokens },
    ]);
    expect(made.made).toBe(4);
    expect(made.model.collections[0].modes.map((m) => m.name)).toEqual(['Light', 'Dark']);
    expect(made.model.vars.map((v) => v.type ?? 'color')).toEqual(['color', 'number', 'string', 'boolean']);
    expect(readTokens('{"a":{"$type":"color","$value":{"colorSpace":"hsl","components":[120,100,50],"alpha":0.5}},"b":{"$type":"dimension","$value":"16px"},"c":{"$type":"color","$value":"{a}"}}')).toMatchObject([{ value: '#00ff0080' }, { type: 'number', value: 16 }, { ref: 'a' }]); // prettier-ignore
    expect(readTokens('hello')).toBeNull();
  });
});

describe('scopes', () => {
  it('words show or hide a layer only when they say true or false', () => {
    const s = sample();
    expect(pickable(s.m, 'visible').map((v) => v.id)).toEqual([s.on]);
    const m = setValueIn(s.m, s.word, s.light, { string: 'False' });
    expect(pickable(m, 'visible').map((v) => v.id)).toContain(s.word);
    expect(attr(rect(bindProp(RECT, [rect(RECT).id], 'visible', s.word, m)), 'visibility')).toBe('hidden');
  });
});
