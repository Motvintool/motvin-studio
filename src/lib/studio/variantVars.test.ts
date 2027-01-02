import { describe, expect, it } from 'vitest';
import { attr, parseSvg } from './svgDoc';
import { INSTANCE_ATTR, refreshSymbols, resetInstance } from './symbols';
import { setAttrsOn, shapesWithin } from './edit';
import { ownChanges, resetChanges } from './instanceEdits';
import { bindVariant, followVariants, nestedProp, propVars } from './variantVars';
import { layersUsing, refreshVariables, setNodeMode, variableUses, type Variables } from './variables';

const model = {
  collections: [{ id: 'c', name: 'Look', modes: [{ id: 'a', name: 'Usual' }, { id: 'b', name: 'Busy' }] }], // prettier-ignore
  vars: [{ id: 'v', name: 'State', collection: 'c', type: 'string', values: { a: { string: 'Default' }, b: { string: 'disabled' } } }],
} as unknown as Variables;
const button = (key: string, state: string, x: number) =>
  `<g data-mvs-symbol="${key}" data-mvs-set="set" data-mvs-set-name="Button" data-mvs-variant="State=${state}" data-name="Button"><rect x="${x}" width="8" height="4"/></g>`;
const file = refreshSymbols(
  `<svg viewBox="0 0 90 90">${button('d', 'Default', 0)}${button('x', 'Disabled', 20)}<g data-mvs-symbol="card" data-name="Card"><rect y="20" width="30" height="30"/><g data-mvs-instance="d" data-name="Button" transform="translate(4 30)"><g data-mvs-made="symbol"></g></g></g><g data-mvs-instance="card" data-name="Card" transform="translate(40 0)"><g data-mvs-made="symbol"></g></g></svg>`,
);
const card = (src: string) => parseSvg(src).nodes.find((n) => attr(n, INSTANCE_ATTR) === 'card')!;
const inside = (src: string) =>
  attr(
    parseSvg(src)
      .nodes.filter((n) => attr(n, INSTANCE_ATTR) !== undefined)
      .at(-1)!,
    INSTANCE_ATTR,
  );
const draw = (src: string) => followVariants(refreshSymbols(src), model, [], new Map());

describe('a component inside an instance', () => {
  const bound = draw(bindVariant(file, card(file).id, nestedProp(0, 'State'), 'v'));
  it('shows the variant its variable says, in the instance’s mode', () => {
    expect(inside(file)).toBe('d');
    expect(inside(bound)).toBe('d');
    const busy = draw(setNodeMode(bound, card(bound).id, 'c', 'b'));
    expect(inside(busy)).toBe('x');
    expect(draw(busy)).toBe(busy);
    expect(inside(draw(setNodeMode(busy, card(busy).id, 'c', 'a')))).toBe('d');
  });
  it('counts as a use of the variable, to select', () => {
    expect(variableUses([bound]).get('v')).toBe(1);
    expect(layersUsing(bound, 'v')).toEqual([card(bound).id]);
    expect(variableUses([file]).size).toBe(0);
  });
  it('keeps the card’s own colours when its button changes', () => {
    const paint = { id: 'p', name: 'Ink', collection: 'c', values: { a: { color: '#111111' }, b: { color: '#eeeeee' } } };
    const both = { ...model, vars: [...model.vars, paint] } as unknown as Variables;
    const look = (src: string) => followVariants(refreshVariables(refreshSymbols(src), both), both, [], new Map());
    const fade = '<defs><linearGradient id="fade"><stop data-mvs-stop-color-var="p" stop-color="#111111"/></linearGradient></defs>';
    const painted = refreshSymbols(bound.replace(/<rect([^>]*) y="20"/, '<rect$1 fill="url(#fade)" y="20"').replace('</svg>', `${fade}</svg>`));
    const busy = look(setNodeMode(painted, card(painted).id, 'c', 'b'));
    const g = card(busy);
    expect(inside(busy)).toBe('x');
    expect(busy.slice(g.start, g.end)).toMatch(/fill="url\(#fade-vm-/);
  });
  it('has only its real changes to reset, not what its mode gives it', () => {
    const both = { ...model, vars: [...model.vars, { id: 'p', name: 'Ink', collection: 'c', values: { a: { color: '#111111' }, b: { color: '#eeeeee' } } }] } as unknown as Variables; // prettier-ignore
    const look = (src: string) => followVariants(refreshVariables(refreshSymbols(src), both), both, [], new Map());
    const painted = look(file.replace(/<rect([^>]*) y="20"/, '<rect$1 data-mvs-fill-var="p" fill="#111111" y="20"'));
    const busy = look(setNodeMode(painted, card(painted).id, 'c', 'b'));
    const ids = (src: string) => shapesWithin(parseSvg(src), card(src));
    expect(busy).toContain('fill="#eeeeee"');
    expect(ownChanges(busy, ids(busy), both)).toEqual([]);
    const faded = setAttrsOn(busy, [ids(busy)[0]], { opacity: '0.5' });
    expect(ownChanges(faded, ids(faded), both)).toEqual(['opacity']);
    const linked = look(bindVariant(busy, card(busy).id, nestedProp(0, 'State'), 'v'));
    expect(inside(linked)).toBe('x');
    expect(ownChanges(linked, ids(linked), both)).toEqual(['swap']);
    expect(inside(look(resetChanges(linked, ids(linked), 'swap')))).toBe('d');
  });
  it('lets go of it when the instance is reset', () => {
    const busy = draw(setNodeMode(bound, card(bound).id, 'c', 'b'));
    const reset = draw(resetInstance(busy, shapesWithin(parseSvg(busy), card(busy))));
    expect(propVars(card(reset))).toEqual({});
    expect(inside(reset)).toBe('d');
  });
});
