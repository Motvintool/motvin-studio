import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fastMoveD, loadFast, setFastOff } from './fast';
import { mapPath, parsePath, serializePath } from '../pathData';
import { parseSvg } from '../svgDoc';

const ts = (d: string, dx: number, dy: number) => serializePath(mapPath(parsePath(d), (p) => [p[0] + dx, p[1] + dy]));
const ODD = [
  'M10 10 H90 V90 H10 Z',
  'm10,10 h80 v80 h-80 z',
  'M10 50 C10 20 90 20 90 50 S10 80 10 50 Z',
  'm0 0c1 2 3 4 5 6s1 1 2 2q1 1 2 2t3 3',
  'M.5 .5L5. 5.e1 1e-3 -2E+2',
  'M0 0 A 5 5 0 1 0 10 10 a5 5 0 01 10 10',
  'M1 1 L2 2 3 3 4 4 Z M5 5 l1 1 2 2',
  'M0 0 L1',
  'M0 0 L',
  '5 5 L1 1',
  'M0 0 Z 5 5',
  'M0.0005 0.0015 L2.0625 -2.0625 L1e-7 3',
  'M-0 -0 L0 0',
  'M  1 , 2 \n L 3\t4',
  '',
  'M 1 2 X 3 4',
];
const realPaths = (most: number): string[] => {
  const out: string[] = [];
  for (const name of ['Big mix.mot', 'Big shapes 300 MB.mot']) {
    const at = `/Users/surendar-15488/works/demo/Plugin/studio-test-files/${name}`;
    if (!existsSync(at)) continue;
    const file = JSON.parse(gunzipSync(readFileSync(at)).toString()).file as { frames: { source: string }[]; pages?: { frames: { source: string }[] }[] };
    const frames = [...file.frames, ...(file.pages ?? []).flatMap((p) => p.frames)];
    for (let i = 0; i < frames.length && out.length < most; i += Math.max(1, Math.floor(frames.length / 40)))
      for (const n of parseSvg(frames[i].source).nodes) if (n.tag === 'path') out.push(n.attrs.find((a) => a.name === 'd')?.value ?? '');
  }
  return out;
};

describe('fastMoveD (Rust engine)', async () => {
  const here = await loadFast();
  it.skipIf(!here)('writes moved paths letter for letter as the TypeScript', () => {
    for (const [dx, dy] of [
      [3.5, -2],
      [0.1, 0.2],
      [100, 0],
      [-7.125, 1e-4],
    ]) {
      const out = fastMoveD(ODD, dx, dy)!;
      ODD.forEach((d, i) => expect(out[i], `${JSON.stringify(d)} by ${dx},${dy}`).toBe(ts(d, dx, dy)));
    }
  });
  it.skipIf(!here)('agrees on real files', () => {
    const ds = realPaths(20000);
    for (const [dx, dy] of [
      [3.5, -2],
      [0.37, 12.125],
    ]) {
      const out = fastMoveD(ds, dx, dy)!;
      let bad = 0;
      ds.forEach((d, i) => {
        if (out[i] !== ts(d, dx, dy)) bad++;
      });
      expect(bad, `${ds.length} paths by ${dx},${dy}`).toBe(0);
    }
  });
  it.skipIf(!here)('leaves text that is not ASCII to the TypeScript', () => {
    expect(fastMoveD(['M0 0 L1 1 é'], 1, 1)).toBeUndefined();
    setFastOff(true);
    expect(fastMoveD(['M0 0'], 1, 1)).toBeUndefined();
    setFastOff(false);
  });
});
