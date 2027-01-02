import { describe, expect, it } from 'vitest';
import { nestedOf, setSwap } from './variants';
import { refreshSymbols } from './symbols';
import { attr, parseSvg } from './svgDoc';
import { shapesWithin } from './edit';

/** A main with a slot first and a button after it; `inSlot` is what the main has in its slot, `own` what the instance put there. */
const file = (inSlot: string, own: string) =>
  refreshSymbols(
    '<svg viewBox="0 0 200 200">' +
      '<g data-mvs-symbol="a1" data-name="A"><rect width="10" height="10"/></g>' +
      '<g data-mvs-symbol="b1" data-name="B"><circle cx="5" cy="5" r="5"/></g>' +
      `<g data-mvs-symbol="card" data-name="Card"><g data-name="Slot" data-mvs-slot="Slot"><path d="M0 0H9V9Z"/>${inSlot}</g><g data-mvs-instance="a1" data-name="A"><g data-mvs-made="symbol"></g></g></g>` +
      `<g data-mvs-instance="card" data-name="Card" transform="translate(0 100)"><g data-mvs-made="symbol"><g data-name="Slot" data-mvs-slot="Slot" data-mvs-slot-own="1">${own}</g></g></g>` +
      '</svg>',
  );
const B = '<g data-mvs-instance="b1" data-name="B"><g data-mvs-made="symbol"></g></g>';
const card = (src: string) => {
  const d = parseSvg(src);
  return { d, g: d.nodes.find((n) => attr(n, 'data-mvs-instance') === 'card')! };
};

describe('components inside an instance with a filled slot', () => {
  it.each([
    ['the main’s slot is plain', '', B, 0],
    ['the main has a component in its slot', B, '<path data-name="Mine" d="M0 0H5V5Z"/>', 1],
  ])('the one after it is still swapped: %s', (_, inSlot, own, place) => {
    const src = file(inSlot, own);
    const { d, g } = card(src);
    const button = nestedOf(d, g).find((n) => n.key === 'a1')!;
    expect(button.index).toBe(place);
    for (const other of nestedOf(d, g).filter((n) => n.id !== button.id)) expect(other.index).toBeNull();
    const out = refreshSymbols(setSwap(src, shapesWithin(d, g), button.index!, 'b1'));
    const now = card(out);
    expect(nestedOf(now.d, now.g).map((n) => n.key)).not.toContain('a1');
    expect(out.slice(now.g.start, now.g.end)).toContain('data-mvs-slot-own="1"');
  });

  it('a nested one swapped takes its new main’s opacity, and gives it back', () => {
    const src = file('', '').replace('data-mvs-symbol="b1"', 'data-mvs-symbol="b1" opacity="0.4"');
    const { d, g } = card(src);
    const faded = refreshSymbols(setSwap(src, shapesWithin(d, g), 0, 'b1'));
    const now = card(faded);
    expect(attr(now.d.nodes[nestedOf(now.d, now.g)[0].id], 'opacity')).toBe('0.4');
    const plain = card(refreshSymbols(setSwap(faded, shapesWithin(now.d, now.g), 0, 'a1')));
    expect(attr(plain.d.nodes[nestedOf(plain.d, plain.g)[0].id], 'opacity')).toBeUndefined();
  });
});
