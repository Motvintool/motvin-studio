import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeValue, encodeValue } from './motBinary';
import { frameOf, wireFrame } from './mot';
import { parseSvg } from './svgDoc';
import { parsePath, serializePath } from './pathData';
import type { StudioFile, StudioFrame } from './files';

const round = (v: unknown) => decodeValue(encodeValue(v));

describe('the binary form', () => {
  it('gives every value back', () => {
    const v = {
      kind: 'motvin-studio-file',
      version: 5,
      n: [0, -1, 1.5, 1e21, -0.001, 2 ** 53 - 1, 1.5e25],
      flags: [true, false, null],
      text: ['', 'a', 'é ✓ 🙂', '0.50', '-0', '00.5', '.5', '1e3', '12.345', '123456789012345678'],
      deep: { a: { b: { c: [{ d: 'x' }] } } },
      tree: [
        'svg',
        [['viewBox', '0 0 24 24']],
        [
          [
            'path',
            [
              ['d', 'M1 1L5 5'],
              ['x', '1', ["='", "'"]],
            ],
            [],
            1,
          ],
        ],
        0,
        { g: '\n  ' },
      ],
      u: undefined,
    };
    const back = round(v) as typeof v;
    expect(back).toEqual(JSON.parse(JSON.stringify(v)));
  });
  it('writes path data as numbers and reads the same text', () => {
    for (const d of [
      'M1 1L5 5',
      'M503.924 285.389L482.47 253.293C470.499 257.016 524.995 265.502 483.514 258.378Z',
      'm10,10 h80 v80 h-80 z',
      'M 1 2 L 3 4',
      'M1 1 L2 2\n  L3 3',
      'M.5 .5',
      'M1e3 2',
      'M-0 0',
      'M1 1-2-2 3 3',
      'M1 1 -2 -2',
      '',
      'xyz',
    ]) {
      const tree = ['svg', [], [['path', [['d', d]], [], 1]], 0];
      expect(round(tree), JSON.stringify(d)).toEqual(tree);
    }
  });
  it('is smaller than the text form on real path artboards', () => {
    const at = '/Users/surendar-15488/works/demo/Plugin/studio-test-files/Big shapes 300 MB.mot';
    if (!existsSync(at)) return;
    const data = JSON.parse(gunzipSync(readFileSync(at)).toString()) as { file: StudioFile };
    // As Studio writes paths: three decimals.
    const frames = [...(data.file.frames ?? []), ...(data.file.pages ?? []).flatMap((p) => p.frames)].slice(0, 8).map((f) => {
      let s = f.source;
      for (const n of parseSvg(f.source)
        .nodes.filter((n) => n.tag === 'path')
        .reverse()) {
        const d = n.attrs.find((a) => a.name === 'd')!;
        s = s.slice(0, d.valueStart) + serializePath(parsePath(d.value)) + s.slice(d.valueEnd);
      }
      return { ...f, source: s } as StudioFrame;
    });
    const text = gzipSync(JSON.stringify(frames)).length;
    const trees = frames.map(wireFrame);
    const bin = encodeValue(trees);
    const binZ = gzipSync(bin).length;
    console.log(
      `${frames.length} artboards: text+gzip ${(text / 1e6).toFixed(2)} MB, binary ${(bin.length / 1e6).toFixed(2)} MB, binary+gzip ${(binZ / 1e6).toFixed(2)} MB`,
    );
    expect(decodeValue(bin)).toEqual(JSON.parse(JSON.stringify(trees)));
    expect(binZ).toBeLessThan(text * 0.85);
  }, 120000);
  it('keeps every real artboard letter for letter', () => {
    const at = '/Users/surendar-15488/works/demo/Plugin/studio-test-files/Big mix.mot';
    if (!existsSync(at)) return;
    const data = JSON.parse(gunzipSync(readFileSync(at)).toString()) as { file: StudioFile };
    const frames = [...(data.file.frames ?? []), ...(data.file.pages ?? []).flatMap((p) => p.frames)] as StudioFrame[];
    let bad = 0;
    for (let i = 0; i < frames.length; i += 3) {
      const w = wireFrame(frames[i]);
      if (frameOf(decodeValue(encodeValue(w)) as typeof w).source !== frames[i].source) bad++;
    }
    expect(bad).toBe(0);
  }, 120000);
});
