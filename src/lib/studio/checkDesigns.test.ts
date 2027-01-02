import { describe, expect, it } from 'vitest';
import { applyFixes, checkDesigns, colourFar, scopeNames, type CheckAgainst } from './checkDesigns';
import { makeLibrary } from './libraries';
import { parseSvg } from './svgDoc';
import { detachSymbol } from './symbols';
import { mastersOf } from './symbols';
import { addVariable, emptyVariables, type Variables } from './variables';

const art = (c: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${c}</svg>`;
const one = (model: Variables, name: string, value: string | number, more: object = {}) => {
  const made = typeof value === 'string' ? addVariable(model, value) : addVariable(model, '#000000');
  return {
    id: made.id,
    model: {
      ...made.model,
      vars: made.model.vars.map((v) =>
        v.id === made.id
          ? {
              ...v,
              name,
              ...(typeof value === 'number'
                ? { type: 'number' as const, values: Object.fromEntries(Object.keys(v.values).map((m) => [m, { number: value }])) }
                : {}),
              ...more,
            }
          : v,
      ),
    },
  };
};
const by = (model: Variables, more: Partial<CheckAgainst> = {}): CheckAgainst => ({
  model,
  colours: [],
  texts: [],
  libs: [],
  mains: new Set(),
  off: new Set(),
  contrast: null,
  backOf: () => null,
  sizeOf: () => 16,
  ...more,
});
const all = [{ frame: 'a', names: null }];
const check = (source: string, b: CheckAgainst, scopes = all as { frame: string; names: string[] | null }[]) => checkDesigns([{ id: 'a', source }], scopes, b);

describe('check designs', () => {
  const red = one(emptyVariables(), 'Brand/Red', '#ff0000');
  const both = one(red.model, 'Radius', 8);

  it('lists the same and nearly the same colours, once each, and no far ones', () => {
    const src = art('<rect fill="#ff0000"/><rect fill="#FF0000"/><rect fill="#fa0505"/><rect fill="#0000ff"/><rect fill="none"/>');
    const list = check(src, by(red.model));
    expect(list.map((f) => [f.value, f.targets.length, f.fixes[0].far === 0])).toEqual([
      ['FF0000', 2, true],
      ['FA0505', 1, false],
    ]);
    const out = applyFixes({ id: 'a', source: src }, [{ targets: list[0].targets, fix: list[0].fixes[0] }], by(red.model), (s) => s);
    expect(out.match(/data-mvs-fill-var/g)).toHaveLength(2);
    expect(check(out, by(red.model)).map((f) => f.value)).toEqual(['FA0505']);
  });

  it('tells a see-through colour from a solid one', () => {
    expect(colourFar('#ff0000', '#ff0000')).toBe(0);
    expect(colourFar('#ff0000', '#ff000080')).toBeGreaterThan(0.3);
  });

  it('checks sizes against number variables in scope', () => {
    const src = art('<rect rx="8"/><rect rx="7.5"/><rect rx="20"/>');
    const list = check(src, by(both.model));
    expect(list.map((f) => [f.tab, f.group, f.value])).toEqual([
      ['dimensions', 'Corner radius', '8'],
      ['dimensions', 'Corner radius', '7.5'],
    ]);
    const out = applyFixes({ id: 'a', source: src }, [{ targets: list[1].targets, fix: list[1].fixes[0] }], by(both.model), (s) => s);
    expect(out).toContain('rx="8" data-mvs-rx-var');
    const only = one(red.model, 'Width', 8, { scopes: ['width'] });
    expect(check(src, by(only.model))).toEqual([]);
  });

  it('looks only at the picked layers, and not inside instances', () => {
    const src = art(
      '<rect data-name="A" fill="#ff0000"/><rect data-name="B" fill="#ff0000"/><g data-mvs-instance="k"><g data-mvs-made="symbol"><rect fill="#ff0000"/></g></g>',
    );
    const names = scopeNames(parseSvg(src), [parseSvg(src).shapes[1].id]);
    expect(names).toEqual(['B']);
    expect(check(src, by(red.model), [{ frame: 'a', names }])[0].targets).toHaveLength(1);
    expect(check(src, by(red.model)).find((f) => f.tab === 'colours')!.targets).toHaveLength(2);
  });

  it('finds styles that are gone, and libraries left out', () => {
    const style = { id: 's1', name: 'Ink', color: '#111111', lib: { id: 'L', name: 'Kit' } };
    const src = art('<rect fill="#111111" data-mvs-fill-style="s1"/><rect fill="#222222" data-mvs-fill-style="lost"/>');
    const b = by(emptyVariables(), { colours: [style] });
    expect(check(src, b).map((f) => f.why)).toEqual(['gone']);
    expect(
      check(src, { ...b, off: new Set(['L']) })
        .map((f) => f.why)
        .sort(),
    ).toEqual(['gone', 'library']);
  });

  it('checks the contrast of words and offers colours that read', () => {
    const note = JSON.stringify({ text: 'Hi', font: 'geist', size: 16, spacing: 0, leading: 120, align: 'left', slant: 0 }).replace(/"/g, '&quot;');
    const src = art(`<path d="M0 0h1" fill="#999999" data-mvs-text="${note}"/>`);
    const list = check(src, by(emptyVariables(), { contrast: 'AA', backOf: () => '#ffffff' }));
    if (!list.length) throw new Error('text not read');
    expect(list[0].why).toBe('contrast');
    expect(list[0].fixes[0].kind).toBe('hex');
    const out = applyFixes({ id: 'a', source: src }, [{ targets: list[0].targets, fix: list[0].fixes[0] }], by(emptyVariables()), (s) => s);
    expect(check(out, by(emptyVariables(), { contrast: 'AA', backOf: () => '#ffffff' }))).toEqual([]);
  });

  it('checks icons and shapes too: 3:1 by fill or outline, not surfaces, gradients or the theme’s ink', () => {
    const low = (inner: string) =>
      check(art(inner), by(emptyVariables(), { contrast: 'AA', backOf: () => '#ffffff' }))
        .filter((f) => f.why === 'contrast')
        .map((f) => [f.group, f.value, f.targets[0].prop]);
    const at = 'x="4" y="4" width="8" height="8"';
    expect(low(`<rect ${at} fill="#dddddd"/>`)).toEqual([['Shape contrast', 'DDDDDD', 'fill']]);
    expect(low(`<g stroke="#eeeeee" fill="none"><path d="M4 4L12 12"/></g>`)).toEqual([['Shape contrast', 'EEEEEE', 'stroke']]);
    expect(low(`<rect ${at} fill="#333333"/>`)).toEqual([]);
    expect(low(`<rect ${at} fill="#dddddd" stroke="#333333"/>`)).toEqual([]);
    expect(low(`<rect ${at} fill="#dddddd"/><rect x="6" y="6" width="2" height="2" fill="#000000"/>`)).toEqual([]);
    expect(low(`<rect ${at} fill="url(#g)"/><rect ${at} fill="currentColor"/>`)).toEqual([]);
    expect(low('<rect x="-1" y="-1" width="999" height="999" fill="#dddddd"/>')).toEqual([]);
  });

  it('finds missing and detached components', () => {
    const src = art('<g data-name="Gone" data-mvs-instance="x"><g data-mvs-made="symbol"><rect/></g></g>');
    expect(check(src, by(emptyVariables())).map((f) => [f.tab, f.why])).toEqual([['components', 'gone']]);
    expect(check(src, by(emptyVariables(), { mains: new Set(['x']) }))).toEqual([]);
    const main = art('<g data-name="Main" data-mvs-symbol="x"><rect/></g>');
    expect(mastersOf(main).has('x')).toBe(true);
    const d = parseSvg(src);
    const loose = detachSymbol(src, [d.shapes[0].id]);
    expect(check(loose, by(emptyVariables(), { mains: new Set(['x']) })).map((f) => f.why)).toEqual(['detached']);
  });
});

describe('hidden when publishing', () => {
  it('leaves out hidden styles and names starting with _ or .', () => {
    const c = (id: string, name: string, hidden?: boolean) => ({ id, name, color: '#111111', hidden });
    const lib = makeLibrary(
      { id: 'L', name: 'Kit' },
      {
        styles: { colour: [c('1', 'Ink'), c('2', 'Old', true), c('3', '_Draft'), c('4', 'Work/.raw')], text: [], effect: [] },
        variables: emptyVariables(),
        brushes: [],
        sources: [art('<g data-name="_Part" data-mvs-symbol="p"><rect/></g><g data-name="Card" data-mvs-symbol="q"><rect/></g>')],
      },
    );
    expect(lib.styles.colour.map((s) => s.name)).toEqual(['Ink']);
    expect(lib.components.map((x) => x.name)).toEqual(['Card']);
  });
});
