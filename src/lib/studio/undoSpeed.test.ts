import { describe, expect, it } from 'vitest';
import { canSplitNode, deleteNodes, splitNode } from './edit';
import { planLayers, type SceneOptions } from './gl/scene';
import { sameIn } from './matching';
import { parseSvg } from './svgDoc';
import { symbolOf } from './symbols';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const many = (n: number, name = (i: number) => `Path ${i}`) =>
  `<svg ${NS} viewBox="0 0 512 512">${Array.from({ length: n }, (_, i) => `<path data-name="${name(i)}" d="M${i} 0L${i + 9} 4L${i} 30Z" fill="#${(0x100000 + i * 977).toString(16)}"/>`).join('')}</svg>`;
const opts = (more: Partial<SceneOptions> = {}): SceneOptions => ({ tol: 0.25, color: () => [1, 0, 0, 1], currentColor: '#000', flat: true, ...more });
const cutsOf = (source: string, o = opts()) => {
  const doc = parseSvg(source);
  const plan = planLayers(doc, o, doc.root!.children);
  if ('reason' in plan) throw new Error(plan.reason);
  return plan.layers.flatMap((l) => ('gpu' in l ? l.gpu.paints : []));
};

describe('what makes undo quick', () => {
  it('reads the same text once', () => {
    const src = many(200);
    expect(parseSvg(src)).toBe(parseSvg(`${src}`));
    expect(parseSvg(src.replace('#100000', '#100001'))).not.toBe(parseSvg(src));
  });

  it('cuts no shape again when another one goes or comes back, or is renamed', () => {
    const src = many(60);
    const before = cutsOf(src);
    const without = cutsOf(deleteNodes(src, [1]));
    expect(without.map((p) => p.tris)).toEqual(before.slice(1).map((p) => p.tris));
    without.forEach((p, i) => expect(p.tris).toBe(before[i + 1].tris));
    cutsOf(many(60, (i) => `Leaf ${i}`)).forEach((p, i) => expect(p.tris).toBe(before[i].tris));
  });

  it('uses a cut twice as fine, and never a coarser one', () => {
    const src = `<svg ${NS} viewBox="0 0 512 512"><path d="M3 7C90 200 300 -80 401 333Z" fill="#123456"/></svg>`;
    const fine = cutsOf(src, opts({ tol: 0.125 }))[0].tris;
    expect(cutsOf(src, opts({ tol: 0.25 }))[0].tris).toBe(fine);
    expect(cutsOf(src, opts({ tol: 0.03125 }))[0].tris.length).toBeGreaterThan(fine.length);
  });

  it('cuts what is drawn in the ink again when the ink changes', () => {
    const src = `<svg ${NS} viewBox="0 0 24 24"><path d="M1 1L9 1L9 9Z" fill="currentColor"/></svg>`;
    const color = (c: string): [number, number, number, number] => (c === '#fff' ? [1, 1, 1, 1] : [0, 0, 0, 1]);
    expect(cutsOf(src, opts({ color, currentColor: '#000' }))[0].color).toEqual([0, 0, 0, 1]);
    expect(cutsOf(src, opts({ color, currentColor: '#fff' }))[0].color).toEqual([1, 1, 1, 1]);
  });

  it('tells whether Split would do anything, as Split does', () => {
    const src = `<svg ${NS} viewBox="0 0 24 24"><path d="M1 1L9 1L9 9Z"/><path d="M1 1L9 1M3 3L8 8"/><path d="M1 1L5 5L9 1"/><rect width="4" height="4"/></svg>`;
    const doc = parseSvg(src);
    for (const n of doc.nodes) for (const key of [null, '0:end', '1:end', '2:end']) expect(canSplitNode(n, key)).toBe(splitNode(src, n.id, key).source !== src);
  });

  it('finds matching layers by name, and none where the name is not', () => {
    const [a, b] = [many(5), many(5, (i) => `Other ${i}`)];
    expect(sameIn(a, 2, 'layer', a)).toEqual([2]);
    expect(sameIn(a, 2, 'layer', b)).toEqual([]);
  });

  it('finds the component of what is picked', () => {
    const src = `<svg ${NS} viewBox="0 0 24 24"><g data-mvs-symbol="s1"><path d="M1 1L9 1Z"/></g><path d="M2 2L9 1Z"/></svg>`;
    expect(symbolOf(parseSvg(src), [2])?.id).toBe(1);
    expect(symbolOf(parseSvg(src), [3])).toBeNull();
    expect(symbolOf(parseSvg(many(3)), [1, 2, 3])).toBeNull();
  });
});
