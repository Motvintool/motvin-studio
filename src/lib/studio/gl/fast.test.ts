import { describe, expect, it } from 'vitest';
import { fastFill, fastStroke, loadFast, setFastOff } from './fast';
import { fillTriangles, flatten, strokeTriangles } from './tessellate';

const area = (t: number[]) => {
  let s = 0;
  for (let i = 0; i < t.length; i += 6) s += Math.abs((t[i + 2] - t[i]) * (t[i + 5] - t[i + 1]) - (t[i + 3] - t[i + 1]) * (t[i + 4] - t[i]));
  return s / 2;
};

const shapes = [
  'M10 10 H90 V90 H10 Z',
  'M50 10 L90 90 L10 90 Z M50 30 L30 80 L70 80 Z',
  'M10 50 C10 20 90 20 90 50 S10 80 10 50 Z',
  'M0 0 L100 0 L100 100 L0 100 Z M20 20 L80 20 L80 80 L20 80 Z M40 40 L60 40 L60 60 L40 60 Z',
  'M0 0 L100 100 L0 100 L100 0 Z',
  'M10 10 L90 10 L50 60 L90 90 L10 90 L50 40 Z',
];

describe('fast (Rust engine)', async () => {
  const here = await loadFast();
  it.skipIf(!here)('cuts fills like the TypeScript', () => {
    for (const d of shapes) {
      for (const rule of ['nonzero', 'evenodd'] as const) {
        const c = flatten(d, 0.1);
        setFastOff(true);
        const ts = fillTriangles(c, rule);
        setFastOff(false);
        const rs = fastFill(c, rule);
        expect(rs === null, d).toBe(ts === null);
        if (ts && rs) {
          expect(rs.length, d).toBe(ts.length);
          expect(area(rs), d).toBeCloseTo(area(ts), 6);
        }
      }
    }
  });
  it.skipIf(!here)('strokes like the TypeScript, anchors and all', () => {
    for (const d of [...shapes, 'M10 10 L50 80 L90 10', 'M10 50 C10 20 90 20 90 50']) {
      for (const join of ['miter', 'round', 'bevel'] as const) {
        for (const cap of ['butt', 'round', 'square'] as const) {
          const c = flatten(d, 0.1);
          const style = { width: 6, join, cap, miterLimit: 4 };
          const a1: number[] = [];
          const a2: number[] = [];
          setFastOff(true);
          const ts = strokeTriangles(c, style, 0.1, a1);
          setFastOff(false);
          const rs = fastStroke(c, style, 0.1, a2)!;
          expect(rs.length, `${d} ${join} ${cap}`).toBe(ts.length);
          expect(a2.length).toBe(a1.length);
          let worst = 0;
          for (let i = 0; i < ts.length; i++) worst = Math.max(worst, Math.abs(ts[i] - rs[i]));
          expect(worst, `${d} ${join} ${cap}`).toBeLessThan(1e-6);
        }
      }
    }
  });
  it('falls back to the TypeScript when the engine is off', () => {
    setFastOff(true);
    expect(fastFill(flatten(shapes[0], 0.1), 'nonzero')).toBeUndefined();
    expect(fillTriangles(flatten(shapes[0], 0.1), 'nonzero')!.length).toBe(12);
    setFastOff(false);
  });
});
